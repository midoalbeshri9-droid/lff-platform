import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { clubs, contracts, players, divisions } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { scopeOf, clubIn } from "@/lib/scope";
import { getCurrentSeason } from "@/lib/registration";
import { fmtDate, today } from "@/lib/util";
import { PageHead, Flash, Empty, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { setTierChange, relegatedPlayer } from "../club-rules/actions";

/** م16–17: الأندية الصاعدة والهابطة وأوضاع لاعبيها */
export default async function TierChanges({ searchParams }: { searchParams: SP }) {
  const u = await requireUser("reg.view");
  const sp = await searchParams;
  const sc = await scopeOf(u);
  const season = await getCurrentSeason();
  const cl = await db.select({ c: clubs, div: divisions.name, pro: divisions.isPro }).from(clubs).leftJoin(divisions, eq(divisions.id, clubs.divisionId))
    .where(and(eq(clubs.isActive, true), clubIn(sc, clubs.id))).orderBy(clubs.name);
  const marked = cl.filter((x) => x.c.tierChange && x.c.tierChangeSeasonId === season?.id);
  const rel = marked.filter((x) => x.c.tierChange === "RELEGATED").map((x) => x.c.id);
  const pros = rel.length ? await db.select({ c: contracts, name: players.fullName, level: players.professionalLevel }).from(contracts).innerJoin(players, eq(players.id, contracts.playerId))
    .where(and(inArray(contracts.clubId, rel), eq(contracts.status, "ACTIVE"), eq(contracts.kind, "PRO"))).orderBy(contracts.endDate) : [];
  const can = u.can("reg.edit");
  const t = today();
  return (
    <>
      <PageHead title="الصعود والهبوط" sub={`المادتان 16 و17 — الموسم ${season?.name ?? "—"}`} />
      <Flash sp={sp} />
      <div className="card">
        <h3>ما تنص عليه اللائحة</h3>
        <ul style={{ margin: 0, lineHeight: 1.9 }}>
          <li><strong>الهبوط لدرجة الهواة (م16):</strong> يتحول المحترف إلى هاوٍ ويُلغى عقده مع التزام النادي بمستحقاته حتى نهاية الموسم، أو ينتقل لنادٍ محترف مقابل تعويض <strong>30,000 د.ل</strong> للنادي الهابط، أو يكون حرًّا إن انتهى عقده.</li>
          <li><strong>الصعود لدرجة المحترفين (م17):</strong> للنادي الصاعد التعاقد مع لاعبيه الهواة بعقد لا يقل عن موسم وبراتب لا يقل عن <strong>2,000 د.ل</strong> شهريًا ما لم يُتفق على غير ذلك — تظهر للجنة تنبيهات عند مراجعة العقد.</li>
        </ul>
        <p className="muted" style={{ fontSize: ".85rem", marginBottom: 0 }}>تغيير درجة النادي نفسه يتم من «الدرجات». هنا يُسجل النادي صاعدًا أو هابطًا لتطبيق أحكام اللاعبين.</p>
      </div>
      {can && (
        <form action={setTierChange} className="card form f3">
          <div><label>النادي</label><select name="clubId" required><option value="">—</option>{cl.map((x) => <option key={x.c.id} value={x.c.id}>{x.c.name}{x.div ? ` — ${x.div}` : ""}</option>)}</select></div>
          <div><label>الحالة هذا الموسم</label><select name="tier"><option value="PROMOTED">صاعد</option><option value="RELEGATED">هابط</option><option value="">— بلا (إزالة) —</option></select></div>
          <div style={{ alignSelf: "end" }}><Submit>حفظ</Submit></div>
        </form>
      )}
      <div className="card table-wrap">
        <h3>الأندية المسجلة ({marked.length})</h3>
        {marked.length === 0 ? <Empty>لا توجد أندية مسجلة صاعدة أو هابطة هذا الموسم</Empty> : (
          <table className="t"><thead><tr><th>النادي</th><th>الدرجة الحالية</th><th>الحالة</th></tr></thead>
            <tbody>{marked.map((x) => <tr key={x.c.id}><td><strong>{x.c.name}</strong></td><td>{x.div ?? "—"} {x.pro === false ? <span className="b b-gray">هواة</span> : <span className="b b-blue">محترفون</span>}</td>
              <td>{x.c.tierChange === "PROMOTED" ? <span className="b b-green">صاعد ↑</span> : <span className="b b-red">هابط ↓</span>}</td></tr>)}</tbody></table>)}
      </div>
      {rel.length > 0 && (
        <div className="card table-wrap">
          <h3>محترفو الأندية الهابطة بعقود سارية ({pros.length})</h3>
          {pros.length === 0 ? <Empty>لا عقود سارية</Empty> : (
            <table className="t"><thead><tr><th>اللاعب</th><th>النادي</th><th>نهاية العقد</th>{can && <th>الإجراء (م16)</th>}</tr></thead>
              <tbody>{pros.map(({ c, name }) => (
                <tr key={c.id}><td><strong>{name}</strong></td><td>{cl.find((x) => x.c.id === c.clubId)?.c.name}</td>
                  <td>{fmtDate(c.endDate)} {c.endDate <= t && <span className="b b-gray">منتهٍ</span>}</td>
                  {can && <td><div className="row" style={{ gap: ".3rem" }}>
                    <form action={relegatedPlayer}><input type="hidden" name="contractId" value={c.id} /><input type="hidden" name="op" value="AMATEUR" /><Submit className="btn btn-sm btn-light" confirm={`تحويل ${name} إلى هاوٍ وإلغاء عقده؟`}>تحويل لهاوٍ</Submit></form>
                    <form action={relegatedPlayer}><input type="hidden" name="contractId" value={c.id} /><input type="hidden" name="op" value="FREE" /><Submit className="btn btn-sm btn-ghost" confirm={`إنهاء عقد ${name} ومنحه حرية الانتقال؟`}>حر في الانتقال</Submit></form>
                  </div><div className="muted" style={{ fontSize: ".75rem" }}>أو ينتقل لنادٍ محترف بطلب انتقال عادي مع تعويض 30,000 د.ل</div></td>}
                </tr>))}</tbody></table>)}
        </div>
      )}
    </>
  );
}
