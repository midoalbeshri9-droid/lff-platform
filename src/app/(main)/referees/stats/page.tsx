import Link from "next/link";
import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { seasons, competitions } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { scopeOf } from "@/lib/scope";
import { getCurrentSeason } from "@/lib/registration";
import { refereeStats, type RefRow } from "@/lib/refStats";
import { OFFICIAL_TYPE, OFFICIAL_GRADE, FITNESS, OFFICIAL_STATUS, REGIONS } from "@/lib/labels";
import { fmtDate, today } from "@/lib/util";
import { PageHead, Badge, Empty, Kpi, type SP } from "@/components/ui";

export const metadata = { title: "إحصاءات الحكام" };

const SORTS: Record<string, [string, (r: RefRow) => number]> = {
  total: ["إجمالي المباريات", (r) => r.total],
  ref: ["حكم ساحة", (r) => r.asRef],
  ar: ["حكم مساعد", (r) => r.asAR],
  fourth: ["حكم رابع", (r) => r.asFourth],
  eval: ["متوسط التقييم", (r) => r.avgEval ?? -1],
  ypm: ["إنذارات/مباراة", (r) => r.ypm ?? -1],
  reds: ["الطرد", (r) => r.reds],
  idle: ["الأطول بلا مباراة", (r) => (r.lastMatch ? -new Date(r.lastMatch).getTime() : Number.MAX_SAFE_INTEGER)],
};

/** إحصاءات لجنة الحكام: توزيع العمل، الانضباط في المباريات، التقييمات، الجاهزية (اللياقة والرخص)، وتنبيهات العدالة في التعيين */
export default async function RefStats({ searchParams }: { searchParams: SP }) {
  const u = await requireUser("ref.view");
  const sp = await searchParams;
  const cur = await getCurrentSeason();
  const ss = await db.select().from(seasons).orderBy(desc(seasons.startDate));
  const seasonId = Number(sp.season) || cur?.id;
  if (!seasonId) return <Empty>لا يوجد موسم</Empty>;
  const comps = await db.select({ id: competitions.id, name: competitions.name }).from(competitions).where(eq(competitions.seasonId, seasonId)).orderBy(asc(competitions.name));
  const compId = Number(sp.competition) || undefined;
  const sc = await scopeOf(u);
  const { rows, totalRefMatches, leagueYpm, leagueRpm } = await refereeStats(seasonId, sc, compId);
  const t = today(), in60 = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
  const active = rows.filter((r) => r.status === "ACTIVE");
  const refs = active.filter((r) => r.type === "REFEREE");
  const sortKey = sp.sort && sp.sort in SORTS ? sp.sort : "total";
  const list = (sp.type ? rows.filter((r) => r.type === sp.type) : rows).filter((r) => !sp.region || r.region === sp.region).filter((r) => sp.all || r.status === "ACTIVE" || r.total > 0)
    .sort((a, b) => SORTS[sortKey][1](b) - SORTS[sortKey][1](a) || a.name.localeCompare(b.name, "ar"));
  const avgLoad = active.length ? Math.round((active.reduce((s, r) => s + r.total, 0) / active.length) * 10) / 10 : 0;
  const idle = active.filter((r) => r.total === 0);
  const over = active.filter((r) => r.total > Math.max(3, avgLoad * 2));
  const sameClub = rows.filter((r) => r.topClub && r.topClub.n >= 4);
  const licExp = active.filter((r) => r.licenseExpiry && r.licenseExpiry <= in60);
  const unfit = active.filter((r) => r.fitness !== "PASSED");
  const grades = Object.entries(OFFICIAL_GRADE).map(([k, l]) => ({ l, n: active.filter((r) => r.grade === k).length })).filter((g) => g.n);
  const maxG = Math.max(1, ...grades.map((g) => g.n));
  const q = (k: string, v: string) => { const p = new URLSearchParams(Object.entries(sp).filter(([, x]) => typeof x === "string") as [string, string][]); p.set(k, v); return `?${p}`; };
  return (
    <>
      <PageHead title="📊 إحصاءات الحكام" sub="توزيع التعيينات، البطاقات في مباريات كل حكم، التقييمات، والجاهزية — للموسم المختار" crumbs={[["الحكام", "/referees"], ["الإحصاءات"]]} />
      <form className="filters">
        <div className="field"><label>الموسم</label><select name="season" defaultValue={String(seasonId)}>{ss.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <div className="field"><label>المسابقة</label><select name="competition" defaultValue={sp.competition ?? ""}><option value="">كل المسابقات</option>{comps.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="field"><label>النوع</label><select name="type" defaultValue={sp.type ?? ""}><option value="">الكل</option><option value="REFEREE">حكم ساحة</option><option value="ASSISTANT">حكم مساعد</option><option value="VAR">حكم فيديو</option></select></div>
        <div className="field"><label>الاتحاد</label><select name="region" defaultValue={sp.region ?? ""}><option value="">الكل</option>{REGIONS.map((r) => <option key={r} value={r}>منطقة {r}</option>)}</select></div>
        <button className="btn btn-light">عرض</button>
      </form>

      <div className="grid g4">
        <Kpi v={active.length} l={`حكم نشط (${refs.length} حكم ساحة)`} />
        <Kpi v={totalRefMatches} l="مباراة لُعبت بحكم معيّن" color="ink" />
        <Kpi v={leagueYpm ?? "—"} l={`إنذار لكل مباراة (طرد ${leagueRpm ?? "—"})`} color="gold" />
        <Kpi v={avgLoad} l="متوسط التعيينات لكل حكم" color="ink" />
      </div>

      <div className="grid g2 mt">
        <div className="card">
          <h2>⚠ تنبيهات اللجنة</h2>
          <ul style={{ margin: 0, paddingInlineStart: "1.2rem", lineHeight: 1.9 }}>
            <li><strong>{idle.length}</strong> حكم نشط بلا أي تعيين هذا الموسم {idle.length > 0 && <span className="muted">— {idle.slice(0, 6).map((r) => r.name).join("، ")}{idle.length > 6 ? "…" : ""}</span>}</li>
            <li><strong>{over.length}</strong> حكم تعييناته أكثر من ضعف المتوسط {over.length > 0 && <span className="muted">— {over.map((r) => `${r.name} (${r.total})`).join("، ")}</span>}</li>
            <li><strong>{sameClub.length}</strong> حكم أدار نفس النادي 4 مرات أو أكثر {sameClub.length > 0 && <span className="muted">— {sameClub.map((r) => `${r.name}: ${r.topClub!.name} ×${r.topClub!.n}`).join("، ")}</span>}</li>
            <li><strong>{licExp.length}</strong> رخصة منتهية أو تنتهي خلال 60 يومًا {licExp.length > 0 && <span className="muted">— {licExp.slice(0, 6).map((r) => r.name).join("، ")}</span>}</li>
            <li><strong>{unfit.length}</strong> حكم نشط غير لائق أو لم يُختبر بدنيًا</li>
          </ul>
        </div>
        <div className="card">
          <h2>الحكام النشطون حسب الدرجة</h2>
          {grades.map((g) => (
            <div key={g.l} className="row" style={{ gap: 8, alignItems: "center", marginBottom: 6, flexWrap: "nowrap" }}>
              <span style={{ width: 150, fontSize: ".85rem" }}>{g.l}</span>
              <div style={{ flex: 1, background: "var(--line, #eee)", borderRadius: 6, height: 14, display: "flex" }}><div style={{ width: `${(g.n / maxG) * 100}%`, background: "var(--lff-green)", height: "100%", borderRadius: 6 }} /></div>
              <strong style={{ width: 28, textAlign: "end" }}>{g.n}</strong>
            </div>))}
        </div>
      </div>

      <div className="card table-wrap mt">
        <h2>المهام حسب الاتحاد (المنطقة)</h2>
        <table className="t no-num"><thead><tr><th>الاتحاد</th><th className="num">الحكام</th><th className="num">حكم ساحة</th><th className="num">مساعد</th><th className="num">حكم رابع</th><th className="num">فيديو</th><th className="num">المجموع</th></tr></thead>
          <tbody>{[...REGIONS, null].map((g) => {
            const rr = rows.filter((r) => (g ? r.region === g : !r.region) && (!sp.type || r.type === sp.type));
            if (!rr.length) return null;
            const S = (f: (r: RefRow) => number) => rr.reduce((x, r) => x + f(r), 0);
            return <tr key={g ?? "-"}><td>{g ? <Link href={q("region", g)}>منطقة {g}</Link> : <span className="muted">غير محدد</span>}</td><td className="num">{rr.length}</td><td className="num">{S((r) => r.asRef)}</td><td className="num">{S((r) => r.asAR)}</td><td className="num">{S((r) => r.asFourth)}</td><td className="num">{S((r) => r.asVar)}</td><td className="num"><strong>{S((r) => r.total)}</strong></td></tr>;
          })}</tbody></table>
      </div>

      <div className="card table-wrap mt">
        <div className="card-head"><h2>جدول الحكام</h2>
          <div className="tag-list">{Object.entries(SORTS).map(([k, [l]]) => <Link key={k} className={`b ${sortKey === k ? "b-blue" : "b-gray"}`} href={q("sort", k)}>{l}</Link>)}</div></div>
        {list.length === 0 ? <Empty>لا يوجد</Empty> : (
          <table className="t">
            <thead><tr><th>الحكم</th><th>الدرجة</th><th className="num">حكم ساحة</th><th className="num">مساعد أول</th><th className="num">مساعد ثانٍ</th><th className="num">حكم رابع</th><th className="num">فيديو</th><th className="num">المجموع</th><th title="فوز المضيف / تعادل / فوز الضيف في مبارياته كحكم ساحة">النتائج م/ت/ض</th>
              <th>إنذارات</th><th>إنذار/مباراة</th><th>طرد</th><th>ركلات جزاء</th><th>التقييم</th><th>آخر مباراة</th><th>أكثر نادٍ</th><th>الجاهزية</th></tr></thead>
            <tbody>{list.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/referees/${r.id}`}><strong>{r.name}</strong></Link><div className="muted" style={{ fontSize: ".75rem" }}>{OFFICIAL_TYPE[r.type]}{r.region ? ` — منطقة ${r.region}` : r.city ? ` — ${r.city}` : ""}</div></td>
                <td style={{ fontSize: ".8rem" }}>{OFFICIAL_GRADE[r.grade]}</td>
                <td className="num">{r.asRef || ""}</td><td className="num">{r.asAR1 || ""}</td><td className="num">{r.asAR2 || ""}</td><td className="num">{r.asFourth || ""}</td><td className="num">{r.asVar || ""}</td>
                <td className="num"><strong>{r.total}</strong></td>
                <td className="num" style={{ fontSize: ".85rem" }}>{r.asRef ? `${r.home}/${r.draw}/${r.away}` : "—"}</td>
                <td className="num">{r.asRef ? r.yellows : "—"}</td>
                <td className={`num ${r.ypm != null && leagueYpm != null && r.ypm > leagueYpm * 1.5 ? "danger-text" : ""}`}>{r.ypm ?? "—"}</td>
                <td className="num">{r.asRef ? r.reds : "—"}</td><td className="num">{r.asRef ? r.pens : "—"}</td>
                <td className="num">{r.avgEval ?? "—"}{r.evals > 0 && <div className="muted" style={{ fontSize: ".72rem" }}>{r.evals} تقييم</div>}</td>
                <td style={{ fontSize: ".8rem" }}>{r.lastMatch ? fmtDate(new Date(r.lastMatch).toISOString().slice(0, 10)) : <span className="muted">—</span>}</td>
                <td style={{ fontSize: ".8rem" }}>{r.topClub ? <span className={r.topClub.n >= 4 ? "danger-text" : ""}>{r.topClub.name} ×{r.topClub.n}</span> : "—"}</td>
                <td><Badge v={FITNESS[r.fitness]} />{r.status !== "ACTIVE" && <Badge v={OFFICIAL_STATUS[r.status]} />}{r.licenseExpiry && r.licenseExpiry < t && <span className="b b-red">رخصة منتهية</span>}</td>
              </tr>))}</tbody>
          </table>)}
        <p className="muted" style={{ fontSize: ".8rem" }}>البطاقات والركلات من المباريات المعتمدة التي أدارها الحكم كحكم ساحة. «م/ت/ض» = فوز المضيف/تعادل/فوز الضيف. الأحمر في «إنذار/مباراة» = أعلى من متوسط الدوري بـ50%. {!sp.all && <Link href={q("all", "1")}>إظهار غير النشطين</Link>}</p>
      </div>
    </>
  );
}
