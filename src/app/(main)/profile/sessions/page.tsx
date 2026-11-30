import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { users, userSessions, loginAttempts } from "@/db/schema";
import { requireUser, currentSid } from "@/lib/auth";
import { describeUA } from "@/lib/security";
import { fmtDateTime } from "@/lib/util";
import { PageHead, Flash, Empty, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { revokeMySession, revokeOtherSessions } from "./actions";

export const metadata = { title: "الأجهزة والجلسات" };
const VIA: Record<string, string> = { PASSWORD: "كلمة المرور", "2FA": "كلمة المرور + التحقق بخطوتين", BACKUP: "رمز استرداد", ACTIVATE: "تفعيل الحساب", PASSWORD_CHANGE: "بعد تغيير كلمة المرور" };
const REASON: Record<string, string> = { BAD_PASSWORD: "كلمة مرور خاطئة", BAD_CODE: "رمز تحقق خاطئ", LOCKED: "الحساب مقفل", IP_BLOCKED: "اتصال محظور مؤقتًا", INACTIVE: "حساب معطّل" };

/** أجهزتي وجلساتي: من أين دخلت، وإنهاء أي جلسة لا أعرفها */
export default async function Sessions({ searchParams }: { searchParams: SP }) {
  const u = await requireUser();
  const sp = await searchParams;
  const sid = await currentSid();
  const [me] = await db.select({ v: users.sessionVersion }).from(users).where(eq(users.id, u.id));
  const active = await db.select().from(userSessions)
    .where(and(eq(userSessions.userId, u.id), isNull(userSessions.revokedAt), eq(userSessions.version, me.v), gt(userSessions.lastSeenAt, new Date(Date.now() - 12 * 3600e3))))
    .orderBy(desc(userSessions.lastSeenAt));
  const hist = await db.select().from(loginAttempts)
    .where(and(or(eq(loginAttempts.userId, u.id), eq(loginAttempts.username, u.username)), or(eq(loginAttempts.kind, "PASSWORD"), eq(loginAttempts.kind, "2FA"))))
    .orderBy(desc(loginAttempts.at)).limit(30);
  const fails = hist.filter((h) => !h.ok && h.at > new Date(Date.now() - 7 * 864e5)).length;
  return (
    <>
      <PageHead title="💻 الأجهزة والجلسات" sub="الأجهزة المسجّل دخولها الآن إلى حسابك وآخر محاولات الدخول — إن رأيت جهازًا لا تعرفه فأنهِ جلسته وغيّر كلمة المرور" crumbs={[["حسابي", "/profile"], ["الأجهزة والجلسات"]]} />
      <Flash sp={sp} />
      {fails > 0 && <div className="alert warn">سُجّلت {fails} محاولة دخول خاطئة على حسابك خلال آخر 7 أيام. إن لم تكن أنت فغيّر كلمة المرور وفعّل <a href="/profile/2fa">التحقق بخطوتين</a>.</div>}
      <div className="card">
        <div className="card-head"><h2>الجلسات النشطة ({active.length})</h2>
          {active.length > 1 && <form action={revokeOtherSessions}><Submit className="btn btn-sm btn-danger">تسجيل الخروج من كل الأجهزة الأخرى</Submit></form>}</div>
        {active.length === 0 ? <Empty>لا توجد جلسات مسجّلة (الجلسات السابقة لتفعيل هذه الميزة لا تظهر هنا)</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>الجهاز</th><th>العنوان</th><th>بداية الجلسة</th><th>آخر نشاط</th><th>طريقة الدخول</th><th></th></tr></thead>
            <tbody>{active.map((s) => (
              <tr key={s.id}>
                <td><strong>{describeUA(s.userAgent)}</strong>{s.id === sid && <> <span className="b b-green">هذا الجهاز</span></>}</td>
                <td dir="ltr" style={{ fontSize: ".85rem" }}>{s.ip ?? "—"}</td>
                <td style={{ fontSize: ".85rem" }}>{fmtDateTime(s.createdAt)}</td>
                <td style={{ fontSize: ".85rem" }}>{fmtDateTime(s.lastSeenAt)}</td>
                <td style={{ fontSize: ".85rem" }}>{VIA[s.via ?? ""] ?? "—"}</td>
                <td>{s.id !== sid && <form action={revokeMySession}><input type="hidden" name="id" value={s.id} /><Submit className="btn btn-sm btn-light">إنهاء</Submit></form>}</td>
              </tr>))}</tbody>
          </table></div>)}
      </div>
      <div className="card">
        <h2>آخر محاولات الدخول</h2>
        {hist.length === 0 ? <Empty>لا توجد سجلات بعد</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>الوقت</th><th>النتيجة</th><th>الجهاز</th><th>العنوان</th></tr></thead>
            <tbody>{hist.map((h) => (
              <tr key={h.id}>
                <td style={{ fontSize: ".85rem" }}>{fmtDateTime(h.at)}</td>
                <td>{h.ok ? <span className="b b-green">ناجح{h.kind === "2FA" ? " (بخطوتين)" : ""}</span> : <span className="b b-red">فاشل — {REASON[h.reason ?? ""] ?? "خطأ"}</span>}</td>
                <td style={{ fontSize: ".85rem" }}>{describeUA(h.userAgent)}</td>
                <td dir="ltr" style={{ fontSize: ".85rem" }}>{h.ip ?? "—"}</td>
              </tr>))}</tbody>
          </table></div>)}
      </div>
    </>
  );
}
