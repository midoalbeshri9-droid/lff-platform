import "server-only";
import { and, eq, inArray, desc } from "drizzle-orm";
import { db } from "@/db";
import { registrations, players, clubs, seasons, ageCategories } from "@/db/schema";
import { type Scope, clubIn } from "./scope";
import { categoryFor } from "./registration";

/**
 * ترحيل القيود من موسم إلى الموسم التالي (لجنة القيد): لاعبو الموسم السابق المعتمدون الذين ليس لهم قيد ولا طلب في الموسم الجديد،
 * مع الفئة العمرية في الموسم الجديد محسوبة بسنة الميلاد (يبقى في فئته أو ينتقل للأكبر، ولا يعود لأدنى — م25)
 */
export async function rolloverCandidates(sc: Scope | null, fromId: number, toId: number, clubId?: number | null) {
  const [to] = await db.select().from(seasons).where(eq(seasons.id, toId));
  if (!to) return { to: null, rows: [] };
  const cats = await db.select().from(ageCategories);
  const prev = await db.select({ r: registrations, p: players, club: clubs.name }).from(registrations)
    .innerJoin(players, eq(players.id, registrations.playerId)).innerJoin(clubs, eq(clubs.id, registrations.clubId))
    .where(and(eq(registrations.seasonId, fromId), inArray(registrations.status, ["APPROVED", "EXPIRED"]), eq(players.status, "ACTIVE"),
      clubIn(sc, registrations.clubId), clubId ? eq(registrations.clubId, clubId) : undefined))
    .orderBy(clubs.name, players.fullName, desc(registrations.id));
  const taken = new Set((await db.select({ p: registrations.playerId }).from(registrations)
    .where(and(eq(registrations.seasonId, toId), inArray(registrations.status, ["DRAFT", "SUBMITTED", "NEEDS_CORRECTION", "APPROVED"])))).map((x) => x.p));
  const seen = new Set<number>();
  const rows = [];
  for (const x of prev) {
    if (taken.has(x.p.id) || seen.has(x.p.id)) continue; // آخر قيد للاعب فقط
    seen.add(x.p.id);
    const oc = cats.find((c) => c.id === x.r.categoryId) ?? null;
    let nc = await categoryFor(x.p.dateOfBirth, to.startDate, x.p.id);
    // لا يُنقل لاعب لفئة أصغر من فئته الحالية: يبقى فيها أو ينتقل للأكبر
    if (oc && nc && (oc.maxAge == null || (nc.maxAge != null && nc.maxAge < oc.maxAge))) nc = oc;
    const moved = !!nc && nc.id !== oc?.id;
    rows.push({ regId: x.r.id, playerId: x.p.id, name: x.p.fullName, dob: x.p.dateOfBirth, cardNo: x.p.cardNo, level: x.p.professionalLevel, clubId: x.r.clubId, club: x.club,
      shirt: x.r.shirtNumber, oldCat: oc?.name ?? "—", newCatId: nc?.id ?? null, newCat: nc?.name ?? "—", moved, age: Number(to.startDate.slice(0, 4)) - Number(x.p.dateOfBirth.slice(0, 4)) });
  }
  return { to, rows };
}
