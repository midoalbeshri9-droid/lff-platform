import { notFound, redirect } from "next/navigation";
import { eq, desc, and, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { players, registrations, clubs, seasons, ageCategories, contracts, suspensions, matchSquads, matchEvents, matches, competitions } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { inScopePlayer } from "@/lib/scope";
import { REG_STATUS, REG_TYPE, PRO_LEVEL, POSITION } from "@/lib/labels";
import { fmtDate, money } from "@/lib/util";
import { fileUrl } from "@/lib/storage";
import { PrintButton } from "@/components/Client";

export const metadata = { title: "بطاقة اللاعب" };

const CONTRACT_ST: Record<string, string> = { DRAFT: "مسودة", SUBMITTED: "بانتظار الاعتماد", RETURNED: "مُعاد للنادي", ACTIVE: "ساري", EXPIRED: "منتهٍ", TERMINATED: "مُنهى", REJECTED: "مرفوض" };

/** بطاقة اللاعب: بياناته وتاريخ قيده وعقوده وإيقافاته ومشاركاته — للطباعة */
export default async function PlayerCard({ params }: { params: Promise<{ id: string }> }) {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  const id = Number((await params).id);
  if (u.isClub || !u.can("reg.view") || !(await inScopePlayer(u, id))) redirect("/denied");
  const [p] = await db.select().from(players).where(eq(players.id, id));
  if (!p) notFound();
  const fc = alias(clubs, "fc");
  const [regs, cons, susp, apps, evs] = await Promise.all([
    db.select({ r: registrations, club: clubs.name, from: fc.name, season: seasons.name, start: seasons.startDate, cat: ageCategories.name }).from(registrations)
      .innerJoin(clubs, eq(clubs.id, registrations.clubId)).innerJoin(seasons, eq(seasons.id, registrations.seasonId))
      .leftJoin(fc, eq(fc.id, registrations.fromClubId)).leftJoin(ageCategories, eq(ageCategories.id, registrations.categoryId))
      .where(and(eq(registrations.playerId, id), inArray(registrations.status, ["APPROVED", "EXPIRED", "TRANSFERRED", "SUBMITTED"]))).orderBy(desc(seasons.startDate), desc(registrations.id)),
    db.select({ c: contracts, club: clubs.name }).from(contracts).innerJoin(clubs, eq(clubs.id, contracts.clubId))
      .where(and(eq(contracts.playerId, id), inArray(contracts.status, ["ACTIVE", "EXPIRED", "TERMINATED", "SUBMITTED"]))).orderBy(desc(contracts.startDate)),
    db.select({ s: suspensions, comp: competitions.name }).from(suspensions).leftJoin(competitions, eq(competitions.id, suspensions.competitionId))
      .where(eq(suspensions.playerId, id)).orderBy(desc(suspensions.startDate)),
    db.select({ season: seasons.name, comp: competitions.name, club: clubs.name, n: sql<number>`count(*)::int`, starts: sql<number>`sum(case when ${matchSquads.isStarter} then 1 else 0 end)::int` })
      .from(matchSquads).innerJoin(matches, eq(matches.id, matchSquads.matchId)).innerJoin(competitions, eq(competitions.id, matches.competitionId))
      .innerJoin(seasons, eq(seasons.id, competitions.seasonId)).innerJoin(clubs, eq(clubs.id, matchSquads.clubId))
      .where(and(eq(matchSquads.playerId, id), eq(matches.reportStatus, "APPROVED"))).groupBy(seasons.name, seasons.startDate, competitions.name, clubs.name).orderBy(desc(seasons.startDate)),
    db.select({ comp: competitions.name, type: matchEvents.type, n: sql<number>`count(*)::int` }).from(matchEvents)
      .innerJoin(matches, eq(matches.id, matchEvents.matchId)).innerJoin(competitions, eq(competitions.id, matches.competitionId))
      .where(and(eq(matchEvents.playerId, id), eq(matches.reportStatus, "APPROVED"))).groupBy(competitions.name, matchEvents.type),
  ]);
  const ev = (comp: string, t: string[]) => evs.filter((e) => e.comp === comp && t.includes(e.type)).reduce((s, e) => s + e.n, 0);
  const cur = regs.find((x) => x.r.status === "APPROVED");
  const Row = ({ k, v }: { k: string; v: React.ReactNode }) => <tr><th>{k}</th><td>{v || "—"}</td></tr>;
  return (
    <div className="print-root">
      <style>{`
        @media print { @page { size: A4 portrait; margin: 10mm; } }
        .pc { padding: 12mm 14mm !important; font-size: .86rem; }
        .pc h3 { margin: 12px 0 5px; font-size: .98rem; border-bottom: 2px solid var(--lff-gold); padding-bottom: 2px; }
        .pc .sheet-footer { position: static; margin-top: 16px; }
        .pc .top { display: grid; grid-template-columns: 34mm 1fr 1fr; gap: 10px; align-items: start; }
        .pc .ph { width: 34mm; height: 42mm; object-fit: cover; border: 1px solid #999; }
        .pc .kv { width: 100%; border-collapse: collapse; }
        .pc .kv th { text-align: right; width: 40%; color: #555; font-weight: 600; padding: 2px 4px; }
        .pc .kv td { font-weight: 700; padding: 2px 4px; }
        .pc table.g { width: 100%; border-collapse: collapse; }
        .pc table.g th, .pc table.g td { border: 1px solid #aaa; padding: 3px 5px; text-align: center; }
        .pc table.g th { background: #f0eee6; }
        .pc .muted { color: #777; }
      `}</style>
      <div className="print-toolbar no-print"><PrintButton /></div>
      <div className="sheet pc">
        <div className="letterhead">
          <div className="ar">الاتحاد الليبي لكرة القدم<br /><span style={{ fontWeight: 500 }}>لجنة أوضاع اللاعبين وانتقالاتهم</span></div>
          <img src="/img/logo-256.png" alt="" />
          <div className="en">Libyan Football Federation<br /><span style={{ fontWeight: 500 }}>Players Status Committee</span></div>
        </div>
        <h1 className="doc-title">بطاقة بيانات لاعب</h1>
        <div className="top">
          <div>{p.photoKey ? <img className="ph" src={fileUrl(p.photoKey)!} alt="" /> : <div className="ph" />}</div>
          <table className="kv"><tbody>
            <Row k="الاسم" v={p.fullName} />
            <Row k="الاسم بالإنجليزية" v={p.fullNameEn} />
            <Row k="تاريخ الميلاد" v={fmtDate(p.dateOfBirth)} />
            <Row k="مكان الميلاد" v={p.placeOfBirth} />
            <Row k="الجنسية" v={p.nationality} />
            <Row k="المركز" v={p.position ? POSITION[p.position] ?? p.position : null} />
          </tbody></table>
          <table className="kv"><tbody>
            <Row k="رقم البطاقة" v={p.cardNo && <span dir="ltr">{p.cardNo}</span>} />
            <Row k="FIFA ID" v={p.fifaId && <span dir="ltr">{p.fifaId}</span>} />
            <Row k="الرقم الوطني" v={p.nationalId && <span dir="ltr">{p.nationalId}</span>} />
            <Row k="الصفة" v={PRO_LEVEL[p.professionalLevel] ?? p.professionalLevel} />
            <Row k="النادي الحالي" v={cur ? `${cur.club}${cur.cat ? ` — ${cur.cat}` : ""}` : null} />
            <Row k="الموسم" v={cur?.season} />
          </tbody></table>
        </div>

        <h3>تاريخ القيد والانتقالات ({regs.length})</h3>
        {regs.length === 0 ? <p className="muted">لا يوجد قيد</p> : (
          <table className="g"><thead><tr><th>الموسم</th><th>النادي</th><th>الفئة</th><th>النوع</th><th>من نادي</th><th>الغلالة</th><th>الحالة</th></tr></thead>
            <tbody>{regs.map(({ r, club, from, season, cat }) => (
              <tr key={r.id}><td>{season}</td><td>{club}</td><td>{cat ?? "—"}</td><td>{REG_TYPE[r.type] ?? r.type}</td><td>{from ?? r.prevClubName ?? "—"}</td><td>{r.shirtNumber ?? ""}</td><td>{REG_STATUS[r.status]?.[0] ?? r.status}</td></tr>))}</tbody></table>)}

        <h3>العقود ({cons.length})</h3>
        {cons.length === 0 ? <p className="muted">لا توجد عقود</p> : (
          <table className="g"><thead><tr><th>رقم العقد</th><th>النوع</th><th>النادي</th><th>من</th><th>إلى</th><th>القيمة</th><th>الحالة</th></tr></thead>
            <tbody>{cons.map(({ c, club }) => (
              <tr key={c.id}><td dir="ltr">{c.number ?? "—"}</td><td>{c.kind === "LOAN" ? "إعارة" : "احتراف"}</td><td>{club}</td><td>{fmtDate(c.startDate)}</td><td>{fmtDate(c.endDate)}</td>
                <td>{Number(c.totalValue) > 0 ? (c.currency === "LYD" ? money(c.totalValue) : `${Number(c.totalValue).toLocaleString("en")} ${c.currency}`) : "—"}</td><td>{CONTRACT_ST[c.status] ?? c.status}</td></tr>))}</tbody></table>)}

        <h3>المشاركات والأهداف والبطاقات</h3>
        {apps.length === 0 ? <p className="muted">لا توجد مشاركات في مباريات معتمدة</p> : (
          <table className="g"><thead><tr><th>الموسم</th><th>المسابقة</th><th>النادي</th><th>مباريات</th><th>أساسي</th><th>أهداف</th><th>إنذارات</th><th>طرد</th></tr></thead>
            <tbody>{apps.map((a, i) => (
              <tr key={i}><td>{a.season}</td><td>{a.comp}</td><td>{a.club}</td><td>{a.n}</td><td>{a.starts}</td><td>{ev(a.comp, ["GOAL", "PENALTY_GOAL"]) || ""}</td><td>{ev(a.comp, ["YELLOW"]) || ""}</td><td>{ev(a.comp, ["RED", "SECOND_YELLOW"]) || ""}</td></tr>))}</tbody></table>)}

        <h3>الإيقافات ({susp.length})</h3>
        {susp.length === 0 ? <p className="muted">لا توجد إيقافات</p> : (
          <table className="g"><thead><tr><th>السبب</th><th>المسابقة</th><th>من</th><th>إلى / المباريات</th><th>الحالة</th></tr></thead>
            <tbody>{susp.map(({ s, comp }) => (
              <tr key={s.id}><td style={{ textAlign: "right" }}>{s.reason}</td><td>{comp ?? "—"}</td><td>{fmtDate(s.startDate)}</td>
                <td>{s.matchesTotal ? `${s.matchesServed}/${s.matchesTotal} مباريات` : s.endDate ? fmtDate(s.endDate) : "—"}</td><td>{s.isLifted ? "مرفوع" : "قائم"}</td></tr>))}</tbody></table>)}

        <div className="sheet-footer"><span>بطاقة بيانات لاعب — {p.fullName}</span><span>تاريخ الطباعة: {fmtDate(new Date())}</span></div>
      </div>
    </div>
  );
}
