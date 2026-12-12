import "server-only";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { matches, matchSquads, competitions, ageCategories } from "@/db/schema";
import { clubEligibility } from "./eligibility";
import { int, UserError, dayOf } from "./util";

/** منطق مشترك لحفظ القائمة (النادي ولجنة المسابقات) */
export async function saveLineup(matchId: number, clubId: number, f: FormData) {
  const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
  const [c] = await db.select().from(competitions).where(eq(competitions.id, m.competitionId));
  const on = dayOf(m.kickoff ?? new Date());
  const elig = await clubEligibility(clubId, m.competitionId, on);
  // كل لاعب: role_<id> = S (أساسي) | B (احتياط) | فارغ؛ مع دعم الصيغة القديمة (player/starter) — الأساسي يُعد ضمن القائمة دائمًا
  const starters = new Set(f.getAll("starter").map(Number));
  const chosenSet = new Set([...f.getAll("player").map(Number), ...starters]);
  for (const [k, v] of f.entries()) {
    if (!k.startsWith("role_")) continue;
    const pid = Number(k.slice(5));
    if (v === "S") { starters.add(pid); chosenSet.add(pid); } else if (v === "B") chosenSet.add(pid);
  }
  const chosen = [...chosenSet];
  const captain = int(f, "captain");
  const rows = chosen.map((pid) => {
    const e = elig.find((x) => x.playerId === pid);
    if (!e) throw new UserError("لاعب غير مقيد لدى النادي في موسم المسابقة");
    if (!e.ok) throw new UserError(`${e.fullName}: غير مؤهل — ${e.reasons.join("، ")}`);
    return { e, starter: starters.has(pid) };
  });
  if (rows.length > c.squadMax) throw new UserError(`الحد الأقصى للقائمة ${c.squadMax} لاعبًا`);
  // حد المحترفين في المسابقة (الدوري الرديف: يشارك عدد محدد من محترفي الأكابر، والباقي هواة)
  if (c.maxPros != null) {
    const pr = rows.filter((r) => r.e.isPro).length;
    if (pr > c.maxPros) throw new UserError(`عدد اللاعبين المحترفين في القائمة (${pr}) يتجاوز المسموح في هذه المسابقة (${c.maxPros}) — باقي اللاعبين يجب أن يكونوا هواة`);
  }
  const st = rows.filter((r) => r.starter).length;
  if (rows.length && st !== c.startersCount) throw new UserError(`عدد الأساسيين يجب أن يكون ${c.startersCount} (المحدد: ${st})`);
  if (c.maxForeign != null) {
    const fo = rows.filter((r) => r.e.isForeign).length;
    if (fo > c.maxForeign) throw new UserError(`عدد الأجانب في القائمة (${fo}) يتجاوز الحد المسموح (${c.maxForeign})`);
  }
  if (c.maxForeignOnPitch != null) {
    const fs = rows.filter((r) => r.e.isForeign && r.starter).length;
    if (fs > c.maxForeignOnPitch) throw new UserError(`عدد الأجانب الأساسيين داخل الملعب (${fs}) يتجاوز الحد المسموح (${c.maxForeignOnPitch})`);
  }
  // م71: لا يجوز للاعب الأجنبي اللعب في مركز حارس المرمى
  if (c.noForeignGK) {
    const gk = rows.find((r) => r.e.isForeign && r.e.position === "GOALKEEPER");
    if (gk) throw new UserError(`${gk.e.fullName}: لا يجوز للاعب الأجنبي اللعب حارسًا للمرمى (م71 من لائحة المسابقات)`);
  }
  // م69: لاعبو الفئة السنية الأدنى (3 كحد أقصى)
  if (c.maxLowerCategory != null) {
    const [cat] = c.categoryId ? await db.select().from(ageCategories).where(eq(ageCategories.id, c.categoryId)) : [];
    const compMax = cat?.maxAge ?? null;
    const lower = rows.filter((r) => r.e.catMax != null && (compMax == null || r.e.catMax < compMax));
    if (lower.length > c.maxLowerCategory) throw new UserError(`عدد لاعبي الفئة الأدنى في القائمة (${lower.length}) يتجاوز ${c.maxLowerCategory} (م69 من لائحة المسابقات)`);
  }
  // م77: لا يشارك اللاعب في أكثر من مباراة رسمية في اليوم نفسه
  if (m.kickoff && rows.length) {
    const day = dayOf(m.kickoff);
    const other = await db.select({ pid: matchSquads.playerId, mid: matches.id }).from(matchSquads).innerJoin(matches, eq(matches.id, matchSquads.matchId))
      .where(and(inArray(matchSquads.playerId, rows.map((r) => r.e.playerId)), ne(matches.id, matchId), sql`date(${matches.kickoff} at time zone 'Africa/Tripoli') = ${day}`, ne(matches.status, "CANCELLED")));
    if (other.length) {
      const e = rows.find((r) => r.e.playerId === other[0].pid)!.e;
      throw new UserError(`${e.fullName}: مدرج في قائمة مباراة أخرى في اليوم نفسه (م77 من لائحة المسابقات)`);
    }
  }
  const nums = rows.map((r) => int(f, `num_${r.e.playerId}`) ?? r.e.shirtNumber).filter((n) => n != null);
  if (new Set(nums).size !== nums.length) throw new UserError("أرقام قمصان مكررة في القائمة");
  await db.transaction(async (tx) => {
    await tx.delete(matchSquads).where(and(eq(matchSquads.matchId, matchId), eq(matchSquads.clubId, clubId)));
    if (rows.length)
      await tx.insert(matchSquads).values(
        rows.map((r) => ({
          matchId, clubId, playerId: r.e.playerId, registrationId: r.e.registrationId, isStarter: r.starter,
          isCaptain: captain === r.e.playerId, shirtNumber: int(f, `num_${r.e.playerId}`) ?? r.e.shirtNumber,
        })),
      );
  });
}

