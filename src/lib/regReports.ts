import "server-only";
import { and, eq, gte, lte, inArray, desc } from "drizzle-orm";
import { db } from "@/db";
import { registrations, players, clubs, seasons, contracts, charges } from "@/db/schema";
import { type Scope, clubIn } from "./scope";
import { FEE_RATE } from "./contracts";

// تقارير لجنة القيد: رسوم 3%، الأعمار والجنسيات، نهاية العقود

export const AGE_BANDS: [string, number, number][] = [["17 فأقل", 0, 17], ["18–20", 18, 20], ["21–23", 21, 23], ["24–27", 24, 27], ["28–30", 28, 30], ["31–34", 31, 34], ["35 فأكثر", 35, 200]];
/** العمر بسنة الميلاد (قرار مجلس الإدارة): سنة بداية الموسم − سنة الميلاد */
export const ageByYear = (dob: string, seasonStart: string) => Number(seasonStart.slice(0, 4)) - Number(dob.slice(0, 4));

/** م4 من العقد: رسوم 3% على عقود المحترفين المعتمدة في الموسم، حسب النادي */
export async function feesReport(sc: Scope | null, seasonId: number, clubId?: number | null) {
  const rows = await db.select({ c: contracts, player: players.fullName, club: clubs.name, ch: charges })
    .from(contracts).innerJoin(registrations, eq(registrations.id, contracts.registrationId))
    .innerJoin(players, eq(players.id, contracts.playerId)).innerJoin(clubs, eq(clubs.id, contracts.clubId))
    .leftJoin(charges, eq(charges.id, contracts.feeChargeId))
    .where(and(eq(registrations.seasonId, seasonId), inArray(contracts.status, ["ACTIVE", "EXPIRED", "TERMINATED"]), clubIn(sc, contracts.clubId), clubId ? eq(contracts.clubId, clubId) : undefined))
    .orderBy(clubs.name, contracts.number);
  const list = rows.map(({ c, player, club, ch }) => {
    const value = Number(c.totalValue) || 0;
    const exempt = c.kind === "LOAN";
    const fee = exempt ? 0 : Math.round(value * FEE_RATE * 100) / 100;
    const manual = !exempt && !ch && c.currency !== "LYD" && value > 0; // عملة أجنبية: تُسجل يدويًا من المالية
    const due = ch ? Number(ch.amount) : 0;
    const paid = ch ? Number(ch.paidAmount) : 0;
    const waived = ch?.status === "WAIVED" || ch?.status === "CANCELLED";
    return { id: c.id, number: c.number, clubId: c.clubId, club, player, kind: c.kind, currency: c.currency, value, fee, exempt, manual, due, paid, waived, left: waived ? 0 : Math.max(due - paid, 0) };
  });
  const byClub = new Map<number, { club: string; n: number; value: number; due: number; paid: number; left: number; exempt: number; manual: number }>();
  for (const x of list) {
    const g = byClub.get(x.clubId) ?? { club: x.club, n: 0, value: 0, due: 0, paid: 0, left: 0, exempt: 0, manual: 0 };
    g.n++; if (x.currency === "LYD") g.value += x.value; g.due += x.due; g.paid += x.paid; g.left += x.left;
    if (x.exempt) g.exempt++; if (x.manual) g.manual++;
    byClub.set(x.clubId, g);
  }
  return { list, clubs: [...byClub.entries()].map(([id, g]) => ({ id, ...g })) };
}

/** اللاعبون المعتمدون في الموسم مع النادي — أساس إحصائيات العمر والجنسية */
async function approvedPlayers(sc: Scope | null, seasonId: number, clubId?: number | null, level?: string | null) {
  const [s] = await db.select().from(seasons).where(eq(seasons.id, seasonId));
  if (!s) return { season: null, rows: [] };
  const rows = await db.select({ pid: players.id, dob: players.dateOfBirth, nat: players.nationality, foreign: players.isForeign, level: players.professionalLevel, clubId: clubs.id, club: clubs.name })
    .from(registrations).innerJoin(players, eq(players.id, registrations.playerId)).innerJoin(clubs, eq(clubs.id, registrations.clubId))
    .where(and(eq(registrations.seasonId, seasonId), eq(registrations.status, "APPROVED"), clubIn(sc, registrations.clubId), clubId ? eq(registrations.clubId, clubId) : undefined,
      level === "PRO" ? inArray(players.professionalLevel, ["PROFESSIONAL"]) : level === "AMATEUR" ? eq(players.professionalLevel, "AMATEUR") : undefined));
  return { season: s, rows };
}

export async function ageReport(sc: Scope | null, seasonId: number, clubId?: number | null, level?: string | null) {
  const { season, rows } = await approvedPlayers(sc, seasonId, clubId, level);
  if (!season) return { clubs: [], years: [], total: 0, avg: 0 };
  const byClub = new Map<number, { club: string; bands: number[]; sum: number; n: number }>();
  const years = new Map<number, number>();
  for (const r of rows) {
    const age = ageByYear(r.dob, season.startDate);
    const g = byClub.get(r.clubId) ?? { club: r.club, bands: AGE_BANDS.map(() => 0), sum: 0, n: 0 };
    const bi = AGE_BANDS.findIndex(([, a, b]) => age >= a && age <= b);
    if (bi >= 0) g.bands[bi]++;
    g.sum += age; g.n++;
    byClub.set(r.clubId, g);
    const y = Number(r.dob.slice(0, 4));
    years.set(y, (years.get(y) ?? 0) + 1);
  }
  const list = [...byClub.values()].sort((a, b) => a.club.localeCompare(b.club, "ar")).map((g) => ({ ...g, avg: g.n ? g.sum / g.n : 0 }));
  const total = rows.length;
  return { clubs: list, years: [...years.entries()].sort((a, b) => a[0] - b[0]), total, avg: total ? list.reduce((s, g) => s + g.sum, 0) / total : 0 };
}

export async function nationalityReport(sc: Scope | null, seasonId: number, clubId?: number | null, level?: string | null) {
  const { rows } = await approvedPlayers(sc, seasonId, clubId, level);
  const m = new Map<string, { nat: string; n: number; pro: number; am: number; clubs: Map<string, number> }>();
  for (const r of rows) {
    const k = (r.nat || "—").trim();
    const g = m.get(k) ?? { nat: k, n: 0, pro: 0, am: 0, clubs: new Map() };
    g.n++; if (r.level === "AMATEUR") g.am++; else g.pro++;
    g.clubs.set(r.club, (g.clubs.get(r.club) ?? 0) + 1);
    m.set(k, g);
  }
  return { total: rows.length, list: [...m.values()].sort((a, b) => b.n - a.n).map((g) => ({ ...g, clubs: [...g.clubs.entries()].sort((a, b) => b[1] - a[1]) })) };
}

/** نهاية العقود: mode=season (تنتهي ضمن الموسم) أو mode=year (تنتهي خلال سنة ميلادية) */
export async function expiryReport(sc: Scope | null, mode: "season" | "year", key: number, clubId?: number | null) {
  let from: string, to: string, label: string;
  if (mode === "season") {
    const [s] = await db.select().from(seasons).where(eq(seasons.id, key));
    if (!s) return { label: "", from: "", to: "", list: [] };
    from = s.startDate; to = s.endDate; label = `الموسم ${s.name}`;
  } else { from = `${key}-01-01`; to = `${key}-12-31`; label = `سنة ${key}`; }
  const list = await db.select({ c: contracts, player: players.fullName, cardNo: players.cardNo, nat: players.nationality, club: clubs.name })
    .from(contracts).innerJoin(players, eq(players.id, contracts.playerId)).innerJoin(clubs, eq(clubs.id, contracts.clubId))
    .where(and(inArray(contracts.status, ["ACTIVE", "EXPIRED"]), gte(contracts.endDate, from), lte(contracts.endDate, to), clubIn(sc, contracts.clubId), clubId ? eq(contracts.clubId, clubId) : undefined))
    .orderBy(clubs.name, contracts.endDate, desc(contracts.id));
  return { label, from, to, list };
}

export const daysLeft = (end: string, ref: string) => Math.round((Date.parse(end) - Date.parse(ref)) / 864e5);
