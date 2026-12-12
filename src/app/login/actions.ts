"use server";
import bcrypt from "bcryptjs";
import { redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, homeFor, createPending2fa, readPending2fa, clearPending2fa } from "@/lib/auth";
import { openSecret, verifyTotp, consumeBackupCode } from "@/lib/totp";
import { isClubRole, isOfficialRole } from "@/lib/permissions";
import { audit } from "@/lib/audit";
import { clientInfo, ipBlockedFor, recordAttempt, registerFailure, alertNewDevice, foreignBlocked, secAlert, countryName, describeUA, travelFrom, suspendAccount, isFederationRole } from "@/lib/security";

/** كلمة المرور صحيحة لكن الاتصال من خارج ليبيا لحساب اتحادي: يُمنع الدخول ويُنبَّه المدير عاجلًا */
async function blockForeign(u: { id: number; username: string; fullName: string; role: import("@/db/schema").Role }, step: "PASSWORD" | "2FA") {
  const { ip, ua, country } = await clientInfo();
  const c = await foreignBlocked(u, country);
  if (!c) return;
  await recordAttempt({ ip, ua, username: u.username, userId: u.id, kind: step, ok: false, reason: "FOREIGN" });
  await secAlert(`foreign-${u.id}`, `محاولة دخول إلى «${u.username}» من خارج ليبيا بكلمة مرور صحيحة — مُنعت`, `حساب ${u.fullName} (${u.username}): دخول من ${countryName(c)} — ${describeUA(ua)}${ip ? ` (${ip})` : ""}. كلمة المرور كانت صحيحة، أي أنها غالبًا مسروقة. منعت المنظومة الدخول. غيّر كلمة مرور الحساب فورًا من جهاز سليم، أو استثنِ الحساب من صفحة مراقبة الأمان إن كان صاحبه مسافرًا.`, "/admin/security", 30, true);
  redirect("/login?error=foreign");
}

/** بعد إنشاء الجلسة: دخول من دولة غير دولة آخر دخول خلال 6 ساعات ⇐ إيقاف الحساب تلقائيًا؛ ودخول حساب اتحادي من جهاز جديد ⇐ تنبيه المدير */
async function afterLogin(u: typeof users.$inferSelect, newDevice: boolean) {
  const { ip, ua, country } = await clientInfo();
  const prev = await travelFrom(u.id, country);
  if (prev) {
    await recordAttempt({ ip, ua, username: u.username, userId: u.id, kind: "PASSWORD", ok: false, reason: "TRAVEL" });
    await suspendAccount(u, `دخول من ${countryName(country)} بعد دخول من ${countryName(prev)} خلال أقل من 6 ساعات — ${describeUA(ua)}${ip ? ` (${ip})` : ""}`);
    redirect("/login?error=suspended");
  }
  if (newDevice && isFederationRole(u.role) && u.role !== "ADMIN")
    await secAlert(`newdev-${u.id}-${ip ?? ""}`, `دخول «${u.username}» من جهاز جديد`, `${u.fullName} (${u.username}) دخل من جهاز جديد: ${describeUA(ua)}${ip ? ` — ${ip}` : ""}${country ? ` — ${countryName(country)}` : ""}. إن لم يكن هو فأنهِ جلساته من صفحة مراقبة الأمان.`, "/admin/security", 60);
}


export async function login(form: FormData) {
  const username = String(form.get("username") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const next = String(form.get("next") ?? "");
  const { ip, ua } = await clientInfo();
  const blocked = await ipBlockedFor(ip, "LOGIN");
  if (blocked) {
    await recordAttempt({ ip, ua, username, kind: "PASSWORD", ok: false, reason: "IP_BLOCKED" });
    redirect(`/login?error=ratelimit&m=${blocked}`);
  }
  const [u] = await db.select().from(users).where(eq(sql`lower(${users.username})`, username)).limit(1);
  if (!u || !u.isActive) {
    await bcrypt.compare(password, "$2a$10$abcdefghijklmnopqrstuuJ5bQe1QbYgGZ7W0h3e3Hn6p7r3s2K6"); // توحيد زمن الاستجابة
    await recordAttempt({ ip, ua, username, userId: u?.id, kind: "PASSWORD", ok: false, reason: u ? "INACTIVE" : "NO_USER" });
    redirect("/login?error=1");
  }
  if (u.lockedUntil && u.lockedUntil > new Date()) {
    const m = Math.ceil((u.lockedUntil.getTime() - Date.now()) / 60000);
    await recordAttempt({ ip, ua, username, userId: u.id, kind: "PASSWORD", ok: false, reason: "LOCKED" });
    redirect(`/login?error=locked&m=${m}`);
  }
  const ok = await bcrypt.compare(password, u.passwordHash);
  if (!ok) {
    await recordAttempt({ ip, ua, username, userId: u.id, kind: "PASSWORD", ok: false, reason: "BAD_PASSWORD" });
    await registerFailure(u, ip, ua, "كلمات مرور خاطئة متكررة");
    redirect("/login?error=1");
  }
  // لا يُكشف أن الحساب غير مفعّل إلا بعد صحة كلمة المرور
  if (!u.isVerified) redirect("/login?error=unverified");
  await blockForeign(u, "PASSWORD");
  // التحقق بخطوتين: لا تُنشأ الجلسة قبل إدخال رمز تطبيق المصادقة
  if (u.totpEnabled && u.totpSecret) {
    await createPending2fa(u.id, u.sessionVersion, next);
    redirect("/login/2fa");
  }
  await db.update(users).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, u.id));
  const { newDevice } = await createSession(u.id, u.sessionVersion, "PASSWORD");
  await afterLogin(u, newDevice);
  await recordAttempt({ ip, ua, username, userId: u.id, kind: "PASSWORD", ok: true });
  if (newDevice) await alertNewDevice(u, ip, ua);
  await audit({ id: u.id, fullName: u.fullName }, "تسجيل دخول", "User", u.id, newDevice ? "من جهاز جديد" : null);
  const home = homeFor({ isClub: isClubRole(u.role), isOfficial: isOfficialRole(u.role), mustChangePassword: u.mustChangePassword });
  const safeNext = /^\/(?![\/\\])/.test(next) && !/[\r\n]/.test(next);
  redirect(safeNext && !u.mustChangePassword ? next : home);
}

/** الخطوة الثانية: رمز تطبيق المصادقة (6 أرقام) أو رمز استرداد */
export async function verify2fa(form: FormData) {
  const p = await readPending2fa();
  if (!p) redirect("/login?error=2fa-expired");
  const code = String(form.get("code") ?? "").trim();
  const { ip, ua } = await clientInfo();
  const blocked = await ipBlockedFor(ip, "LOGIN");
  if (blocked) { await clearPending2fa(); redirect(`/login?error=ratelimit&m=${blocked}`); }
  const [u] = await db.select().from(users).where(eq(users.id, p.uid)).limit(1);
  if (!u || !u.isActive || u.sessionVersion !== p.v || !u.totpEnabled || !u.totpSecret) { await clearPending2fa(); redirect("/login?error=1"); }
  if (u.lockedUntil && u.lockedUntil > new Date()) {
    await clearPending2fa();
    redirect(`/login?error=locked&m=${Math.ceil((u.lockedUntil.getTime() - Date.now()) / 60000)}`);
  }
  const step = /^\d[\d\s]{5,}$/.test(code) ? verifyTotp(openSecret(u.totpSecret), code, u.totpLastStep) : null;
  const rest = step == null ? consumeBackupCode(u.totpBackup, code) : null;
  if (step == null && rest == null) {
    await recordAttempt({ ip, ua, username: u.username, userId: u.id, kind: "2FA", ok: false, reason: "BAD_CODE" });
    const locked = await registerFailure(u, ip, ua, "رموز تحقق بخطوتين خاطئة متكررة (كلمة المرور كانت صحيحة)");
    if (locked) { await clearPending2fa(); redirect(`/login?error=locked&m=${locked}`); }
    redirect("/login/2fa?error=1");
  }
  await db.update(users).set({
    failedLogins: 0, lockedUntil: null, lastLoginAt: new Date(),
    ...(step != null ? { totpLastStep: step } : { totpBackup: rest }),
  }).where(eq(users.id, u.id));
  await clearPending2fa();
  await blockForeign(u, "2FA");
  const { newDevice } = await createSession(u.id, u.sessionVersion, step != null ? "2FA" : "BACKUP");
  await afterLogin(u, newDevice);
  await recordAttempt({ ip, ua, username: u.username, userId: u.id, kind: "2FA", ok: true });
  if (newDevice) await alertNewDevice(u, ip, ua);
  await audit({ id: u.id, fullName: u.fullName }, step != null ? "تسجيل دخول (تحقق بخطوتين)" : "تسجيل دخول برمز استرداد", "User", u.id, step == null ? `متبقٍ ${rest!.length} رموز استرداد` : null);
  const home = homeFor({ isClub: isClubRole(u.role), isOfficial: isOfficialRole(u.role), mustChangePassword: u.mustChangePassword });
  const safeNext = /^\/(?![\/\\])/.test(p.next) && !/[\r\n]/.test(p.next);
  redirect(safeNext && !u.mustChangePassword ? p.next : home);
}
