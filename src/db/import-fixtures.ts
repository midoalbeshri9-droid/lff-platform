// إدخال جداول مباريات أسابيع الدوري الممتاز من تعاميم لجنة المسابقات: إضافة المباريات غير الموجودة،
// وتحديث موعد/ملعب مباراة لم تُلعب (مثل المؤجلة)، وتعيين مراقب المباراة إن ورد في التعميم
// الفحص:   npx tsx --require ./scripts/no-server-only.cjs src/db/import-fixtures.ts check data/import/fixtures-w5-7.json data/fixtures-report.txt
// التنفيذ: ... apply ...
// آمن للتكرار: لا يكرر مباراة ولا تعيينًا، ولا يغيّر مباراة لُعبت أو اعتُمد تقريرها
import "dotenv/config";
import { readFileSync, writeFileSync } from "fs";
import { and, eq } from "drizzle-orm";
import * as s from "./schema";
import { db } from "./index";

type Mx = { date: string; time: string; home: string; away: string; venue: string; observer?: string | null; note?: string; postponed?: boolean };
type Week = { round: number; group: string; ref: string; matches: Mx[] };
const BY = "إدخال جداول مباريات لجنة المسابقات";
const COMP = "الدوري الليبي الممتاز";
const nc = (x: string) => x.replace(/^\s*(نادي|فريق|ملعب)\s+/, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, "").toLowerCase();
const words = (x: string) => x.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/عبد\s+/g, "عبد").replace(/ابو\s+/g, "ابو").replace(/يحيي/g, "يحي")
  .split(/\s+/).filter(Boolean).map((w) => w.replace(/^ال(?=..)/, "").replace(/^ا(?=س|ز)/, ""));
function lev1(a: string, b: string) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false;
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}
/** الاسم المختصر في التعميم (الاسم الأول + اللقب) ← الاسم الكامل في سجل المراقبين */
function findObserver(short: string, list: { id: number; name: string }[]) {
  const sw = words(short);
  const hits = list.filter((o) => { const ow = words(o.name); return ow[0] && lev1(ow[0], sw[0]) && sw.slice(1).every((w) => ow.slice(1).some((x) => lev1(x, w))); });
  return hits.length === 1 ? hits[0] : hits.length > 1 ? "AMBIG" : null;
}
const fmt = (d: Date | null) => (d ? new Date(d.getTime() + 2 * 3600e3).toISOString().slice(0, 16).replace("T", " ") : "—");

async function run(apply: boolean, file: string, reportFile: string) {
  const W = JSON.parse(readFileSync(file, "utf8")) as Week[];
  const out: string[] = [], warn: string[] = [];
  const [se] = await db.select().from(s.seasons).where(eq(s.seasons.isCurrent, true));
  const [c] = await db.select().from(s.competitions).where(and(eq(s.competitions.seasonId, se.id), eq(s.competitions.name, COMP)));
  if (!c) throw new Error("مسابقة الدوري الليبي الممتاز غير موجودة في الموسم الحالي");
  const st = await db.select().from(s.competitionStages).where(eq(s.competitionStages.competitionId, c.id)).orderBy(s.competitionStages.seq);
  const stage = st.find((x) => x.format === "GROUPS") ?? st[0];
  const clubs = await db.select({ id: s.clubs.id, name: s.clubs.name }).from(s.clubs);
  const club = (n: string) => clubs.find((x) => nc(x.name) === nc(n));
  const stadiums = await db.select().from(s.stadiums);
  const stad = (n: string) => stadiums.find((x) => nc(x.name) === nc(n));
  const obs = await db.select({ id: s.officials.id, name: s.officials.fullName }).from(s.officials).where(eq(s.officials.type, "COMMISSIONER"));
  const ms = await db.select().from(s.matches).where(eq(s.matches.stageId, stage.id));
  let nNew = 0, nMoved = 0, nSame = 0, nObs = 0;

  for (const w of W) {
    out.push("", `■ الأسبوع ${w.round} — المجموعة ${w.group === "أ" ? "الأولى" : "الثانية"} — ${w.ref}`);
    for (const m of w.matches) {
      const h = club(m.home), a = club(m.away);
      if (!h || !a) { warn.push(`${m.home} × ${m.away}: النادي «${!h ? m.home : m.away}» غير موجود في المنظومة`); continue; }
      const kick = new Date(`${m.date}T${m.time}:00+02:00`);
      let v = stad(m.venue);
      const label = `${m.date} ${m.time} ${m.home} × ${m.away} — ${v?.name ?? m.venue}${v ? "" : " (ملعب جديد يُضاف للسجل)"}`;
      // نفس الأسبوع (بأي ترتيب) ← نفس الأرض والضيف في المرحلة
      const pair = ms.filter((x) => (x.homeClubId === h.id && x.awayClubId === a.id) || (x.homeClubId === a.id && x.awayClubId === h.id));
      let mm = pair.find((x) => x.round === w.round) ?? pair.find((x) => x.homeClubId === h.id && x.awayClubId === a.id) ?? null;
      const line: string[] = [];
      if (!mm) {
        line.push("+ تُضاف للجدول"); nNew++;
        if (apply) {
          if (!v) { [v] = await db.insert(s.stadiums).values({ name: m.venue }).returning(); stadiums.push(v); }
          [mm] = await db.insert(s.matches).values({ competitionId: c.id, stageId: stage.id, round: w.round, groupName: w.group, homeClubId: h.id, awayClubId: a.id,
            kickoff: kick, venue: v.name, city: v.city, stadiumId: v.id, notes: m.note ?? null }).returning();
          ms.push(mm);
        }
      } else {
        if (mm.round !== w.round) warn.push(`${m.home} × ${m.away}: في التعميم الأسبوع ${w.round} وفي المنظومة الأسبوع ${mm.round}`);
        if (mm.homeClubId !== h.id) warn.push(`${m.home} × ${m.away}: الأرض معكوسة في المنظومة — لم تُغيَّر`);
        const same = mm.kickoff?.getTime() === kick.getTime() && (!v || mm.stadiumId === v.id);
        if (same) { line.push("موجودة بنفس الموعد"); nSame++; }
        else if (["PLAYED", "FORFEIT"].includes(mm.status) || mm.reportStatus === "APPROVED") warn.push(`${m.home} × ${m.away}: لُعبت في المنظومة (${fmt(mm.kickoff)}) — لم يُغيَّر موعدها`);
        else {
          line.push(`↻ الموعد يتغير من ${fmt(mm.kickoff)}${mm.venue && mm.venue !== (v?.name ?? m.venue) ? ` — ${mm.venue}` : ""}`); nMoved++;
          if (apply) {
            if (!v) { [v] = await db.insert(s.stadiums).values({ name: m.venue }).returning(); stadiums.push(v); }
            await db.update(s.matches).set({ kickoff: kick, venue: v.name, city: v.city, stadiumId: v.id, status: "SCHEDULED", notes: m.note ?? mm.notes }).where(eq(s.matches.id, mm.id));
          }
        }
      }
      if (m.observer) {
        const ob = findObserver(m.observer, obs);
        if (!ob || ob === "AMBIG") { warn.push(`${m.home} × ${m.away}: المراقب «${m.observer}» ${ob === "AMBIG" ? "يطابق أكثر من اسم" : "غير موجود في سجل المراقبين"} — يُعيَّن يدويًا`); line.push(`المراقب: ${m.observer} ⚠`); }
        else {
          const [cur] = mm && mm.id > 0 ? await db.select().from(s.assignments).where(and(eq(s.assignments.matchId, mm.id), eq(s.assignments.role, "COMMISSIONER"))) : [];
          if (cur && cur.officialId !== ob.id) { const o2 = obs.find((x) => x.id === cur.officialId); warn.push(`${m.home} × ${m.away}: المراقب مسجّل مسبقًا «${o2?.name}» وفي التعميم «${ob.name}» — لم يُغيَّر`); }
          else if (!cur) {
            line.push(`المراقب: ${m.observer} ← ${ob.name}`); nObs++;
            if (apply && mm) await db.insert(s.assignments).values({ matchId: mm.id, officialId: ob.id, role: "COMMISSIONER", status: "APPROVED", assignedBy: BY, approvedBy: BY, approvedAt: new Date() });
          } else line.push(`المراقب: ${ob.name} (مسجّل)`);
        }
      }
      out.push(`  ${label} — ${line.join(" — ")}${m.note ? ` [${m.note}]` : ""}`);
    }
  }
  out.unshift(`${apply ? "تم التنفيذ" : "فحص فقط — لم يتغير شيء"} — مباريات تُضاف: ${nNew}، مواعيد تتغير: ${nMoved}، موجودة كما هي: ${nSame}، تعيين مراقبين: ${nObs}، تنبيهات: ${warn.length}`);
  if (warn.length) out.push("", "■ تنبيهات:", ...warn.map((x) => "  ! " + x));
  if (apply) {
    for (const t of warn) {
      const [ex] = await db.select().from(s.dataNotes).where(and(eq(s.dataNotes.title, t), eq(s.dataNotes.status, "OPEN")));
      if (!ex) await db.insert(s.dataNotes).values({ scope: "COMP", title: t, source: "تعاميم جداول المباريات", createdBy: BY });
    }
    await db.insert(s.auditLogs).values({ userName: BY, action: "إدخال جداول المباريات", entity: "Match", details: JSON.stringify({ file, nNew, nMoved, nObs }) });
  }
  writeFileSync(reportFile, out.join("\n"), "utf8");
  console.log(out.join("\n"));
}

const [mode, file, rep] = process.argv.slice(2);
run(mode === "apply", file, rep ?? "data/fixtures-report.txt").then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
