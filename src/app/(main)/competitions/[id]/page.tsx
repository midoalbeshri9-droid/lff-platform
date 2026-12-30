import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq, desc, asc, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { competitions, competitionTeams, clubs, matches, seasons, ageCategories, suspensions, players, matchEvents, registrations, competitionSquads, stageTeams, divisions, stadiums } from "@/db/schema";
import { sql } from "drizzle-orm";
import { SquadListForm } from "@/components/SquadList";
import { POSITION } from "@/lib/labels";
import { scopeOf, clubIn, compIn, officialIn, regIn, guardPage, inScopeClub, inScopeComp, inScopeMatch, inScopePlayer, inScopeReg, inScopeOfficial, inScopeSanction, inScopeStaff } from "@/lib/scope";
import { requireUser } from "@/lib/auth";
import { standings, topScorers } from "@/lib/competition";
import { competitionFootprint } from "@/lib/compDelete";
import { allStadiums } from "@/lib/stadiums";
import { ensureStages, knockoutRounds, thirdPlaceTie, STAGE_FORMAT, STAGE_STATUS, CARRY_POINTS, KO_PAIRING, TIE_DECIDER, type Stage } from "@/lib/stages";
import { GROUP_LETTERS, pickQualifiers } from "@/lib/competitionPure";
import { COMP_TYPE, COMP_STATUS, MATCH_STATUS, REPORT_STATUS, TIEBREAK } from "@/lib/labels";
import { fmtDateTime, toLocalInput } from "@/lib/util";
import { PageHead, Flash, Badge, Empty, Field, Options, type SP } from "@/components/ui";
import { Submit, CheckAll } from "@/components/Client";
import { roundDecisions } from "@/db/schema";
import { createDecision } from "../decisions/actions";
import { fmtDate } from "@/lib/util";
import { appUrl } from "@/lib/tokens";
import {
  saveCompetition, setCompetitionStatus, setCompetitionPublic, saveSponsors, addTeams, removeTeam, makeFixtures, clearFixtures, saveMatch, bulkSchedule,
  addStage, saveStage, deleteStage, stageAddTeams, stageRemoveTeam, stageDraw, stageRegionGroups, stageSaveGroups, stageQualify, stageNextRound, stageManualPairs, deleteCompetition,
} from "../actions";

export default async function Competition({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const u = await requireUser("comp.view");
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const sp = await searchParams;
  const tab = sp.tab ?? "fixtures";
  const [c] = await db.select().from(competitions).where(eq(competitions.id, id));
  if (!c) notFound();
  guardPage(await inScopeComp(u, id));
  const sc = await scopeOf(u);
  const [season] = await db.select().from(seasons).where(eq(seasons.id, c.seasonId));
  const teams = await db.select({ t: competitionTeams, club: clubs }).from(competitionTeams).innerJoin(clubs, eq(clubs.id, competitionTeams.clubId))
    .where(eq(competitionTeams.competitionId, id)).orderBy(competitionTeams.groupName, clubs.name);
  const manage = u.can("comp.manage");
  const stages = await ensureStages(id);
  const current = stages.find((x) => x.status === "ACTIVE") ?? stages.find((x) => x.status !== "DONE") ?? stages[stages.length - 1];
  const stage = stages.find((x) => x.id === Number(sp.stage)) ?? current;
  const tabs: [string, string][] = [["fixtures", "الجدول والمباريات"], ["table", stages.some((x) => x.format === "KNOCKOUT") ? "الترتيب والأدوار" : "الترتيب"], ["stages", `المراحل (${stages.length})`], ["decisions", "قرارات الجولات"], ["scorers", "الهدافون"], ["discipline", "الإيقافات"], ["fairplay", "اللعب النظيف"],
    ...(c.squadListMax != null ? [["squads", "قوائم الموسم"] as [string, string]] : []), ["teams", `الفرق (${teams.length})`], ["settings", "الإعدادات"]];

  return (
    <>
      <PageHead title={c.name} sub={<>{season.name} — {stages.map((x) => x.name).join(" ← ")} — <Badge v={COMP_STATUS[c.status]} /></>} crumbs={[["المسابقات", "/competitions"], [c.name]]}
        actions={<>
          <Link className="btn btn-light btn-sm" href={`/print/round/${id}`} target="_blank">📊 التقرير الأسبوعي للجولة</Link>
          {c.isPublic && <Link className="btn btn-light btn-sm" href={`/league/${id}`} target="_blank">🌐 الصفحة العامة</Link>}
          {manage && <form action={setCompetitionPublic}><input type="hidden" name="id" value={id} /><input type="hidden" name="on" value={c.isPublic ? "0" : "1"} />
            <Submit className="btn btn-light btn-sm" confirm={c.isPublic ? "إخفاء المسابقة من الموقع العام؟" : "نشر الترتيب والنتائج والهدافين والقرارات الصادرة في الموقع العام (بدون تسجيل دخول)؟"}>{c.isPublic ? "🔒 إخفاء من الموقع العام" : "🌐 نشر في الموقع العام"}</Submit></form>}
          {manage && (
          <form action={setCompetitionStatus} className="row">
            <input type="hidden" name="id" value={id} />
            <select name="status" defaultValue={c.status} style={{ width: "auto" }}>{Object.entries(COMP_STATUS).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select>
            <Submit className="btn btn-light btn-sm">تحديث الحالة</Submit>
          </form>
        )}</>} />
      <Flash sp={sp} />
      <p className="no-print" style={{ margin: "0 0 .5rem" }}><a className="btn btn-light btn-sm" href={`/api/export/fcms-fixtures?competition=${id}`}>⬇ تصدير المباريات لـ FIFA FCMS (CSV)</a></p>
      {manage && (
        <details className="box card">
          <summary>🏷 شعارات الرعاة على ورقة المباراة {c.sponsorHeaderKey || c.sponsorFooterKey ? "✓" : ""}</summary>
          <form action={saveSponsors} className="form f3 mt">
            <input type="hidden" name="id" value={id} />
            <Field label="أعلى الورقة (نسبة 2:1، 300×150 على الأقل)"><input type="file" name="header" accept="image/*" />{c.sponsorHeaderKey && <label className="check"><input type="checkbox" name="clear_header" /> إزالة الحالي</label>}</Field>
            <Field label="أسفل الورقة"><input type="file" name="footer" accept="image/*" />{c.sponsorFooterKey && <label className="check"><input type="checkbox" name="clear_footer" /> إزالة الحالي</label>}</Field>
            <div className="full"><Submit className="btn btn-light">حفظ</Submit></div>
          </form>
        </details>
      )}
      {c.isPublic && manage && (
        <details className="box card">
          <summary>🧩 نوافذ للتضمين في موقع الاتحاد (Widgets)</summary>
          <p className="muted" style={{ fontSize: ".85rem" }}>انسخ الكود والصقه في صفحة بموقع الاتحاد أو أي موقع إخباري؛ يتحدث تلقائيًا من المنظومة.</p>
          {([["table", "الترتيب", 520], ["fixtures", "المباريات والنتائج", 600], ["scorers", "الهدافون", 420]] as const).map(([k, l, h]) => (
            <div key={k} style={{ marginBottom: 10 }}>
              <strong>{l}</strong> — <a href={`/league/widget/${id}?show=${k}`} target="_blank">معاينة</a>
              <textarea readOnly dir="ltr" rows={2} style={{ width: "100%", fontSize: ".8rem" }} value={`<iframe src="${appUrl()}/league/widget/${id}?show=${k}" width="100%" height="${h}" style="border:0" loading="lazy" title="${l}"></iframe>`} />
            </div>
          ))}
        </details>
      )}
      <nav className="lg-tabs comp-tabs">{tabs.map(([k, l]) => <Link key={k} href={`?tab=${k}`} className={tab === k ? "on" : ""}>{l}</Link>)}</nav>
      {tab === "fixtures" && <Fixtures id={id} manage={manage} teams={teams} stages={stages} stage={stage} round={sp.round} edit={sp.edit === "1"} />}
      {tab === "table" && <Table id={id} stages={stages} stage={stage} />}
      {tab === "stages" && <Stages id={id} manage={manage} stages={stages} stage={stage} teams={teams} />}
      {tab === "decisions" && <Decisions id={id} stages={stages} stage={stage} manage={manage} />}
      {tab === "scorers" && <Scorers id={id} />}
      {tab === "discipline" && <Discipline id={id} />}
      {tab === "fairplay" && <FairPlay id={id} />}
      {tab === "squads" && c.squadListMax != null && <Squads c={c} teams={teams} clubId={sp.club ? Number(sp.club) : teams[0]?.club.id} canEdit={u.can("comp.lineups")} />}
      {tab === "teams" && <Teams id={id} manage={manage} teams={teams} groups={stages[0]?.format === "GROUPS"} divisionId={sc?.divisionId ?? null} />}
      {tab === "settings" && <Settings c={c} manage={manage} federation={!sc} />}
      {tab === "settings" && u.role === "ADMIN" && <DangerZone c={c} />}
    </>
  );
}

function StageTabs({ stages, stage, tab, only }: { stages: Stage[]; stage: Stage; tab: string; only?: (s: Stage) => boolean }) {
  const list = only ? stages.filter(only) : stages;
  if (list.length < 2) return null;
  return <div className="lg-rounds stage-pills">{list.map((x) => <Link key={x.id} href={`?tab=${tab}&stage=${x.id}`} className={x.id === stage.id ? "on" : ""}>{x.seq}. {x.name}</Link>)}</div>;
}

async function Fixtures({ id, manage, teams, stages, stage, round, edit }: { id: number; manage: boolean; teams: { club: { id: number; name: string } }[]; stages: Stage[]; stage: Stage; round?: string; edit?: boolean }) {
  const h = alias(clubs, "h"), a = alias(clubs, "a");
  const ms = await db.select({ m: matches, home: h.name, away: a.name }).from(matches).innerJoin(h, eq(h.id, matches.homeClubId)).innerJoin(a, eq(a.id, matches.awayClubId))
    .where(and(eq(matches.competitionId, id), eq(matches.stageId, stage.id))).orderBy(asc(matches.round), asc(matches.tieNo), asc(matches.leg), asc(matches.kickoff), asc(matches.id));
  const rounds = [...new Set(ms.map((x) => x.m.round))];
  const ko = stage.format === "KNOCKOUT" ? await knockoutRounds(stage.id) : [];
  const sts = await allStadiums();
  const roundTitle = (r: number) => (stage.format === "KNOCKOUT" ? ko.find((x) => x.round === r)?.name ?? `الدور ${r}` : `الجولة ${r}`);
  // الجولة المعروضة: المطلوبة، وإلا أقرب جولة فيها مباراة لم تُلعب، وإلا آخر جولة
  const cur = round && rounds.includes(Number(round)) ? Number(round) : (ms.find((x) => x.m.status === "SCHEDULED" || x.m.status === "POSTPONED")?.m.round ?? rounds[rounds.length - 1]);
  const list = ms.filter((x) => x.m.round === cur);
  const groupsIn = [...new Set(list.map((x) => x.m.groupName ?? ""))];
  const qs = (extra: string) => `?tab=fixtures&stage=${stage.id}${extra}`;
  return (
    <>
      <StageTabs stages={stages} stage={stage} tab="fixtures" />
      {manage && (
        <div className="card row">
          {ms.length === 0 ? (
            <form action={makeFixtures}><input type="hidden" name="id" value={id} /><input type="hidden" name="stageId" value={stage.id} />
              <Submit confirm={`إنشاء جدول «${stage.name}» تلقائيًا؟`}>⚙ إنشاء جدول {stage.name}</Submit></form>
          ) : (
            <form action={clearFixtures}><input type="hidden" name="id" value={id} /><input type="hidden" name="stageId" value={stage.id} />
              <Submit className="btn btn-ghost" confirm={`حذف كل مباريات «${stage.name}»؟`}>حذف جدول المرحلة</Submit></form>
          )}
          <details className="box" style={{ flex: 1, margin: 0 }}>
            <summary>+ مباراة يدوية في {stage.name}</summary>
            <form action={saveMatch} className="form f3 mt">
              <input type="hidden" name="competitionId" value={id} />
              <input type="hidden" name="stageId" value={stage.id} />
              <Field label="المضيف"><select name="homeClubId">{teams.map((t) => <option key={t.club.id} value={t.club.id}>{t.club.name}</option>)}</select></Field>
              <Field label="الضيف"><select name="awayClubId">{teams.map((t) => <option key={t.club.id} value={t.club.id}>{t.club.name}</option>)}</select></Field>
              <Field label={stage.format === "KNOCKOUT" ? "الدور" : "الجولة"}><input type="number" name="round" defaultValue={1} /></Field>
              {stage.format === "GROUPS" && <Field label="المجموعة"><input type="text" name="groupName" placeholder="أ" /></Field>}
              {stage.format === "KNOCKOUT" && <>
                <Field label="رقم المواجهة" hint="الذهاب والإياب بالرقم نفسه"><input type="number" name="tieNo" /></Field>
                <Field label="المباراة"><select name="leg"><option value="1">الذهاب / مباراة واحدة</option><option value="2">الإياب</option></select></Field>
              </>}
              <Field label="الموعد"><input type="datetime-local" name="kickoff" /></Field>
              <Field label="الملعب"><input type="text" name="venue" list="stadiums-list" /></Field>
              <div className="full"><Submit>إضافة</Submit></div>
            </form>
          </details>
          <Link className="btn btn-light" href={`/print/fixtures/${id}`} target="_blank">🖨 طباعة الجدول</Link>
        </div>
      )}
      <datalist id="stadiums-list">{sts.filter((x) => x.status !== "CLOSED").map((x) => <option key={x.id} value={x.name}>{x.city ?? ""}</option>)}</datalist>
      {ms.length === 0 ? <div className="card"><Empty>لم يُنشأ جدول هذه المرحلة بعد{stage.format !== "LEAGUE" && " — جهّز الفرق والمجموعات من تبويب «المراحل»"}</Empty></div> : (
        <>
          <div className="lg-rounds">{rounds.map((r) => <Link key={r} href={qs(`&round=${r}${edit ? "&edit=1" : ""}`)} className={r === cur ? "on" : ""}>{roundTitle(r)}</Link>)}</div>
          <div className="row" style={{ justifyContent: "space-between", margin: "4px 0 10px" }}>
            <h2 className="lg-h2" style={{ margin: 0 }}>{roundTitle(cur)} <small className="muted" style={{ fontWeight: 400, fontSize: ".85rem" }}>— {list.length} مباراة، اعتُمد منها {list.filter((x) => x.m.status === "PLAYED" || x.m.status === "FORFEIT").length}</small></h2>
            {manage && (edit
              ? <Link className="btn btn-sm btn-light" href={qs(`&round=${cur}`)}>✓ إنهاء التعديل</Link>
              : <Link className="btn btn-sm btn-light" href={qs(`&round=${cur}&edit=1`)}>✏️ تعديل المواعيد والملاعب</Link>)}
          </div>
          {manage && edit ? (
            <form action={bulkSchedule}>
              <input type="hidden" name="competitionId" value={id} />
              <div className="lg-box"><div className="lg-scroll"><table className="lg-t">
                <thead><tr><th className="tm">المباراة</th><th>الموعد</th><th>الملعب</th><th>الحالة</th></tr></thead>
                <tbody>{list.map(({ m, home, away }) => (
                  <tr key={m.id}>
                    <td className="tm">{home} × {away}{m.groupName && <span className="b b-gray" style={{ marginInlineStart: 6 }}>{m.groupName}</span>}</td>
                    <td>{m.reportStatus === "NONE" ? <><input type="hidden" name="mid" value={m.id} /><input type="datetime-local" name={`k_${m.id}`} defaultValue={toLocalInput(m.kickoff)} /></> : fmtDateTime(m.kickoff)}</td>
                    <td>{m.reportStatus === "NONE" ? <input type="text" list="stadiums-list" name={`v_${m.id}`} defaultValue={m.venue ?? ""} placeholder="الملعب" /> : m.venue}</td>
                    <td><Badge v={MATCH_STATUS[m.status]} /></td>
                  </tr>))}</tbody>
              </table></div>
                <p className="muted" style={{ fontSize: ".8rem", margin: "8px 0 0" }}>المباريات التي بدأ تقريرها لا تُعدَّل من هنا — افتح صفحة المباراة.</p>
                <div className="mt"><Submit>💾 حفظ المواعيد والملاعب</Submit></div>
              </div>
            </form>
          ) : groupsIn.map((g) => (
            <section key={g}>
              <div className="row" style={{ justifyContent: "space-between", margin: "10px 0 8px" }}>
                {groupsIn.length > 1 ? <h3 className="lg-h3" style={{ margin: 0 }}>{g ? `المجموعة ${g}` : "مباريات أخرى"}</h3> : <span />}
                <Link className="btn btn-sm btn-light" target="_blank" href={`/print/observers-schedule/${id}?stage=${stage.id}&round=${cur}${g ? `&group=${encodeURIComponent(g)}` : ""}`}>🖨 جدول المراقبين{g && groupsIn.length > 1 ? ` (${g})` : ""}</Link>
              </div>
              <div className="lg-matches">{list.filter((x) => (x.m.groupName ?? "") === g).map(({ m, home, away }) => {
                const played = m.status === "PLAYED" || m.status === "FORFEIT";
                return (
                  <Link key={m.id} href={`/matches/${m.id}`} className="lg-m comp-m">
                    <div className="lg-m-meta">{fmtDateTime(m.kickoff)}{m.venue ? ` — ${m.venue}` : ""}{m.tieNo != null ? ` — مواجهة ${m.tieNo}${m.leg === 2 ? " (إياب)" : ""}` : ""}</div>
                    <div className="lg-m-row">
                      <span className="t h">{home}</span>
                      <span className={`s ${played ? "" : "pending"}`}>{played ? <span dir="ltr">{m.awayScore} - {m.homeScore}</span> : m.status === "POSTPONED" ? "مؤجلة" : m.status === "CANCELLED" ? "ملغاة" : "—"}</span>
                      <span className="t a">{away}</span>
                    </div>
                    {m.homePens != null && <div className="lg-m-note">ركلات الترجيح: <span dir="ltr">{m.awayPens} - {m.homePens}</span></div>}
                    <div className="comp-m-foot"><Badge v={MATCH_STATUS[m.status]} />{m.reportStatus !== "NONE" && <Badge v={REPORT_STATUS[m.reportStatus]} />}<span className="comp-m-go">التفاصيل ←</span></div>
                  </Link>);
              })}</div>
            </section>
          ))}
        </>
      )}
    </>
  );
}

async function Table({ id, stages, stage }: { id: number; stages: Stage[]; stage: Stage }) {
  return (
    <>
      <StageTabs stages={stages} stage={stage} tab="table" />
      {stage.format === "KNOCKOUT" ? <Bracket stage={stage} /> : <StageTable id={id} stage={stage} />}
    </>
  );
}

async function StageTable({ id, stage }: { id: number; stage: Stage }) {
  const rows = await standings(id, stage.id);
  const groups = [...new Set(rows.map((r) => r.group ?? ""))];
  const q = stage.qualifyPerGroup ?? 0;
  const bestIds = new Set(stage.format === "GROUPS" && stage.qualifyBest ? pickQualifiers(rows, q, stage.qualifyBest).filter((x) => x.seed === q + 1).map((x) => x.clubId) : []);
  const anyCarry = rows.some((r) => r.carried);
  return (
    <>
      <div className="row no-print" style={{ marginBottom: ".6rem" }}>
        <Link className="btn btn-light btn-sm" href={`/print/standings/${id}?stage=${stage.id}`} target="_blank">🖨 طباعة الترتيب</Link>
        {q > 0 && <span className="muted">المظلل: مراكز التأهل ({q} من {stage.format === "GROUPS" ? "كل مجموعة" : "الترتيب"}{bestIds.size ? ` + أفضل ${stage.qualifyBest} من المركز ${q + 1} — بإطار` : ""})</span>}
        {(stage.pointsWin != null || stage.pointsDraw != null) && <span className="muted">نقاط المرحلة: الفوز {stage.pointsWin ?? "—"} — التعادل {stage.pointsDraw ?? "—"}</span>}
      </div>
      {rows.length === 0 && <div className="card"><Empty>لا فرق في هذه المرحلة بعد</Empty></div>}
      <div className={groups.length > 1 ? "lg-two" : ""}>{groups.map((g) => (
        <div key={g} className="lg-box">
          {g && <h3 className="lg-h3">المجموعة {g}</h3>}
          <div className="lg-scroll"><table className="lg-t">
            <thead><tr><th>#</th><th className="tm">الفريق</th><th>لعب</th><th>فاز</th><th>تعادل</th><th>خسر</th><th>له</th><th>عليه</th><th>الفارق</th>{anyCarry && <th>مرحّل</th>}<th>النقاط</th></tr></thead>
            <tbody>{rows.filter((r) => (r.group ?? "") === g).map((r, i) => (
              <tr key={r.clubId} className={i < q ? "q" : ""} style={bestIds.has(r.clubId) ? { outline: "2px dashed var(--lff-gold, #c9a227)" } : undefined}>
                <td>{i + 1}</td>
                <td className="tm">{r.name}{r.deducted ? <small className="ded"> (−{r.deducted})</small> : null}{r.playoff && <span className="b b-amber" style={{ marginInlineStart: 6 }} title="تساوٍ تام وفق م24 — تُجرى مباراة فاصلة">فاصلة</span>}</td>
                <td>{r.p}</td><td>{r.w}</td><td>{r.d}</td><td>{r.l}</td><td>{r.gf}</td><td>{r.ga}</td><td dir="ltr">{r.gd > 0 ? "+" : ""}{r.gd}</td>{anyCarry && <td>{r.carried || ""}</td>}<td className="pts">{r.pts}</td>
              </tr>))}</tbody>
          </table></div>
        </div>))}</div>
      {rows.some((r) => r.deducted) && <p className="muted" style={{ fontSize: ".8rem" }}>(−ن) نقاط مخصومة بقرار.</p>}
    </>
  );
}

async function Bracket({ stage }: { stage: Stage }) {
  const rounds = await knockoutRounds(stage.id);
  const third = await thirdPlaceTie(stage.id);
  const names = new Map((await db.select({ id: clubs.id, name: clubs.name }).from(clubs)).map((x) => [x.id, x.name]));
  if (!rounds.length) return <div className="card"><Empty>لم تُنشأ مواجهات خروج المغلوب بعد</Empty></div>;
  const last = rounds[rounds.length - 1];
  const champion = last.ties.length === 1 ? last.ties[0].winner : null;
  return (
    <>
      {champion && <div className="alert ok" style={{ fontSize: "1.1rem" }}>🏆 البطل: <strong>{names.get(champion)}</strong>{third?.winner ? <> — 🥉 الثالث: <strong>{names.get(third.winner)}</strong></> : null}</div>}
      <p className="muted" style={{ fontSize: ".85rem" }}>حسم التعادل: {TIE_DECIDER[stage.tieDecider]}{stage.finalVenue ? ` — النهائي على ملعب ${stage.finalVenue}` : ""}</p>
      <div className="bracket">
        {rounds.map((r) => (
          <div key={r.round} className="card bracket-col">
            <h3>{r.name}</h3>
            {r.ties.map((t) => {
              const sum = (club: number) => t.legs.reduce((acc, m) => acc + (m.homeScore == null ? 0 : m.homeClubId === club ? m.homeScore : m.awayScore ?? 0), 0);
              const played = t.legs.some((m) => m.homeScore != null);
              const pens = t.legs.find((m) => m.homePens != null);
              return (
                <div key={t.tieNo} className="tie">
                  {[t.a, t.b].map((club) => (
                    <div key={club} className={`tie-team ${t.winner === club ? "win" : t.winner ? "lose" : ""}`}>
                      <span>{names.get(club)}</span><strong className="num">{played ? sum(club) : ""}</strong>
                    </div>
                  ))}
                  <div className="tie-meta">
                    {t.legs.map((m) => <Link key={m.id} href={`/matches/${m.id}`}>{t.legs.length > 1 ? (m.leg === 2 ? "الإياب" : "الذهاب") : "المباراة"}{m.homeScore != null ? ` ${m.homeScore}-${m.awayScore}` : ""}</Link>)}
                    {pens && <span>ترجيح {pens.homeClubId === t.a ? `${pens.homePens}-${pens.awayPens}` : `${pens.awayPens}-${pens.homePens}`}</span>}
                    {!t.winner && played && <span className="b b-amber">لم تُحسم</span>}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        {third && (
          <div className="card bracket-col"><h3>المركز الثالث</h3>
            <div className="tie">
              {[third.a, third.b].map((club) => <div key={club} className={`tie-team ${third.winner === club ? "win" : third.winner ? "lose" : ""}`}><span>{names.get(club)}</span><strong className="num">{third.legs[0].homeScore != null ? (third.legs[0].homeClubId === club ? third.legs[0].homeScore : third.legs[0].awayScore) : ""}</strong></div>)}
              <div className="tie-meta"><Link href={`/matches/${third.legs[0].id}`}>المباراة</Link>{third.legs[0].homePens != null && <span>ترجيح {third.legs[0].homePens}-{third.legs[0].awayPens}</span>}</div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

async function Stages({ id, manage, stages, stage, teams }: { id: number; manage: boolean; stages: Stage[]; stage: Stage; teams: { club: { id: number; name: string } }[] }) {
  const st = await db.select({ t: stageTeams, name: clubs.name, region: clubs.region }).from(stageTeams).innerJoin(clubs, eq(clubs.id, stageTeams.clubId)).where(eq(stageTeams.stageId, stage.id)).orderBy(stageTeams.groupName, stageTeams.fromGroup, stageTeams.seed, clubs.name);
  const counts = await db.select({ stageId: matches.stageId, n: sql<number>`count(*)::int`, done: sql<number>`sum(case when ${matches.status} in ('PLAYED','FORFEIT') then 1 else 0 end)::int` })
    .from(matches).where(eq(matches.competitionId, id)).groupBy(matches.stageId);
  const tcounts = await db.select({ stageId: stageTeams.stageId, n: sql<number>`count(*)::int` }).from(stageTeams)
    .where(sql`${stageTeams.stageId} in (select "competition_stages"."id" from "competition_stages" where "competition_stages"."competition_id" = ${id})`).groupBy(stageTeams.stageId);
  const mc = counts.find((x) => x.stageId === stage.id);
  const scheduled = (mc?.n ?? 0) > 0;
  const next = stages.find((x) => x.seq === stage.seq + 1);
  const inStage = new Set(st.map((x) => x.t.clubId));
  const groupsUsed = [...new Set(st.map((x) => x.t.groupName).filter(Boolean))] as string[];
  const letters = GROUP_LETTERS.slice(0, Math.max(stage.groupsCount ?? 2, groupsUsed.length, 2));
  return (
    <>
      <div className="stage-flow">
        {stages.map((x, i) => {
          const c = counts.find((k) => k.stageId === x.id), t = tcounts.find((k) => k.stageId === x.id);
          return (
            <span key={x.id} style={{ display: "contents" }}>
              {i > 0 && <span className="stage-arrow">←</span>}
              <Link href={`?tab=stages&stage=${x.id}`} className={`card stage-card ${x.id === stage.id ? "active" : ""}`}>
                <div className="muted">المرحلة {x.seq}</div>
                <strong>{x.name}</strong>
                <div>{STAGE_FORMAT[x.format]}{x.format === "GROUPS" && x.groupsCount ? ` (${x.groupsCount})` : ""} — <Badge v={STAGE_STATUS[x.status]} /></div>
                <div className="muted">{t?.n ?? 0} فريق — {c?.done ?? 0}/{c?.n ?? 0} مباراة</div>
                <div className="muted" style={{ fontSize: ".75rem" }}>{stageSummary(x)}</div>
              </Link>
            </span>
          );
        })}
        {manage && (
          <details className="card stage-card add">
            <summary>+ إضافة مرحلة</summary>
            <form action={addStage} className="form mt">
              <input type="hidden" name="id" value={id} />
              <StageFields />
              <Submit>إضافة</Submit>
            </form>
          </details>
        )}
      </div>

      <datalist id="stadiums-list">{(await db.select({ name: stadiums.name, city: stadiums.city }).from(stadiums).orderBy(stadiums.name)).map((x) => <option key={x.name} value={x.name}>{x.city ?? ""}</option>)}</datalist>
      <div className="grid g2">
        <div className="card table-wrap">
          <h3>فرق «{stage.name}» ({st.length})</h3>
          {st.length === 0 ? <Empty>{stage.seq > 1 ? "تُضاف الفرق تلقائيًا عند تأهيلها من المرحلة السابقة، أو أضفها يدويًا" : "أضف الفرق من تبويب «الفرق»"}</Empty> : stage.format === "GROUPS" && (scheduled || !manage) ? (
            <div className="lg-two">{[...new Set(st.map((x) => x.t.groupName ?? ""))].map((g) => (
              <div key={g} className="lg-box" style={{ marginBottom: 0 }}>
                <h3 className="lg-h3">{g ? `المجموعة ${g}` : "بدون مجموعة"} <small className="muted">({st.filter((x) => (x.t.groupName ?? "") === g).length})</small></h3>
                <ol style={{ margin: 0, paddingInlineStart: 22, lineHeight: 2 }}>{st.filter((x) => (x.t.groupName ?? "") === g).map(({ t, name, region }) => (
                  <li key={t.clubId}><strong>{name}</strong>{region && <span className="muted" style={{ fontSize: ".8rem", marginInlineStart: 6 }}>{region}</span>}</li>
                ))}</ol>
              </div>))}</div>
          ) : (
            <form action={stageSaveGroups}>
              <input type="hidden" name="stageId" value={stage.id} />
              <table className="t"><tbody>{st.map(({ t, name, region }) => (
                <tr key={t.clubId}>
                  <td><strong>{name}</strong>{region && <span className="muted" style={{ fontSize: ".8rem", marginInlineStart: 6 }}>{region}</span>}{t.seed != null && <span className="b b-gray" style={{ marginInlineStart: 6 }}>{t.fromGroup ? `${t.fromGroup}${t.seed}` : `#${t.seed}`}</span>}</td>
                  <td>{stage.format === "GROUPS" && (manage && !scheduled ? (
                    <><input type="hidden" name="team" value={t.clubId} />
                      <select name={`g_${t.clubId}`} defaultValue={t.groupName ?? ""} style={{ width: "auto" }}><option value="">— المجموعة —</option>{letters.map((g) => <option key={g} value={g}>المجموعة {g}</option>)}</select></>
                  ) : t.groupName && `المجموعة ${t.groupName}`)}</td>
                  <td>{manage && !scheduled && <button formAction={stageRemoveTeam} name="clubId" value={t.clubId} className="btn btn-sm btn-ghost">حذف</button>}</td>
                </tr>
              ))}</tbody></table>
              {manage && !scheduled && stage.format === "GROUPS" && <div className="mt"><Submit className="btn btn-light">💾 حفظ التوزيع اليدوي</Submit></div>}
            </form>
          )}
          {manage && !scheduled && (
            <details className="mt">
              <summary>+ إضافة فرق لهذه المرحلة يدويًا</summary>
              <form action={stageAddTeams} className="mt">
                <input type="hidden" name="stageId" value={stage.id} />
                <div className="chk-grid">{teams.filter((t) => !inStage.has(t.club.id)).map((t) => <label key={t.club.id} className="check"><input type="checkbox" name="club" value={t.club.id} /> {t.club.name}</label>)}</div>
                <div className="mt"><Submit className="btn btn-light">إضافة المحدد</Submit></div>
              </form>
            </details>
          )}
        </div>

        <div>
          {manage && (
            <div className="card">
              <h3>الإجراءات</h3>
              {stage.format === "GROUPS" && !scheduled && (
                <form action={stageDraw} className="row">
                  <input type="hidden" name="stageId" value={stage.id} />
                  <Field label="عدد المجموعات"><input type="number" name="groupsCount" min={2} max={12} defaultValue={stage.groupsCount ?? 2} style={{ width: 90 }} /></Field>
                  <Submit className="btn btn-light" confirm="قرعة عشوائية لتوزيع الفرق على المجموعات؟ (يلغي التوزيع الحالي)">🎲 قرعة المجموعات</Submit>
                </form>
              )}
              {stage.format === "GROUPS" && !scheduled && (
                <form action={stageRegionGroups} className="row mt">
                  <input type="hidden" name="stageId" value={stage.id} />
                  <Submit className="btn btn-light" confirm="توزيع الفرق على المجموعات بحيث تكون كل منطقة مجموعة؟ (يلغي التوزيع الحالي)">🗺 مجموعة لكل منطقة</Submit>
                  <span className="muted" style={{ fontSize: ".8rem" }}>تُحدَّد منطقة النادي من الإدارة ← الأندية</span>
                </form>
              )}
              {stage.format === "KNOCKOUT" && !scheduled && stage.koPairing === "MANUAL" && st.length >= 2 && (
                <form action={stageManualPairs} className="mt">
                  <input type="hidden" name="stageId" value={stage.id} />
                  <strong>المواجهات يدويًا</strong>
                  <table className="t"><tbody>{Array.from({ length: Math.floor(st.length / 2) }, (_, i) => (
                    <tr key={i}><td className="num">{i + 1}</td>
                      {["a", "b"].map((side) => <td key={side}><select name={`${side}_${i}`} defaultValue=""><option value="">— {side === "a" ? "الأرض" : "الضيف"} —</option>{st.map((x) => <option key={x.t.clubId} value={x.t.clubId}>{x.name}{x.t.fromGroup ? ` (${x.t.fromGroup}${x.t.seed})` : ""}</option>)}</select></td>)}</tr>
                  ))}</tbody></table>
                  <Submit confirm="إنشاء مباريات الدور الأول بهذه المواجهات؟">⚙ إنشاء المواجهات</Submit>
                </form>
              )}
              <div className="row mt">
                {!scheduled && !(stage.format === "KNOCKOUT" && stage.koPairing === "MANUAL") ? (
                  <form action={makeFixtures}><input type="hidden" name="id" value={id} /><input type="hidden" name="stageId" value={stage.id} />
                    <Submit confirm={`إنشاء جدول «${stage.name}»؟`}>⚙ إنشاء جدول المرحلة</Submit></form>
                ) : scheduled && (
                  <form action={clearFixtures}><input type="hidden" name="id" value={id} /><input type="hidden" name="stageId" value={stage.id} />
                    <Submit className="btn btn-ghost" confirm="حذف كل مباريات المرحلة؟">حذف جدول المرحلة</Submit></form>
                )}
                {scheduled && <Link className="btn btn-light" href={`?tab=fixtures&stage=${stage.id}`}>المباريات والمواعيد</Link>}
              </div>
              {stage.format === "KNOCKOUT" && scheduled && (
                <form action={stageNextRound} className="mt">
                  <input type="hidden" name="stageId" value={stage.id} />
                  <Submit className="btn" confirm="إنشاء الدور التالي من الفائزين (أو إعلان البطل إن كان النهائي محسومًا)؟">⏭ إنشاء الدور التالي / إعلان البطل</Submit>
                  <p className="muted" style={{ fontSize: ".8rem" }}>يُحسب الفائز بمجموع المباراتين، وعند التعادل بركلات الترجيح المسجلة في صفحة آخر مباراة.</p>
                </form>
              )}
              {stage.format !== "KNOCKOUT" && next && (
                <form action={stageQualify} className="row mt">
                  <input type="hidden" name="stageId" value={stage.id} />
                  <Field label={`المتأهلون من ${stage.format === "GROUPS" ? "كل مجموعة" : "الترتيب"}`}><input type="number" name="perGroup" min={1} defaultValue={stage.qualifyPerGroup ?? 2} style={{ width: 90 }} /></Field>
                  {stage.format === "GROUPS" && <Field label="+ أفضل أصحاب المركز التالي"><input type="number" name="best" min={0} defaultValue={stage.qualifyBest ?? 0} style={{ width: 90 }} /></Field>}
                  <Submit confirm={`تأهيل الأوائل إلى «${next.name}»؟ تُعتبر هذه المرحلة منتهية.${next.carryPoints !== "NONE" ? ` (${CARRY_POINTS[next.carryPoints]})` : ""}`}>✅ تأهيل إلى «{next.name}»</Submit>
                </form>
              )}
            </div>
          )}
          {manage && (
            <details className="card">
              <summary>إعدادات المرحلة</summary>
              <form action={saveStage} className="form mt">
                <input type="hidden" name="stageId" value={stage.id} />
                <StageFields s={stage} />
                <div className="row"><Submit>حفظ</Submit>
                  {!scheduled && stages.length > 1 && <button formAction={deleteStage} className="btn btn-ghost">حذف المرحلة</button>}</div>
              </form>
            </details>
          )}
        </div>
      </div>
    </>
  );
}

function stageSummary(x: Stage) {
  const p: string[] = [];
  if (x.pointsWin != null || x.pointsDraw != null) p.push(`النقاط ${x.pointsWin ?? "—"}/${x.pointsDraw ?? "—"}`);
  if (x.resetYellows) p.push("تصفير الإنذارات");
  if (x.carryPoints !== "NONE") p.push(x.carryPoints === "FULL" ? "ترحيل كامل" : "ترحيل النصف");
  if (x.format !== "KNOCKOUT" && x.qualifyPerGroup) p.push(`يتأهل ${x.qualifyPerGroup}${x.qualifyBest ? ` + أفضل ${x.qualifyBest}` : ""}`);
  if (x.format === "KNOCKOUT") {
    p.push(x.koPairing === "DRAW" ? "قرعة" : x.koPairing === "MANUAL" ? "إقران يدوي" : x.koPairing === "RANK" ? "حسب المركز" : "بالتصنيف");
    p.push(x.tieDecider === "PENS" ? "ترجيح مباشر" : "إضافي + ترجيح");
    if (x.thirdPlace) p.push("مباراة الثالث");
    if (x.finalVenue) p.push(`النهائي: ${x.finalVenue}`);
  }
  return p.join(" · ");
}

function StageFields({ s }: { s?: Stage }) {
  return (
    <div className="form f2">
      <Field label="اسم المرحلة"><input type="text" name="name" defaultValue={s?.name ?? ""} placeholder="مثال: سداسي التتويج" required /></Field>
      <Field label="النظام"><select name="format" defaultValue={s?.format ?? "LEAGUE"}><Options map={STAGE_FORMAT} /></select></Field>
      <Field label="الأدوار / المباريات" hint="دوري ومجموعات: 1 أو 2 دور — خروج المغلوب: 1 مباراة أو 2 ذهاب وإياب"><input type="number" name="legs" min={1} max={4} defaultValue={s?.legs ?? 2} /></Field>
      <Field label="النهائي (خروج المغلوب)"><select name="finalLegs" defaultValue={s?.finalLegs ?? 1}><option value="1">مباراة واحدة</option><option value="2">ذهاب وإياب</option></select></Field>
      <Field label="عدد المجموعات"><input type="number" name="groupsCount" min={2} max={12} defaultValue={s?.groupsCount ?? ""} /></Field>
      <Field label="المتأهلون للمرحلة التالية" hint="من كل مجموعة أو من الترتيب"><input type="number" name="qualifyPerGroup" min={1} defaultValue={s?.qualifyPerGroup ?? ""} /></Field>
      <Field label="متأهلون إضافيون من أفضل أصحاب المركز التالي" hint="المجموعات: مثل أفضل الثوالث — 0 أو فارغ = لا"><input type="number" name="qualifyBest" min={0} defaultValue={s?.qualifyBest ?? ""} /></Field>
      <Field label="نقاط الفوز في هذه المرحلة" hint="فارغ = نقاط المسابقة"><input type="number" name="pointsWin" min={0} max={10} defaultValue={s?.pointsWin ?? ""} /></Field>
      <Field label="نقاط التعادل في هذه المرحلة" hint="فارغ = نقاط المسابقة"><input type="number" name="pointsDraw" min={0} max={10} defaultValue={s?.pointsDraw ?? ""} /></Field>
      <label className="check full"><input type="checkbox" name="resetYellows" value="1" defaultChecked={s?.resetYellows} /> إلغاء إنذارات المراحل السابقة عند بدء هذه المرحلة (تبقى الإيقافات المستحقة)</label>
      <Field label="ترحيل نقاط المرحلة السابقة" hint="دوري/مجموعات — يُطبَّق عند تأهيل الفرق إلى هذه المرحلة"><select name="carryPoints" defaultValue={s?.carryPoints ?? "NONE"}><Options map={CARRY_POINTS} /></select></Field>
      <fieldset className="full box" style={{ padding: ".4rem .7rem" }}><legend style={{ fontSize: ".85rem" }}>خروج المغلوب</legend>
        <div className="form f2">
          <Field label="إقران المواجهات"><select name="koPairing" defaultValue={s?.koPairing ?? "SEEDED"}><Options map={KO_PAIRING} /></select></Field>
          <Field label="حسم التعادل"><select name="tieDecider" defaultValue={s?.tieDecider ?? "ET_PENS"}><Options map={TIE_DECIDER} /></select></Field>
          <Field label="ملعب محايد للنهائي" hint="فارغ = ملعب الفريق الأول"><input type="text" name="finalVenue" list="stadiums-list" defaultValue={s?.finalVenue ?? ""} /></Field>
          <label className="check" style={{ alignSelf: "end" }}><input type="checkbox" name="thirdPlace" value="1" defaultChecked={s?.thirdPlace} /> مباراة تحديد المركز الثالث</label>
        </div>
      </fieldset>
    </div>
  );
}

async function Scorers({ id }: { id: number }) {
  const rows = await topScorers(id, 30);
  return (
    <div className="card table-wrap">
      {rows.length === 0 ? <Empty>لا أهداف مسجلة بعد</Empty> : (
        <table className="t no-num"><thead><tr><th>#</th><th>اللاعب</th><th>النادي</th><th className="num">الأهداف</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={r.playerId}><td>{i + 1}</td><td><Link href={`/registration/players/${r.playerId}`}>{r.name}</Link></td><td>{r.club}</td><td className="num"><strong>{r.goals}</strong></td></tr>)}</tbody></table>
      )}
    </div>
  );
}

async function Discipline({ id }: { id: number }) {
  const rows = await db.select({ s: suspensions, name: players.fullName }).from(suspensions).innerJoin(players, eq(players.id, suspensions.playerId))
    .where(eq(suspensions.competitionId, id)).orderBy(desc(suspensions.id));
  return (
    <div className="card table-wrap">
      {rows.length === 0 ? <Empty>لا إيقافات في هذه المسابقة</Empty> : (
        <table className="t"><thead><tr><th>اللاعب</th><th>السبب</th><th>المباريات</th><th>الحالة</th><th>المباراة المصدر</th></tr></thead>
          <tbody>{rows.map(({ s, name }) => {
            const active = !s.isLifted && (s.matchesTotal ?? 0) > s.matchesServed;
            return <tr key={s.id} className={active ? "danger" : ""}><td><Link href={`/registration/players/${s.playerId}`}>{name}</Link></td><td>{s.reason}{s.isAutomatic && <span className="b b-gray">تلقائي</span>}</td>
              <td>{s.matchesServed} / {s.matchesTotal}</td><td>{s.isLifted ? "مرفوع" : active ? <span className="b b-red">ساري</span> : <span className="b b-green">قُضي</span>}</td>
              <td>{s.sourceMatchId && <Link href={`/matches/${s.sourceMatchId}`}>#{s.sourceMatchId}</Link>}</td></tr>;
          })}</tbody></table>
      )}
    </div>
  );
}

async function Teams({ id, manage, teams, groups, divisionId }: { id: number; manage: boolean; teams: { t: { groupName: string | null }; club: { id: number; name: string; city: string | null } }[]; groups: boolean; divisionId: number | null }) {
  const ids = teams.map((t) => t.club.id);
  // مدير الدرجة: أندية درجته فقط
  const others = await db.select({ id: clubs.id, name: clubs.name }).from(clubs).where(and(eq(clubs.isActive, true), divisionId ? eq(clubs.divisionId, divisionId) : undefined, ids.length ? notInArray(clubs.id, ids) : undefined)).orderBy(clubs.name);
  return (
    <div className="grid g2">
      <div className="card table-wrap">
        <h3>الفرق المشاركة</h3>
        <table className="t"><tbody>{teams.map(({ t, club }) => (
          <tr key={club.id}><td><strong>{club.name}</strong></td><td>{club.city}</td><td>{t.groupName && `المجموعة ${t.groupName}`}</td>
            <td>{manage && <form action={removeTeam}><input type="hidden" name="id" value={id} /><input type="hidden" name="clubId" value={club.id} /><Submit className="btn btn-sm btn-ghost" confirm="حذف الفريق؟">حذف</Submit></form>}</td></tr>
        ))}</tbody></table>
      </div>
      {manage && (
        <form action={addTeams} className="card">
          <h3>إضافة فرق</h3>
          <input type="hidden" name="id" value={id} />
          {groups && <Field label="المجموعة"><input type="text" name="groupName" placeholder="أ" /></Field>}
          <CheckAll name="club" />
          <div className="chk-grid mt">{others.map((c) => <label key={c.id} className="check"><input type="checkbox" name="club" value={c.id} /> {c.name}</label>)}</div>
          <div className="mt"><Submit>إضافة المحدد</Submit></div>
        </form>
      )}
    </div>
  );
}

async function Settings({ c, manage, federation }: { c: typeof competitions.$inferSelect; manage: boolean; federation: boolean }) {
  const dv = federation ? await db.select().from(divisions).orderBy(divisions.level) : [];
  const ss = await db.select().from(seasons).orderBy(desc(seasons.startDate));
  const cats = await db.select().from(ageCategories).orderBy(ageCategories.sortOrder);
  return (
    <form action={saveCompetition} className="card form f3">
      <input type="hidden" name="id" value={c.id} />
      <Field label="الاسم"><input type="text" name="name" defaultValue={c.name} required /></Field>
      {federation ? <Field label="الدرجة" hint="فارغ = مسابقة اتحادية"><select name="divisionId" defaultValue={c.divisionId ?? ""}><option value="">— اتحادية —</option>{dv.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field> : null}
      <Field label="الموسم"><select name="seasonId" defaultValue={c.seasonId}>{ss.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <Field label="النظام عند الإنشاء" hint="المراحل تُدار من تبويب «المراحل»"><select name="type" defaultValue={c.type}><Options map={COMP_TYPE} /></select></Field>
      <Field label="كسر التعادل في الترتيب"><select name="tiebreak" defaultValue={c.tiebreak}><Options map={TIEBREAK} /></select></Field>
      <Field label="الفئة العمرية"><select name="categoryId" defaultValue={c.categoryId ?? ""}><option value="">أكابر (مفتوحة)</option>{cats.filter((x) => x.maxAge != null).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label="الأدوار"><input type="number" name="legs" defaultValue={c.legs} /></Field>
      <Field label="تاريخ البداية"><input type="date" name="startDate" defaultValue={c.startDate ?? ""} /></Field>
      <Field label="نقاط الفوز"><input type="number" name="pointsWin" defaultValue={c.pointsWin} /></Field>
      <Field label="نقاط التعادل"><input type="number" name="pointsDraw" defaultValue={c.pointsDraw} /></Field>
      <Field label="الأجانب في قائمة المباراة"><input type="number" name="maxForeign" defaultValue={c.maxForeign ?? ""} placeholder="بلا حد" /></Field>
      <Field label="الأجانب داخل الملعب معًا"><input type="number" name="maxForeignOnPitch" defaultValue={c.maxForeignOnPitch ?? ""} placeholder="بلا حد" /></Field>
      <Field label="أقصى عمر للاعب" hint="الدوري الرديف: 23 (يُحسب بسنة الميلاد مقابل سنة بداية الموسم) — اتركه فارغًا بلا حد"><input type="number" name="maxPlayerAge" min={10} max={45} defaultValue={c.maxPlayerAge ?? ""} placeholder="بلا حد" /></Field>
      <Field label="المحترفون المسموح بهم في القائمة" hint="مثل الدوري الرديف: عدد اختياري من محترفي الأكابر، والباقي هواة — اتركه فارغًا بلا حد"><input type="number" name="maxPros" min={0} defaultValue={c.maxPros ?? ""} placeholder="بلا حد" /></Field>
      <Field label="قائمة الموسم (عدد اللاعبين)" hint="فارغ = غير مطلوبة"><input type="number" name="squadListMax" defaultValue={c.squadListMax ?? ""} /></Field>
      <Field label="مستويات الإنذارات" hint="مثال 3:1,5:2,7:3 (عند 3 إيقاف مباراة...) — فارغ = الحد الثابت"><input type="text" name="yellowRules" dir="ltr" defaultValue={c.yellowRules ?? ""} /></Field>
      <Field label="رسوم الاشتراك (د.ل)"><input type="number" step="0.01" name="entryFee" defaultValue={c.entryFee ?? ""} /></Field>
      <Field label="عدد لاعبي القائمة"><input type="number" name="squadMax" defaultValue={c.squadMax} /></Field>
      <Field label="الأساسيون"><input type="number" name="startersCount" defaultValue={c.startersCount} /></Field>
      <Field label="تراكم الإنذارات"><input type="number" name="yellowThreshold" defaultValue={c.yellowThreshold} /></Field>
      <Field label="إيقاف الطرد المباشر (مباريات)"><input type="number" name="redBanMatches" defaultValue={c.redBanMatches} /></Field>
      <Field label="التبديلات المسموحة" hint="م65: الكبار والشباب 3، الآمال 5"><input type="number" name="maxSubs" defaultValue={c.maxSubs} /></Field>
      <Field label="تبديل إضافي في الوقت الإضافي"><input type="number" name="maxSubsExtra" defaultValue={c.maxSubsExtra} /></Field>
      <Field label="لاعبو الفئة الأدنى في القائمة" hint="م69: 3 — فارغ = بلا حد"><input type="number" name="maxLowerCategory" defaultValue={c.maxLowerCategory ?? ""} /></Field>
      <Field label="حارس المرمى الأجنبي" hint="م71"><select name="noForeignGK" defaultValue={c.noForeignGK ? "1" : "0"}><option value="1">غير مسموح</option><option value="0">مسموح</option></select></Field>
      <Field label="النتيجة الاعتبارية للمتسبب" hint="م42 و43 و68: صفر - 2"><input type="number" name="forfeitGoals" min={1} defaultValue={c.forfeitGoals} /></Field>
      <Field label="ملاحظات" full><textarea name="notes" defaultValue={c.notes ?? ""} /></Field>
      {manage && <div className="full"><Submit>حفظ الإعدادات</Submit></div>}
    </form>
  );
}

async function FairPlay({ id }: { id: number }) {
  const rows = await db.select({
    club: clubs.name,
    y: sql<number>`sum(case when ${matchEvents.type} = 'YELLOW' then 1 else 0 end)::int`,
    r2: sql<number>`sum(case when ${matchEvents.type} = 'SECOND_YELLOW' then 1 else 0 end)::int`,
    r: sql<number>`sum(case when ${matchEvents.type} = 'RED' then 1 else 0 end)::int`,
  }).from(matchEvents).innerJoin(matches, eq(matches.id, matchEvents.matchId)).innerJoin(clubs, eq(clubs.id, matchEvents.clubId))
    .where(and(eq(matches.competitionId, id), eq(matches.reportStatus, "APPROVED"))).groupBy(clubs.name);
  const scored = rows.map((x) => ({ ...x, pts: x.y + x.r2 * 3 + x.r * 4 })).sort((a, b) => a.pts - b.pts);
  return (
    <div className="card table-wrap">
      <p className="muted">ترتيب اللعب النظيف: إنذار = 1، إنذار ثانٍ = 3، طرد مباشر = 4 (الأقل نقاطًا هو الأنظف).</p>
      {scored.length === 0 ? <Empty>لا بيانات بعد</Empty> : (
        <table className="t no-num"><thead><tr><th>#</th><th>النادي</th><th className="num">🟨</th><th className="num">🟨🟥</th><th className="num">🟥</th><th className="num">النقاط</th></tr></thead>
          <tbody>{scored.map((x, i) => <tr key={x.club}><td>{i + 1}</td><td><strong>{x.club}</strong></td><td className="num">{x.y}</td><td className="num">{x.r2}</td><td className="num">{x.r}</td><td className="num"><strong>{x.pts}</strong></td></tr>)}</tbody></table>
      )}
    </div>
  );
}

async function Squads({ c, teams, clubId, canEdit }: { c: typeof competitions.$inferSelect; teams: { club: { id: number; name: string } }[]; clubId?: number; canEdit: boolean }) {
  if (!clubId) return <div className="card"><Empty>لا فرق</Empty></div>;
  const regs = await db.select({ p: players, num: registrations.number, cat: ageCategories.name }).from(registrations).innerJoin(players, eq(players.id, registrations.playerId))
    .leftJoin(ageCategories, eq(ageCategories.id, registrations.categoryId))
    .where(and(eq(registrations.clubId, clubId), eq(registrations.seasonId, c.seasonId), eq(registrations.status, "APPROVED"))).orderBy(players.fullName);
  const chosen = new Set((await db.select().from(competitionSquads).where(and(eq(competitionSquads.competitionId, c.id), eq(competitionSquads.clubId, clubId)))).map((x) => x.playerId));
  return (
    <>
      <div className="tabs">{teams.map((t) => <Link key={t.club.id} href={`?tab=squads&club=${t.club.id}`} className={`tab ${t.club.id === clubId ? "active" : ""}`}>{t.club.name}</Link>)}</div>
      <SquadListForm competitionId={c.id} clubId={clubId} max={c.squadListMax!} maxForeign={c.maxForeign} readOnly={!canEdit}
        rows={regs.map((r) => ({ id: r.p.id, name: r.p.fullName, num: r.num, cat: r.cat, pos: POSITION[r.p.position], foreign: r.p.isForeign, checked: chosen.has(r.p.id) }))} />
    </>
  );
}

/** منطقة الخطر: حذف المسابقة نهائيًا (مدير المنظومة) */
async function DangerZone({ c }: { c: typeof competitions.$inferSelect }) {
  const { counts: n } = await competitionFootprint(c.id);
  const items: [string, number][] = [["فريقًا", n.teams], ["مباراة", n.matches], ["منها معتمدة النتيجة", n.played], ["حدثًا (أهداف، بطاقات، تبديلات)", n.events],
    ["تعيين حكام", n.assignments], ["تقييمًا", n.evaluations], ["عقوبة", n.sanctions], ["طعنًا", n.appeals], ["إيقافًا", n.suspensions], ["مستحقًا ماليًا", n.charges]];
  return (
    <div className="card" style={{ borderColor: "var(--red, #A92222)", borderWidth: 2, borderStyle: "solid" }}>
      <h3 className="danger-text">⚠ حذف المسابقة نهائيًا</h3>
      <p>يُحذف معها كل ما نتج عنها ولا يمكن التراجع:</p>
      <ul style={{ columns: 2, margin: ".3rem 0 .8rem" }}>{items.map(([l, v]) => <li key={l}><strong>{v}</strong> {l}</li>)}</ul>
      {n.payments > 0 ? (
        <div className="alert err">توجد {n.payments} دفعة مالية مسجلة على مستحقات هذه المسابقة — ألغِ الدفعات من المالية أولًا ثم احذف المسابقة.</div>
      ) : (
        <form action={deleteCompetition} className="form f2">
          <input type="hidden" name="id" value={c.id} />
          <Field label={`للتأكيد اكتب اسم المسابقة: «${c.name}»`}><input type="text" name="confirm" required autoComplete="off" /></Field>
          <div style={{ alignSelf: "end" }}><Submit className="btn btn-danger" confirm={`حذف «${c.name}» وكل بياناتها نهائيًا؟ لا يمكن التراجع.`}>🗑 حذف المسابقة نهائيًا</Submit></div>
        </form>
      )}
    </div>
  );
}

/** قرارات لجنة المسابقات لكل جولة (ولكل مجموعة) — والقرار التالي للجولة نفسها يشمل المباريات المؤجلة */
async function Decisions({ id, stages, stage, manage }: { id: number; stages: Stage[]; stage: Stage; manage: boolean }) {
  const ms = await db.select({ id: matches.id, round: matches.round, group: matches.groupName, status: matches.status, rs: matches.reportStatus, k: matches.kickoff })
    .from(matches).where(eq(matches.stageId, stage.id)).orderBy(matches.round);
  const ds = await db.select().from(roundDecisions).where(eq(roundDecisions.stageId, stage.id)).orderBy(roundDecisions.id);
  const keys = [...new Map(ms.map((m) => [`${m.round}|${m.group ?? ""}`, { round: m.round, group: m.group ?? "" }])).values()]
    .sort((a, b) => a.round - b.round || a.group.localeCompare(b.group, "ar"));
  const GN: Record<string, string> = { "أ": "الأولى", "ب": "الثانية", "ج": "الثالثة", "د": "الرابعة" };
  return (
    <>
      <StageTabs stages={stages} stage={stage} tab="decisions" />
      <div className="card table-wrap">
        <p className="muted" style={{ fontSize: ".85rem" }}>قرار اعتماد النتائج والإنذارات والعقوبات لكل جولة ولكل مجموعة — والمباريات المؤجلة يصدر لها قرار تالٍ للجولة نفسها. يُولَّد من بيانات المنظومة ويُعدَّل قبل الإصدار.</p>
        {keys.length === 0 ? <Empty>لا مباريات مجدولة في هذه المرحلة</Empty> : (
          <table className="t"><thead><tr><th>الجولة</th>{stage.format === "GROUPS" && <th>المجموعة</th>}<th>المباريات</th><th>لُعبت / اعتُمدت</th><th>القرارات</th><th></th></tr></thead>
            <tbody>{keys.map(({ round, group }) => {
              const rm = ms.filter((m) => m.round === round && (m.group ?? "") === group);
              const rd = ds.filter((d) => d.round === round && (d.groupName ?? "") === group);
              const covered = new Set(rd.flatMap((d) => d.matchIds ?? []));
              const pendingPlayed = rm.filter((m) => !covered.has(m.id) && ["PLAYED", "FORFEIT"].includes(m.status)).length;
              const canNew = manage && !rd.some((d) => d.status === "DRAFT") && (rd.length === 0 || pendingPlayed > 0);
              const played = rm.filter((m) => ["PLAYED", "FORFEIT"].includes(m.status)).length, approved = rm.filter((m) => m.rs === "APPROVED").length;
              return (
                <tr key={`${round}${group}`}><td>الأسبوع {round}</td>{stage.format === "GROUPS" && <td>{group ? `المجموعة ${GN[group] ?? group}` : "—"}</td>}<td className="num">{rm.length}</td><td className="num">{played} / {approved}</td>
                  <td>{rd.length === 0 ? <span className="muted">—</span> : rd.map((d) => (
                    <div key={d.id} className="row" style={{ gap: ".3rem", marginBottom: 2 }}>
                      {d.status === "ISSUED" ? <span className="b b-green">رقم ({d.number}) {fmtDate(d.issueDate)}</span> : <span className="b b-amber">مسودة</span>}
                      <span className="muted" style={{ fontSize: ".75rem" }}>{(d.matchIds ?? []).length} مباريات</span>
                      <Link className="btn btn-sm btn-light" href={`/competitions/decisions/${d.id}`}>{d.status === "ISSUED" || !manage ? "عرض" : "تعديل"}</Link>
                      <Link className="btn btn-sm btn-light" href={`/print/decision/${d.id}`} target="_blank">🖨</Link>
                    </div>))}</td>
                  <td>{canNew && <form action={createDecision}><input type="hidden" name="stageId" value={stage.id} /><input type="hidden" name="round" value={round} /><input type="hidden" name="group" value={group} />
                    <Submit className="btn btn-sm btn-gold" confirm={rd.length === 0 && approved < rm.length ? `لم تُعتمد كل مباريات الجولة (${approved} من ${rm.length}) — إعداد القرار الآن؟ يمكنك تحديثه لاحقًا.` : undefined}>{rd.length ? `📝 قرار المؤجلات (${pendingPlayed})` : "📝 إعداد القرار"}</Submit></form>}</td></tr>);
            })}</tbody></table>
        )}
      </div>
    </>
  );
}
