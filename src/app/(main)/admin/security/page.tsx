import Link from "next/link";
import { and, desc, eq, gt, isNull, sql, count } from "drizzle-orm";
import { db } from "@/db";
import { users, userSessions, loginAttempts, auditLogs } from "@/db/schema";
import { secSettings, countryName, isFederationRole } from "@/lib/security";
import { required2faRoles } from "@/lib/totp";
import { requireUser } from "@/lib/auth";
import { describeUA, LIMITS } from "@/lib/security";
import { fmtDateTime } from "@/lib/util";
import { ROLE_LABEL } from "@/lib/labels";
import { PageHead, Flash, Empty, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { unlockUser, revokeUserSessions, saveSecSettings, signOutEveryone } from "./actions";

export const metadata = { title: "مراقبة الأمان" };
const REASON: Record<string, string> = { BAD_PASSWORD: "كلمة مرور خاطئة", NO_USER: "اسم مستخدم غير موجود", BAD_CODE: "رمز تحقق خاطئ", LOCKED: "محاولة على حساب مقفل", IP_BLOCKED: "من اتصال محظور", INACTIVE: "حساب معطّل", FOREIGN: "من خارج ليبيا (مُنع)", TRAVEL: "دخول من دولتين — أُوقف الحساب" };

/** لوحة مراقبة الأمان لمدير المنظومة: محاولات الدخول الفاشلة، الحسابات المقفلة، العناوين المحظورة، الجلسات النشطة */
export default async function Security({ searchParams }: { searchParams: SP }) {
  await requireUser("admin.users");
  const sp = await searchParams;
  const now = Date.now(), d1 = new Date(now - 864e5), win = new Date(now - LIMITS.IP_WINDOW_MIN * 60000);
  const [{ f24 }] = await db.select({ f24: count() }).from(loginAttempts).where(and(eq(loginAttempts.ok, false), gt(loginAttempts.at, d1), sql`${loginAttempts.kind} <> 'FORGOT'`));
  const [{ ok24 }] = await db.select({ ok24: count() }).from(loginAttempts).where(and(eq(loginAttempts.ok, true), gt(loginAttempts.at, d1), sql`${loginAttempts.kind} <> 'FORGOT'`));
  const locked = await db.select().from(users).where(gt(users.lockedUntil, new Date()));
  const ips = await db.select({ ip: loginAttempts.ip, n: count(), accounts: sql<number>`count(distinct ${loginAttempts.username})::int`, last: sql<Date>`max(${loginAttempts.at})` })
    .from(loginAttempts).where(and(eq(loginAttempts.ok, false), gt(loginAttempts.at, d1), sql`${loginAttempts.kind} <> 'FORGOT'`, sql`${loginAttempts.ip} is not null`))
    .groupBy(loginAttempts.ip).orderBy(desc(count())).limit(15);
  const blockedNow = await db.select({ ip: loginAttempts.ip, n: count() }).from(loginAttempts)
    .where(and(eq(loginAttempts.ok, false), gt(loginAttempts.at, win), sql`${loginAttempts.kind} <> 'FORGOT'`)).groupBy(loginAttempts.ip).having(sql`count(*) >= ${LIMITS.IP_FAILS}`);
  const sessions = await db.select({ s: userSessions, username: users.username, fullName: users.fullName, role: users.role }).from(userSessions)
    .innerJoin(users, eq(users.id, userSessions.userId))
    .where(and(isNull(userSessions.revokedAt), eq(userSessions.version, users.sessionVersion), gt(userSessions.lastSeenAt, new Date(now - 12 * 3600e3))))
    .orderBy(desc(userSessions.lastSeenAt)).limit(200);
  const st = await secSettings();
  const alerts = await db.select().from(auditLogs).where(and(eq(auditLogs.entity, "SecurityAlert"), gt(auditLogs.at, new Date(now - 7 * 864e5)))).orderBy(desc(auditLogs.at)).limit(50);
  const req2fa = await required2faRoles();
  const fed = (await db.select({ id: users.id, username: users.username, fullName: users.fullName, role: users.role, totp: users.totpEnabled }).from(users).where(eq(users.isActive, true))).filter((x) => isFederationRole(x.role));
  const no2fa = fed.filter((x) => !x.totp && (x.role === "ADMIN" || /HEAD|PRESIDENT|SECRETARY_GENERAL|FIN_HEAD/.test(x.role)));
  const recent = await db.select().from(loginAttempts).where(and(eq(loginAttempts.ok, false), sql`${loginAttempts.kind} <> 'FORGOT'`)).orderBy(desc(loginAttempts.at)).limit(100);
  return (
    <>
      <PageHead title="🛡 مراقبة الأمان" sub={`حماية الدخول: قفل الحساب ${LIMITS.LOCK_MIN} دقيقة بعد ${LIMITS.ACCOUNT_FAILS} محاولات خاطئة (ساعة عند التكرار)، وحظر أي اتصال يخطئ ${LIMITS.IP_FAILS} مرة خلال ${LIMITS.IP_WINDOW_MIN} دقيقة`} />
      <Flash sp={sp} />
      <div className="grid g4">
        <div className="kpi ink"><div className="v">{f24}</div><div className="l">محاولة دخول فاشلة (24 ساعة)</div></div>
        <div className="kpi"><div className="v">{ok24}</div><div className="l">دخول ناجح (24 ساعة)</div></div>
        <div className={`kpi ${locked.length ? "red" : "gold"}`}><div className="v">{locked.length}</div><div className="l">حساب مقفل الآن</div></div>
        <div className={`kpi ${blockedNow.length ? "red" : "gold"}`}><div className="v">{blockedNow.length}</div><div className="l">اتصال محظور الآن</div></div>
      </div>

      {no2fa.length > 0 && (
        <div className="alert warn">⚠ حسابات حساسة بلا تحقق بخطوتين: {no2fa.map((x) => <strong key={x.id} style={{ marginInlineEnd: 8 }}>{x.username}</strong>)} — كلمة المرور وحدها لا تكفي إن سُرقت. فعّل الإلزام من <Link href="/admin/settings">الإعدادات</Link>{req2fa.length ? ` (الأدوار الملزمة الآن: ${req2fa.map((r) => ROLE_LABEL[r]).join("، ")})` : " (لا يوجد دور ملزم الآن)"}، ويفعّله كل مستخدم من «حسابي».</div>
      )}

      <div className="card"><h2>🚨 التنبيهات الأمنية (آخر 7 أيام)</h2>
        <p className="muted" style={{ fontSize: ".85rem" }}>تصلك فورًا في الإشعارات وعلى بريد مدير المنظومة: دخول من خارج ليبيا، جلسة مسروقة، دخول من دولتين، قفل حساب، حظر عنوان، دخول حساب اتحادي من جهاز جديد، العمليات الحساسة (مستخدمون وصلاحيات وإعدادات وحذف نهائي) والحذف بالجملة. وملخص يومي كل صباح.</p>
        {alerts.length === 0 ? <Empty>لا توجد تنبيهات — كل شيء هادئ</Empty> : (
          <div className="table-wrap"><table className="t"><thead><tr><th>الوقت</th><th>التنبيه</th><th>التفاصيل</th></tr></thead>
            <tbody>{alerts.map((a) => <tr key={a.id}><td style={{ fontSize: ".8rem", whiteSpace: "nowrap" }}>{fmtDateTime(a.at)}</td><td><strong>{a.action.replace("🚨 تنبيه أمني: ", "")}</strong></td><td style={{ fontSize: ".82rem", whiteSpace: "pre-line" }}>{a.details}</td></tr>)}</tbody></table></div>)}
      </div>

      <div className="grid g2">
        <div className="card"><h2>🌍 الدخول من خارج ليبيا</h2>
          <form action={saveSecSettings} className="form">
            <label className="row" style={{ gap: 8 }}><input type="checkbox" name="block" value="1" defaultChecked={st.block} /> منع حسابات الاتحاد واللجان من الدخول من خارج ليبيا (حسابات الأندية والحكام غير مشمولة)</label>
            <div className="field"><label>حسابات مستثناة (مسافرون) — أسماء المستخدمين مفصولة بفاصلة</label><input type="text" name="exempt" dir="ltr" defaultValue={st.exempt.join(", ")} placeholder="مثال: khalid, musab" /></div>
            <Submit>حفظ</Submit>
          </form>
          <p className="muted" style={{ fontSize: ".82rem" }}>عند المنع: يُرفض الدخول حتى بكلمة مرور صحيحة، وتُنهى أي جلسة تُستعمل من الخارج، ويصلك تنبيه عاجل. وأي حساب يدخل من دولتين خلال 6 ساعات يُوقف تلقائيًا.</p>
        </div>
        <div className="card"><h2>🆘 زر الطوارئ</h2>
          <p className="muted" style={{ fontSize: ".85rem" }}>عند الشك في اختراق واسع: يُخرج كل المستخدمين من كل الأجهزة فورًا ما عداك. يدخل كل منهم من جديد بكلمة مروره.</p>
          <form action={signOutEveryone} className="row"><input type="text" name="confirm" placeholder="اكتب: نعم" required style={{ width: 120 }} /><Submit className="btn btn-danger">إخراج كل المستخدمين</Submit></form>
        </div>
      </div>

      {locked.length > 0 && (
        <div className="card"><h2>🔒 الحسابات المقفلة</h2>
          <div className="table-wrap"><table className="t"><tbody>{locked.map((x) => (
            <tr key={x.id}><td><strong>{x.username}</strong> — {x.fullName}</td><td>{ROLE_LABEL[x.role]}</td><td>حتى {fmtDateTime(x.lockedUntil)}</td>
              <td><form action={unlockUser}><input type="hidden" name="id" value={x.id} /><Submit className="btn btn-sm btn-light">فك القفل</Submit></form></td></tr>))}</tbody></table></div>
          <p className="muted" style={{ fontSize: ".85rem" }}>فك القفل فقط بعد التأكد من صاحب الحساب. إن لم يكن هو من حاول، أرسل له رابط تعيين كلمة مرور جديدة من <Link href="/admin/users">المستخدمين</Link>.</p>
        </div>)}

      <div className="grid g2">
        <div className="card"><h2>🌐 أكثر الاتصالات خطأً (24 ساعة)</h2>
          {ips.length === 0 ? <Empty>لا توجد محاولات فاشلة</Empty> : (
            <div className="table-wrap"><table className="t"><thead><tr><th>العنوان</th><th>محاولات</th><th>حسابات مختلفة</th><th>آخرها</th></tr></thead>
              <tbody>{ips.map((r) => (
                <tr key={r.ip}><td dir="ltr">{r.ip} {blockedNow.some((b) => b.ip === r.ip) && <span className="b b-red">محظور</span>}</td><td className="num">{r.n}</td>
                  <td className="num">{r.accounts}{r.accounts >= 5 && <span className="b b-red" title="محاولات على حسابات كثيرة — نمط تخمين آلي"> !</span>}</td><td style={{ fontSize: ".8rem" }}>{fmtDateTime(new Date(r.last))}</td></tr>))}</tbody></table></div>)}
        </div>
        <div className="card"><h2>⏏ إنهاء كل جلسات مستخدم</h2>
          <p className="muted" style={{ fontSize: ".85rem" }}>عند الشك في أن حسابًا سُرق: يُسجَّل خروجه من كل الأجهزة فورًا. ثم أرسل له رابط تعيين كلمة مرور جديدة.</p>
          <form action={revokeUserSessions} className="row"><input type="text" name="username" dir="ltr" placeholder="اسم المستخدم" required style={{ width: 200 }} /><Submit className="btn btn-danger">إنهاء كل الجلسات</Submit></form>
        </div>
      </div>

      <details className="card"><summary style={{ cursor: "pointer" }}><strong>💻 الجلسات النشطة الآن ({sessions.length})</strong></summary>
        <div className="table-wrap mt"><table className="t"><thead><tr><th>المستخدم</th><th>الجهاز</th><th>العنوان</th><th>آخر نشاط</th><th></th></tr></thead>
          <tbody>{sessions.map(({ s, username, fullName, role }) => (
            <tr key={s.id}><td><strong>{username}</strong> — {fullName} <span className="muted" style={{ fontSize: ".8rem" }}>{ROLE_LABEL[role]}</span></td><td style={{ fontSize: ".85rem" }}>{describeUA(s.userAgent)}</td>
              <td dir="ltr" style={{ fontSize: ".85rem" }}>{s.ip ?? "—"}</td><td style={{ fontSize: ".85rem" }}>{fmtDateTime(s.lastSeenAt)}</td>
              <td><form action={revokeUserSessions}><input type="hidden" name="id" value={s.userId} /><Submit className="btn btn-sm btn-ghost">إنهاء جلساته</Submit></form></td></tr>))}</tbody></table></div>
      </details>

      <div className="card"><h2>آخر المحاولات الفاشلة</h2>
        {recent.length === 0 ? <Empty>لا توجد</Empty> : (
          <div className="table-wrap"><table className="t"><thead><tr><th>الوقت</th><th>اسم المستخدم</th><th>السبب</th><th>الجهاز</th><th>العنوان</th></tr></thead>
            <tbody>{recent.map((h) => (
              <tr key={h.id}><td style={{ fontSize: ".8rem" }}>{fmtDateTime(h.at)}</td><td dir="ltr">{h.username ?? "—"}</td><td style={{ fontSize: ".85rem" }}>{REASON[h.reason ?? ""] ?? h.reason}</td>
                <td style={{ fontSize: ".85rem" }}>{describeUA(h.userAgent)}</td><td dir="ltr" style={{ fontSize: ".85rem" }}>{h.ip ?? "—"}</td></tr>))}</tbody></table></div>)}
      </div>
    </>
  );
}
