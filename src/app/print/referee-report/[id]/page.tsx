import { notFound, redirect } from "next/navigation";
import { and, eq, asc, inArray } from "drizzle-orm";
import { db } from "@/db";
import { matches, clubs, competitions, matchSquads, players, registrations, matchEvents, assignments, officials, matchReportForms, staff } from "@/db/schema";
import { inScopeMatch } from "@/lib/scope";
import { getCurrentUser } from "@/lib/auth";
import { ASSIGN_ROLE, OFFICIAL_GRADE, REPORT_STATUS, STAFF_ROLE } from "@/lib/labels";
import { fmtDateTime } from "@/lib/util";
import { PERIODS, periodOf, periodScores, GOAL_KIND, SUPERSEDED } from "@/lib/refSheet";
import { PrintButton } from "@/components/Client";
import { Letterhead } from "@/components/Letterhead";

const PER = Object.fromEntries(PERIODS) as Record<string, string>;
const box: React.CSSProperties = { border: "1px solid #cfd8dc", borderRadius: 6, padding: "8px 12px", marginBottom: 12 };
const h2: React.CSSProperties = { fontSize: "1.02rem", margin: "14px 0 6px", paddingBottom: 3, borderBottom: "2px solid #1b5e20", color: "#1b5e20" };
const tbl: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: ".86rem" };
const th: React.CSSProperties = { background: "#f1f5f2", border: "1px solid #cfd8dc", padding: "4px 6px", textAlign: "start" };
const td: React.CSSProperties = { border: "1px solid #e0e0e0", padding: "4px 6px" };

/** تقرير حكم المباراة — نسخة مطبوعة واضحة (وثيقة رسمية لا نموذج خانات) */
export default async function RefereeReportPrint({ params }: { params: Promise<{ id: string }> }) {
  const u = await getCurrentUser();
  if (!u || !u.canAny("comp.view", "ref.view", "portal.referee", "portal.observer")) redirect("/denied");
  const id = Number((await params).id);
  if (!u.isOfficial && !(await inScopeMatch(u, id))) redirect("/denied");
  const [m] = await db.select().from(matches).where(eq(matches.id, id));
  if (!m) notFound();
  const crew = await db.select({ a: assignments, name: officials.fullName, grade: officials.grade }).from(assignments).innerJoin(officials, eq(officials.id, assignments.officialId))
    .where(and(eq(assignments.matchId, id), eq(assignments.status, "APPROVED")));
  if (u.isOfficial && !crew.some((x) => x.a.officialId === u.officialId)) redirect("/denied");
  const [c] = await db.select().from(competitions).where(eq(competitions.id, m.competitionId));
  const cl = await db.select().from(clubs).where(inArray(clubs.id, [m.homeClubId, m.awayClubId]));
  const name = (cid: number) => cl.find((x) => x.id === cid)?.name ?? "";
  const [form] = await db.select().from(matchReportForms).where(and(eq(matchReportForms.matchId, id), eq(matchReportForms.kind, "REFEREE")));
  const A = form?.answers ?? {};
  const evs = await db.select({ e: matchEvents, p: players.fullName, card: players.cardNo, st: staff.fullName, sr: staff.role }).from(matchEvents)
    .leftJoin(players, eq(players.id, matchEvents.playerId)).leftJoin(staff, eq(staff.id, matchEvents.staffId))
    .where(eq(matchEvents.matchId, id)).orderBy(asc(matchEvents.minute), asc(matchEvents.id));
  // رقم القميص: من قائمة المباراة، وإلا من القيد
  const sq = await db.select({ p: matchSquads.playerId, n: matchSquads.shirtNumber }).from(matchSquads).where(eq(matchSquads.matchId, id));
  const pids = evs.map((x) => x.e.playerId).filter((x): x is number => !!x);
  const rg = pids.length ? await db.select({ p: registrations.playerId, n: registrations.shirtNumber }).from(registrations)
    .where(and(inArray(registrations.playerId, pids), eq(registrations.seasonId, c.seasonId), eq(registrations.status, "APPROVED"))) : [];
  const shirt = (pid: number | null) => (pid ? sq.find((x) => x.p === pid)?.n ?? rg.find((x) => x.p === pid)?.n ?? "" : "");
  const who = (x: (typeof evs)[number]) => x.p ?? x.st ?? x.e.staffName ?? "—";
  const goals = evs.filter((x) => ["GOAL", "PENALTY_GOAL", "OWN_GOAL"].includes(x.e.type));
  const cautions = evs.filter((x) => x.e.type === "YELLOW");
  const sendoffs = evs.filter((x) => x.e.type === "RED" || x.e.type === "SECOND_YELLOW");
  const ins = evs.filter((x) => x.e.type === "SUB_IN"), outs = evs.filter((x) => x.e.type === "SUB_OUT");
  const usedOut = new Set<number>();
  const subs = ins.map((i) => { const o = outs.find((x) => !usedOut.has(x.e.id) && x.e.clubId === i.e.clubId && x.e.minute === i.e.minute); if (o) usedOut.add(o.e.id); return { i, o }; })
    .concat(outs.filter((o) => !usedOut.has(o.e.id)).map((o) => ({ i: undefined as unknown as (typeof ins)[number], o })));
  const ps = periodScores(evs.map((x) => x.e), m.homeClubId, m.awayClubId);
  const played = PERIODS.filter(([p]) => p.startsWith("h") || A[`_${p}s`] || ps[p].h + ps[p].a > 0);
  const extra = (form?.fields ?? []).filter((x) => x.type !== "section" && !SUPERSEDED.includes(x.id) && A[x.id]);
  const ref = crew.find((x) => x.a.role === "REFEREE");
  const Row = ({ k, v }: { k: string; v: React.ReactNode }) => <tr><td style={{ ...td, width: "32%", color: "#555" }}>{k}</td><td style={{ ...td, fontWeight: 600 }}>{v || "—"}</td></tr>;

  return (
    <div className="print-root">
      <div className="print-toolbar no-print"><PrintButton /></div>
      <div className="sheet">
        <Letterhead sub="لجنة تنظيم المسابقات" subEn="Competitions Committee" />
        <h1 className="doc-title">تقرير حكم المباراة</h1>
        <div style={{ textAlign: "center", fontSize: ".9rem", color: "#444", marginTop: -8, marginBottom: 10 }}>
          {c.name} — الأسبوع {m.round}{m.groupName ? ` — المجموعة ${m.groupName}` : ""} — رقم المباراة {m.id}
        </div>

        <div style={{ ...box, display: "flex", alignItems: "center", justifyContent: "space-around", background: "#fafcfa" }}>
          <div style={{ fontSize: "1.25rem", fontWeight: 700 }}>{name(m.homeClubId)}</div>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: "1.9rem", fontWeight: 800, letterSpacing: 2 }}>{m.homeScore ?? "-"} : {m.awayScore ?? "-"}</div>
            {A._penH && <div style={{ fontSize: ".85rem" }}>ركلات الترجيح {A._penH} : {A._penA}</div>}
          </div>
          <div style={{ fontSize: "1.25rem", fontWeight: 700 }}>{name(m.awayClubId)}</div>
        </div>

        <table style={tbl}><tbody>
          <Row k="التاريخ والوقت" v={fmtDateTime(m.kickoff)} />
          <Row k="الملعب والمدينة" v={[m.venue, m.city].filter(Boolean).join(" — ")} />
          <Row k="حالة المباراة" v={A._state} />
          <Row k="حالة الطقس" v={A._weather} />
          <Row k="ركلة البداية لصالح" v={A._toss} />
          <Row k="الحضور الجماهيري" v={m.attendance != null ? String(m.attendance) : ""} />
        </tbody></table>

        <h2 style={h2}>التوقيت ونتيجة الأشواط</h2>
        <table style={tbl}><thead><tr><th style={th}>الشوط</th><th style={th}>البداية</th><th style={th}>النهاية</th><th style={th}>بدل الضائع</th><th style={th}>نتيجة الشوط</th></tr></thead>
          <tbody>{played.map(([p, label]) => <tr key={p}><td style={td}>{label}</td><td style={td}>{A[`_${p}s`] ?? "—"}</td><td style={td}>{A[`_${p}e`] ?? "—"}</td><td style={td}>{A[`_${p}a`] ? `${A[`_${p}a`]} د` : "—"}</td><td style={td}>{ps[p].h} - {ps[p].a}</td></tr>)}</tbody></table>

        <h2 style={h2}>الأهداف ({goals.length})</h2>
        {goals.length === 0 ? <p>لا أهداف.</p> : <table style={tbl}><thead><tr><th style={th}>#</th><th style={th}>الفريق</th><th style={th}>اللاعب</th><th style={th}>ر.غ</th><th style={th}>رقم البطاقة</th><th style={th}>نوع الهدف</th><th style={th}>الشوط</th><th style={th}>الدقيقة</th></tr></thead>
          <tbody>{goals.map((x, i) => <tr key={x.e.id}><td style={td}>{i + 1}</td><td style={td}>{name(x.e.clubId)}</td><td style={td}>{who(x)}</td><td style={td}>{shirt(x.e.playerId)}</td><td style={td} dir="ltr">{x.card ?? ""}</td><td style={td}>{GOAL_KIND[x.e.type]}</td><td style={td}>{PER[periodOf(x.e.minute) ?? ""] ?? "—"}</td><td style={td}>{x.e.minute != null ? `${x.e.minute}'` : "—"}</td></tr>)}</tbody></table>}

        <h2 style={h2}>الإنذارات ({cautions.length})</h2>
        {cautions.length === 0 ? <p>لا إنذارات.</p> : <table style={tbl}><thead><tr><th style={th}>#</th><th style={th}>الاسم</th><th style={th}>ر.غ</th><th style={th}>الفريق</th><th style={th}>رقم البطاقة</th><th style={th}>الدقيقة</th><th style={th}>السبب</th></tr></thead>
          <tbody>{cautions.map((x, i) => <tr key={x.e.id}><td style={td}>{i + 1}</td><td style={td}>{who(x)}{(x.st || x.e.staffName) && <span style={{ color: "#777" }}> (مرافق{x.sr ? ` — ${STAFF_ROLE[x.sr]}` : x.e.staffRole ? ` — ${x.e.staffRole}` : ""})</span>}</td><td style={td}>{shirt(x.e.playerId)}</td><td style={td}>{name(x.e.clubId)}</td><td style={td} dir="ltr">{x.card ?? ""}</td><td style={td}>{x.e.minute != null ? `${x.e.minute}'` : "—"}</td><td style={td}>{x.e.note ?? ""}</td></tr>)}</tbody></table>}

        <h2 style={h2}>حالات الطرد ({sendoffs.length})</h2>
        {sendoffs.length === 0 ? <p>لا حالات طرد.</p> : <table style={tbl}><thead><tr><th style={th}>#</th><th style={th}>الاسم</th><th style={th}>ر.غ</th><th style={th}>الفريق</th><th style={th}>رقم البطاقة</th><th style={th}>الدقيقة</th><th style={th}>السبب</th></tr></thead>
          <tbody>{sendoffs.map((x, i) => <tr key={x.e.id}><td style={td}>{i + 1}</td><td style={td}>{who(x)}</td><td style={td}>{shirt(x.e.playerId)}</td><td style={td}>{name(x.e.clubId)}</td><td style={td} dir="ltr">{x.card ?? ""}</td><td style={td}>{x.e.minute != null ? `${x.e.minute}'` : "—"}</td><td style={td}>{x.e.type === "SECOND_YELLOW" ? "إنذار ثانٍ" : ""}{x.e.note ? `${x.e.type === "SECOND_YELLOW" ? " — " : ""}${x.e.note}` : ""}</td></tr>)}</tbody></table>}

        <h2 style={h2}>التبديلات ({subs.length})</h2>
        {subs.length === 0 ? <p>لا تبديلات.</p> : <table style={tbl}><thead><tr><th style={th}>#</th><th style={th}>الفريق</th><th style={th}>اللاعب الداخل</th><th style={th}>ر.غ</th><th style={th}>اللاعب الخارج</th><th style={th}>ر.غ</th><th style={th}>الدقيقة</th></tr></thead>
          <tbody>{subs.map(({ i, o }, k) => { const e = (i ?? o)!.e; return <tr key={e.id}><td style={td}>{k + 1}</td><td style={td}>{name(e.clubId)}</td><td style={td}>{i ? who(i) : "—"}</td><td style={td}>{i ? shirt(i.e.playerId) : ""}</td><td style={td}>{o ? who(o) : "—"}</td><td style={td}>{o ? shirt(o.e.playerId) : ""}</td><td style={td}>{e.minute != null ? `${e.minute}'` : "—"}</td></tr>; })}</tbody></table>}

        <h2 style={h2}>هيئة التحكيم</h2>
        <table style={tbl}><thead><tr><th style={th}>الصفة</th><th style={th}>الاسم</th><th style={th}>الدرجة</th></tr></thead>
          <tbody>{crew.sort((a, b) => ["REFEREE", "AR1", "AR2", "FOURTH", "VAR", "COMMISSIONER", "REF_OBSERVER"].indexOf(a.a.role) - ["REFEREE", "AR1", "AR2", "FOURTH", "VAR", "COMMISSIONER", "REF_OBSERVER"].indexOf(b.a.role))
            .map((x) => <tr key={x.a.id}><td style={td}>{ASSIGN_ROLE[x.a.role]}</td><td style={td}>{x.name}</td><td style={td}>{x.grade && x.grade !== "UNSET" ? OFFICIAL_GRADE[x.grade] : "—"}</td></tr>)}</tbody></table>

        {extra.length > 0 && (<>
          <h2 style={h2}>ملاحظات الحكم</h2>
          <table style={tbl}><tbody>{extra.map((x) => <Row key={x.id} k={x.label} v={<span style={{ whiteSpace: "pre-wrap", fontWeight: 400 }}>{A[x.id]}</span>} />)}</tbody></table>
        </>)}

        <div style={{ ...box, marginTop: 16, display: "flex", justifyContent: "space-between", fontSize: ".88rem" }}>
          <div>معدّ التقرير: <strong>{ref?.name ?? "—"}</strong> (حكم الساحة)</div>
          <div>حالة التقرير: <strong>{REPORT_STATUS[m.reportStatus]?.[0] ?? m.reportStatus}</strong></div>
          <div>تاريخ الإرسال: <strong>{m.reportSubmittedAt ? fmtDateTime(m.reportSubmittedAt) : "لم يُرسل"}</strong></div>
        </div>
      </div>
    </div>
  );
}
