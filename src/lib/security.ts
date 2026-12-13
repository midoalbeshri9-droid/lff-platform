import "server-only";
import { headers } from "next/headers";
import { and, eq, gt, lt, sql, count, isNotNull, desc, inArray } from "drizzle-orm";
import { db } from "@/db";
import { loginAttempts, users, userSessions, auditLogs, settings, type Role } from "@/db/schema";
import { isClubRole, isOfficialRole } from "./permissions";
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
  const country = (h.get("x-vercel-ip-country") ?? "").slice(0, 4).toUpperCase() || null;
  return { ip, ua, country };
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
  const country = await clientInfo().then((c) => c.country).catch(() => null);
  await db.insert(loginAttempts).values({ ip: a.ip, userAgent: a.ua, username: a.username ?? null, userId: a.userId ?? null, kind: a.kind, ok: a.ok, reason: a.reason ?? null, country });
  // تنبيه المدير مرة واحدة عند بلوغ العنوان حدّ الحظر
  if (!a.ok && a.ip && a.kind !== "FORGOT") {
    const [{ n }] = await db.select({ n: count() }).from(loginAttempts)
      .where(and(eq(loginAttempts.ip, a.ip), eq(loginAttempts.ok, false), sql`${loginAttempts.kind} <> 'FORGOT'`, gt(loginAttempts.at, since(LIMITS.IP_WINDOW_MIN))));
    if (n === LIMITS.IP_FAILS) {
      const [{ u }] = await db.select({ u: sql<number>`count(distinct ${loginAttempts.username})::int` }).from(loginAttempts)
        .where(and(eq(loginAttempts.ip, a.ip), eq(loginAttempts.ok, false), gt(loginAttempts.at, since(LIMITS.IP_WINDOW_MIN))));
      await notifyRoles(["ADMIN"], "⛔ حظر مؤقت لعنوان بسبب محاولات دخول كثيرة", `العنوان ${a.ip}: ${n} محاولة خاطئة خلال ${LIMITS.IP_WINDOW_MIN} دقيقة على ${u} حساب — حُظر مؤقتًا.`, "/admin/security");
      await audit(null, "حظر عنوان مؤقتًا (محاولات دخول كثيرة)", "Security", a.ip, { fails: n, accounts: u });
      await secAlert(`ipban-${a.ip}`, "حظر عنوان بسبب محاولات دخول كثيرة", `العنوان ${a.ip}${country ? ` (${countryName(country)})` : ""}: ${n} محاولة خاطئة خلال ${LIMITS.IP_WINDOW_MIN} دقيقة على ${u} حساب. حُظر مؤقتًا — قد تكون محاولة تخمين كلمات المرور.`, "/admin/security", 60, true);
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
  await secAlert(`lock-${u.id}`, `قُفل حساب «${u.username}» ${min} دقيقة`, `${why} — من ${describeUA(ua)}${ip ? ` (${ip})` : ""}. إن لم يكن صاحب الحساب فقد تكون محاولة اختراق.`, "/admin/security", 30);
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


/* ===================== التنبيهات الأمنية والتصدي التلقائي ===================== */

const COUNTRY: Record<string, string> = { LY: "ليبيا", TN: "تونس", EG: "مصر", DZ: "الجزائر", MA: "المغرب", TR: "تركيا", IT: "إيطاليا", MT: "مالطا", AE: "الإمارات", SA: "السعودية", QA: "قطر", JO: "الأردن", GB: "بريطانيا", US: "أمريكا", DE: "ألمانيا", FR: "فرنسا", NL: "هولندا", RU: "روسيا", CN: "الصين", IN: "الهند", NG: "نيجيريا", UA: "أوكرانيا" };
export const countryName = (c: string | null | undefined) => (c ? `${COUNTRY[c] ?? c}` : "غير معروفة");

/** حساب اتحادي/لجنة (ليس حساب نادٍ ولا حكم/مراقب) */
export const isFederationRole = (r: Role) => !isClubRole(r) && !isOfficialRole(r);

let cacheS: { at: number; block: boolean; exempt: string[] } | null = null;
/** إعدادات الحماية: منع الدخول من خارج ليبيا (مفعّل افتراضيًا) والحسابات المستثناة */
export async function secSettings() {
  if (cacheS && Date.now() - cacheS.at < 60000) return cacheS;
  const rows = await db.select().from(settings).where(inArray(settings.key, ["sec_block_foreign", "sec_country_exempt"]));
  const g = (k: string) => rows.find((r) => r.key === k)?.value;
  // النسخة التجريبية: لا منع حسب الدولة (يجرّبها أي شخص من أي مكان)
  cacheS = { at: Date.now(), block: process.env.DEMO_MODE !== "1" && (g("sec_block_foreign") ?? "1") === "1", exempt: (g("sec_country_exempt") ?? "").split(/[,\s،]+/).map((x) => x.trim().toLowerCase()).filter(Boolean) };
  return cacheS;
}
export const resetSecCache = () => { cacheS = null; };

/**
 * تنبيه أمني لمديري المنظومة: إشعار داخل المنظومة + بريد إلكتروني فوري، ويُسجَّل في سجل العمليات.
 * لا يتكرر التنبيه نفسه (المفتاح) خلال مدة الكتم.
 */
export async function secAlert(key: string, title: string, body: string, link = "/admin/security", muteMin = 30, urgent = false) {
  try {
    const [dup] = await db.select({ id: auditLogs.id }).from(auditLogs)
      .where(and(eq(auditLogs.entity, "SecurityAlert"), eq(auditLogs.entityId, key.slice(0, 120)), gt(auditLogs.at, since(muteMin)))).limit(1);
    if (dup) return;
    await audit(null, `🚨 تنبيه أمني: ${title}`, "SecurityAlert", key.slice(0, 120), body);
    await notifyRoles(["ADMIN"], `🚨 ${title}`, body, link);
    const admins = await db.select({ id: users.id, email: users.email, name: users.fullName }).from(users)
      .where(and(eq(users.role, "ADMIN"), eq(users.isActive, true), isNotNull(users.email)));
    const when = new Date().toLocaleString("en-GB", { timeZone: "Africa/Tripoli" });
    for (const a of admins) {
      await sendMail({ to: a.email!, userId: a.id, subject: `${urgent ? "🚨 عاجل — " : "🔔 "}تنبيه أمني: ${title}`, link: `${appUrl()}${link}`, linkText: "فتح صفحة مراقبة الأمان",
        text: `${title}\n\n${body}\n\nالوقت: ${when}\n\nهذا تنبيه آلي من منظومة الاتحاد الليبي لكرة القدم. إن لم تكن تعرف سبب هذا الحدث فراجع صفحة مراقبة الأمان فورًا.` }).catch(() => null);
    }
  } catch { /* التنبيه لا يُفشل العملية الأصلية */ }
}

/** هل يُمنع هذا الحساب من الدخول من دولة هذا الاتصال؟ يُرجع رمز الدولة إن مُنع */
export async function foreignBlocked(u: { username: string; role: Role }, country: string | null): Promise<string | null> {
  if (!country || country === "LY" || country === "XX" || !isFederationRole(u.role)) return null;
  const st = await secSettings();
  if (!st.block || st.exempt.includes(u.username.toLowerCase())) return null;
  return country;
}

/** جلسة حساب اتحادي تُستعمل من خارج ليبيا: تُنهى فورًا ويُنبَّه المدير — يُرجع true إن أُنهيت */
export async function foreignSessionGuard(u: { id: number; username: string; fullName: string; role: Role }, sid: string) {
  let country: string | null = null;
  try { country = ((await headers()).get("x-vercel-ip-country") ?? "").toUpperCase() || null; } catch { return false; }
  const c = await foreignBlocked(u, country);
  if (!c) return false;
  const { ip, ua } = await clientInfo();
  await db.update(userSessions).set({ revokedAt: new Date() }).where(eq(userSessions.id, sid));
  await secAlert(`fsess-${u.id}`, `جلسة «${u.username}» استُعملت من خارج ليبيا — أُنهيت`, `حساب ${u.fullName} (${u.username}) استُعمل من ${countryName(c)} — ${describeUA(ua)}${ip ? ` (${ip})` : ""}. أنهت المنظومة الجلسة تلقائيًا. هذا يعني غالبًا أن الجلسة أو كلمة المرور سُرقت: عطّل الحساب وغيّر كلمة مروره من جهاز سليم.`, "/admin/security", 30, true);
  return true;
}

/** دخول ناجح من دولة تختلف عن آخر دخول خلال 6 ساعات: يُرجع الدولة السابقة */
export async function travelFrom(userId: number, country: string | null): Promise<string | null> {
  if (!country || country === "XX") return null;
  const [prev] = await db.select({ c: loginAttempts.country }).from(loginAttempts)
    .where(and(eq(loginAttempts.userId, userId), eq(loginAttempts.ok, true), isNotNull(loginAttempts.country), gt(loginAttempts.at, since(6 * 60))))
    .orderBy(desc(loginAttempts.at)).limit(1);
  return prev?.c && prev.c !== "XX" && prev.c !== country ? prev.c : null;
}

/** إيقاف الحساب تلقائيًا (دخول من دولتين خلال وقت قصير): يُعطَّل ويخرج من كل الأجهزة ويُنبَّه المدير */
export async function suspendAccount(u: { id: number; username: string; fullName: string; sessionVersion: number }, why: string) {
  await db.update(users).set({ isActive: false, sessionVersion: u.sessionVersion + 1 }).where(eq(users.id, u.id));
  await db.update(userSessions).set({ revokedAt: new Date() }).where(and(eq(userSessions.userId, u.id), sql`${userSessions.revokedAt} is null`));
  await audit(null, "إيقاف حساب تلقائيًا (اشتباه اختراق)", "User", u.id, { user: u.username, why });
  await secAlert(`susp-${u.id}`, `أُوقف حساب «${u.username}» تلقائيًا للاشتباه في اختراقه`, `${u.fullName} (${u.username}): ${why}. عُطّل الحساب وأُخرج من كل الأجهزة. تحقق من صاحبه، ثم أعد تفعيله من «المستخدمون» وأرسل له رابط كلمة مرور جديدة.`, "/admin/users", 30, true);
}

/** العمليات الحساسة في سجل العمليات التي تستوجب تنبيه المدير فورًا */
const SENSITIVE = /^(إنشاء مستخدم|إنشاء حساب نادٍ|تعديل مستخدم|تفعيل مستخدم|تعديل مصفوفة الصلاحيات|استعادة الصلاحيات الافتراضية|إلغاء التحقق بخطوتين|تعديل الأدوار الملزمة بالتحقق بخطوتين|تعديل إعدادات البريد|تعديل إعدادات الحماية|حذف مسابقة نهائيًا|حذف جدول المباريات|إخراج كل المستخدمين)/;
/** يُستدعى من سجل العمليات: تنبيه على العمليات الحساسة، وعلى الحذف بالجملة (15 عملية حذف خلال 10 دقائق) */
export async function watchAudit(u: { id: number; fullName: string } | null, action: string, entity: string, entityId: string | null, details: string | null) {
  if (!u || entity === "SecurityAlert") return;
  if (SENSITIVE.test(action)) {
    await secAlert(`op-${u.id}-${action}-${entityId ?? ""}`, `${action} — بواسطة ${u.fullName}`, `العملية: ${action}${entityId ? ` (${entity} #${entityId})` : ""}${details ? `\nالتفاصيل: ${details.slice(0, 400)}` : ""}\nإن لم تكن هذه العملية متوقعة فقد يكون الحساب مخترقًا.`, "/admin/audit", 5);
  }
  if (/^حذف/.test(action)) {
    const [{ n }] = await db.select({ n: count() }).from(auditLogs).where(and(eq(auditLogs.userId, u.id), sql`${auditLogs.action} like 'حذف%'`, gt(auditLogs.at, since(10))));
    if (n >= 15) await secAlert(`massdel-${u.id}`, `حذف بالجملة بواسطة ${u.fullName}`, `${n} عملية حذف خلال 10 دقائق من حساب ${u.fullName}. إن لم تكن متوقعة فعطّل الحساب فورًا.`, "/admin/audit", 60, true);
  }
}
