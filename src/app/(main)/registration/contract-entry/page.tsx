import { eq, and } from "drizzle-orm";
import { db } from "@/db";
import { clubs } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { scopeOf, clubIn } from "@/lib/scope";
import { getCurrentSeason } from "@/lib/registration";
import { pendingContracts, enteredContracts, entryStats } from "@/lib/contractEntry";
import { fmtDate, fmtDateTime } from "@/lib/util";
import { PageHead, Flash, Empty, Kpi, Field, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { enterFifaContract } from "./actions";

export const metadata = { title: "إدخال العقود من FIFA Connect" };

/** موظفو إدخال العقود: نقل عقود اللاعبين المسجلة في FIFA Connect إلى منظومة الاتحاد واعتمادها مباشرة */
export default async function ContractEntry({ searchParams }: { searchParams: SP }) {
  const u = await requireUser("reg.contract_entry");
  const sp = await searchParams;
  const sc = await scopeOf(u);
  const season = await getCurrentSeason();
  const q = sp.q?.trim() || null;
  const clubId = Number(sp.club) || null;
  const pick = Number(sp.reg) || null;
  const [list, cl, mine, stats] = await Promise.all([
    season ? pendingContracts(sc, season.id, q, clubId) : [],
    db.select({ id: clubs.id, name: clubs.name }).from(clubs).where(and(eq(clubs.isActive, true), clubIn(sc, clubs.id))).orderBy(clubs.name),
    enteredContracts(sc, u.can("reg.review") ? null : u.fullName, 30),
    entryStats(sc),
  ]);
  const sel = pick ? list.find((x) => x.regId === pick) ?? (await (season ? pendingContracts(sc, season.id, null, null, 5000) : [])).find((x) => x.regId === pick) : null;
  const me = stats.find((s) => s.by === u.fullName);
  const link = (o: Record<string, string | number | null>) => {
    const p = new URLSearchParams(); Object.entries({ q, club: clubId, ...o }).forEach(([k, v]) => v != null && v !== "" && p.set(k, String(v)));
    return `?${p}`;
  };
  return (
    <>
      <PageHead title="إدخال العقود من FIFA Connect" sub={`الموسم ${season?.name ?? "—"} — اللاعبون المحترفون بلا عقد ساري في منظومة الاتحاد. العقد المُدخل يُعتمد مباشرة ويُرقَّم وتُحتسب رسوم 3%`} />
      <Flash sp={sp} />
      <div className="grid g4">
        <Kpi v={list.length >= 200 ? "200+" : list.length} l="بانتظار الإدخال (حسب البحث)" color="gold" />
        <Kpi v={me?.todayN ?? 0} l="أدخلتها اليوم" />
        <Kpi v={me?.week ?? 0} l="أدخلتها آخر 7 أيام" color="ink" />
        <Kpi v={stats.reduce((s, x) => s + x.total, 0)} l="مجموع العقود المُدخلة من الفيفا" color="ink" />
      </div>

      {sel && (
        <form action={enterFifaContract} className="card mt" style={{ borderInlineStart: "4px solid var(--gold)" }}>
          <input type="hidden" name="regId" value={sel.regId} />{q && <input type="hidden" name="q" value={q} />}
          <div className="card-head"><h2>✍ عقد {sel.name} — {sel.club}</h2><a className="btn btn-sm btn-ghost" href={link({})}>إلغاء</a></div>
          <p className="muted" style={{ marginTop: 0 }}>FIFA ID: <span dir="ltr">{sel.fifaId ?? "—"}</span> — رقم البطاقة: <span dir="ltr">{sel.cardNo ?? "—"}</span> — الجواز: <span dir="ltr">{sel.passport ?? "—"}</span> — الميلاد: {fmtDate(sel.dob)} — {sel.nat}
            {(sel.type === "LOAN") && <> — <strong>عقد إعارة</strong> (معفى من رسوم 3%)</>}{sel.draftId && <> — <span className="b b-amber">للنادي مسودة عقد ستُستبدل ببيانات الفيفا</span></>}</p>
          <div className="form f4">
            <Field label="رقم العقد في FIFA Connect *"><input type="text" name="fifaRef" required dir="ltr" /></Field>
            <Field label="بداية العقد *"><input type="date" name="startDate" required /></Field>
            <Field label="نهاية العقد *"><input type="date" name="endDate" required /></Field>
            <Field label="العملة"><select name="currency" defaultValue="LYD"><option value="LYD">دينار ليبي</option><option value="USD">دولار</option><option value="EUR">يورو</option></select></Field>
            <Field label="القيمة الإجمالية للعقد *"><input type="number" name="totalValue" step="0.01" min="0" required /></Field>
            <Field label="الراتب الشهري"><input type="number" name="monthlySalary" step="0.01" min="0" /></Field>
            <Field label="مقدم العقد"><input type="number" name="signingBonus" step="0.01" min="0" /></Field>
            <Field label="نسخة العقد من الفيفا *" hint="PDF أو صورة"><input type="file" name="file" required accept="application/pdf,image/jpeg,image/png,image/webp" /></Field>
          </div>
          <Field label="ملاحظات"><input type="text" name="notes" /></Field>
          <div className="btn-row mt"><Submit className="btn btn-primary" confirm={`اعتماد عقد ${sel.name}؟ سيُرقَّم العقد وتُضاف رسوم 3% على النادي.`}>✓ حفظ واعتماد العقد</Submit></div>
        </form>
      )}

      <form className="filters mt">
        <div className="field grow"><label>بحث</label><input type="text" name="q" defaultValue={q ?? ""} placeholder="الاسم بالعربي أو الإنجليزي، FIFA ID، رقم البطاقة، رقم الجواز" /></div>
        <div className="field"><label>النادي</label><select name="club" defaultValue={clubId ?? ""}><option value="">كل الأندية</option>{cl.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <button className="btn btn-light">بحث</button>
      </form>

      <div className="card table-wrap">
        <h2>لاعبون محترفون بلا عقد ({list.length >= 200 ? "أول 200 — ضيّق البحث" : list.length})</h2>
        {list.length === 0 ? <Empty>لا يوجد لاعبون بانتظار إدخال عقودهم بهذه المعايير</Empty> : (
          <table className="t">
            <thead><tr><th>اللاعب</th><th>FIFA ID</th><th>رقم البطاقة</th><th>النادي</th><th>القيد</th><th></th></tr></thead>
            <tbody>{list.map((x) => (
              <tr key={x.regId} className={x.regId === pick ? "hl" : ""}>
                <td><strong>{x.name}</strong>{x.nameEn && <div className="muted" style={{ fontSize: ".75rem" }} dir="ltr">{x.nameEn}</div>}</td>
                <td dir="ltr">{x.fifaId ?? "—"}</td><td dir="ltr">{x.cardNo ?? "—"}</td><td>{x.club}</td>
                <td>{x.regStatus === "APPROVED" ? <span className="b b-green">معتمد</span> : <span className="b b-amber">قيد المراجعة</span>}{x.draftId && <div className="muted" style={{ fontSize: ".72rem" }}>للنادي مسودة عقد</div>}</td>
                <td><a className="btn btn-sm btn-primary" href={link({ reg: x.regId })}>✍ إدخال العقد</a></td>
              </tr>))}</tbody>
          </table>)}
      </div>

      <div className="grid g-side mt">
        <div className="card table-wrap">
          <h2>{u.can("reg.review") ? "آخر العقود المُدخلة" : "آخر عقود أدخلتها"}</h2>
          {mine.length === 0 ? <Empty>لا يوجد</Empty> : (
            <table className="t no-num"><thead><tr><th>رقم الاتحاد</th><th>رقم الفيفا</th><th>اللاعب</th><th>النادي</th><th>المدة</th><th>أدخله</th></tr></thead>
              <tbody>{mine.map(({ c, name, club }) => (
                <tr key={c.id}><td><a href={`/registration/contracts/${c.id}`}>{c.number}</a></td><td dir="ltr">{c.fifaRef}</td><td>{name}</td><td>{club}</td>
                  <td style={{ fontSize: ".8rem" }}>{fmtDate(c.startDate)} — {fmtDate(c.endDate)}</td><td style={{ fontSize: ".8rem" }}>{c.enteredBy}<div className="muted">{fmtDateTime(c.reviewedAt)}</div></td></tr>))}</tbody></table>)}
        </div>
        <div className="card table-wrap">
          <h2>إنتاجية الموظفين</h2>
          {stats.length === 0 ? <Empty>لا يوجد</Empty> : (
            <table className="t no-num"><thead><tr><th>الموظف</th><th className="num">اليوم</th><th className="num">7 أيام</th><th className="num">المجموع</th></tr></thead>
              <tbody>{stats.map((s) => <tr key={s.by ?? "-"}><td>{s.by ?? "—"}</td><td className="num">{s.todayN}</td><td className="num">{s.week}</td><td className="num"><strong>{s.total}</strong></td></tr>)}</tbody></table>)}
        </div>
      </div>
    </>
  );
}
