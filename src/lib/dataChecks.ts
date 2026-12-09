import "server-only";
import { and, eq, inArray, isNull, isNotNull, lt, gt, or, sql, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { players, registrations, clubs, staff, matches, assignments, competitions, officials } from "@/db/schema";
import { getCurrentSeason } from "./registration";
import { nidMismatch } from "./regchecks";
import type { Scope } from "./scope";

export type Issue = { title: string; detail?: string | null; link: string; club?: string | null };
export type Check = { key: string; scope: "REG" | "COMP" | "REF"; title: string; hint: string; level: "high" | "mid" | "low"; items: Issue[] };

const CARD = /^\d{6}M\d{2}$/;

/** فحوصات حيّة لجودة البيانات — تُحسب عند فتح اللوحة ولا تُخزّن (تختفي الملاحظة تلقائيًا بمجرد التصحيح) */
export async function runChecks(scope: "REG" | "COMP" | "REF" | "ALL", sc?: Scope | null): Promise<Check[]> {
  const clubFilter = sc ? (sc.clubIds.length ? sc.clubIds : [-1]) : undefined;
  const compFilter = sc ? (sc.compIds.length ? sc.compIds : [-1]) : undefined;
  const out: Check[] = [];
  const season = await getCurrentSeason();
  if (!season) return out;

  if (scope === "REG" || scope === "ALL") {
    const rows = await db.select({ p: players, club: clubs.name, clubId: clubs.id }).from(registrations)
      .innerJoin(players, eq(players.id, registrations.playerId)).innerJoin(clubs, eq(clubs.id, registrations.clubId))
      .where(and(eq(registrations.seasonId, season.id), eq(registrations.status, "APPROVED"), clubFilter ? inArray(registrations.clubId, clubFilter) : undefined));
    const it = (p: typeof players.$inferSelect, club: string, detail?: string): Issue => ({ title: p.fullName, detail, club, link: `/registration/players/${p.id}` });
    out.push({ key: "no-card", scope: "REG", level: "high", title: "لاعبون مقيدون بلا رقم بطاقة", hint: "يظهر اللاعب في قرارات لجنة المسابقات برقم بطاقته؛ بدون رقم لا يمكن مطابقته إلا بالاسم. أدخل «رقم البطاقة (MA ID)» من ملف اللاعب.",
      items: rows.filter((r) => !r.p.cardNo?.trim()).map((r) => it(r.p, r.club)) });
    out.push({ key: "bad-card", scope: "REG", level: "high", title: "رقم بطاقة بصيغة غير صحيحة", hint: "الصيغة الصحيحة: 6 أرقام ثم M ثم رقمان، مثل 000286M00.",
      items: rows.filter((r) => r.p.cardNo?.trim() && !CARD.test(r.p.cardNo.trim().toUpperCase())).map((r) => it(r.p, r.club, `الرقم الحالي: ${r.p.cardNo}`)) });
    const byCard = new Map<string, typeof rows>();
    for (const r of rows) { const c = r.p.cardNo?.trim().toUpperCase(); if (c) byCard.set(c, [...(byCard.get(c) ?? []), r]); }
    out.push({ key: "dup-card", scope: "REG", level: "high", title: "رقم بطاقة مكرر لأكثر من لاعب", hint: "كل رقم بطاقة يخص لاعبًا واحدًا — قد يكون سجلًا مكررًا (ادمجه) أو خطأ إدخال.",
      items: [...byCard.entries()].filter(([, v]) => v.length > 1).flatMap(([c, v]) => v.map((r) => it(r.p, r.club, `${c} — مكرر مع: ${v.filter((x) => x.p.id !== r.p.id).map((x) => x.p.fullName).join("، ")}`))) });
    out.push({ key: "card-year", scope: "REG", level: "mid", title: "رقم البطاقة لا يطابق سنة الميلاد", hint: "آخر رقمين في البطاقة (بعد M) هما سنة الميلاد عادة — إما تاريخ الميلاد خطأ أو رقم البطاقة.",
      items: rows.filter((r) => { const m = r.p.cardNo?.trim().toUpperCase().match(/^\d{6}M(\d{2})$/); return m && m[1] !== r.p.dateOfBirth.slice(2, 4); })
        .map((r) => it(r.p, r.club, `البطاقة ${r.p.cardNo} — الميلاد ${r.p.dateOfBirth}`)) });
    out.push({ key: "nid", scope: "REG", level: "mid", title: "رقم وطني لا يطابق الجنس أو سنة الميلاد", hint: "الخانة الأولى للجنس والخانات 2–5 لسنة الميلاد.",
      items: rows.map((r) => ({ r, w: nidMismatch(r.p.nationalId, r.p.dateOfBirth, r.p.gender) })).filter((x) => x.w).map(({ r, w }) => it(r.p, r.club, w!.replace("الرقم الوطني لا يطابق البيانات: ", ""))) });
    out.push({ key: "no-id", scope: "REG", level: "low", title: "بلا رقم وطني ولا رقم جواز", hint: "اللاعب الليبي يحتاج رقمًا وطنيًا، والأجنبي رقم جواز.",
      items: rows.filter((r) => !r.p.nationalId && !r.p.passportNo).map((r) => it(r.p, r.club)) });
    const td = new Date().toISOString().slice(0, 10), soon = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
    out.push({ key: "passport-expired", scope: "REG", level: "mid", title: "جواز سفر منتهي الصلاحية", hint: "التسجيل بجواز السفر — حدّث رقم الجواز الجديد وتاريخ إصداره وانتهائه في ملف اللاعب.",
      items: rows.filter((r) => r.p.passportExpiry && r.p.passportExpiry < td).map((r) => it(r.p, r.club, `انتهى في ${r.p.passportExpiry}`)) });
    out.push({ key: "passport-soon", scope: "REG", level: "low", title: "جواز سفر ينتهي خلال 60 يومًا", hint: "نبّه النادي لتجديد جواز اللاعب.",
      items: rows.filter((r) => r.p.passportExpiry && r.p.passportExpiry >= td && r.p.passportExpiry <= soon).map((r) => it(r.p, r.club, `ينتهي في ${r.p.passportExpiry}`)) });
    out.push({ key: "no-photo", scope: "REG", level: "low", title: "بلا صورة شخصية", hint: "الصورة مطلوبة لطباعة البطاقة ولقائمة المباراة.",
      items: rows.filter((r) => !r.p.photoKey).map((r) => it(r.p, r.club)) });
    const st = await db.select({ s: staff, club: clubs.name }).from(staff).innerJoin(clubs, eq(clubs.id, staff.clubId))
      .where(and(eq(staff.seasonId, season.id), eq(staff.status, "APPROVED"), or(isNull(staff.cardNo), eq(staff.cardNo, "")), clubFilter ? inArray(staff.clubId, clubFilter) : undefined));
    out.push({ key: "staff-card", scope: "REG", level: "low", title: "مدربون وإداريون معتمدون بلا رقم بطاقة", hint: "يُطابَق المرافق في قرارات الإنذار برقم بطاقته.",
      items: st.map((x) => ({ title: x.s.fullName, club: x.club, link: `/registration/staff/${x.s.id}` })) });
  }

  if (scope === "COMP" || scope === "ALL") {
    const h = alias(clubs, "h"), a = alias(clubs, "a");
    const base = db.select({ m: matches, home: h.name, away: a.name, comp: competitions.name }).from(matches)
      .innerJoin(h, eq(h.id, matches.homeClubId)).innerJoin(a, eq(a.id, matches.awayClubId)).innerJoin(competitions, eq(competitions.id, matches.competitionId));
    const mi = (x: { m: typeof matches.$inferSelect; home: string; away: string; comp: string }, detail?: string): Issue =>
      ({ title: `${x.home} × ${x.away}`, detail: `${x.comp} — الأسبوع ${x.m.round}${x.m.kickoff ? ` — ${new Date(x.m.kickoff).toLocaleDateString("en-GB", { timeZone: "Africa/Tripoli" })}` : ""}${detail ? ` — ${detail}` : ""}`, link: `/matches/${x.m.id}` });
    const late = await base.where(and(eq(competitions.seasonId, season.id), compFilter ? inArray(matches.competitionId, compFilter) : undefined, lt(matches.kickoff, new Date(Date.now() - 2 * 864e5)), notInArray(matches.status, ["POSTPONED", "CANCELLED"]), sql`${matches.reportStatus} <> 'APPROVED'`)).limit(200);
    out.push({ key: "late-result", scope: "COMP", level: "high", title: "مباريات انتهى موعدها بلا نتيجة معتمدة", hint: "مضى على موعدها أكثر من يومين ولم تُعتمد نتيجتها — أدخل القرار أو التقرير، أو سجّلها مؤجلة.",
      items: late.map((x) => mi(x, x.m.reportStatus === "SUBMITTED" ? "التقرير بانتظار الاعتماد" : "لا يوجد تقرير")) });
    const soon = await base.where(and(eq(competitions.seasonId, season.id), compFilter ? inArray(matches.competitionId, compFilter) : undefined, gt(matches.kickoff, new Date()), lt(matches.kickoff, new Date(Date.now() + 7 * 864e5)), eq(matches.status, "SCHEDULED"),
      sql`not exists (select 1 from ${assignments} where ${assignments.matchId} = ${matches.id} and ${assignments.role} = 'REFEREE')`)).limit(200);
    out.push({ key: "no-referee", scope: "COMP", level: "mid", title: "مباريات الأسبوع القادم بلا حكم ساحة", hint: "خلال 7 أيام ولم يُعيَّن لها حكم — تنبيه للجنة الحكام.", items: soon.map((x) => mi(x)) });
    const noTime = await base.where(and(eq(competitions.seasonId, season.id), compFilter ? inArray(matches.competitionId, compFilter) : undefined, isNull(matches.kickoff), eq(matches.status, "SCHEDULED"), isNotNull(matches.round))).limit(200);
    out.push({ key: "no-kickoff", scope: "COMP", level: "low", title: "مباريات بلا موعد محدد", hint: "لم يُحدد لها تاريخ ووقت بعد.", items: noTime.map((x) => mi(x)) });
  }
  if (scope === "REF" || scope === "ALL") {
    const os = await db.select().from(officials).where(and(eq(officials.status, "ACTIVE"), notInArray(officials.type, ["COMMISSIONER", "REF_OBSERVER"]),
      sc ? (sc.officialIds.length ? inArray(officials.id, sc.officialIds) : sql`false`) : undefined));
    const oi = (o: typeof officials.$inferSelect, detail?: string): Issue => ({ title: o.fullName, detail, link: `/referees/${o.id}` });
    out.push({ key: "ref-grade", scope: "REF", level: "high", title: "حكام بلا درجة تحكيمية", hint: "أُضيفوا من كشوف التكليفات بدرجة «غير محددة» — حدّد الدرجة من ملف الحكم.",
      items: os.filter((o) => o.grade === "UNSET").map((o) => oi(o)) });
    out.push({ key: "ref-data", scope: "REF", level: "mid", title: "حكام ببيانات ناقصة", hint: "أكمل من ملف الحكم: الهاتف، المدينة، تاريخ الميلاد، رقم الرخصة.",
      items: os.map((o) => ({ o, miss: [!o.phone && "الهاتف", !o.city && "المدينة", !o.dateOfBirth && "تاريخ الميلاد", !o.licenseNo && "رقم العضوية", !o.region && "الاتحاد الذي ينتمي إليه"].filter(Boolean) }))
        .filter((x) => x.miss.length).map((x) => oi(x.o, "ينقص: " + x.miss.join("، "))) });
    out.push({ key: "ref-fifa", scope: "REF", level: "low", title: "حكام بلا معرّف FIFA Connect", hint: "المعرّف الدولي يربط الحكم بسجله في FIFA Connect.",
      items: os.filter((o) => !o.fifaId?.trim()).map((o) => oi(o)) });
  }
  return out;
}
