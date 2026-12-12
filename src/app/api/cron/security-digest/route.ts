import { and, desc, eq, gt, sql, count } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, loginAttempts, users } from "@/db/schema";
import { sendMail } from "@/lib/mail";
import { appUrl } from "@/lib/tokens";
import { audit } from "@/lib/audit";
import { countryName, describeUA } from "@/lib/security";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * الملخص الأمني اليومي لمدير المنظومة (يشغّله Vercel Cron كل صباح — vercel.json).
 * يُرسل مرة واحدة كل 20 ساعة على الأكثر، فلا ضرر من استدعائه يدويًا؛ وإن ضُبط CRON_SECRET يُشترط.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("unauthorized", { status: 401 });
  const now = Date.now(), d1 = new Date(now - 864e5);
  const [sent] = await db.select({ id: auditLogs.id }).from(auditLogs).where(and(eq(auditLogs.entity, "SecurityDigest"), gt(auditLogs.at, new Date(now - 20 * 3600e3)))).limit(1);
  if (sent) return Response.json({ ok: true, skipped: "already sent" });

  const [{ fails }] = await db.select({ fails: count() }).from(loginAttempts).where(and(eq(loginAttempts.ok, false), gt(loginAttempts.at, d1), sql`${loginAttempts.kind} <> 'FORGOT'`));
  const oks = await db.select({ username: loginAttempts.username, n: count(), countries: sql<string>`string_agg(distinct coalesce(${loginAttempts.country}, '?'), ',')`, ips: sql<number>`count(distinct ${loginAttempts.ip})::int` })
    .from(loginAttempts).where(and(eq(loginAttempts.ok, true), gt(loginAttempts.at, d1))).groupBy(loginAttempts.username).orderBy(desc(count()));
  const special = await db.select().from(loginAttempts).where(and(gt(loginAttempts.at, d1), sql`${loginAttempts.reason} in ('FOREIGN','TRAVEL','LOCKED','IP_BLOCKED')`)).orderBy(desc(loginAttempts.at)).limit(20);
  const alerts = await db.select().from(auditLogs).where(and(eq(auditLogs.entity, "SecurityAlert"), gt(auditLogs.at, d1))).orderBy(desc(auditLogs.at)).limit(30);
  const tz = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Africa/Tripoli" });
  const calm = alerts.length === 0 && special.length === 0;

  const lines = [
    calm ? "✅ لا توجد أحداث أمنية مقلقة خلال آخر 24 ساعة." : `⚠ ${alerts.length} تنبيه أمني و${special.length} محاولة مرفوضة خلال آخر 24 ساعة — راجعها.`,
    "",
    `محاولات دخول فاشلة: ${fails}`,
    `دخول ناجح: ${oks.reduce((a, b) => a + b.n, 0)} (${oks.length} حساب)`,
    ...oks.map((o) => `  • ${o.username}: ${o.n} مرة — من ${o.ips} عنوان — ${o.countries.split(",").map((c) => (c === "?" ? "?" : countryName(c))).join("، ")}`),
    ...(special.length ? ["", "محاولات مرفوضة مهمة:", ...special.map((s) => `  • ${tz(s.at)} — ${s.username ?? "?"} — ${s.reason} — ${describeUA(s.userAgent)} ${s.ip ?? ""} ${s.country ? countryName(s.country) : ""}`)] : []),
    ...(alerts.length ? ["", "التنبيهات:", ...alerts.map((a) => `  • ${tz(a.at)} — ${a.action.replace("🚨 تنبيه أمني: ", "")}`)] : []),
  ];
  const admins = await db.select({ id: users.id, email: users.email }).from(users).where(and(eq(users.role, "ADMIN"), eq(users.isActive, true)));
  for (const a of admins) if (a.email)
    await sendMail({ to: a.email, userId: a.id, subject: `${calm ? "✅" : "⚠"} الملخص الأمني اليومي — منظومة الاتحاد`, text: lines.join("\n"), link: `${appUrl()}/admin/security`, linkText: "فتح صفحة مراقبة الأمان" }).catch(() => null);
  await audit(null, "الملخص الأمني اليومي", "SecurityDigest", null, { alerts: alerts.length, special: special.length, fails });
  return Response.json({ ok: true, alerts: alerts.length, special: special.length });
}
