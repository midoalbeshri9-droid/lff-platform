// بيانات الواجهة العامة: شريط المباريات، العدّاد، خريطة الأندية، الترتيب والهدافون
import { and, asc, desc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { clubs, competitions, matches, seasons, stadiums } from "@/db/schema";
import { standings, topScorers } from "@/lib/competition";

/** إحداثيات المدن الليبية (خط العرض، خط الطول) */
export const CITY_COORDS: Record<string, [number, number]> = {
  "طرابلس": [32.887, 13.191], "بنغازي": [32.116, 20.068], "مصراتة": [32.377, 15.092], "الزاوية": [32.757, 12.728],
  "درنة": [32.767, 22.637], "طبرق": [32.083, 23.976], "سرت": [31.205, 16.588], "البيضاء": [32.762, 21.755],
  "الخمس": [32.648, 14.262], "زليتن": [32.467, 14.567], "صبراتة": [32.793, 12.484], "غريان": [32.172, 13.02],
  "سبها": [27.037, 14.426], "المرج": [32.492, 20.833], "اجدابيا": [30.755, 20.226], "الزنتان": [31.932, 12.248],
  "العزيزية": [32.531, 13.02], "ترهونة": [32.435, 13.634], "زوارة": [32.931, 12.082], "الكفرة": [24.183, 23.283],
  "اوباري": [26.59, 12.776], "غات": [24.963, 10.172], "نالوت": [31.868, 10.982], "يفرن": [32.063, 12.527],
  "بني وليد": [31.757, 13.983], "القبة": [32.759, 22.245], "شحات": [32.827, 21.862], "توكرة": [32.533, 20.583],
  "سوسة": [32.9, 21.963], "براك": [27.55, 14.271], "مرزق": [25.916, 13.918], "هون": [29.126, 15.948],
  "جالو": [29.033, 21.55], "البريقة": [30.406, 19.578], "تاجوراء": [32.882, 13.35], "جنزور": [32.817, 13.017],
  "الجميل": [32.85, 12.06], "الأبيار": [32.19, 20.6], "رقدالين": [32.88, 11.86], "العجيلات": [32.757, 12.376],
};
const ALIASES: [RegExp, string][] = [
  [/مصرات/, "مصراتة"], [/طرابلس/, "طرابلس"], [/بنغاز/, "بنغازي"], [/الزاوي/, "الزاوية"], [/درن|دارنس/, "درنة"],
  [/طبرق/, "طبرق"], [/سرت/, "سرت"], [/البيضاء/, "البيضاء"], [/الخمس/, "الخمس"], [/زليتن/, "زليتن"],
  [/صبرات/, "صبراتة"], [/غريان/, "غريان"], [/سبها/, "سبها"], [/المرج/, "المرج"], [/[اأإ]جدابيا/, "اجدابيا"],
  [/الزنتان/, "الزنتان"], [/العزيزية/, "العزيزية"], [/ترهون/, "ترهونة"], [/زوار/, "زوارة"], [/الكفرة/, "الكفرة"],
  [/[اأ]وباري/, "اوباري"], [/غات/, "غات"], [/نالوت/, "نالوت"], [/يفرن/, "يفرن"], [/بني ?وليد/, "بني وليد"],
  [/القبة/, "القبة"], [/شحات/, "شحات"], [/توكرة/, "توكرة"], [/سوسة/, "سوسة"], [/براك/, "براك"], [/مرزق/, "مرزق"],
  [/هون/, "هون"], [/جالو/, "جالو"], [/البريقة/, "البريقة"], [/تاجوراء/, "تاجوراء"], [/جنزور/, "جنزور"],
  [/الجميل/, "الجميل"], [/الأبيار|الابيار/, "الأبيار"], [/رقدالين/, "رقدالين"], [/العجيلات/, "العجيلات"],
];
/** مدن أندية معروفة — تُستخدم فقط إن لم تُسجَّل مدينة النادي في بياناته (الإدارة ← الأندية) */
const KNOWN: Record<string, string> = {
  "الأهلي طرابلس": "طرابلس", "الاتحاد": "طرابلس", "المدينة": "طرابلس", "الأولمبي": "الزاوية",
  "السويحلي": "مصراتة", "الاتحاد المصراتي": "مصراتة", "الخمس": "الخمس",
  "الأهلي بنغازي": "بنغازي", "الهلال": "بنغازي", "النصر": "بنغازي", "التحدي": "بنغازي", "بنغازي الجديدة": "بنغازي",
  "الأفريقي": "درنة", "دارنس": "درنة", "البطنان": "طبرق", "الأخضر": "البيضاء", "خليج سرت": "سرت", "التعاون": "اجدابيا",
  "البشائر": "مصراتة", "الصباح": "مصراتة", "الشموع": "مصراتة", "الوطن": "الزاوية", "المجد": "طرابلس", "الملعب الليبي": "طرابلس",
  "الاتحاد العسكري": "بنغازي", "الشرارة": "سبها", "الصداقة": "شحات",
};

export function cityOf(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    if (!t) continue;
    const s = t.trim();
    if (CITY_COORDS[s]) return s;
    for (const [re, c] of ALIASES) if (re.test(s)) return c;
  }
  return null;
}

export type TickerItem = { id: number; home: string; away: string; hs: number | null; as: number | null; status: string; kickoff: string | null; venue: string | null; group: string | null };
export type MapCity = { city: string; lat: number; lon: number; clubs: string[] };
export type LandingData = {
  competition: { id: number; name: string } | null;
  ticker: TickerItem[];
  next: TickerItem | null;
  groups: { group: string; rows: { name: string; p: number; gd: number; pts: number }[] }[];
  scorers: { name: string; club: string; goals: number }[];
  cities: MapCity[];
};

/** بيانات تجريبية للمعاينة المحلية فقط (LANDING_DEMO=1) */
function demo(): LandingData {
  const t = (h: number) => new Date(Date.now() + h * 36e5).toISOString();
  const M = (id: number, home: string, away: string, h: number, hs: number | null = null, as: number | null = null, v = "مصراتة الدولي"): TickerItem => ({ id, home, away, hs, as, status: hs === null ? "SCHEDULED" : "PLAYED", kickoff: t(h), venue: v, group: "أ" });
  const ticker = [M(1, "الاتحاد", "البشائر", -40, 1, 0, "العزيزية"), M(2, "الشموع", "الخمس", -20, 3, 0), M(3, "الأهلي بنغازي", "الصداقة", 5, null, null, "بنغازي الدولي"), M(4, "الأفريقي", "الهلال", 27, null, null, "درنة البلدي"), M(5, "الأولمبي", "المدينة", 50, null, null, "الزاوية")];
  const C = (city: string, ...clubs: string[]): MapCity => ({ city, lat: CITY_COORDS[city][0], lon: CITY_COORDS[city][1], clubs });
  return {
    competition: { id: 1, name: "الدوري الليبي الممتاز 2026-2027" }, ticker, next: ticker[2],
    groups: [{ group: "أ", rows: [{ name: "الأهلي طرابلس", p: 8, gd: 12, pts: 20 }, { name: "الاتحاد", p: 8, gd: 10, pts: 19 }, { name: "السويحلي", p: 8, gd: 5, pts: 15 }, { name: "الاتحاد المصراتي", p: 8, gd: 3, pts: 14 }] },
      { group: "ب", rows: [{ name: "الأهلي بنغازي", p: 8, gd: 9, pts: 18 }, { name: "الهلال", p: 8, gd: 6, pts: 16 }, { name: "التحدي", p: 8, gd: 4, pts: 15 }, { name: "النصر", p: 8, gd: 2, pts: 13 }] }],
    scorers: [{ name: "لاعب أول", club: "الاتحاد", goals: 7 }, { name: "لاعب ثانٍ", club: "الأهلي بنغازي", goals: 6 }, { name: "لاعب ثالث", club: "السويحلي", goals: 5 }],
    cities: [C("طرابلس", "الأهلي طرابلس", "الاتحاد", "المدينة", "الملعب الليبي"), C("بنغازي", "الأهلي بنغازي", "الهلال", "النصر", "التحدي", "بنغازي الجديدة"), C("مصراتة", "السويحلي", "الاتحاد المصراتي", "الشموع"), C("الزاوية", "الأولمبي"), C("درنة", "دارنس", "الأفريقي"), C("طبرق", "البطنان"), C("سرت", "خليج سرت"), C("البيضاء", "الأخضر"), C("الخمس", "الخمس")],
  };
}

export async function landingData(): Promise<LandingData> {
  if (process.env.LANDING_DEMO === "1" && process.env.VERCEL !== "1") return demo();
  const empty: LandingData = { competition: null, ticker: [], next: null, groups: [], scorers: [], cities: [] };
  try {
    const comps = await db.select({ id: competitions.id, name: competitions.name, status: competitions.status })
      .from(competitions).innerJoin(seasons, eq(seasons.id, competitions.seasonId))
      .where(and(eq(competitions.isPublic, true), ne(competitions.status, "DRAFT")))
      .orderBy(desc(competitions.seasonId), asc(competitions.id));
    if (!comps.length) return empty;
    const comp = comps.find((c) => /الممتاز/.test(c.name) && c.status !== "FINISHED") ?? comps.find((c) => c.status !== "FINISHED") ?? comps[0];
    const compIds = comps.filter((c) => c.status !== "FINISHED").map((c) => c.id);
    const ids = compIds.length ? compIds : [comp.id];

    const H = alias(clubs, "h"), A = alias(clubs, "a");
    const sel = { id: matches.id, home: H.name, away: A.name, hs: matches.homeScore, as: matches.awayScore, status: matches.status, kickoff: matches.kickoff, venue: matches.venue, sname: stadiums.name, group: matches.groupName };
    const base = () => db.select(sel).from(matches).innerJoin(H, eq(H.id, matches.homeClubId)).innerJoin(A, eq(A.id, matches.awayClubId)).leftJoin(stadiums, eq(stadiums.id, matches.stadiumId));
    const now = new Date();
    const from = new Date(now.getTime() - 3 * 864e5), to = new Date(now.getTime() + 4 * 864e5);
    let rows = await base().where(and(inArray(matches.competitionId, ids), gte(matches.kickoff, from), lte(matches.kickoff, to), ne(matches.status, "CANCELLED"))).orderBy(asc(matches.kickoff)).limit(30);
    if (rows.length < 4) {
      const past = await base().where(and(inArray(matches.competitionId, ids), inArray(matches.status, ["PLAYED", "FORFEIT"]))).orderBy(desc(matches.kickoff)).limit(8);
      const fut = await base().where(and(inArray(matches.competitionId, ids), eq(matches.status, "SCHEDULED"), gte(matches.kickoff, now))).orderBy(asc(matches.kickoff)).limit(8);
      rows = [...past.reverse(), ...fut];
    }
    const toItem = (r: (typeof rows)[number]): TickerItem => ({ id: r.id, home: r.home, away: r.away, hs: r.hs, as: r.as, status: r.status, kickoff: r.kickoff ? r.kickoff.toISOString() : null, venue: r.sname ?? r.venue, group: r.group });
    const ticker = rows.map(toItem);

    const [nx] = await base().where(and(inArray(matches.competitionId, ids), eq(matches.status, "SCHEDULED"), gte(matches.kickoff, now))).orderBy(asc(matches.kickoff)).limit(1);

    const st = await standings(comp.id);
    const gnames = [...new Set(st.map((r) => r.group ?? ""))];
    const groups = gnames.map((g) => ({ group: g, rows: st.filter((r) => (r.group ?? "") === g).slice(0, 4).map((r) => ({ name: r.name, p: r.p, gd: r.gd, pts: r.pts })) }));
    const scorers = (await topScorers(comp.id, 5)).map((r) => ({ name: r.name, club: r.club, goals: r.goals }));

    // مدن الأندية: المدينة المسجلة للنادي أو لملعبه ← قائمة الأندية المعروفة ← اسم النادي (لا تخمين من ملاعب المباريات)
    const clubIds = [...new Set(st.map((r) => r.clubId))];
    const cities: Record<string, Set<string>> = {};
    if (clubIds.length) {
      const S = alias(stadiums, "s");
      const cl = await db.select({ id: clubs.id, name: clubs.name, city: clubs.city, region: clubs.region, scity: S.city, sname: S.name })
        .from(clubs).leftJoin(S, eq(S.id, clubs.mainStadiumId)).where(inArray(clubs.id, clubIds));
      for (const c of cl) {
        const city = cityOf(c.city, c.scity) ?? KNOWN[c.name] ?? cityOf(c.name, c.region, c.sname);
        if (city) (cities[city] ??= new Set()).add(c.name);
      }
    }
    return {
      competition: { id: comp.id, name: comp.name },
      ticker,
      next: nx ? toItem(nx) : null,
      groups,
      scorers,
      cities: Object.entries(cities).map(([city, set]) => ({ city, lat: CITY_COORDS[city][0], lon: CITY_COORDS[city][1], clubs: [...set] })),
    };
  } catch (e) {
    console.error("landingData", e);
    return empty;
  }
}
