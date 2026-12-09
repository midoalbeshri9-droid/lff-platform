import { desc, eq, and } from "drizzle-orm";
import { db } from "@/db";
import { seasons, clubs } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { scopeOf, clubIn } from "@/lib/scope";
import { getCurrentSeason } from "@/lib/registration";
import { rolloverCandidates } from "@/lib/rollover";
import { PageHead, Flash, Empty, Kpi, type SP } from "@/components/ui";
import { Submit, CheckAll } from "@/components/Client";
import { rollover } from "./actions";

export const metadata = { title: "ترحيل القيود للموسم الجديد" };

/** لجنة القيد: ترحيل لاعبي الموسم السابق للموسم الجديد — الفئة بالعمر (تبقى أو تنتقل للأكبر) */
export default async function Rollover({ searchParams }: { searchParams: SP }) {
  const u = await requireUser("reg.view");
  const sp = await searchParams;
  const sc = await scopeOf(u);
  const ss = await db.select().from(seasons).orderBy(desc(seasons.startDate));
  const cur = await getCurrentSeason();
  const toId = Number(sp.to) || cur?.id || ss[0]?.id || 0;
  const ti = ss.findIndex((s) => s.id === toId);
  const fromId = Number(sp.from) || ss[ti + 1]?.id || 0;
  const clubId = Number(sp.club) || null;
  const onlyMoved = sp.moved === "1";
  const cl = await db.select({ id: clubs.id, name: clubs.name }).from(clubs).where(and(eq(clubs.isActive, true), clubIn(sc, clubs.id))).orderBy(clubs.name);
  const { rows: all } = fromId && toId && fromId !== toId ? await rolloverCandidates(sc, fromId, toId, clubId) : { rows: [] };
  const rows = onlyMoved ? all.filter((r) => r.moved) : all;
  const groups = [...new Set(rows.map((r) => r.club))];
  const can = u.can("reg.edit");
  const sName = (id: number) => ss.find((s) => s.id === id)?.name ?? "—";
  return (
    <>
      <PageHead title="ترحيل القيود للموسم الجديد" sub="لاعبو الموسم السابق الذين لم يُقيدوا بعد في الموسم الجديد — الفئة العمرية تُحسب بسنة الميلاد: يبقى في فئته أو ينتقل للأكبر" />
      <Flash sp={sp} />
      <form className="filters">
        <div className="field"><label>من موسم</label><select name="from" defaultValue={String(fromId)}>{ss.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <div className="field"><label>إلى موسم</label><select name="to" defaultValue={String(toId)}>{ss.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <div className="field"><label>النادي</label><select name="club" defaultValue={clubId ?? ""}><option value="">كل الأندية</option>{cl.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <label className="check" style={{ alignSelf: "end" }}><input type="checkbox" name="moved" value="1" defaultChecked={onlyMoved} /> المنتقلون لفئة أكبر فقط</label>
        <button className="btn btn-light">عرض</button>
      </form>
      {fromId === toId ? <div className="alert warn">اختر موسمين مختلفين.</div> : (<>
        <div className="grid g4">
          <Kpi v={all.length} l={`لاعب من ${sName(fromId)} غير مقيد في ${sName(toId)}`} />
          <Kpi v={all.filter((r) => !r.moved).length} l="يبقون في نفس الفئة" color="ink" />
          <Kpi v={all.filter((r) => r.moved).length} l="ينتقلون لفئة أكبر" color="gold" />
          <Kpi v={new Set(all.map((r) => r.clubId)).size} l="نادٍ" color="ink" />
        </div>
        {rows.length === 0 ? <div className="card mt"><Empty>لا يوجد لاعبون للترحيل بهذه المعايير</Empty></div> : (
          <form action={rollover} className="card table-wrap mt">
            <input type="hidden" name="from" value={fromId} /><input type="hidden" name="to" value={toId} />
            <div className="card-head"><h2>اللاعبون ({rows.length})</h2><CheckAll name="playerId" label="تحديد الكل" /></div>
            <table className="t no-num">
              <thead><tr><th></th><th>النادي</th><th>اللاعب</th><th>رقم البطاقة</th><th>الميلاد</th><th className="num">العمر</th><th>الصفة</th><th>الفئة في {sName(fromId)}</th><th>الفئة في {sName(toId)}</th></tr></thead>
              <tbody>{groups.flatMap((g) => rows.filter((r) => r.club === g).map((r, i, a) => (
                <tr key={r.playerId} className={r.moved ? "hl" : ""}>
                  <td><input type="checkbox" name="playerId" value={r.playerId} /></td>
                  {i === 0 && <td rowSpan={a.length}><strong>{g}</strong><div className="muted" style={{ fontSize: ".75rem" }}>{a.length} لاعب</div></td>}
                  <td>{r.name}</td><td dir="ltr">{r.cardNo ?? ""}</td><td dir="ltr">{r.dob}</td><td className="num">{r.age}</td>
                  <td>{r.level === "AMATEUR" ? "هاوٍ" : "محترف"}</td><td>{r.oldCat}</td>
                  <td>{r.moved ? <span className="b b-amber">↑ {r.newCat}</span> : r.newCat}</td>
                </tr>)))}</tbody>
            </table>
            {can && (
              <div className="row mt" style={{ gap: "1rem", alignItems: "center", flexWrap: "wrap" }}>
                <label className="check"><input type="radio" name="mode" value="DRAFT" defaultChecked /> مسودة للنادي (يستكمل ويرسل)</label>
                <label className="check"><input type="radio" name="mode" value="SUBMITTED" /> مباشرة إلى قائمة مراجعة اللجنة</label>
                <Submit className="btn btn-primary" confirm="ترحيل اللاعبين المحددين للموسم الجديد؟">↪ ترحيل المحددين</Submit>
              </div>)}
            <p className="muted" style={{ fontSize: ".8rem", marginBottom: 0 }}>العمر = سنة بداية الموسم الجديد − سنة الميلاد. يُنشأ لكل لاعب طلب «تجديد» بفئته الجديدة ورقم قميصه السابق، وتُنقل مستنداته المعتمدة. لاعب سبق قيده في الأكابر بعد 18 يبقى في الأكابر (المادة 25). الصفوف المظللة تنتقل لفئة أكبر.</p>
          </form>)}
      </>)}
    </>
  );
}
