/* eslint-disable no-console */
// بيانات النسخة التجريبية (المحاكاة): أندية الدوري الممتاز بأسمائها، ولاعبون وحكام ومباريات وهمية
// لا يعمل إلا على قاعدة اسمها يحوي "demo" — حماية لقاعدة الاتحاد الحقيقية
process.env.LFF_SEED_LIB = "1";
process.env.SEED_ADMIN_PASSWORD = "Demo@2026";
import bcrypt from "bcryptjs";
import type { Role } from "./schema";
import { sql, eq } from "drizzle-orm";

const url = process.env.DATABASE_URL ?? "";
const dbName = url.startsWith("pglite:") ? url : (url.split("?")[0].split("/").pop() ?? "");
if (!/demo/i.test(dbName)) {
  console.error(`✗ رُفض: قاعدة البيانات «${dbName}» ليست قاعدة تجريبية (يجب أن يحوي اسمها demo). لم يتغير شيء.`);
  process.exit(1);
}

const G1: [string, string, string][] = [
  ["الأهلي طرابلس", "طرابلس", "طرابلس الدولي"], ["الاتحاد", "طرابلس", "طرابلس الدولي"], ["المدينة", "طرابلس", "النهر الصناعي"], ["الأولمبي", "الزاوية", "الزاوية"],
  ["الوطن", "طرابلس", "العزيزية"], ["الملعب الليبي", "طرابلس", "النهر الصناعي"], ["الشموع", "طرابلس", "مصراتة الدولي"], ["البشائر", "طرابلس", "السويحلي"],
  ["المجد", "طرابلس", "النهر الصناعي"], ["الخمس", "الخمس", "الرياضية الخمس"], ["السويحلي", "مصراتة", "السويحلي"], ["الاتحاد المصراتي", "مصراتة", "مصراتة الدولي"], ["الصباح", "سبها", "مصراتة الدولي"],
];
const G2: [string, string, string][] = [
  ["الأهلي بنغازي", "بنغازي", "بنغازي الدولي"], ["النصر", "بنغازي", "شهداء بنينا"], ["الهلال", "بنغازي", "شهداء بنينا"], ["التحدي", "بنغازي", "شهداء بنينا"],
  ["بنغازي الجديدة", "بنغازي", "شهداء بنينا"], ["الأخضر", "البيضاء", "الوادي الكبير"], ["الصداقة", "شحات", "الوادي الكبير"], ["دارنس", "درنة", "درنة البلدي"],
  ["الأفريقي", "درنة", "درنة البلدي"], ["البطنان", "طبرق", "طبرق البلدي"], ["التعاون", "اجدابيا", "10 يونيو"], ["الشرارة", "سبها", "مجمع الجامعات"],
  ["خليج سرت", "سرت", "الرياضية سرت"], ["الاتحاد العسكري", "طرابلس", "الاتحاد العسكري"],
];
const FIRST = ["محمد", "أحمد", "علي", "عمر", "خالد", "يوسف", "إبراهيم", "عبدالله", "مصطفى", "حسام", "أنس", "معاذ", "سالم", "طارق", "مهند", "أيمن", "صلاح", "وليد", "فرج", "ناصر", "حمزة", "إسماعيل", "عبدالرحمن", "مروان", "فيصل", "نوري", "جمال", "رضا", "بشير", "منصور"];
const FAM = ["الورفلي", "الترهوني", "الزنتاني", "البرعصي", "العبيدي", "الفيتوري", "القماطي", "الشريف", "المغربي", "الككلي", "السنوسي", "بن عامر", "الحاسي", "المسماري", "الزوي", "الشيباني", "الغرياني", "العقوري", "المنفي", "الجهاني", "الطرابلسي", "الدرسي", "الفاخري", "المقريف"];
const FOREIGN = [["Moussa Traoré", "مالي"], ["Ibrahima Diallo", "غيني"], ["Samuel Mensah", "غاني"], ["Youssef Ben Salem", "تونسي"], ["Karim Haddad", "جزائري"], ["Cheikh Ndiaye", "سنغالي"], ["Ousmane Koné", "إيفواري"]];
const POS = ["GOALKEEPER", "GOALKEEPER", "DEFENDER", "DEFENDER", "DEFENDER", "DEFENDER", "DEFENDER", "DEFENDER", "MIDFIELDER", "MIDFIELDER", "MIDFIELDER", "MIDFIELDER", "MIDFIELDER", "MIDFIELDER", "FORWARD", "FORWARD", "FORWARD", "FORWARD", "MIDFIELDER", "DEFENDER", "FORWARD", "GOALKEEPER", "MIDFIELDER", "DEFENDER"] as const;
const REGIONS = ["الغربية", "طرابلس", "مصراتة", "خليج سرت", "بنغازي", "الجبل الأخضر", "طبرق", "الجنوبية"];
const REASONS = ["خشونة في اللعب", "سلوك غير رياضي", "مخالفة قانون اللعبة", "الاعتراض على قرارات الحكم", "تأخير استئناف اللعب"];

// مولد أرقام شبه عشوائي ثابت (نفس البيانات في كل تهيئة)
let st = 20261213;
const rnd = () => ((st = (st * 1103515245 + 12345) % 2147483648) / 2147483648);
const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];

(async () => {
  const { db } = await import("./index");
  const s = await import("./schema");
  const { base } = await import("./seed");
  const { migrate } = await import("./migrate");
  const { roundRobin } = await import("../lib/competitionPure");
  const { approveMatch } = await import("../lib/competition");

  await base();
  await migrate();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(s.clubs);
  if (n > 0) { console.log("البيانات التجريبية موجودة مسبقًا — لإعادة التهيئة شغّل demo-setup.bat واختر reset"); process.exit(0); }

  await db.insert(s.settings).values({ key: "demo_db", value: "1" }).onConflictDoNothing();
  await db.update(s.settings).set({ value: "الاتحاد الليبي لكرة القدم — نسخة تجريبية" }).where(eq(s.settings.key, "federation_name"));
  const [season] = await db.select().from(s.seasons).where(eq(s.seasons.isCurrent, true));
  const cats = await db.select().from(s.ageCategories);
  const senior = cats.find((c) => c.maxAge == null)!, u23 = cats.find((c) => c.maxAge === 23)!;
  await db.update(s.ageCategories).set({ maxForeign: 5 }).where(eq(s.ageCategories.id, senior.id));
  const pw = bcrypt.hashSync("Demo@2026", 10);
  const V = { isVerified: true, verifiedAt: new Date(), mustChangePassword: false, passwordHash: pw };

  // الدرجات والملاعب والأندية
  await db.insert(s.divisions).values([{ name: "الدوري الممتاز", level: 1 }, { name: "الدرجة الأولى", level: 2 }, { name: "الدرجة الثانية", level: 3 }, { name: "الدرجة الثالثة", level: 4 }]).onConflictDoNothing();
  const prem = (await db.select().from(s.divisions).where(eq(s.divisions.level, 1)))[0];
  const all = [...G1.map((x) => [...x, "أ"] as const), ...G2.map((x) => [...x, "ب"] as const)];
  const venueNames = [...new Set(all.map((x) => x[2]))];
  const stadiums = await db.insert(s.stadiums).values(venueNames.map((v) => ({ name: v, city: all.find((x) => x[2] === v)![1], capacity: ri(5, 40) * 1000, hasLights: rnd() > 0.4 }))).returning();
  const clubs = await db.insert(s.clubs).values(all.map(([name, city, stad], i) => ({ name, city, stadium: stad, code: `C${String(i + 1).padStart(2, "0")}`, divisionId: prem.id }))).returning();
  const groupOf = new Map(clubs.map((c, i) => [c.id, all[i][3]]));
  const stadOf = (cid: number) => stadiums.find((x) => x.name === clubs.find((c) => c.id === cid)!.stadium)!;

  // الحسابات
  const roles: [string, string, Role][] = [
    ["president", "رئيس الاتحاد (تجريبي)", "PRESIDENT"], ["sec.gen", "الأمين العام (تجريبي)", "SECRETARY_GENERAL"],
    ["reg.head", "رئيس لجنة القيد (تجريبي)", "REG_HEAD"], ["reg.staff", "موظف لجنة القيد (تجريبي)", "REG_STAFF"],
    ["comp.head", "رئيس لجنة المسابقات (تجريبي)", "COMP_HEAD"], ["comp.staff", "موظف لجنة المسابقات (تجريبي)", "COMP_STAFF"],
    ["ref.head", "رئيس لجنة الحكام (تجريبي)", "REF_HEAD"], ["ref.staff", "موظف لجنة الحكام (تجريبي)", "REF_STAFF"],
    ["fin.head", "رئيس اللجنة المالية (تجريبي)", "FIN_HEAD"], ["fin.staff", "موظف اللجنة المالية (تجريبي)", "FIN_STAFF"],
  ];
  await db.insert(s.users).values(roles.map(([username, fullName, role], i) => ({ username, fullName, role, email: `${username.replace(".", "_")}@demo.invalid`, phone: `0910000${String(100 + i)}`, ...V })));
  await db.insert(s.users).values(clubs.map((c, i) => ({ username: `club${String(i + 1).padStart(2, "0")}`, fullName: `مدير حساب ${c.name} (تجريبي)`, role: "CLUB_MANAGER" as const, clubId: c.id, email: `club${i + 1}@demo.invalid`, phone: `0920000${String(100 + i)}`, ...V })));
  await db.update(s.users).set({ email: "admin@demo.invalid", phone: "0910000099", mustChangePassword: false }).where(eq(s.users.username, "admin"));

  // اللاعبون والقيود والعقود
  let seq = 0, num = 0, pros = 0;
  const squad = new Map<number, number[]>();
  // نادٍ واحد بلا لاعبين (الاتحاد العسكري) لتجربة دورة القيد من البداية: يسجّل لاعبيه من حسابه ثم تعتمدهم لجنة القيد
  const EMPTY = "الاتحاد العسكري";
  for (const c of clubs) {
    const ids: number[] = [];
    squad.set(c.id, ids);
    if (c.name === EMPTY) continue;
    for (let i = 0; i < 24; i++) {
      seq++;
      const foreign = i >= 19 && i <= 21;
      const young = i >= 22;
      const yr = young ? ri(2004, 2006) : ri(1990, 2003);
      const dob = `${yr}-${String(ri(1, 12)).padStart(2, "0")}-${String(ri(1, 28)).padStart(2, "0")}`;
      const fx = foreign ? pick(FOREIGN) : null;
      const pro = foreign || rnd() < 0.55;
      const [p] = await db.insert(s.players).values({
        fullName: fx ? fx[0] : `${pick(FIRST)} ${pick(FIRST)} ${pick(FIRST)} ${pick(FAM)}`,
        cardNo: `9${String(seq).padStart(5, "0")}M${String(yr).slice(2)}`,
        nationalId: fx ? null : `1${yr}${String(seq).padStart(7, "0")}`, passportNo: fx ? `X${String(seq).padStart(7, "0")}` : null,
        dateOfBirth: dob, nationality: fx ? fx[1] : "ليبي", isForeign: !!fx, position: POS[i], professionalLevel: pro ? "PROFESSIONAL" : "AMATEUR", city: c.city, createdByClubId: c.id,
      }).returning();
      const status = i === 23 ? "SUBMITTED" : i === 22 && c.id % 3 === 0 ? "NEEDS_CORRECTION" : "APPROVED";
      if (status === "APPROVED") num++;
      const [r] = await db.insert(s.registrations).values({
        playerId: p.id, clubId: c.id, seasonId: season.id, type: "NEW", status, categoryId: young ? u23.id : senior.id, shirtNumber: i + 1,
        number: status === "APPROVED" ? `${season.name.slice(0, 4)}-${String(num).padStart(5, "0")}` : null,
        submittedAt: new Date(), submittedBy: `مدير حساب ${c.name}`, decidedAt: status === "APPROVED" ? new Date() : null, decidedBy: status === "APPROVED" ? "رئيس لجنة القيد (تجريبي)" : null,
        decisionReason: status === "NEEDS_CORRECTION" ? "الكشف الطبي غير واضح — يرجى رفع نسخة أوضح" : null,
      }).returning();
      await db.insert(s.registrationEvents).values({ registrationId: r.id, userName: `مدير حساب ${c.name}`, action: "إرسال إلى لجنة القيد" });
      if (status !== "APPROVED") continue;
      ids.push(p.id);
      if (pro) {
        pros++;
        const end = pros % 10 === 0 ? `${Number(season.name.slice(0, 4)) + 1}-01-31` : `${Number(season.name.slice(0, 4)) + ri(1, 3)}-06-30`;
        const monthly = ri(4, 40) * 1000;
        await db.insert(s.contracts).values({ registrationId: r.id, playerId: p.id, clubId: c.id, startDate: season.startDate, endDate: end, currency: fx ? "USD" : "LYD", monthlySalary: String(fx ? monthly / 5 : monthly), totalValue: String((fx ? monthly / 5 : monthly) * 24), status: "ACTIVE" });
        await db.update(s.registrations).set({ contractStart: season.startDate, contractEnd: end }).where(eq(s.registrations.id, r.id));
      }
    }
  }
  await db.insert(s.counters).values({ key: `reg:${season.name}`, value: num }).onConflictDoNothing();
  for (const [code, amount, pro] of [["REG_NEW", "100", "500"], ["REG_RENEWAL", "50", "300"], ["REG_TRANSFER", "200", "1000"], ["REG_LOAN", "150", "600"], ["CARD_REPLACEMENT", "25", null], ["STAFF_REG", "50", null]] as const)
    await db.update(s.feeTypes).set({ amount, amountPro: pro }).where(eq(s.feeTypes.code, code));

  // الحكام والمراقبون
  const offRows: (typeof s.officials.$inferInsert)[] = [];
  for (let i = 0; i < 24; i++) offRows.push({ fullName: `${pick(FIRST)} ${pick(FIRST)} ${pick(FAM)}`, type: "REFEREE", grade: pick(["INTERNATIONAL", "ELITE", "FIRST", "FIRST", "SECOND"] as const), region: pick(REGIONS), city: pick(["طرابلس", "بنغازي", "مصراتة", "سبها", "الزاوية"]), licenseNo: `R-${1000 + i}`, licenseExpiry: "2027-12-31", fitness: rnd() > 0.1 ? "PASSED" : "FAILED" });
  for (let i = 0; i < 30; i++) offRows.push({ fullName: `${pick(FIRST)} ${pick(FIRST)} ${pick(FAM)}`, type: "ASSISTANT", grade: pick(["ELITE", "FIRST", "SECOND"] as const), region: pick(REGIONS), city: pick(["طرابلس", "بنغازي", "مصراتة", "سبها"]), licenseNo: `A-${2000 + i}`, licenseExpiry: "2027-12-31", fitness: "PASSED" });
  for (let i = 0; i < 16; i++) offRows.push({ fullName: `${pick(FIRST)} ${pick(FIRST)} ${pick(FAM)}`, type: "COMMISSIONER", grade: "FIRST", region: pick(REGIONS), city: pick(["طرابلس", "بنغازي", "مصراتة"]) });
  const offs = await db.insert(s.officials).values(offRows).returning();
  const refs = offs.filter((o) => o.type === "REFEREE" && o.fitness === "PASSED"), ars = offs.filter((o) => o.type === "ASSISTANT"), obs = offs.filter((o) => o.type === "COMMISSIONER");
  await db.insert(s.users).values([
    { username: "referee1", fullName: refs[0].fullName, role: "REFEREE", officialId: refs[0].id, email: "referee1@demo.invalid", phone: "0930000101", ...V },
    { username: "observer1", fullName: obs[0].fullName, role: "OBSERVER", officialId: obs[0].id, email: "observer1@demo.invalid", phone: "0930000102", ...V },
  ]);
  await db.insert(s.refereeRates).values([
    { role: "REFEREE", amount: "400" }, { role: "AR1", amount: "250" }, { role: "AR2", amount: "250" }, { role: "FOURTH", amount: "150" }, { role: "COMMISSIONER", amount: "300" },
  ]).onConflictDoNothing();

  // المسابقة: مجموعتان ذهابًا وإيابًا كالدوري الممتاز
  const [comp] = await db.insert(s.competitions).values({ name: "الدوري الليبي الممتاز (تجريبي)", seasonId: season.id, divisionId: prem.id, categoryId: senior.id, type: "GROUPS_KNOCKOUT", legs: 2, pointsWin: 3, pointsDraw: 1, status: "ACTIVE", startDate: "2026-10-13", maxForeign: 5, maxForeignOnPitch: 3, yellowRules: "3:1,5:1,7:2" }).returning();
  const [stage1] = await db.insert(s.competitionStages).values({ competitionId: comp.id, seq: 1, name: "المرحلة الأولى", format: "GROUPS", legs: 2, qualifyPerGroup: 2, status: "ACTIVE" }).returning();
  await db.insert(s.competitionStages).values({ competitionId: comp.id, seq: 2, name: "المرحلة النهائية", format: "KNOCKOUT", legs: 1, finalLegs: 1, koPairing: "RANK", tieDecider: "ET_PENS", resetYellows: true });
  await db.insert(s.competitionTeams).values(clubs.map((c) => ({ competitionId: comp.id, clubId: c.id, groupName: groupOf.get(c.id)! })));
  await db.insert(s.stageTeams).values(clubs.map((c) => ({ stageId: stage1.id, clubId: c.id, groupName: groupOf.get(c.id)! })));
  const sq = [...squad.entries()].flatMap(([cid, ps]) => ps.map((p) => ({ competitionId: comp.id, clubId: cid, playerId: p })));
  for (let i = 0; i < sq.length; i += 200) await db.insert(s.competitionSquads).values(sq.slice(i, i + 200));

  const first = new Date("2026-10-15T15:30:00+02:00");
  const BY = "رئيس لجنة الحكام (تجريبي)";
  let played = 0, total = 0;
  for (const g of ["أ", "ب"]) {
    const ids = clubs.filter((c) => groupOf.get(c.id) === g).map((c) => c.id);
    for (const fx of roundRobin(ids, 2)) {
      total++;
      const ko = new Date(first.getTime() + (fx.round - 1) * 7 * 864e5 + ri(0, 2) * 864e5 + ri(0, 2) * 3600e3);
      const v = stadOf(fx.home);
      const [m] = await db.insert(s.matches).values({ competitionId: comp.id, stageId: stage1.id, round: fx.round, groupName: g, homeClubId: fx.home, awayClubId: fx.away, kickoff: ko, venue: v.name, city: v.city, stadiumId: v.id }).returning();
      const past = ko.getTime() < Date.now() - 864e5;
      const soon = ko.getTime() < Date.now() + 10 * 864e5;
      if (past || soon) {
        const used = new Set<number>(); const pickOff = (l: typeof offs) => { const o = l.filter((x) => !used.has(x.id))[ri(0, Math.max(0, l.length - used.size - 1)) % Math.max(1, l.length)] ?? l[0]; used.add(o.id); return o; };
        const crew: [typeof s.assignRoleEnum.enumValues[number], typeof offs][] = [["REFEREE", refs], ["AR1", ars], ["AR2", ars], ["FOURTH", refs], ["COMMISSIONER", obs]];
        await db.insert(s.assignments).values(crew.map(([role, l]) => ({ matchId: m.id, officialId: pickOff(l).id, role, status: past || rnd() > 0.4 ? "APPROVED" as const : "DRAFT" as const, assignedBy: BY, approvedBy: BY, approvedAt: new Date() })));
      }
      if (!past) continue;
      // نتيجة وأحداث وهمية ثم اعتماد التقرير (تُحسب الإيقافات تلقائيًا)
      const hs = ri(0, 3), as = ri(0, 2);
      const ev: (typeof s.matchEvents.$inferInsert)[] = [];
      for (const [cid, goals] of [[fx.home, hs], [fx.away, as]] as const) {
        const ps = squad.get(cid)!;
        if (!ps.length) continue; // النادي بلا لاعبين: نتيجة فقط بلا أحداث
        for (let k = 0; k < goals; k++) ev.push({ matchId: m.id, clubId: cid, playerId: ps[ri(8, ps.length - 1)], type: rnd() > 0.9 ? "PENALTY_GOAL" : "GOAL", minute: ri(3, 90) });
        for (let k = 0, y = ri(0, 3); k < y; k++) ev.push({ matchId: m.id, clubId: cid, playerId: ps[ri(2, ps.length - 1)], type: "YELLOW", minute: ri(10, 90), note: pick(REASONS) });
        if (rnd() > 0.9) ev.push({ matchId: m.id, clubId: cid, playerId: ps[ri(2, ps.length - 1)], type: "RED", minute: ri(30, 90), note: "سلوك عنيف" });
      }
      if (ev.length) await db.insert(s.matchEvents).values(ev);
      await db.update(s.matches).set({ homeScore: hs, awayScore: as, status: "PLAYED", reportStatus: "SUBMITTED", attendance: ri(0, 1) ? ri(500, 15000) : 0 }).where(eq(s.matches.id, m.id));
      await db.transaction((tx) => approveMatch(tx, m.id, "رئيس لجنة المسابقات (تجريبي)"));
      played++;
    }
  }
  console.log(`✓ النسخة التجريبية جاهزة: ${clubs.length} ناديًا (مجموعتان)، ${seq} لاعبًا (والاتحاد العسكري بلا لاعبين)، ${offs.length} حكمًا ومراقبًا، ${total} مباراة (${played} لُعبت واعتُمدت)`);
  console.log("  الحسابات: admin, president, sec.gen, reg.head, reg.staff, comp.head, comp.staff, ref.head, ref.staff, fin.head, fin.staff, club01..club27, referee1, observer1 — كلمة المرور: Demo@2026");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
