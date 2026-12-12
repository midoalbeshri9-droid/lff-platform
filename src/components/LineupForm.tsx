import type { EligibilityRow } from "@/lib/eligibility";
import { Submit } from "./Client";

type Squad = { playerId: number; isStarter: boolean; isCaptain: boolean; shirtNumber: number | null };

/** نموذج قائمة المباراة مع فحص الأهلية: لكل لاعب «أساسي» أو «احتياط» أو خارج القائمة؛ غير المؤهلين معطّلون ويظهر السبب */
export function LineupForm({
  action, matchId, clubId, elig, squad, readOnly, startersCount, squadMax, maxForeign, maxPros = null,
}: {
  action: (f: FormData) => Promise<void>; matchId: number; clubId: number; elig: EligibilityRow[]; squad: Squad[];
  readOnly?: boolean; startersCount: number; squadMax: number; maxForeign: number | null; maxPros?: number | null;
}) {
  const inSquad = (id: number) => squad.find((s) => s.playerId === id);
  const okN = elig.filter((e) => e.ok).length;
  const nameOf = (id: number) => elig.find((e) => e.playerId === id)?.fullName ?? "";
  const st = squad.filter((s) => s.isStarter), bench = squad.filter((s) => !s.isStarter);
  return (
    <form action={action}>
      <input type="hidden" name="matchId" value={matchId} />
      <input type="hidden" name="clubId" value={clubId} />
      <div className="alert info">
        الأساسيون: <strong>{startersCount}</strong> — الاحتياط حتى <strong>{Math.max(squadMax - startersCount, 0)}</strong> (القائمة كاملة حتى {squadMax})
        {maxForeign != null && <> — الأجانب: حتى <strong>{maxForeign}</strong></>}{maxPros != null && <> — المحترفون: حتى <strong>{maxPros}</strong> (الباقي هواة)</>} — المؤهلون الآن: <strong>{okN}</strong> من {elig.length}
        <div style={{ fontSize: ".85rem", marginTop: ".25rem" }}>اختر لكل لاعب في عمود «في القائمة»: <strong>أساسي</strong> أو <strong>احتياط</strong>، ثم «حفظ القائمة».</div>
      </div>
      {squad.length > 0 && (
        <div className="grid g2" style={{ marginBottom: ".6rem" }}>
          <div className="box"><strong>الأساسيون ({st.length})</strong><ol style={{ margin: ".3rem 1.2rem 0" }}>{st.map((s) => <li key={s.playerId}>{s.shirtNumber ? `${s.shirtNumber} - ` : ""}{nameOf(s.playerId)}{s.isCaptain ? " (القائد)" : ""}</li>)}</ol></div>
          <div className="box"><strong>الاحتياط ({bench.length})</strong>{bench.length ? <ol style={{ margin: ".3rem 1.2rem 0" }}>{bench.map((s) => <li key={s.playerId}>{s.shirtNumber ? `${s.shirtNumber} - ` : ""}{nameOf(s.playerId)}</li>)}</ol> : <div className="muted">لا احتياط</div>}</div>
        </div>
      )}
      <div className="table-wrap">
        <table className="t">
          <thead><tr><th>في القائمة</th><th>قائد</th><th>رقم</th><th>اللاعب</th><th>رقم القيد</th><th>الفئة</th><th>الأهلية</th></tr></thead>
          <tbody>
            {elig.map((e) => {
              const s = inSquad(e.playerId);
              const dis = readOnly || !e.ok;
              return (
                <tr key={e.playerId} className={e.ok ? "elig-ok" : "elig-bad"}>
                  <td>
                    <select name={`role_${e.playerId}`} defaultValue={s && e.ok ? (s.isStarter ? "S" : "B") : ""} disabled={dis} style={{ minWidth: 92 }}>
                      <option value="">—</option><option value="S">أساسي</option><option value="B">احتياط</option>
                    </select>
                  </td>
                  <td className="num"><input type="radio" name="captain" value={e.playerId} defaultChecked={s?.isCaptain} disabled={dis} /></td>
                  <td><input type="number" name={`num_${e.playerId}`} defaultValue={s?.shirtNumber ?? e.shirtNumber ?? ""} min={1} max={99} style={{ width: 64 }} disabled={dis} /></td>
                  <td><strong>{e.fullName}</strong>{e.isForeign && <span className="b b-purple" style={{ marginInlineStart: 6 }}>أجنبي</span>}</td>
                  <td className="kbd">{e.number}</td>
                  <td>{e.categoryName ?? "—"}</td>
                  <td>{e.ok ? <span className="ok-mark">✓ مؤهل</span> : <span className="bad-mark">✗ {e.reasons.join("، ")}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!readOnly && <div className="mt"><Submit>💾 حفظ القائمة</Submit></div>}
    </form>
  );
}
