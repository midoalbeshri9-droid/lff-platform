import Link from "next/link";
import { desc, eq, and } from "drizzle-orm";
import { db } from "@/db";
import { seasons, clubs } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { scopeOf, clubIn } from "@/lib/scope";
import { getCurrentSeason } from "@/lib/registration";
import { feesReport, ageReport, nationalityReport, expiryReport, AGE_BANDS, daysLeft } from "@/lib/regReports";
import { fmtDate, today } from "@/lib/util";
import { PageHead, Empty, Kpi, type SP } from "@/components/ui";
import { PrintButton } from "@/components/Client";

const TABS: [string, string][] = [["fees", "💰 رسوم 3% من العقود"], ["age", "🎂 الأعمار"], ["nat", "🌍 الجنسيات"], ["expiry", "📅 نهاية العقود"]];
const f2 = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export default async function RegReports({ searchParams }: { searchParams: SP }) {
  const u = await requireUser("reg.view", "reports.view");
  const sp = await searchParams;
  const sc = await scopeOf(u);
  const cur = await getCurrentSeason();
  const tab = TABS.some(([k]) => k === sp.tab) ? sp.tab! : "fees";
  const seasonId = Number(sp.season) || cur?.id || 0;
  const clubId = Number(sp.club) || null;
  const level = sp.level === "PRO" || sp.level === "AMATEUR" ? sp.level : null;
  const mode = sp.mode === "year" ? "year" : "season";
  const year = Number(sp.year) || new Date().getFullYear();
  const [ss, cl] = await Promise.all([
    db.select().from(seasons).orderBy(desc(seasons.startDate)),
    db.select({ id: clubs.id, name: clubs.name }).from(clubs).where(and(eq(clubs.isActive, true), clubIn(sc, clubs.id))).orderBy(clubs.name),
  ]);
  const money3 = tab === "fees" && !u.can("reg.contracts") && !u.can("fin.view");
  const qs = (o: Record<string, string | number | null>) => {
    const p = new URLSearchParams();
    Object.entries({ tab, season: seasonId, club: clubId, level, mode, year, ...o }).forEach(([k, v]) => v != null && v !== "" && p.set(k, String(v)));
    return `?${p}`;
  };
  const t = today();
  return (
    <>
      <PageHead title="تقارير لجنة القيد" sub="رسوم العقود، أعمار وجنسيات اللاعبين المعتمدين، والعقود المنتهية" actions={<PrintButton />} />
      <div className="tabs no-print">{TABS.map(([k, v]) => <Link key={k} href={qs({ tab: k })} className={`tab ${tab === k ? "active" : ""}`}>{v}</Link>)}</div>
      <form className="filters no-print">
        <input type="hidden" name="tab" value={tab} />
        {tab === "expiry" && (
          <div className="field"><label>النطاق</label><select name="mode" defaultValue={mode}><option value="season">نهاية الموسم</option><option value="year">سنة ميلادية</option></select></div>)}
        <div className="field"><label>{tab === "expiry" ? "الموسم (لنهاية الموسم)" : "الموسم"}</label><select name="season" defaultValue={String(seasonId)}>{ss.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        {tab === "expiry" && <div className="field"><label>السنة (للسنة الميلادية)</label><input type="number" name="year" defaultValue={year} min={2015} max={2045} style={{ width: 110 }} /></div>}
        <div className="field"><label>النادي</label><select name="club" defaultValue={clubId ?? ""}><option value="">كل الأندية</option>{cl.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        {(tab === "age" || tab === "nat") && (
          <div className="field"><label>الصفة</label><select name="level" defaultValue={level ?? ""}><option value="">الكل</option><option value="PRO">محترفون</option><option value="AMATEUR">هواة</option></select></div>)}
        <button className="btn btn-light">عرض</button>
        <a className="btn btn-light" href={`/api/export/reg-report${qs({})}`}>⬇ Excel</a>
      </form>

      {tab === "fees" && (money3 ? <div className="alert warn">الاطلاع على القيم المالية للعقود يحتاج صلاحية «عقود المحترفين» أو المالية.</div> : await (async () => {
        const r = await feesReport(sc, seasonId, clubId);
        const T = r.clubs.reduce((a, g) => ({ n: a.n + g.n, value: a.value + g.value, due: a.due + g.due, paid: a.paid + g.paid, left: a.left + g.left }), { n: 0, value: 0, due: 0, paid: 0, left: 0 });
        return (<>
          <div className="grid g4">
            <Kpi v={T.n} l="عقد معتمد" />
            <Kpi v={f2(T.value)} l="إجمالي قيم العقود بالدينار" />
            <Kpi v={f2(T.due)} l="رسوم 3% المستحقة (د.ل)" color="gold" />
            <Kpi v={f2(T.left)} l={`المتبقي (المسدَّد ${f2(T.paid)})`} color={T.left > 0 ? "red" : undefined} />
          </div>
          <div className="card table-wrap"><h2>حسب النادي</h2>
            {r.clubs.length === 0 ? <Empty>لا توجد عقود معتمدة لهذا الموسم</Empty> : (
              <table className="t"><thead><tr><th>النادي</th><th className="num">العقود</th><th className="num">قيمة العقود (د.ل)</th><th className="num">رسوم 3% (د.ل)</th><th className="num">المسدَّد</th><th className="num">المتبقي</th><th>ملاحظات</th></tr></thead>
                <tbody>{r.clubs.map((g) => <tr key={g.id}><td><Link href={qs({ club: g.id })}><strong>{g.club}</strong></Link></td><td className="num">{g.n}</td><td className="num">{f2(g.value)}</td><td className="num">{f2(g.due)}</td><td className="num">{f2(g.paid)}</td>
                  <td className="num">{g.left > 0 ? <strong className="danger-text">{f2(g.left)}</strong> : "0"}</td><td style={{ fontSize: ".8rem" }}>{g.exempt ? `${g.exempt} إعارة معفاة ` : ""}{g.manual ? `${g.manual} بعملة أجنبية (تُسجل يدويًا)` : ""}</td></tr>)}
                  <tr className="hl"><td><strong>المجموع</strong></td><td className="num"><strong>{T.n}</strong></td><td className="num"><strong>{f2(T.value)}</strong></td><td className="num"><strong>{f2(T.due)}</strong></td><td className="num"><strong>{f2(T.paid)}</strong></td><td className="num"><strong>{f2(T.left)}</strong></td><td></td></tr></tbody></table>)}
          </div>
          {clubId && r.list.length > 0 && (
            <div className="card table-wrap"><h2>عقود {r.list[0].club}</h2>
              <table className="t"><thead><tr><th>رقم العقد</th><th>اللاعب</th><th>النوع</th><th className="num">القيمة</th><th className="num">3%</th><th className="num">المسدَّد</th><th>الحالة</th></tr></thead>
                <tbody>{r.list.map((x) => <tr key={x.id}><td dir="ltr"><Link href={`/registration/contracts/${x.id}`}>{x.number ?? "—"}</Link></td><td>{x.player}</td><td>{x.kind === "LOAN" ? "إعارة" : "احتراف"}</td>
                  <td className="num">{f2(x.value)} {x.currency === "LYD" ? "" : x.currency}</td><td className="num">{x.exempt ? "معفى" : `${f2(x.fee)}${x.currency !== "LYD" ? ` ${x.currency}` : ""}`}</td><td className="num">{f2(x.paid)}</td>
                  <td>{x.exempt ? <span className="b b-gray">معفى</span> : x.manual ? <span className="b b-amber">تُسجل يدويًا</span> : x.waived ? <span className="b b-gray">معفى/ملغى</span> : x.left > 0 ? <span className="b b-red">متبقٍ {f2(x.left)}</span> : <span className="b b-green">مسدَّد</span>}</td></tr>)}</tbody></table>
            </div>)}
        </>);
      })())}

      {tab === "age" && await (async () => {
        const r = await ageReport(sc, seasonId, clubId, level);
        return (<>
          <div className="grid g4"><Kpi v={r.total} l="لاعب معتمد" /><Kpi v={r.avg.toFixed(1)} l="متوسط العمر (بسنة الميلاد)" /></div>
          <div className="card table-wrap"><h2>الأندية حسب الفئات العمرية</h2>
            {r.clubs.length === 0 ? <Empty>لا يوجد لاعبون معتمدون</Empty> : (
              <table className="t"><thead><tr><th>النادي</th>{AGE_BANDS.map(([l]) => <th key={l} className="num">{l}</th>)}<th className="num">المتوسط</th><th className="num">المجموع</th></tr></thead>
                <tbody>{r.clubs.map((g) => <tr key={g.club}><td><strong>{g.club}</strong></td>{g.bands.map((n, i) => <td key={i} className="num">{n || ""}</td>)}<td className="num">{g.avg.toFixed(1)}</td><td className="num"><strong>{g.n}</strong></td></tr>)}
                  <tr className="hl"><td><strong>المجموع</strong></td>{AGE_BANDS.map((_, i) => <td key={i} className="num"><strong>{r.clubs.reduce((s, g) => s + g.bands[i], 0)}</strong></td>)}<td className="num"><strong>{r.avg.toFixed(1)}</strong></td><td className="num"><strong>{r.total}</strong></td></tr></tbody></table>)}
          </div>
          {r.years.length > 0 && <div className="card table-wrap"><h2>حسب سنة الميلاد</h2>
            <table className="t no-num"><thead><tr>{r.years.map(([y]) => <th key={y} className="num">{y}</th>)}</tr></thead><tbody><tr>{r.years.map(([y, n]) => <td key={y} className="num">{n}</td>)}</tr></tbody></table></div>}
        </>);
      })()}

      {tab === "nat" && await (async () => {
        const r = await nationalityReport(sc, seasonId, clubId, level);
        return (
          <div className="card table-wrap"><h2>اللاعبون حسب الجنسية ({r.total})</h2>
            {r.list.length === 0 ? <Empty>لا يوجد لاعبون معتمدون</Empty> : (
              <table className="t"><thead><tr><th>الجنسية</th><th className="num">العدد</th><th className="num">النسبة</th><th className="num">محترفون</th><th className="num">هواة</th><th>الأندية</th></tr></thead>
                <tbody>{r.list.map((g) => <tr key={g.nat}><td><strong>{g.nat}</strong></td><td className="num">{g.n}</td><td className="num">{((g.n / r.total) * 100).toFixed(1)}%</td><td className="num">{g.pro}</td><td className="num">{g.am}</td>
                  <td style={{ fontSize: ".82rem" }}>{g.clubs.slice(0, 12).map(([c, n]) => `${c} (${n})`).join("، ")}{g.clubs.length > 12 ? ` و${g.clubs.length - 12} أخرى` : ""}</td></tr>)}</tbody></table>)}
          </div>);
      })()}

      {tab === "expiry" && await (async () => {
        const r = await expiryReport(sc, mode, mode === "year" ? year : seasonId, clubId);
        const groups = [...new Set(r.list.map((x) => x.club))];
        return (
          <div className="card table-wrap"><h2>العقود التي تنتهي خلال {r.label} ({r.list.length}) <small className="muted">من {fmtDate(r.from)} إلى {fmtDate(r.to)}</small></h2>
            {r.list.length === 0 ? <Empty>لا توجد عقود تنتهي في هذه الفترة</Empty> : (
              <table className="t no-num"><thead><tr><th>النادي</th><th>اللاعب</th><th>رقم البطاقة</th><th>الجنسية</th><th>رقم العقد</th><th>النوع</th><th>البداية</th><th>النهاية</th><th className="num">المتبقي</th></tr></thead>
                <tbody>{groups.flatMap((g) => r.list.filter((x) => x.club === g).map((x, i, a) => {
                  const d = daysLeft(x.c.endDate, t);
                  return <tr key={x.c.id}>{i === 0 && <td rowSpan={a.length}><strong>{g}</strong><div className="muted" style={{ fontSize: ".78rem" }}>{a.length} عقد</div></td>}
                    <td>{x.player}</td><td dir="ltr">{x.cardNo ?? ""}</td><td>{x.nat}</td><td dir="ltr"><Link href={`/registration/contracts/${x.c.id}`}>{x.c.number ?? "—"}</Link></td>
                    <td>{x.c.kind === "LOAN" ? "إعارة" : "احتراف"}</td><td>{fmtDate(x.c.startDate)}</td><td>{fmtDate(x.c.endDate)}</td>
                    <td className="num">{d < 0 ? <span className="b b-gray">منتهٍ</span> : d <= 30 ? <span className="b b-red">{d} يوم</span> : `${d} يوم`}</td></tr>;
                }))}</tbody></table>)}
          </div>);
      })()}
    </>
  );
}
