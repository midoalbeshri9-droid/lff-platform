// إدخال تكليفات الحكام من كشوف لجنة الحكام: إنشاء الحكام غير الموجودين (بالاسم والصفة فقط) وربط التعيينات بالمباريات
// الفحص:   npx tsx src/db/import-referees.ts check data/import/referees-w1-5.json data/referees-report.txt
// التنفيذ: npx tsx src/db/import-referees.ts apply data/import/referees-w1-5.json data/referees-report.txt
// آمن للتكرار: لا يكرر حكمًا ولا تعيينًا، ولا يغيّر بيانات حكم موجود (الهاتف، المدينة، الدرجة...)
import "dotenv/config";
import { readFileSync, writeFileSync } from "fs";
import { and, eq, notInArray } from "drizzle-orm";
import * as s from "./schema";
import { db } from "./index";

type Week = { round: number; group: string; m: [string, string, string, string, string, string, string, string, string][] };
type Data = { source?: string; aliases: Record<string, string>; maybeSame: [string, string][]; weeks: Week[] };
const BY = "إدخال تكليفات الحكام";
const ROLES = ["REFEREE", "AR1", "AR2", "FOURTH"] as const;
const ROLE_AR: Record<string, string> = { REFEREE: "حكم", AR1: "مساعد أول", AR2: "مساعد ثانٍ", FOURTH: "حكم رابع" };
const nc = (x: string) => x.replace(/^\s*(نادي|فريق|ملعب)\s+/, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, "").toLowerCase();
/** توحيد الاسم للمطابقة: عبد X → عبدX، أبو/بو X → ابوX، الهمزات والتاء المربوطة */
const key = (x: string) => x.trim().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/عبد\s+/g, "عبد").replace(/(^|\s)(ابو|بو)\s*/g, "$1ابو").replace(/\s+/g, " ");

async function run(apply: boolean, file: string, reportFile: string) {
  const D = JSON.parse(readFileSync(file, "utf8")) as Data;
  const canon = (n: string) => D.aliases[n.trim()] ?? n.trim();
  const out: string[] = [], warn: string[] = [];
  const [se] = await db.select().from(s.seasons).where(eq(s.seasons.isCurrent, true));
  const [comp] = await db.select().from(s.competitions).where(and(eq(s.competitions.seasonId, se.id), eq(s.competitions.name, "الدوري الليبي الممتاز")));
  if (!comp) throw new Error("مسابقة الدوري الليبي الممتاز غير موجودة في الموسم الحالي");
  const clubs = await db.select({ id: s.clubs.id, name: s.clubs.name }).from(s.clubs);
  const club = (n: string) => clubs.find((c) => nc(c.name) === nc(n));
  const ms = await db.select().from(s.matches).where(eq(s.matches.competitionId, comp.id));
  const stadiums = await db.select().from(s.stadiums);
  let nMatches = 0;
  const existing = await db.select().from(s.officials).where(notInArray(s.officials.type, ["COMMISSIONER", "REF_OBSERVER"]));
  const byKey = new Map(existing.map((o) => [key(o.fullName), o]));

  // ===== الحكام: من الكشوف، بعد توحيد الأسماء =====
  const people = new Map<string, { name: string; roles: Set<string>; n: number }>();
  for (const w of D.weeks) for (const r of w.m) ROLES.forEach((role, i) => {
    const name = canon(r[5 + i]); const k = key(name);
    const p = people.get(k) ?? { name, roles: new Set<string>(), n: 0 };
    p.roles.add(role); p.n++; people.set(k, p);
  });
  const ids = new Map<string, number>();
  const created: string[] = [], found: string[] = [];
  for (const [k, p] of people) {
    const ex = byKey.get(k);
    if (ex) { ids.set(k, ex.id); found.push(`${p.name} (#${ex.id})`); continue; }
    const type = p.roles.has("REFEREE") || p.roles.has("FOURTH") ? "REFEREE" : "ASSISTANT";
    created.push(`${p.name} — ${type === "REFEREE" ? "حكم ساحة" : "حكم مساعد"} (${p.n} تكليف)`);
    if (apply) {
      const [o] = await db.insert(s.officials).values({ fullName: p.name, type, grade: "UNSET", notes: "أُضيف من كشوف تكليفات لجنة الحكام — تُستكمل بياناته (الدرجة، الهاتف، المدينة، الرخصة، تاريخ الميلاد)" }).returning();
      ids.set(k, o.id);
    }
  }
  out.push(`■ الحكام في الكشوف: ${people.size} — موجودون مسبقًا: ${found.length} — يُضافون جددًا: ${created.length}`);
  if (found.length) out.push("  موجودون: " + found.join("، "));
  out.push("  جدد:", ...created.map((x) => "   + " + x));

  // ===== التعيينات =====
  let nNew = 0, nSame = 0;
  for (const w of D.weeks) {
    out.push(`\n■ الأسبوع ${w.round} — المجموعة ${w.group}`);
    for (const r of w.m) {
      const [date, time, venue, home, away] = r;
      const h = club(home), a = club(away);
      if (!h || !a) { warn.push(`الأسبوع ${w.round}: النادي «${!h ? home : away}» غير موجود في المنظومة — ${home} × ${away}`); continue; }
      // الأفضلية: نفس الأسبوع (بأي ترتيب) ← نفس الأرض والضيف ← الترتيب المعكوس
      const pair = ms.filter((x) => (x.homeClubId === h.id && x.awayClubId === a.id) || (x.homeClubId === a.id && x.awayClubId === h.id));
      let m = pair.find((x) => x.round === w.round) ?? pair.find((x) => x.homeClubId === h.id) ?? pair[0];
      if (!m) {
        // أسبوع لم يُدخل جدوله بعد: تُضاف المباراة من الكشف (التاريخ والوقت والملعب) ثم تُسجَّل تكليفاتها
        const ref = ms.find((x) => x.groupName === w.group);
        if (!ref) { warn.push(`الأسبوع ${w.round}: لا توجد مباريات للمجموعة ${w.group} في المنظومة — ${home} × ${away} لم تُضف`); continue; }
        const v = stadiums.find((x) => nc(x.name) === nc(venue));
        out.push(`  + مباراة جديدة تُضاف لجدول الدوري: ${home} × ${away} — ${date} ${time} — ${v?.name ?? venue}`);
        nMatches++;
        if (apply) {
          [m] = await db.insert(s.matches).values({ competitionId: comp.id, stageId: ref.stageId, round: w.round, groupName: w.group, homeClubId: h.id, awayClubId: a.id,
            kickoff: new Date(`${date}T${time}:00+02:00`), venue: v?.name ?? venue, city: v?.city ?? null, stadiumId: v?.id ?? null }).returning();
          ms.push(m);
        } else m = { id: -1, round: w.round } as typeof ms[number];
      }
      if (m.round !== w.round) warn.push(`${home} × ${away}: في الكشف الأسبوع ${w.round} وفي جدول المنظومة الأسبوع ${m.round}`);
      const line: string[] = [];
      for (const [i, role] of ROLES.entries()) {
        const name = canon(r[5 + i]); const oid = ids.get(key(name));
        const [cur] = await db.select().from(s.assignments).where(and(eq(s.assignments.matchId, m.id), eq(s.assignments.role, role)));
        if (cur) {
          if (oid && cur.officialId === oid) { nSame++; continue; }
          const [co] = await db.select({ n: s.officials.fullName }).from(s.officials).where(eq(s.officials.id, cur.officialId));
          warn.push(`${home} × ${away}: ${ROLE_AR[role]} مسجّل مسبقًا «${co?.n}» وفي الكشف «${name}» — لم يُغيَّر`);
          continue;
        }
        line.push(`${ROLE_AR[role]}: ${name}`); nNew++;
        if (apply && oid) await db.insert(s.assignments).values({ matchId: m.id, officialId: oid, role, status: "APPROVED", assignedBy: BY, approvedBy: BY, approvedAt: new Date() });
      }
      out.push(`  ${date} ${time} ${home} × ${away} (${venue})${line.length ? " — " + line.join("، ") : " — مسجّلة مسبقًا"}`);
    }
  }
  out.unshift(`${apply ? "تم التنفيذ" : "فحص فقط — لم يتغير شيء"} — مباريات تُضاف للجدول: ${nMatches}، تعيينات جديدة: ${nNew}، موجودة مسبقًا: ${nSame}، تنبيهات: ${warn.length}`);
  const maybe = D.maybeSame.map(([x, y]) => `«${x}» و«${y}»`);
  if (D.maybeSame.length) out.push("\n■ أسماء متقاربة أُدخلت كحكمين منفصلين (للتأكد من لجنة الحكام): " + maybe.join("، "));
  if (warn.length) out.push("\n■ تنبيهات:", ...warn.map((x) => "  ! " + x));
  if (apply) {
    for (const t of [...maybe.map((m) => `تأكد: هل ${m} حكم واحد؟ (من كشوف التكليفات)`), ...warn]) {
      const [ex] = await db.select().from(s.dataNotes).where(and(eq(s.dataNotes.title, t), eq(s.dataNotes.status, "OPEN")));
      if (!ex) await db.insert(s.dataNotes).values({ scope: "REF", title: t, source: D.source ?? "كشوف تكليفات الحكام (الأسابيع 1–5)", createdBy: BY });
    }
    await db.insert(s.auditLogs).values({ userName: BY, action: `إدخال تكليفات الحكام (${D.source ?? "الأسابيع 1–5"})`, entity: "Assignment", details: JSON.stringify({ created: created.length, assignments: nNew, matches: nMatches }) });
  }
  writeFileSync(reportFile, out.join("\n"), "utf8");
  console.log(out[0]);
}

const [mode, file, rep] = process.argv.slice(2);
run(mode === "apply", file, rep ?? "data/referees-report.txt").then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
