import "server-only";
import { and, eq, inArray, ne, or, desc, sql, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { clubs, divisions, players, registrations, contracts, matchSquads, matches, ageCategories, seasons, registrationWindows } from "@/db/schema";
import { UserError, today, ageOn } from "./util";
export { ageOn };

// تطبيق بنود لائحة أوضاع اللاعبين وانتقالاتهم (اجتماع لجنة القيد) — كل دالة تذكر رقم المادة

/** م3: هل درجة النادي يطبق فيها الاحتراف؟ (النادي بلا درجة يُعامل محترفًا) */
export async function clubIsPro(clubId: number) {
  const [c] = await db.select({ pro: divisions.isPro }).from(clubs).leftJoin(divisions, eq(divisions.id, clubs.divisionId)).where(eq(clubs.id, clubId));
  return c?.pro ?? true;
}


/** م8: لا يكون اللاعب محترفًا قبل 18 سنة — م51: ولا عقود في درجات الهواة */
export async function assertProAllowed(dob: string, clubId: number | null, on = today()) {
  if (ageOn(dob, on) < 18) throw new UserError("لا يجوز تسجيل اللاعب محترفًا قبل بلوغه 18 سنة (المادة 8 من لائحة أوضاع اللاعبين)");
  if (clubId && !(await clubIsPro(clubId))) throw new UserError("النادي في درجة لا يطبق فيها الاحتراف — لا يجوز إبرام عقود احتراف في مسابقات الهواة (المادة 51)");
}

/** م13: لا يعود المحترف هاويًا إلا بعد 30 يومًا من آخر مباراة رسمية لعبها محترفًا */
export async function assertAmateurAllowed(playerId: number, on = today()) {
  const [last] = await db.select({ k: matches.kickoff }).from(matchSquads).innerJoin(matches, eq(matches.id, matchSquads.matchId))
    .where(and(eq(matchSquads.playerId, playerId), ne(matches.status, "CANCELLED"), sql`${matches.kickoff} <= now()`)).orderBy(desc(matches.kickoff)).limit(1);
  if (!last?.k) return;
  const free = new Date(last.k.getTime() + 30 * 864e5).toISOString().slice(0, 10);
  if (free > on) throw new UserError(`لا يُعاد تسجيل المحترف هاويًا إلا بعد 30 يومًا من آخر مباراة رسمية لعبها (${last.k.toISOString().slice(0, 10)}) — يجوز من ${free} (المادة 13)`);
}

/** م25: لاعب أكمل 18 وسُجّل في قائمة الأكابر لا يُعاد لفئة أدنى */
export async function seniorLocked(playerId: number) {
  const rows = await db.select({ dob: players.dateOfBirth, start: seasons.startDate }).from(registrations)
    .innerJoin(players, eq(players.id, registrations.playerId)).innerJoin(seasons, eq(seasons.id, registrations.seasonId))
    .innerJoin(ageCategories, eq(ageCategories.id, registrations.categoryId))
    .where(and(eq(registrations.playerId, playerId), isNull(ageCategories.maxAge), inArray(registrations.status, ["APPROVED", "EXPIRED", "TRANSFERRED"])));
  return rows.some((r) => ageOn(r.dob, r.start) >= 18 || Number(r.start.slice(0, 4)) - Number(r.dob.slice(0, 4)) >= 18);
}
export async function seniorCategory() {
  const [c] = await db.select().from(ageCategories).where(and(isNull(ageCategories.maxAge), eq(ageCategories.isActive, true))).limit(1);
  return c ?? null;
}

/** م63 وم64: ضوابط الإعارة */
export async function assertLoanRules(a: { regId?: number; clubId: number; seasonId: number; fromClubId: number | null; loanEnd: string | null }) {
  if (!(await clubIsPro(a.clubId))) throw new UserError("أندية الهواة لا تُعير ولا تستعير اللاعبين (المادة 64)");
  if (a.fromClubId && !(await clubIsPro(a.fromClubId))) throw new UserError("النادي المعير في درجة الهواة — لا يجوز له الإعارة (المادة 64)");
  const isLoan = or(eq(registrations.type, "LOAN"), eq(registrations.regBasis, "LOAN"));
  const live = inArray(registrations.status, ["APPROVED", "SUBMITTED", "NEEDS_CORRECTION"]);
  const notMe = a.regId ? ne(registrations.id, a.regId) : undefined;
  const count = async (cond: ReturnType<typeof and>) => (await db.select({ n: sql<number>`count(*)::int` }).from(registrations).where(and(eq(registrations.seasonId, a.seasonId), isLoan, live, notMe, cond)))[0].n;
  const borrowed = await count(eq(registrations.clubId, a.clubId));
  const lent = await count(eq(registrations.fromClubId, a.clubId));
  if (borrowed + lent >= 5) throw new UserError(`بلغ النادي الحد الأقصى للإعارة والاستعارة في الموسم (5 لاعبين: استعار ${borrowed} وأعار ${lent}) — المادة 63`);
  if (a.fromClubId) {
    const lender = await count(or(eq(registrations.clubId, a.fromClubId), eq(registrations.fromClubId, a.fromClubId)));
    if (lender >= 5) throw new UserError("النادي المعير بلغ الحد الأقصى للإعارة والاستعارة في الموسم (5 لاعبين) — المادة 63");
    const same = await count(and(eq(registrations.clubId, a.clubId), eq(registrations.fromClubId, a.fromClubId)));
    if (same >= 3) throw new UserError("لا يجوز استعارة أكثر من 3 لاعبين من النادي نفسه (المادة 63)");
  }
  return { borrowed, lent };
}

/** م63-2: مدة الإعارة داخل مدة عقد اللاعب مع ناديه الأصلي */
export async function loanWithinContract(playerId: number, fromClubId: number | null, loanEnd: string | null) {
  if (!fromClubId || !loanEnd) return null;
  const [c] = await db.select({ end: contracts.endDate }).from(contracts)
    .where(and(eq(contracts.playerId, playerId), eq(contracts.clubId, fromClubId), eq(contracts.status, "ACTIVE"), eq(contracts.kind, "PRO"))).orderBy(desc(contracts.endDate)).limit(1);
  if (c && loanEnd > c.end) return `نهاية الإعارة (${loanEnd}) بعد انتهاء عقد اللاعب مع ناديه الأصلي (${c.end}) — يجب أن تكون الإعارة ضمن مدة العقد (المادة 63)`;
  return null;
}

/** م42: مدة عقد المحترف من سريانه حتى نهاية الموسم على الأقل، و5 سنوات على الأكثر */
export function contractTermIssue(c: { kind: string; startDate: string; endDate: string }, seasonEnd: string | null) {
  if (c.kind === "LOAN") return null;
  if (seasonEnd && c.endDate < seasonEnd) return `الحد الأدنى لمدة عقد المحترف حتى نهاية الموسم (${seasonEnd}) — المادة 42`;
  const [y, m, d] = c.startDate.split("-").map(Number);
  const max = `${y + 5}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (c.endDate > max) return "الحد الأقصى لمدة عقد المحترف 5 سنوات (المادة 42)";
  return null;
}

/** فترة التسجيل التي اعتُمد فيها القيد: 1 أو 2 (حسب ترتيب فترات الموسم العامة) */
export async function regWindowNo(seasonId: number, on: string) {
  const ws = await db.select().from(registrationWindows).where(and(eq(registrationWindows.seasonId, seasonId), eq(registrationWindows.isException, false), isNull(registrationWindows.clubId), isNull(registrationWindows.divisionId))).orderBy(registrationWindows.startDate);
  const starts = [...new Set(ws.map((w) => w.startDate))];
  if (starts.length < 2) return 1;
  return on >= starts[1] ? 2 : 1;
}

/**
 * م27: لاعب الفترة الثانية في دوري من مرحلتين لا يشارك قبل انتهاء الذهاب،
 * وفي دوري من مرحلة واحدة أو خروج المغلوب لا يشارك قبل 10 أيام من آخر مباراة له مع ناديه السابق
 */
export async function secondWindowReason(r: { id: number; playerId: number; clubId: number; seasonId: number; type: string; decidedAt: Date | null; submittedAt: Date | null },
  comp: { id: number; type: string; legs: number }, on: string) {
  if (!["NEW", "TRANSFER", "LOAN"].includes(r.type)) return null;
  const regDay = (r.decidedAt ?? r.submittedAt)?.toISOString().slice(0, 10);
  if (!regDay) return null;
  if ((await regWindowNo(r.seasonId, regDay)) !== 2) return null;
  if (comp.type === "LEAGUE" && comp.legs >= 2) {
    const [mx] = await db.select({ n: sql<number>`max(${matches.round})::int` }).from(matches).where(eq(matches.competitionId, comp.id));
    if (!mx?.n) return null;
    const half = Math.ceil(mx.n / 2);
    const [left] = await db.select({ n: sql<number>`count(*)::int` }).from(matches)
      .where(and(eq(matches.competitionId, comp.id), lte(matches.round, half), ne(matches.status, "CANCELLED"), ne(matches.status, "PLAYED"), ne(matches.status, "FORFEIT"), or(sql`${matches.kickoff} is null`, sql`date(${matches.kickoff} at time zone 'Africa/Tripoli') >= ${on}`)));
    return left.n > 0 ? "مسجّل في فترة التسجيل الثانية — لا يشارك قبل انتهاء مرحلة الذهاب (المادة 27)" : null;
  }
  const [last] = await db.select({ k: matches.kickoff }).from(matchSquads).innerJoin(matches, eq(matches.id, matchSquads.matchId))
    .where(and(eq(matchSquads.playerId, r.playerId), ne(matchSquads.clubId, r.clubId), ne(matches.status, "CANCELLED"))).orderBy(desc(matches.kickoff)).limit(1);
  if (!last?.k) return null;
  const free = new Date(last.k.getTime() + 10 * 864e5).toISOString().slice(0, 10);
  return free > on ? `لا يشارك قبل مضي 10 أيام على آخر مباراة له مع ناديه السابق — من ${free} (المادة 27)` : null;
}

/** تغيير مستوى اللاعب (هاوٍ ↔ محترف): م8 وم51 عند التحويل لمحترف، م13 عند العودة هاويًا */
export async function assertLevelChange(p: { id?: number; dateOfBirth: string; professionalLevel?: string | null }, next: string, clubId: number | null) {
  const was = p.professionalLevel ?? "AMATEUR";
  if (next !== "AMATEUR" && was === "AMATEUR") await assertProAllowed(p.dateOfBirth, clubId);
  if (next !== "AMATEUR" && was !== "AMATEUR" && ageOn(p.dateOfBirth, today()) < 18) await assertProAllowed(p.dateOfBirth, clubId);
  if (next === "AMATEUR" && was !== "AMATEUR" && p.id) await assertAmateurAllowed(p.id);
}

/** م82: اعتماد اللائحة الداخلية للنادي قبل قيد لاعبيه (يُفعَّل من إعدادات القيد) */
export async function internalRegIssue(clubId: number) {
  const { getSetting } = await import("./registration");
  if ((await getSetting("require_internal_reg", "0")) !== "1") return null;
  const [c] = await db.select({ s: clubs.internalRegStatus }).from(clubs).where(eq(clubs.id, clubId));
  return c?.s === "APPROVED" ? null : "اللائحة الداخلية للنادي غير معتمدة من لجنة القيد — تُرفع من الصفحة الرئيسية للنادي وتُعتمد قبل قيد اللاعبين (المادة 82)";
}

/**
 * مخالفات اللائحة لطلب قيد: تُمنع عند الإرسال، وعند الاعتماد إلا بتجاوز الشروط
 * (م8 العمر، م51 درجة الهواة، م25 قائمة الأكابر، م63/64 الإعارة، م82 اللائحة الداخلية)
 */
export async function regulationIssues(regId: number) {
  const [x] = await db.select({ r: registrations, p: players, cat: ageCategories }).from(registrations)
    .innerJoin(players, eq(players.id, registrations.playerId)).leftJoin(ageCategories, eq(ageCategories.id, registrations.categoryId))
    .where(eq(registrations.id, regId));
  if (!x) return [];
  const { r, p, cat } = x, out: string[] = [];
  const msg = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { if (e instanceof UserError) out.push(e.message); else throw e; } };
  if (p.professionalLevel !== "AMATEUR" && r.type !== "LOAN_RETURN") await msg(() => assertProAllowed(p.dateOfBirth, r.clubId));
  if (cat?.maxAge != null && (await seniorLocked(p.id))) out.push("اللاعب سبق قيده في قائمة الأكابر بعد بلوغه 18 سنة — لا يُعاد لفئة عمرية أدنى (المادة 25)");
  if (r.type === "LOAN" || r.regBasis === "LOAN") {
    await msg(() => assertLoanRules({ regId: r.id, clubId: r.clubId, seasonId: r.seasonId, fromClubId: r.fromClubId, loanEnd: r.loanEndDate }));
    const w = await loanWithinContract(p.id, r.fromClubId, r.loanEndDate);
    if (w) out.push(w);
  }
  const ir = await internalRegIssue(r.clubId);
  if (ir) out.push(ir);
  return out;
}

/** مخالفات العقد التي تمنع إرساله: م42 المدة، م8 العمر عند التوقيع، م51 درجة الهواة */
export async function contractIssues(c: { kind: string; startDate: string; endDate: string; playerId: number; clubId: number; registrationId: number }) {
  const [x] = await db.select({ end: seasons.endDate, dob: players.dateOfBirth }).from(registrations)
    .innerJoin(seasons, eq(seasons.id, registrations.seasonId)).innerJoin(players, eq(players.id, registrations.playerId)).where(eq(registrations.id, c.registrationId));
  const out: string[] = [];
  const t = contractTermIssue(c, x?.end ?? null);
  if (t) out.push(t);
  if (x && ageOn(x.dob, c.startDate) < 18) out.push("اللاعب دون 18 سنة في تاريخ بداية العقد — لا يُبرم عقد احتراف قبل 18 (المادة 8)");
  if (!(await clubIsPro(c.clubId))) out.push("النادي في درجة الهواة — لا تُبرم عقود في مسابقات الهواة (المادة 51)");
  return out;
}

/** م17: تنبيه (لا يمنع) — هاوٍ في نادٍ صاعد: عقد موسم على الأقل وراتب 2000 د.ل على الأقل ما لم يُتفق على غير ذلك */
export async function promotedWarnings(c: { clubId: number; playerId: number; monthlySalary: string | null; startDate: string; endDate: string }) {
  const [cl] = await db.select({ t: clubs.tierChange, s: clubs.tierChangeSeasonId }).from(clubs).where(eq(clubs.id, c.clubId));
  if (cl?.t !== "PROMOTED") return [];
  const [sea] = cl.s ? await db.select({ end: seasons.endDate }).from(seasons).where(eq(seasons.id, cl.s)) : [];
  const out: string[] = [];
  if (c.monthlySalary && Number(c.monthlySalary) < 2000) out.push("نادٍ صاعد: الحد الأدنى لراتب اللاعب الهاوي المتحول لمحترف 2,000 د.ل شهريًا ما لم يتفق الطرفان على غير ذلك (المادة 17)");
  if (sea && c.endDate < sea.end) out.push(`نادٍ صاعد: عقد الهاوي المتحول لمحترف لا يقل عن موسم رياضي (حتى ${sea.end}) — المادة 17`);
  return out;
}
