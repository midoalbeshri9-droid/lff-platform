import { redirect } from "next/navigation";
import { rosterParams } from "@/lib/rosterParams";
import { loadRoster } from "@/lib/roster";
import { fileUrl } from "@/lib/storage";
import { fmtDate, today } from "@/lib/util";
import { PrintButton } from "@/components/Client";

export const metadata = { title: "القائمة النهائية" };

const WIN: Record<string, string> = { "1": "الأولى", "2": "الثانية" };
const dmy = (d: string) => d.split("-").reverse().join("/");

/** القائمة النهائية لفريق — بنموذج لجنة أوضاع اللاعبين وانتقالاتهم (صفحة لكل نادٍ وفئة) */
export default async function FinalList({ searchParams }: { searchParams: Promise<Record<string, string | string[]>> }) {
  const raw = await searchParams;
  const sp = new URLSearchParams();
  Object.entries(raw).forEach(([k, v]) => (Array.isArray(v) ? v : [v]).forEach((x) => sp.append(k, x)));
  const P = await rosterParams(sp);
  if (!P) redirect("/denied");
  const data = await loadRoster(P.seasonId, P.clubIds, P.categoryId);
  const win = WIN[sp.get("window") ?? "1"] ?? "الأولى";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.get("date") ?? "") ? sp.get("date")! : today();
  const stamp = !P.u.isClub && sp.get("stamp") === "1";
  // صفحة لكل نادٍ × فئة عمرية
  const pages: { club: (typeof data.groups)[number]["club"]; cat: string; rows: typeof data.rows }[] = [];
  for (const g of data.groups) {
    const byCat = new Map<string, typeof data.rows>();
    for (const r of g.rows) { const k = r.cat ?? "—"; if (!byCat.has(k)) byCat.set(k, []); byCat.get(k)!.push(r); }
    for (const [cat, rows] of byCat) pages.push({ club: g.club, cat, rows });
  }
  const seasonYears = data.season ? `${data.season.startDate.slice(0, 4)} - ${data.season.endDate.slice(0, 4)}` : "";
  return (
    <div className="print-root">
      <style>{`
        @media print { @page { size: A4 portrait; margin: 8mm; } .fl { min-height: 278mm !important; margin-bottom: 0 !important; } }
        .fl { padding: 10mm 12mm !important; border: 1.5px solid #222; overflow: hidden; box-sizing: border-box; }
        .fl .wm { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; }
        .fl .wm img { width: 70%; opacity: .07; }
        .fl .hd { display: grid; grid-template-columns: 90px 1fr 90px; align-items: center; gap: 8px; position: relative; }
        .fl .hd img { width: 84px; height: 84px; object-fit: contain; }
        .fl .hd .t { text-align: center; font-weight: 800; font-size: 1.35rem; line-height: 1.5; }
        .fl .hd .t i { display: block; font-size: 1.15rem; }
        .fl h1 { text-align: center; font-size: 1.15rem; margin: 10px 0 2px; position: relative; }
        .fl h2 { text-align: center; font-size: 1.05rem; margin: 0 0 10px; position: relative; }
        .fl table { width: 100%; border-collapse: collapse; position: relative; font-size: .92rem; font-weight: 700; }
        .fl th, .fl td { border: 1.5px solid #222; padding: 4px 6px; text-align: center; }
        .fl th { background: #e7e3d6; }
        .fl td.n { background: #efece3; width: 32px; }
        .fl td.l { text-align: right; }
        .fl tr { break-inside: avoid; }
        .fl .ok { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 18px; position: relative; font-weight: 800; break-inside: avoid; }
        .fl .ok .st { text-align: center; line-height: 1.8; min-width: 220px; position: relative; }
        .fl .ok .st img { position: absolute; width: 115px; opacity: .85; top: -18px; left: 100%; }
        .fl .sum { font-size: .82rem; font-weight: 600; color: #333; }
      `}</style>
      <div className="print-toolbar no-print">
        <PrintButton />
        <span className="muted">{pages.length} قائمة — {data.rows.length} لاعب</span>
      </div>
      {pages.length === 0 && <div className="sheet"><p>لا يوجد لاعبون معتمدون بهذه المعايير.</p></div>}
      {pages.map((pg) => {
        const pros = pg.rows.filter((x) => x.p.professionalLevel !== "AMATEUR").length;
        const foreign = pg.rows.filter((x) => x.p.isForeign).length;
        return (
          <div key={`${pg.club.id}-${pg.cat}`} className="sheet sheet-break fl">
            <div className="wm"><img src="/img/logo-256.png" alt="" /></div>
            <div className="hd">
              <div>{pg.club.logoKey ? <img src={fileUrl(pg.club.logoKey)!} alt="" /> : null}</div>
              <div className="t">{P.fedName}<i>لجنة أوضاع اللاعبين وانتقالاتهم</i></div>
              <div><img src="/img/logo-256.png" alt="" /></div>
            </div>
            <h1>القائمة النهائية لفريق ({pg.club.name}) لفئة {pg.cat}</h1>
            <h2>فترة التسجيل {win} للموسم الرياضي ({seasonYears})</h2>
            <table>
              <thead><tr><th>ت</th><th>رقم البطاقة</th><th>أسماء اللاعبين</th><th>الجنسية</th><th>تاريخ الميلاد</th><th>الغلالة</th></tr></thead>
              <tbody>{pg.rows.map((x, i) => (
                <tr key={x.r.id}>
                  <td className="n">{i + 1}</td>
                  <td style={{ direction: "ltr" }}>{x.p.cardNo ?? ""}</td>
                  <td className="l">{x.p.fullName}</td>
                  <td>{x.p.nationality}</td>
                  <td style={{ direction: "ltr", whiteSpace: "nowrap" }}>{x.p.dateOfBirth ? dmy(x.p.dateOfBirth) : ""}</td>
                  <td>{x.r.shirtNumber ?? ""}</td>
                </tr>))}</tbody>
            </table>
            <div className="ok">
              <div className="sum">عدد اللاعبين: {pg.rows.length} — محترفون: {pros} — هواة: {pg.rows.length - pros}{foreign ? ` — أجانب: ${foreign}` : ""}<br />تاريخ الطباعة: {fmtDate(new Date())}</div>
              <div className="st">{stamp && <img src="/img/stamp.png" alt="" />}إعتماد<br />(<span dir="ltr">{dmy(date)}</span>م)<br />لجنة أوضاع اللاعبين وانتقالاتهم</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
