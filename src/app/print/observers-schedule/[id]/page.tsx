import { redirect } from "next/navigation";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { matches, clubs, competitions, competitionStages, stageTeams, assignments, officials, seasons, settings, roundDecisions } from "@/db/schema";
import { inScopeComp } from "@/lib/scope";
import { getCurrentUser } from "@/lib/auth";
import { OBSERVER_ROLES } from "@/lib/labels";
import { weekName, groupName } from "@/lib/decisions";
import { PrintButton } from "@/components/Client";

const TZ = "Africa/Tripoli";
const dayOf = (d: Date) => d.toLocaleDateString("ar-LY", { weekday: "long", timeZone: TZ });
const dateOf = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ }).replace(/-/g, "/");
const timeOf = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ });

/** جدول تكليف المراقبين لجولة (ومجموعة) — بنفس صيغة تعميم لجنة المسابقات لفروع الاتحاد */
export default async function ObserversSchedule({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await getCurrentUser();
  if (!u?.can("comp.view")) redirect("/denied");
  const id = Number((await params).id);
  if (!u.isOfficial && !(await inScopeComp(u, id))) redirect("/denied");
  const sp = await searchParams;
  const [c] = await db.select().from(competitions).where(eq(competitions.id, id));
  if (!c) redirect("/denied");
  const [season] = await db.select().from(seasons).where(eq(seasons.id, c.seasonId));
  const stages = await db.select().from(competitionStages).where(eq(competitionStages.competitionId, id)).orderBy(asc(competitionStages.seq));
  const st = stages.find((x) => x.id === Number(sp.stage)) ?? stages[0];
  const round = Number(sp.round) || 1;
  const group = sp.group || null;
  const H = alias(clubs, "h"), A = alias(clubs, "a");
  const ms = await db.select({ m: matches, home: H.name, away: A.name }).from(matches)
    .innerJoin(H, eq(H.id, matches.homeClubId)).innerJoin(A, eq(A.id, matches.awayClubId))
    .where(and(eq(matches.competitionId, id), st ? eq(matches.stageId, st.id) : undefined, eq(matches.round, round), group ? eq(matches.groupName, group) : undefined))
    .orderBy(asc(matches.kickoff), asc(matches.id));
  const obs = ms.length ? await db.select({ mid: assignments.matchId, name: officials.fullName, status: assignments.status }).from(assignments)
    .innerJoin(officials, eq(officials.id, assignments.officialId))
    .where(and(inArray(assignments.matchId, ms.map((x) => x.m.id)), inArray(assignments.role, OBSERVER_ROLES as ("COMMISSIONER" | "REF_OBSERVER")[]))) : [];
  const obsOf = (mid: number) => obs.filter((o) => o.mid === mid && o.status !== "DECLINED").map((o) => o.name).join(" / ");

  // الذهاب/الإياب
  let leg = "";
  if (st && st.format !== "KNOCKOUT" && st.legs === 2) {
    const n = (await db.select({ id: stageTeams.id }).from(stageTeams).where(and(eq(stageTeams.stageId, st.id), group ? eq(stageTeams.groupName, group) : undefined))).length;
    const perLeg = n % 2 ? n : n - 1;
    leg = perLeg > 0 && round > perLeg ? "الإياب" : "الذهاب";
  }
  const set = Object.fromEntries((await db.select().from(settings).where(inArray(settings.key, ["decision_signer_name", "decision_signer_title"]))).map((s) => [s.key, s.value]));
  // التوقيع: من الإعدادات، وإلا من آخر قرار جولة للمسابقة
  const [lastDec] = await db.select({ c: roundDecisions.content }).from(roundDecisions).where(eq(roundDecisions.competitionId, id)).orderBy(desc(roundDecisions.id)).limit(1);
  const signer = set.decision_signer_name || lastDec?.c.signerName || "";
  const signerTitle = set.decision_signer_title || lastDec?.c.signerTitle || "رئيس لجنة تنظيم المسابقات";
  const notes = [...new Set(ms.map((x) => x.m.notes?.trim()).filter(Boolean))] as string[];
  const oneNote = notes.length === 1 && ms.every((x) => x.m.notes?.trim() === notes[0]);
  const today = dateOf(new Date());
  const seasonTxt = (season?.name ?? "").replace(/\s*[-/]\s*/, "/");

  return (
    <div className="print-root">
      <style>{CSS}</style>
      <div className="print-toolbar no-print">
        <span className="muted" style={{ fontSize: ".85rem" }}>يمكنك الضغط على الرقم الإشاري والتاريخ والملاحظة لتعديلها قبل الطباعة</span>
        <PrintButton />
      </div>
      <div className="sheet os">
        <div className="os-band"><i /><i /><i /></div>
        <header className="os-head">
          <div className="os-fed">
            <b>الاتحاد الليبي لكرة القدم</b>
            <span>لجنة تنظيم المسابقات</span>
            <small>Libyan Football Federation — Competitions Organizing Committee</small>
          </div>
          <img src="/img/logo-256.png" alt="" />
        </header>
        <div className="os-ref">
          <div>الرقم الإشاري: <span contentEditable suppressContentEditableWarning className="os-edit">ل ت م / ...... / {new Date().getFullYear()}م</span></div>
          <div>التاريخ: <span contentEditable suppressContentEditableWarning className="os-edit">{today}م</span></div>
        </div>

        <div className="os-to">السادة المحترمين / رؤساء فروع الاتحاد</div>
        <div className="os-salam">السلام عليكم ورحمة الله وبركاته</div>
        <p className="os-intro">
          نفيدكم بتكليف السادة المراقبين لجدول مباريات <b>{st?.format === "KNOCKOUT" ? `الدور ${round}` : weekName(round)}</b>{leg && <> لمرحلة <b>{leg}</b></>}
          {group && <> لفرق <b>({groupName(group)})</b></>} ضمن مسابقة <b>{c.name}</b> للموسم الرياضي <b>{seasonTxt}م</b> على النحو التالي: -
        </p>

        <table className="os-t">
          <thead><tr><th style={{ width: 34 }}>ت</th><th style={{ width: 150 }}>اليوم والتاريخ</th><th colSpan={3}>الفريقان المتباريان</th><th>الملعب</th><th style={{ width: 70 }}>التوقيت</th><th>المراقب</th>{!oneNote && notes.length > 0 && <th>ملاحظة</th>}</tr></thead>
          <tbody>
            {ms.length === 0 && <tr><td colSpan={9} style={{ padding: 20 }}>لا مباريات في هذه الجولة</td></tr>}
            {ms.map(({ m, home, away }, i) => {
              const k = m.kickoff ? new Date(m.kickoff) : null;
              return (
                <tr key={m.id}>
                  <td className="n">{i + 1}</td>
                  <td className="day">{k ? <><b>{dayOf(k)}</b> <span dir="ltr">{dateOf(k)}</span>م</> : "—"}</td>
                  <td className="tm h">{home}</td><td className="vs">VS</td><td className="tm a">{away}</td>
                  <td>{m.venue ?? "—"}</td>
                  <td className="time" dir="ltr">{k ? timeOf(k) : "—"}</td>
                  <td className="obs">{obsOf(m.id) || <span className="miss">لم يُكلَّف</span>}</td>
                  {!oneNote && notes.length > 0 && <td className="nt">{m.notes ?? ""}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>

        <p className="os-rule">على السادة أطقم التحكيم والمراقبين التقيد بالمواعيد المحددة من انطلاق المباراة والتواجد في الملعب قبل ساعتين من بداية المباراة على الأقل، والالتزام بتسليم التقارير قبل 24 ساعة من موعد انتهاء المباراة كحد أقصى.</p>
        {(oneNote || notes.length === 0) && (
          <p className="os-note"><b>ملاحظة:</b> <span contentEditable suppressContentEditableWarning className="os-edit">{oneNote ? (/جميع|كل/.test(notes[0]) ? notes[0] : `جميع المباريات ${notes[0].replace(/^تقام/, "تقام")}`) : "......"}</span></p>
        )}

        <div className="os-foot">
          <div className="os-cc">
            <b>صورة إلى:</b>
            <ul>{["رئيس مجلس الإدارة", "الأمين العام", "لجنة الحكام العامة", "وزارة الداخلية", "شركة المنشآت الرياضية", "وسائل الإعلام", "ملف الدوري"].map((x) => <li key={x}>{x}.</li>)}</ul>
          </div>
          <div className="os-sign">
            <b>{signer}</b>
            <span>{signerTitle}</span>
          </div>
        </div>
        <div className="os-band bottom"><i /><i /><i /></div>
      </div>
    </div>
  );
}

const CSS = `
@page { size: A4 landscape; margin: 10mm; }
.sheet.os { width: 277mm; min-height: 0; padding: 6mm 9mm; box-sizing: border-box; position: relative; font-family: "Cairo", system-ui, sans-serif; color: #1d1d1b; background: #fff;
  background-image: radial-gradient(circle at 50% 55%, rgba(201,162,39,.06), transparent 45%); }
.os-band { display: flex; flex-direction: column; height: 6px; margin: -6mm -9mm 3mm; }
.os-band.bottom { margin: 3mm -9mm -6mm; }
.os-band i { flex: 1; } .os-band i:nth-child(1) { background: #e7000b; } .os-band i:nth-child(2) { background: #000; } .os-band i:nth-child(3) { background: #239e46; }
.os-head { display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #c9a227; padding-bottom: 6px; }
.os-head img { height: 64px; }
.os-fed { display: flex; flex-direction: column; line-height: 1.5; }
.os-fed b { font-size: 19px; } .os-fed span { font-size: 15px; font-weight: 700; color: #3d6326; } .os-fed small { font-size: 10.5px; color: #777; direction: ltr; text-align: right; }
.os-ref { display: flex; justify-content: space-between; margin-top: 6px; font-size: 13px; font-weight: 700; }
.os-edit { border-bottom: 1px dotted #bbb; padding: 0 4px; outline: none; }
.os-edit:focus { background: #fff8e1; }
.os-to { text-align: center; font-size: 19px; font-weight: 800; margin-top: 6px; }
.os-salam { text-align: center; font-size: 16px; font-weight: 700; color: #3d6326; margin: 2px 0 6px; }
.os-intro { font-size: 15px; line-height: 1.9; margin: 0 0 8px; }
.os-t { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 14.5px; border: 1.5px solid #3d6326; border-radius: 10px; overflow: hidden; }
.os-t thead th { background: linear-gradient(180deg, #4c7a30, #3d6326); color: #fff; padding: 8px 6px; font-weight: 700; border-left: 1px solid rgba(255,255,255,.25); }
.os-t thead th:last-child { border-left: 0; }
.os-t td { padding: 5px 6px; text-align: center; border-top: 1px solid #dfe6d6; }
.os-t tbody tr:nth-child(even) td { background: #f6f8f2; }
.os-t td.n { font-weight: 800; color: #3d6326; }
.os-t td.day b { color: #8a6a12; }
.os-t td.tm { font-weight: 800; font-size: 15.5px; }
.os-t td.tm.h { text-align: left; } .os-t td.tm.a { text-align: right; }
.os-t td.vs { width: 34px; color: #c9a227; font-weight: 800; font-size: 12px; }
.os-t td.time { font-weight: 800; font-size: 16px; }
.os-t td.obs { font-weight: 800; color: #1f3b8a; }
.os-t td.nt { font-size: 12px; color: #555; }
.os-t .miss { color: #b45309; font-weight: 600; font-size: 12px; }
.os-rule { font-size: 13px; line-height: 1.7; margin: 8px 0 2px; font-weight: 600; }
.os-note { font-size: 15px; margin: 4px 0; } .os-note b { color: #b91c1c; }
.os-note .os-edit { font-weight: 800; }
.os-foot { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 4px; }
.os-cc { font-size: 10px; color: #555; } .os-cc ul { margin: 2px 0 0; padding-inline-start: 14px; line-height: 1.45; columns: 2; column-gap: 18px; }
.os-sign { text-align: center; display: flex; flex-direction: column; gap: 4px; min-width: 240px; padding-bottom: 6px; }
.os-sign b { font-size: 16px; } .os-sign span { font-size: 14px; font-weight: 700; }
@media print { .sheet.os { box-shadow: none; margin: 0 !important; width: 100%; page-break-after: avoid; } .print-root { padding: 0 !important; } }
`;
