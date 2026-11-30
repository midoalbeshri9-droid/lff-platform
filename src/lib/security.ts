import "server-only";
import { headers } from "next/headers";
import { and, eq, gt, lt, sql, count } from "drizzle-orm";
import { db } from "@/db";
import { loginAttempts, users, type Role } from "@/db/schema";
import { audit, notifyRoles } from "./audit";
import { sendMail } from "./mail";
import { appUrl } from "./tokens";

/** حدود الحماية من التخمين */
export const LIMITS = {
  ACCOUNT_FAILS: 5, // محاولات خاطئة متتالية للحساب قبل القفل
  LOCK_MIN: 15, // مدة القفل الأولى
  LONG_LOCK_FAILS: 15, // إن بلغت الأخطاء على الحساب هذا العدد خلال 24 ساعة يصبح القفل ساعة
  LONG_LOCK_MIN: 60,
  IP_FAILS: 20, // محاولات خاطئة من نفس العنوان (لأي حساب) خلال النافذة
  IP_WINDOW_MIN: 15,
  FORGOT_PER_IP: 5, // طلبات «نسيت كلمة المرور» من نفس العنوان خلال النافذة
};

export async function clientInfo() {
  const h = await headers();
  const ip = (h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0] || "").trim().slice(0, 64) || null;
  const ua = (h.get("user-agent") ?? "").slice(0, 300) || null;
  return { ip, ua };
}

/** وصف مختصر للجهاز من بصمة المتصفح: «Chrome على Windows» */
export function describeUA(ua: string | null | undefined) {
  if (!ua) return "جهاز غير معروف";
  const os = /Windows/.test(ua) ? "Windows" : /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "نظام آخر";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "متصفح آخر";
  return `${br} على ${os}`;
}

const since = (min: number) => new Date(Date.now() - min * 60000);

/** هل العنوان محظور مؤقتًا بسبب كثرة المحاولات الخاطئة؟ يُرجع الدقائق المتبقية */
export async function ipBlockedFor(ip: string | null, kind: "LOGIN" | "FORGOT"): Promise<number | null> {
  if (!ip) return null;
  const lim = kind === "FORGOT" ? LIMITS.FORGOT_PER_IP : LIMITS.IP_FAILS;
  const rows = await db.select({ at: loginAttempts.at }).from(loginAttempts)
    .where(and(eq(loginAttempts.ip, ip), gt(loginAttempts.at, since(LIMITS.IP_WINDOW_MIN)),
      kind === "FORGOT" ? eq(loginAttempts.kind, "FORGOT") : and(eq(loginAttempts.ok, false), sql`${loginAttempts.kind} <> 'FORGOT'`)))
    .orderBy(loginAttempts.at);
  if (rows.length < lim) return null;
  // يُرفع الحظر بعد انقضاء النافذة على أقدم محاولة محسوبة
  const oldest = rows[rows.length - lim].at.getTime();
  return Math.max(1, Math.ceil((oldest + LIMITS.IP_WINDOW_MIN * 60000 - Date.now()) / 60000));
}

export async function recordAttempt(a: { ip: string | null; ua: string | null; username?: string | null; userId?: number | null; kind: "PASSWORD" | "2FA" | "FORGOT"; ok: boolean; reason?: string }) {
  await db.insert(loginAttempts).values({ ip: a.ip, userAgent: a.ua, username: a.username ?? null, userId: a.userId ?? null, kind: a.kind, ok: a.ok, reason: a.reason ?? null });
  // تنبيه المدير مرة واحدة عند بلوغ العنوان حدّ الحظر
  if (!a.ok && a.ip && a.kind !== "FORGOT") {
    const [{ n }] = await db.select({ n: count() }).from(loginAttempts)
      .where(and(eq(loginAttempts.ip, a.ip), eq(loginAttempts.ok, false), sql`${loginAttempts.kind} <> 'FORGOT'`, gt(loginAttempts.at, since(LIMITS.IP_WINDOW_MIN))));
    if (n === LIMITS.IP_FAILS) {
      const [{ u }] = await db.select({ u: sql<number>`count(distinct ${loginAttempts.username})::int` }).from(loginAttempts)
        .where(and(eq(loginAttempts.ip, a.ip), eq(loginAttempts.ok, false), gt(loginAttempts.at, since(LIMITS.IP_WINDOW_MIN))));
      await notifyRoles(["ADMIN"], "⛔ حظر مؤقت لعنوان بسبب محاولات دخول كثيرة", `العنوان ${a.ip}: ${n} محاولة خاطئة خلال ${LIMITS.IP_WINDOW_MIN} دقيقة على ${u} حساب — حُظر مؤقتًا.`, "/admin/security");
      await audit(null, "حظر عنوان مؤقتًا (محاولات دخول كثيرة)", "Security", a.ip, { fails: n, accounts: u });
    }
  }
  // تنظيف السجلات الأقدم من 180 يومًا (أحيانًا)
  if (Math.random() < 0.02) await db.delete(loginAttempts).where(lt(loginAttempts.at, new Date(Date.now() - 180 * 864e5)));
}

/** محاولة خاطئة على حساب موجود: تزيد العداد وتقفل عند الحد (القفل يطول عند التكرار) — يُرجع دقائق القفل إن قُفل */
export async function registerFailure(u: { id: number; fullName: string; username: string; email: string | null; failedLogins: number }, ip: string | null, ua: string | null, why: string): Promise<number | null> {
  const fails = u.failedLogins + 1;
  if (fails < LIMITS.ACCOUNT_FAILS) {
    await db.update(users).set({ failedLogins: fails }).where(eq(users.id, u.id));
    return null;
  }
  const [{ n }] = await db.select({ n: count() }).from(loginAttempts)
    .where(and(eq(loginAttempts.username, u.username), eq(loginAttempts.ok, false), gt(loginAttempts.at, since(24 * 60))));
  const min = n >= LIMITS.LONG_LOCK_FAILS ? LIMITS.LONG_LOCK_MIN : LIMITS.LOCK_MIN;
  await db.update(users).set({ failedLogins: 0, lockedUntil: new Date(Date.now() + min * 60000) }).where(eq(users.id, u.id));
  await audit({ id: u.id, fullName: u.fullName }, "قفل الحساب", "User", u.id, { why, minutes: min, ip, device: describeUA(ua) });
  await notifyRoles(["ADMIN"], `🔒 قُفل حساب «${u.username}» ${min} دقيقة`, `${why} — من ${describeUA(ua)}${ip ? ` (${ip})` : ""}. إن تكرر فقد تكون محاولة اختراق.`, "/admin/security");
  if (u.email) {
    await sendMail({ to: u.email, userId: u.id, subject: "تنبيه أمني: قُفل حسابك مؤقتًا", link: `${appUrl()}/forgot`, linkText: "تعيين كلمة مرور جديدة",
      text: `مرحبًا ${u.fullName}،\nسُجّلت محاولات دخول خاطئة متكررة على حسابك (${u.username}) فقُفل مؤقتًا لمدة ${min} دقيقة.\nالجهاز: ${describeUA(ua)}${ip ? `\nالعنوان: ${ip}` : ""}\n\nإن لم تكن أنت، غيّر كلمة المرور فور انتهاء القفل وفعّل التحقق بخطوتين.` }).catch(() => null);
  }
  return min;
}

/** تنبيه دخول من جهاز جديد: للمستخدم دائمًا (إشعار + بريد)، ولبقية المديرين إن كان الحساب مدير منظومة */
export async function alertNewDevice(u: { id: number; fullName: string; username: string; email: string | null; role: Role }, ip: string | null, ua: string | null) {
  const dev = describeUA(ua);
  const when = new Date().toLocaleString("en-GB", { timeZone: "Africa/Tripoli" });
  const { notifications } = await import("@/db/schema");
  await db.insert(notifications).values({ userId: u.id, title: "🔔 دخول جديد إلى حسابك من جهاز جديد", body: `${dev}${ip ? ` — ${ip}` : ""} — ${when}. إن لم تكن أنت فأنهِ الجلسة وغيّر كلمة المرور.`, link: "/profile/sessions" });
  if (u.role === "ADMIN") {
    const others = await db.select({ id: users.id }).from(users).where(and(eq(users.role, "ADMIN"), eq(users.isActive, true), sql`${users.id} <> ${u.id}`));
    if (others.length) await db.insert(notifications).values(others.map((o) => ({ userId: o.id, title: `🔔 دخول مدير المنظومة «${u.username}» من جهاز جديد`, body: `${dev}${ip ? ` — ${ip}` : ""} — ${when}`, link: "/admin/security" })));
  }
  if (u.email) {
    await sendMail({ to: u.email, userId: u.id, subject: "تنبيه أمني: دخول من جهاز جديد", link: `${appUrl()}/profile/sessions`, linkText: "مراجعة الأجهزة والجلسات",
      text: `مرحبًا ${u.fullName}،\nتم الدخول إلى حسابك (${u.username}) من جهاز جديد.\nالجهاز: ${dev}${ip ? `\nالعنوان: ${ip}` : ""}\nالوقت: ${when}\n\nإن كنت أنت فلا حاجة لأي إجراء. وإن لم تكن أنت: أنهِ الجلسة من صفحة الأجهزة، وغيّر كلمة المرور، وفعّل التحقق بخطوتين.` }).catch(() => null);
  }
}
