import "server-only";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { officials, assignments, matches, matchEvents, evaluations, clubs, competitions } from "@/db/schema";
import { OBSERVER_TYPES } from "./labels";
import type { Scope } from "./scope";

export type RefRow = {
  id: number; name: string; type: string; grade: string; status: string; fitness: string; licenseExpiry: string | null; city: string | null; region: string | null; asAR1: number; asAR2: number;
  asRef: number; asAR: number; asFourth: number; asVar: number; total: number;
  home: number; draw: number; away: number; yellows: number; reds: number; pens: number;
  avgEval: number | null; evals: number; lastMatch: Date | null; clubs: number; topClub: { name: string; n: number } | null;
  ypm: number | null;
};

/** إحصاءات الحكام لموسم (أو مسابقة): المباريات حسب الدور، البطاقات والركلات في مبارياته كحكم ساحة، نتائج المباريات، التقييم، تكرار الأندية */
export async function refereeStats(seasonId: number, sc: Scope | null, competitionId?: number) {
  const offs = await db.select().from(officials)
    .where(and(notInArray(officials.type, [...OBSERVER_TYPES]), sc ? inArray(officials.id, sc.officialIds.length ? sc.officialIds : [-1]) : undefined));
  const h = alias(clubs, "h"), a = alias(clubs, "a");
  const asg = await db.select({ x: assignments, m: matches, home: h.name, away: a.name }).from(assignments)
    .innerJoin(matches, eq(matches.id, assignments.matchId)).innerJoin(competitions, eq(competitions.id, matches.competitionId))
    .innerJoin(h, eq(h.id, matches.homeClubId)).innerJoin(a, eq(a.id, matches.awayClubId))
    .where(and(eq(assignments.status, "APPROVED"), eq(competitions.seasonId, seasonId), competitionId ? eq(matches.competitionId, competitionId) : undefined,
      sc ? inArray(matches.competitionId, sc.compIds.length ? sc.compIds : [-1]) : undefined));
  const played = (m: typeof matches.$inferSelect) => m.reportStatus === "APPROVED" || m.status === "PLAYED" || m.status === "FORFEIT";
  const mIds = [...new Set(asg.filter((x) => x.x.role === "REFEREE" && played(x.m)).map((x) => x.m.id))];
  const ev = mIds.length ? await db.select({ matchId: matchEvents.matchId, type: matchEvents.type, staff: matchEvents.staffName, staffId: matchEvents.staffId }).from(matchEvents)
    .where(and(inArray(matchEvents.matchId, mIds), inArray(matchEvents.type, ["YELLOW", "SECOND_YELLOW", "RED", "PENALTY_GOAL"]))) : [];
  const evs = await db.select({ o: evaluations.officialId, s: evaluations.score }).from(evaluations).where(eq(evaluations.isSubmitted, true));
  const byMatch = new Map<number, { y: number; r: number; p: number }>();
  for (const e of ev) {
    const c = byMatch.get(e.matchId) ?? { y: 0, r: 0, p: 0 };
    if (e.type === "YELLOW") c.y++; else if (e.type === "SECOND_YELLOW" || e.type === "RED") c.r++; else if (e.type === "PENALTY_GOAL") c.p++;
    byMatch.set(e.matchId, c);
  }
  const rows: RefRow[] = offs.map((o) => {
    const mine = asg.filter((x) => x.x.officialId === o.id);
    const refM = mine.filter((x) => x.x.role === "REFEREE");
    const done = refM.filter((x) => played(x.m) && x.m.homeScore != null && x.m.awayScore != null);
    const cnt = new Map<string, number>();
    for (const x of mine) for (const c of [x.home, x.away]) cnt.set(c, (cnt.get(c) ?? 0) + 1);
    const top = [...cnt.entries()].sort((p, q) => q[1] - p[1])[0];
    const sum = refM.filter((x) => played(x.m)).reduce((s, x) => { const c = byMatch.get(x.m.id); return c ? { y: s.y + c.y, r: s.r + c.r, p: s.p + c.p } : s; }, { y: 0, r: 0, p: 0 });
    const ee = evs.filter((e) => e.o === o.id);
    const playedRef = refM.filter((x) => played(x.m)).length;
    const last = mine.map((x) => x.m.kickoff).filter((d): d is Date => !!d && new Date(d) <= new Date()).sort((p, q) => +new Date(q) - +new Date(p))[0] ?? null;
    return {
      id: o.id, name: o.fullName, type: o.type, grade: o.grade, status: o.status, fitness: o.fitness, licenseExpiry: o.licenseExpiry, city: o.city, region: o.region,
      asAR1: mine.filter((x) => x.x.role === "AR1").length, asAR2: mine.filter((x) => x.x.role === "AR2").length,
      asRef: refM.length, asAR: mine.filter((x) => x.x.role === "AR1" || x.x.role === "AR2").length, asFourth: mine.filter((x) => x.x.role === "FOURTH").length,
      asVar: mine.filter((x) => x.x.role === "VAR").length, total: mine.length,
      home: done.filter((x) => x.m.homeScore! > x.m.awayScore!).length, draw: done.filter((x) => x.m.homeScore === x.m.awayScore).length, away: done.filter((x) => x.m.homeScore! < x.m.awayScore!).length,
      yellows: sum.y, reds: sum.r, pens: sum.p, ypm: playedRef ? Math.round((sum.y / playedRef) * 10) / 10 : null,
      avgEval: ee.length ? Math.round((ee.reduce((s, e) => s + e.s, 0) / ee.length) * 100) / 100 : null, evals: ee.length,
      lastMatch: last, clubs: cnt.size, topClub: top ? { name: top[0], n: top[1] } : null,
    };
  });
  const totalRefMatches = mIds.length;
  const all = [...byMatch.values()].reduce((s, c) => ({ y: s.y + c.y, r: s.r + c.r, p: s.p + c.p }), { y: 0, r: 0, p: 0 });
  return { rows, totalRefMatches, leagueYpm: totalRefMatches ? Math.round((all.y / totalRefMatches) * 10) / 10 : null, leagueRpm: totalRefMatches ? Math.round((all.r / totalRefMatches) * 100) / 100 : null };
}
