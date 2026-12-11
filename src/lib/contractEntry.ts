import "server-only";
import { and, eq, inArray, ne, or, sql, desc, ilike } from "drizzle-orm";
import { db } from "@/db";
import { registrations, players, clubs, contracts } from "@/db/schema";
import { type Scope, clubIn } from "./scope";
import { today } from "./util";

/**
 * لاعبون محترفون في الموسم الحالي (قيد معتمد أو طلب قيد) بلا عقد ساري مع ناديهم — ينتظرون إدخال عقدهم من FIFA Connect
 */
export async function pendingContracts(sc: Scope | null, seasonId: number, q?: string | null, clubId?: number | null, limit = 200) {
  const t = today();
  const term = q?.trim();
  return db.select({ regId: registrations.id, regStatus: registrations.status, type: registrations.type, playerId: players.id, name: players.fullName, nameEn: players.fullNameEn,
      fifaId: players.fifaId, cardNo: players.cardNo, passport: players.passportNo, dob: players.dateOfBirth, nat: players.nationality, clubId: clubs.id, club: clubs.name,
      draftId: contracts.id, draftStatus: contracts.status })
    .from(registrations).innerJoin(players, eq(players.id, registrations.playerId)).innerJoin(clubs, eq(clubs.id, registrations.clubId))
    .leftJoin(contracts, eq(contracts.registrationId, registrations.id))
    .where(and(eq(registrations.seasonId, seasonId), inArray(registrations.status, ["APPROVED", "SUBMITTED", "NEEDS_CORRECTION"]), ne(players.professionalLevel, "AMATEUR"),
      clubIn(sc, registrations.clubId), clubId ? eq(registrations.clubId, clubId) : undefined,
      sql`not exists (select 1 from contracts live where live.player_id = ${players.id} and live.club_id = ${registrations.clubId} and live.status = 'ACTIVE' and live.end_date >= ${t})`,
      term ? or(ilike(players.fullName, `%${term}%`), ilike(players.fullNameEn, `%${term}%`), eq(players.fifaId, term), eq(players.cardNo, term.toUpperCase()), eq(players.passportNo, term.toUpperCase())) : undefined))
    .orderBy(clubs.name, players.fullName).limit(limit);
}

/** العقود المدخلة من FIFA Connect (لمتابعة إنتاجية الموظفين) */
export async function enteredContracts(sc: Scope | null, by?: string | null, limit = 50) {
  return db.select({ c: contracts, name: players.fullName, club: clubs.name }).from(contracts)
    .innerJoin(players, eq(players.id, contracts.playerId)).innerJoin(clubs, eq(clubs.id, contracts.clubId))
    .where(and(eq(contracts.source, "FIFA"), clubIn(sc, contracts.clubId), by ? eq(contracts.enteredBy, by) : undefined))
    .orderBy(desc(contracts.reviewedAt)).limit(limit);
}

export async function entryStats(sc: Scope | null) {
  const day = sql`date(${contracts.reviewedAt} at time zone 'Africa/Tripoli')`;
  return db.select({ by: contracts.enteredBy, total: sql<number>`count(*)::int`, todayN: sql<number>`sum(case when ${day} = ${today()} then 1 else 0 end)::int`,
      week: sql<number>`sum(case when ${day} >= ${new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10)} then 1 else 0 end)::int` })
    .from(contracts).where(and(eq(contracts.source, "FIFA"), clubIn(sc, contracts.clubId))).groupBy(contracts.enteredBy).orderBy(desc(sql`count(*)`));
}

