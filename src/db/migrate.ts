/* eslint-disable no-console */
// ترحيل البيانات بعد تحديث الجداول: يُشغَّل بعد drizzle-kit push (آمن للتكرار)
import "dotenv/config";
import { sql, eq, inArray } from "drizzle-orm";
import * as s from "./schema";
import { db } from "./index";
import { DEFAULT_PERMISSIONS, ALL_PERMISSIONS } from "../lib/permissions";

export async function migrate() {
  // 1) الحسابات القديمة (قبل نظام التفعيل) تُعتبر مفعّلة
  await db.execute(sql`update users set is_verified = true, verified_at = coalesce(verified_at, now())
    where is_verified = false and not exists (select 1 from user_tokens t where t.user_id = users.id and t.kind = 'VERIFY')`);

  // 2) الصلاحيات الجديدة: تُمنح للأدوار الافتراضية إن لم تكن موجودة في المصفوفة
  const rows = await db.select().from(s.rolePermissions);
  if (rows.length) {
    const known = new Set(rows.map((r) => r.permission));
    const knownRoles = new Set(rows.map((r) => r.role));
    const add: { role: s.Role; permission: string }[] = [];
    for (const [role, ps] of Object.entries(DEFAULT_PERMISSIONS) as [s.Role, string[]][]) {
      for (const p of ps) if (!known.has(p) || !knownRoles.has(role)) add.push({ role, permission: p });
    }
    if (add.length) await db.insert(s.rolePermissions).values(add).onConflictDoNothing();
    if (add.length) console.log(`✓ صلاحيات جديدة: ${add.length}`);
  }
  void ALL_PERMISSIONS;

  // 3) الإعدادات الافتراضية
  const defaults: Record<string, string> = {
    require_origin_consent: "1", appeal_days: "7", block_overdue: "0", block_overdue_min: "0", overdue_days: "30",
    contract_alert_days: "60", sms_enabled: "0",
  };
  for (const [key, value] of Object.entries(defaults)) await db.insert(s.settings).values({ key, value }).onConflictDoNothing();

  // 4) جدول الرسوم الافتراضي (بقيمة صفر حتى تحددها اللجنة المالية)
  const fees: [string, string][] = [
    ["REG_NEW", "رسوم قيد جديد"], ["REG_RENEWAL", "رسوم تجديد قيد"], ["REG_TRANSFER", "رسوم انتقال نهائي"], ["REG_LOAN", "رسوم إعارة"],
    ["REG_LOAN_RETURN", "رسوم عودة من إعارة"], ["CARD_REPLACEMENT", "رسوم بطاقة بديلة"], ["STAFF_REG", "رسوم قيد إداري / جهاز فني"],
  ];
  for (const [code, name] of fees) await db.insert(s.feeTypes).values({ code, name, amount: "0" }).onConflictDoNothing();

  // 5) دمج نوع المراقب: مراقب الحكام ← مراقب المباراة
  await db.update(s.officials).set({ type: "COMMISSIONER" }).where(eq(s.officials.type, "REF_OBSERVER"));
  const dup = await db.select().from(s.assignments).where(inArray(s.assignments.role, ["REF_OBSERVER"]));
  for (const a of dup) {
    const [c] = await db.select().from(s.assignments).where(sql`${s.assignments.matchId} = ${a.matchId} and ${s.assignments.role} = 'COMMISSIONER'`);
    if (!c) await db.update(s.assignments).set({ role: "COMMISSIONER" }).where(eq(s.assignments.id, a.id));
  }
  // 6) مراحل المسابقات: كل مسابقة قديمة تصبح مرحلة واحدة بنظامها، وتُربط بها فرقها ومبارياتها
  const comps = await db.select().from(s.competitions);
  for (const c of comps) {
    const [has] = await db.select({ id: s.competitionStages.id }).from(s.competitionStages).where(eq(s.competitionStages.competitionId, c.id)).limit(1);
    if (has) continue;
    const format = c.type === "CUP" ? "KNOCKOUT" : c.type === "LEAGUE" ? "LEAGUE" : "GROUPS";
    const name = format === "KNOCKOUT" ? "خروج المغلوب" : format === "GROUPS" ? "دور المجموعات" : "الدوري";
    const [st] = await db.insert(s.competitionStages).values({ competitionId: c.id, seq: 1, name, format, legs: format === "KNOCKOUT" ? 1 : c.legs, status: c.status === "FINISHED" ? "DONE" : "ACTIVE" }).returning();
    if (c.type === "GROUPS_KNOCKOUT") await db.insert(s.competitionStages).values({ competitionId: c.id, seq: 2, name: "الأدوار الإقصائية", format: "KNOCKOUT", legs: 1 });
    const teams = await db.select().from(s.competitionTeams).where(eq(s.competitionTeams.competitionId, c.id));
    if (teams.length) await db.insert(s.stageTeams).values(teams.map((t) => ({ stageId: st.id, clubId: t.clubId, groupName: t.groupName }))).onConflictDoNothing();
    await db.update(s.matches).set({ stageId: st.id }).where(sql`${s.matches.competitionId} = ${c.id} and ${s.matches.stageId} is null`);
    if (format === "KNOCKOUT") await db.update(s.matches).set({ tieNo: sql`${s.matches.id}`, leg: 1 }).where(sql`${s.matches.stageId} = ${st.id} and ${s.matches.tieNo} is null`);
  }

  // 7) تطبيق لائحة تنظيم المسابقات (2018) على المسابقات القائمة — مرة واحدة
  const [applied] = await db.select().from(s.settings).where(eq(s.settings.key, "lff_comp_reg_2018"));
  if (!applied) {
    await db.update(s.competitions).set({ tiebreak: "LFF" }).where(sql`${s.competitions.tiebreak} = 'GD'`);
    await db.update(s.competitions).set({ squadMax: 18 }).where(sql`${s.competitions.squadMax} = 20`);
    await db.insert(s.settings).values({ key: "lff_comp_reg_2018", value: new Date().toISOString() }).onConflictDoNothing();
  }

  // 8) سجل الملاعب: يُنشأ من ملاعب الأندية المسجلة، وتُربط المباريات بها بالاسم
  const clubRows = await db.select().from(s.clubs);
  for (const c of clubRows) {
    if (!c.stadium?.trim()) continue;
    await db.insert(s.stadiums).values({ name: c.stadium.trim(), city: c.city, clubId: c.id }).onConflictDoNothing();
  }
  await db.execute(sql`update "matches" set "stadium_id" = "stadiums"."id" from "stadiums" where "matches"."stadium_id" is null and trim("matches"."venue") = "stadiums"."name"`);
  // م26: الملعب الأساسي للنادي من الاسم المسجل سابقًا
  await db.execute(sql`update "clubs" set "main_stadium_id" = "stadiums"."id" from "stadiums" where "clubs"."main_stadium_id" is null and trim("clubs"."stadium") = "stadiums"."name"`);
  await db.insert(s.settings).values({ key: "min_rest_hours", value: "48" }).onConflictDoNothing();

  // 9) إعدادات البريد الافتراضية (فارغة حتى يضبطها المدير)
  await db.insert(s.settings).values({ key: "smtp_port", value: "465" }).onConflictDoNothing();
  // 10) درجات الدوري الافتراضية (تُنشأ مرة واحدة فقط — لا تُسند الأندية تلقائيًا)
  const [hasDiv] = await db.select({ id: s.divisions.id }).from(s.divisions).limit(1);
  if (!hasDiv) await db.insert(s.divisions).values([
    { name: "الدوري الممتاز", level: 1 }, { name: "الدرجة الأولى", level: 2 }, { name: "الدرجة الثانية", level: 3 }, { name: "الدرجة الثالثة", level: 4 },
  ]).onConflictDoNothing();
  // 11) نوع مستند عام لملف اللاعب (لا يُطلب إلزاميًا)
  await db.insert(s.documentTypes).values({ name: "مستند آخر", requiredFor: [], sortOrder: 99 }).onConflictDoNothing();
  // 12) مدير الدرجة يضيف الملاعب (مرة واحدة)
  const [st12] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_div_stadiums"));
  if (!st12) {
    await db.insert(s.rolePermissions).values({ role: "DIV_MANAGER", permission: "comp.stadiums" }).onConflictDoNothing();
    await db.insert(s.settings).values({ key: "mig_div_stadiums", value: new Date().toISOString() }).onConflictDoNothing();
  }
  // 13) مدير الدرجة يفتح فترات القيد لدرجته (مرة واحدة)
  const [st13] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_div_windows"));
  if (!st13) {
    await db.insert(s.rolePermissions).values({ role: "DIV_MANAGER", permission: "reg.windows" }).onConflictDoNothing();
    await db.insert(s.settings).values({ key: "mig_div_windows", value: new Date().toISOString() }).onConflictDoNothing();
  }
  // 14) القيود المستوردة كان رقم قيدها = رقم البطاقة: تُعطى أرقام قيد بصيغة المنظومة (رقم البطاقة يبقى في ملف اللاعب)
  const imported = await db.select({ id: s.registrations.id, season: s.seasons.name }).from(s.registrations)
    .innerJoin(s.players, eq(s.players.id, s.registrations.playerId)).innerJoin(s.seasons, eq(s.seasons.id, s.registrations.seasonId))
    .where(sql`${s.registrations.number} is not null and ${s.registrations.number} = ${s.players.cardNo}`).orderBy(s.registrations.id);
  for (const r of imported) {
    const [row] = await db.insert(s.counters).values({ key: `reg:${r.season}`, value: 1 })
      .onConflictDoUpdate({ target: s.counters.key, set: { value: sql`${s.counters.value} + 1` } }).returning();
    await db.update(s.registrations).set({ number: `${r.season.slice(0, 4)}-${String(row.value).padStart(5, "0")}` }).where(eq(s.registrations.id, r.id));
  }
  if (imported.length) console.log(`✓ أرقام قيد جديدة لـ ${imported.length} قيدًا مستوردًا`);
  // 15) حقل «رقم البطاقة» في قوالب البطاقات ذات التصميم الافتراضي (تحت الموسم)
  for (const t of await db.select().from(s.cardTemplates)) {
    if (t.front.some((e) => e.field === "cardNo")) continue;
    const season = t.front.find((e) => e.id === "season" && e.y === 38.5 && e.x === 40);
    if (!season) continue; // قالب معدّل: يُضاف الحقل من مصمم البطاقات
    await db.update(s.cardTemplates).set({ front: [...t.front, { id: "cardNo", kind: "field", field: "cardNo", text: "رقم البطاقة:", x: 40, y: 43, w: 43, h: 4, fontSize: 7.5, align: "right" }] }).where(eq(s.cardTemplates.id, t.id));
  }
  // 16) الاطلاع على تقارير الحكام والمراقبين (سرية للجنة المسابقات) — مرة واحدة
  const [st16] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_reports_view"));
  if (!st16) {
    for (const role of ["COMP_HEAD", "COMP_STAFF", "DIV_MANAGER"] as const) await db.insert(s.rolePermissions).values({ role, permission: "comp.reports.view" }).onConflictDoNothing();
    await db.insert(s.settings).values({ key: "mig_reports_view", value: new Date().toISOString() }).onConflictDoNothing();
  }
  // 17) إدارة مراقبي المباريات وحساباتهم: لرئيس لجنة المسابقات وموظفيها — مرة واحدة
  const [st17] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_observers_perm"));
  if (!st17) {
    for (const role of ["COMP_HEAD", "COMP_STAFF"] as const) await db.insert(s.rolePermissions).values({ role, permission: "comp.observers" }).onConflictDoNothing();
    await db.insert(s.settings).values({ key: "mig_observers_perm", value: new Date().toISOString() }).onConflictDoNothing();
  }
  // 18) مستندات المدربين والإداريين الافتراضية (كما في FIFA Connect) — مرة واحدة، وتعدّلها لجنة القيد من الإعدادات
  const [st18] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_staff_docs"));
  if (!st18) {
    const docs: { name: string; requiredFor: string[]; onlyProfessional?: boolean; onlyForeign?: boolean; sortOrder: number }[] = [
      { name: "صورة الهوية أو جواز السفر", requiredFor: ["COACH", "OFFICIAL"], sortOrder: 1 },
      { name: "شهادة الرخصة التدريبية", requiredFor: ["COACH"], sortOrder: 2 },
      { name: "عقد المدرب", requiredFor: ["COACH"], onlyProfessional: true, sortOrder: 3 },
      { name: "قرار التكليف من النادي", requiredFor: ["OFFICIAL"], sortOrder: 4 },
      { name: "تصريح العمل / الإقامة", requiredFor: [], onlyForeign: true, sortOrder: 5 },
    ];
    for (const d of docs) await db.insert(s.documentTypes).values({ ...d, scope: "STAFF" }).onConflictDoNothing();
    await db.insert(s.settings).values({ key: "mig_staff_docs", value: new Date().toISOString() }).onConflictDoNothing();
    console.log("✓ مستندات المدربين والإداريين");
  }
  // 19) مستندات قيد اللاعب كما في FIFA Connect: التقرير الطبي وشهادة الانتقال الدولية (اختيارية — تضبطها اللجنة)
  const [st19] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_fifa_player_docs"));
  if (!st19) {
    await db.insert(s.documentTypes).values([
      { name: "التقرير الطبي", requiredFor: [], sortOrder: 20, scope: "PLAYER" },
      { name: "شهادة الانتقال الدولية (ITC)", requiredFor: [], onlyForeign: true, sortOrder: 21, scope: "PLAYER" },
    ]).onConflictDoNothing();
    await db.insert(s.settings).values({ key: "mig_fifa_player_docs", value: new Date().toISOString() }).onConflictDoNothing();
    console.log("✓ مستندات FIFA للاعبين");
  }
  // 20) فئة «إداري الفريق»: المستندات المطلوبة من إداريي النادي تُطلب منهم أيضًا
  const [st20] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_team_officials"));
  if (!st20) {
    await db.execute(sql`update document_types set required_for = array_append(required_for, 'TEAM') where scope = 'STAFF' and 'OFFICIAL' = any(required_for) and not ('TEAM' = any(required_for))`);
    await db.insert(s.settings).values({ key: "mig_team_officials", value: new Date().toISOString() }).onConflictDoNothing();
    console.log("✓ فئة إداري الفريق");
  }
  // 21) تسمية فئة الكبار «أكابر» كما في قرارات الاتحاد (بدل «الفريق الأول»)
  const [ak] = await db.select().from(s.ageCategories).where(eq(s.ageCategories.name, "أكابر"));
  if (!ak) {
    const r = await db.execute(sql`update age_categories set name = 'أكابر' where name in ('الفريق الأول', 'الفريق الاول', 'فريق أول', 'فريق اول', 'الفريق الأول (مفتوحة)')`);
    console.log("✓ تسمية فئة أكابر", (r as { rowCount?: number }).rowCount ?? "");
  }
  // 22) مستندات أساس تسجيل المحترف (اجتماع لجنة القيد): تُضاف مرة واحدة ويمكن للجنة تعديلها من الإعدادات
  const basisDocs: [string, string[], number][] = [
    ["العقد السابق للاعب", ["CONTRACT_EXPIRED"], 20],
    ["اتفاقية فسخ العقد بالتراضي", ["MUTUAL_TERMINATION"], 21],
    ["إخطار فسخ العقد من اللاعب ومبرراته", ["UNILATERAL_PLAYER"], 22],
    ["قرار النادي بفسخ العقد وإخطار اللاعب به", ["UNILATERAL_CLUB"], 23],
    ["الاتفاقية الثلاثية للانتقال النهائي", ["TRIPARTITE"], 24],
    ["إثبات سداد رسوم الانتقال أو الإعارة", [], 26],
  ];
  for (const [name, req, order] of basisDocs) {
    const [ex] = await db.select({ id: s.documentTypes.id }).from(s.documentTypes).where(eq(s.documentTypes.name, name));
    if (!ex) { await db.insert(s.documentTypes).values({ name, requiredFor: req, onlyProfessional: true, sortOrder: order }); console.log("✓ نوع مستند:", name); }
  }
  // الإعارة: مستندها «اتفاقية الانتقال المؤقت» بين الأطراف، وعقد الإعارة نفسه إلكتروني (عقد اللاعب الأصلي يبقى ساريًا)، والمخالصة مطلوبة أيضًا لمن انتهى عقده
  await db.execute(sql`update document_types set name = 'اتفاقية الانتقال المؤقت (الإعارة)' where name in ('عقد الإعارة', 'عقد الإعارة مع النادي المعار إليه')`);
  await db.execute(sql`update document_types set required_for = array_append(required_for, 'CONTRACT_EXPIRED') where name = 'مخالصة النادي السابق' and not ('CONTRACT_EXPIRED' = any(required_for))`);
  // 23) إلغاء صفة «هاوٍ تحت العقد»: من له عقد ساري معتمد يصبح محترفًا، والباقي هاوٍ
  const ac = await db.execute(sql`update players set professional_level = case when exists (select 1 from contracts c where c.player_id = players.id and c.status = 'ACTIVE' and c.end_date >= current_date) then 'PROFESSIONAL'::pro_level else 'AMATEUR'::pro_level end where professional_level = 'AMATEUR_CONTRACT'`);
  if ((ac as { rowCount?: number }).rowCount) console.log("✓ تحويل «هاوٍ تحت العقد»:", (ac as { rowCount?: number }).rowCount);
  await db.execute(sql`update registrations set level = 'AMATEUR' where level = 'AMATEUR_CONTRACT'`);
  await db.execute(sql`update passport_records set level = 'AMATEUR' where level = 'AMATEUR_CONTRACT'`);
  // 24) التسجيل الجديد بجواز السفر (اجتماع لجنة القيد): الجواز إلزامي في القيد الجديد لكل اللاعبين، وصورة الهوية الوطنية اختيارية فيه — مرة واحدة
  const [mp] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_passport_new"));
  if (!mp) {
    // مستند جديد للقيد الجديد لكل اللاعبين؛ ويبقى «جواز السفر» للأجانب في الانتقال والإعارة كما هو (بلا تكرار في القيد الجديد)
    await db.insert(s.documentTypes).values({ name: "صورة جواز السفر (التسجيل الجديد)", requiredFor: ["NEW"], sortOrder: 0 }).onConflictDoNothing();
    await db.execute(sql`update document_types set required_for = array_remove(required_for, 'NEW') where name = 'جواز السفر' and scope = 'PLAYER'`);
    await db.execute(sql`update document_types set required_for = array_remove(required_for, 'NEW') where name = 'صورة الهوية / الرقم الوطني' and scope = 'PLAYER'`);
    await db.insert(s.settings).values({ key: "mig_passport_new", value: "1" });
    console.log("✓ مستندات القيد الجديد: الجواز إلزامي والهوية الوطنية اختيارية");
  }
  // 25) ملف اللاعب (اجتماع لجنة القيد): خانات المستندات الثابتة، و«قادم من الخارج» للأجانب، وتحويل لاعبي قوائم الموسم إلى محترفين — مرة واحدة
  const [mf] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_player_file"));
  if (!mf) {
    await db.execute(sql`update document_types set name = 'صورة جواز السفر' where name = 'صورة جواز السفر (التسجيل الجديد)' and not exists (select 1 from document_types where name = 'صورة جواز السفر')`);
    const slots: [string, string, number][] = [["صورة جواز السفر", "PASSPORT", 1], ["الكشف الطبي", "MEDICAL", 2], ["عقد اللاعب", "CONTRACT", 3], ["شهادة الانتقال الدولية (ITC)", "ITC", 4], ["مستند آخر", "OTHER", 99]];
    for (const [name, slot, order] of slots) {
      const [t] = await db.select({ id: s.documentTypes.id }).from(s.documentTypes).where(eq(s.documentTypes.name, name));
      if (t) await db.update(s.documentTypes).set({ fileSlot: slot }).where(eq(s.documentTypes.id, t.id));
      else await db.insert(s.documentTypes).values({ name, fileSlot: slot, sortOrder: order, requiredFor: [] });
    }
    await db.execute(sql`update players set from_abroad = true where is_foreign = true`);
    const cur = await db.execute(sql`update players set professional_level = 'PROFESSIONAL' where professional_level <> 'PROFESSIONAL' and id in (select r.player_id from registrations r join seasons se on se.id = r.season_id where se.is_current and r.status = 'APPROVED')`);
    console.log("✓ ملف اللاعب: خانات المستندات، وتحويل لاعبي قوائم الموسم إلى محترفين:", (cur as { rowCount?: number; affectedRows?: number }).rowCount ?? (cur as { affectedRows?: number }).affectedRows ?? "");
    await db.insert(s.settings).values({ key: "mig_player_file", value: "1" });
  }
  // 26) لائحة أوضاع اللاعبين: م8 — من هم دون 18 سنة لا يكونون محترفين (تصحيح تحويل الخطوة 25)، وم18 — 30 لاعبًا للفريق الأول في الموسم الحالي — مرة واحدة
  const [m26] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_reg_art8"));
  if (!m26) {
    const n = await db.execute(sql`update players set professional_level = 'AMATEUR' where professional_level = 'PROFESSIONAL'
      and date_of_birth > (current_date - interval '18 years')::date
      and not exists (select 1 from contracts c where c.player_id = players.id and c.status = 'ACTIVE' and c.kind = 'PRO')`);
    const kept = await db.execute(sql`select count(*)::int as n from players p where p.professional_level = 'PROFESSIONAL' and p.date_of_birth > (current_date - interval '18 years')::date`);
    await db.execute(sql`update seasons set max_players_per_club = 30 where is_current and max_players_per_club is null`);
    console.log("✓ المادة 8: أُعيد دون 18 سنة إلى هواة:", (n as { rowCount?: number }).rowCount ?? (n as { affectedRows?: number }).affectedRows ?? "",
      "— بقي بعقد معتمد:", ((kept as unknown as { rows: { n: number }[] }).rows?.[0]?.n) ?? 0);
    await db.insert(s.settings).values({ key: "mig_reg_art8", value: "1" });
  }
  // 27) الاتحاد (المنطقة) للحكام والمراقبين: المراقبون مسجّلة فروعهم في خانة المدينة من الكشف — تُنقل للاتحاد مرة واحدة
  const [m27] = await db.select().from(s.settings).where(eq(s.settings.key, "mig_official_region"));
  if (!m27) {
    await db.execute(sql`update officials set region = city where region is null and city in ('الغربية','طرابلس','مصراتة','خليج سرت','بنغازي','الجبل الأخضر','طبرق','الجنوبية')`);
    await db.insert(s.settings).values({ key: "mig_official_region", value: "1" });
  }
  console.log("✓ اكتمل ترحيل البيانات");
}

if (process.argv[1]?.includes("migrate")) {
  migrate().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
