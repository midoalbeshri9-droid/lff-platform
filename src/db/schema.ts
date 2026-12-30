// منظومة لجان الاتحاد الليبي لكرة القدم — مخطط قاعدة البيانات (Drizzle / PostgreSQL)
import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  pgTable, pgEnum, serial, integer, bigserial, text, boolean, timestamp, date, jsonb, real,
  numeric, primaryKey, uniqueIndex, index, uuid,
} from "drizzle-orm/pg-core";

const ts = (n: string) => timestamp(n, { withTimezone: true, mode: "date" });
const d = (n: string) => date(n, { mode: "string" });

// ======================= المستخدمون والصلاحيات =======================
export const roleEnum = pgEnum("role", [
  "ADMIN", "PRESIDENT", "SECRETARY_GENERAL",
  "REG_HEAD", "REG_STAFF", "COMP_HEAD", "COMP_STAFF", "REF_HEAD", "REF_STAFF",
  "CLUB_MANAGER", "CLUB_EMPLOYEE", "CLUB_VIEWER", "REFEREE", "OBSERVER", "FIN_HEAD", "FIN_STAFF", "SEC_STAFF", "DIV_MANAGER", "DIV_STAFF",
]);

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  fullName: text("full_name").notNull(),
  phone: text("phone"),
  email: text("email"),
  role: roleEnum("role").notNull(),
  clubId: integer("club_id").references(() => clubs.id),
  officialId: integer("official_id").unique().references(() => officials.id),
  divisionId: integer("division_id").references((): AnyPgColumn => divisions.id), // مدير/موظف درجة: صلاحياته محصورة في هذه الدرجة
  customPerms: text("custom_perms").array(), // صلاحيات خاصة بموظف الدرجة يحددها مدير الدرجة (تحل محل صلاحيات الدور)
  isActive: boolean("is_active").notNull().default(true),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  isVerified: boolean("is_verified").notNull().default(false),
  verifiedAt: ts("verified_at"),
  failedLogins: integer("failed_logins").notNull().default(0),
  lockedUntil: ts("locked_until"),
  lastLoginAt: ts("last_login_at"),
  sessionVersion: integer("session_version").notNull().default(0),
  // التحقق بخطوتين (تطبيق المصادقة): السر مشفّر، ورموز الاسترداد مخزّنة كبصمات
  totpSecret: text("totp_secret"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  totpBackup: text("totp_backup").array(),
  totpLastStep: integer("totp_last_step"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const rolePermissions = pgTable("role_permissions", {
  role: roleEnum("role").notNull(),
  permission: text("permission").notNull(),
}, (t) => [primaryKey({ columns: [t.role, t.permission] })]);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const auditLogs = pgTable("audit_logs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  at: ts("at").notNull().defaultNow(),
  userId: integer("user_id"),
  userName: text("user_name"),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  entityId: text("entity_id"),
  details: text("details"),
}, (t) => [index("audit_entity_idx").on(t.entity, t.entityId), index("audit_at_idx").on(t.at)]);

export const notifications = pgTable("notifications", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  body: text("body"),
  link: text("link"),
  isRead: boolean("is_read").notNull().default(false),
  at: ts("at").notNull().defaultNow(),
}, (t) => [index("notif_user_idx").on(t.userId, t.isRead)]);

/** جلسات الدخول: كل دخول ناجح سجل مستقل (الجهاز، العنوان، آخر نشاط) — يمكن إنهاء أي جلسة منفردة */
export const userSessions = pgTable("user_sessions", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  ip: text("ip"),
  country: text("country"), // رمز الدولة من الاتصال (LY…)
  userAgent: text("user_agent"),
  deviceId: text("device_id"),
  version: integer("version").notNull().default(0), // نسخة جلسات المستخدم عند الإنشاء (تغيير كلمة المرور يبطل كل ما قبلها)
  via: text("via"), // PASSWORD | 2FA | BACKUP | ACTIVATE | PASSWORD_CHANGE
  revokedAt: ts("revoked_at"),
}, (t) => [index("usess_user_idx").on(t.userId, t.createdAt)]);

/** محاولات الدخول (ناجحة وفاشلة) — لحدّ المحاولات من نفس العنوان وكشف التخمين */
export const loginAttempts = pgTable("login_attempts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  at: ts("at").notNull().defaultNow(),
  ip: text("ip"),
  username: text("username"),
  userId: integer("user_id"),
  kind: text("kind").notNull(), // PASSWORD | 2FA | FORGOT
  ok: boolean("ok").notNull(),
  reason: text("reason"), // BAD_PASSWORD | NO_USER | BAD_CODE | LOCKED | IP_BLOCKED | FOREIGN | TRAVEL
  userAgent: text("user_agent"),
  country: text("country"),
}, (t) => [index("la_ip_idx").on(t.ip, t.at), index("la_user_idx").on(t.username, t.at)]);

export const counters = pgTable("counters", {
  key: text("key").primaryKey(),
  value: integer("value").notNull(),
});

// ======================= المواسم والأندية =======================
export const seasons = pgTable("seasons", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  startDate: d("start_date").notNull(),
  endDate: d("end_date").notNull(),
  isCurrent: boolean("is_current").notNull().default(false),
  maxPlayersPerClub: integer("max_players_per_club"), // الحد الأقصى للاعبين المقيدين لكل نادٍ في الموسم (null = بلا حد)
  notes: text("notes"),
});

export const registrationWindows = pgTable("registration_windows", {
  id: serial("id").primaryKey(),
  seasonId: integer("season_id").notNull().references(() => seasons.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  startDate: d("start_date").notNull(),
  endDate: d("end_date").notNull(),
  isException: boolean("is_exception").notNull().default(false),
  clubId: integer("club_id").references(() => clubs.id), // استثناء لنادٍ بعينه
  divisionId: integer("division_id").references((): AnyPgColumn => divisions.id), // فترة خاصة بدرجة (فارغ = كل الدرجات)
  isClosed: boolean("is_closed").notNull().default(false),
});

export const ageCategories = pgTable("age_categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  maxAge: integer("max_age"), // null = أكابر
  maxForeign: integer("max_foreign"), // الحد الأقصى للتعاقد مع الأجانب لكل نادٍ في هذه الفئة (null = بلا حد)
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

// درجات المسابقات (الدوري الممتاز، الدرجة الأولى، الثانية ...) — لكل درجة أنديتها ومسابقاتها وحكامها ومديرها
export const divisions = pgTable("divisions", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  level: integer("level").notNull().default(1), // 1 = الأعلى
  isPro: boolean("is_pro").notNull().default(true), // م3: يطبق فيها نظام الاحتراف — أنديتها وحدها تبرم عقودًا وتعير (م51، م64)
  notes: text("notes"),
  isActive: boolean("is_active").notNull().default(true),
});

export const clubs = pgTable("clubs", {
  id: serial("id").primaryKey(),
  divisionId: integer("division_id").references(() => divisions.id, { onDelete: "set null" }),
  code: text("code").unique(),
  name: text("name").notNull().unique(),
  // م82: اللائحة الداخلية لشؤون اللاعبين — تعتمدها لجنة القيد قبل تسجيل لاعبي النادي
  internalRegKey: text("internal_reg_key"),
  internalRegStatus: text("internal_reg_status"), // PENDING | APPROVED | REJECTED
  internalRegNote: text("internal_reg_note"),
  internalRegAt: ts("internal_reg_at"),
  tierChange: text("tier_change"), // م16–17: PROMOTED | RELEGATED (تحدده لجنة القيد في بداية الموسم)
  tierChangeSeasonId: integer("tier_change_season_id"),
  fifaId: text("fifa_id"), // المعرّف الدولي في FIFA Connect
  nameEn: text("name_en"),
  shortName: text("short_name"),
  city: text("city"),
  region: text("region"),
  stadium: text("stadium"), // قديم: اسم الملعب نصًا — حلّ محله الملعب الأساسي والاحتياطي من سجل الملاعب
  mainStadiumId: integer("main_stadium_id").references((): AnyPgColumn => stadiums.id, { onDelete: "set null" }), // م26: الملعب الأساسي
  backupStadiumId: integer("backup_stadium_id").references((): AnyPgColumn => stadiums.id, { onDelete: "set null" }), // م26: الملعب البديل
  phone: text("phone"),
  email: text("email"),
  logoKey: text("logo_key"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// ======================= القيد وأوضاع اللاعبين =======================
export const genderEnum = pgEnum("gender", ["MALE", "FEMALE"]);
export const playerStatusEnum = pgEnum("player_status", ["ACTIVE", "RETIRED", "BLOCKED"]);
export const proLevelEnum = pgEnum("pro_level", ["AMATEUR", "AMATEUR_CONTRACT", "PROFESSIONAL"]); // AMATEUR_CONTRACT ملغاة (اجتماع لجنة القيد) — تبقى في القاعدة فقط، وتُحوَّل بالترحيل
export const positionEnum = pgEnum("position", ["UNKNOWN", "GOALKEEPER", "DEFENDER", "MIDFIELDER", "FORWARD"]);

export const players = pgTable("players", {
  id: serial("id").primaryKey(),
  fullName: text("full_name").notNull(),
  fullNameEn: text("full_name_en"),
  motherName: text("mother_name"),
  nationalId: text("national_id").unique(),
  cardNo: text("card_no"), // رقم بطاقة اللاعب لدى الاتحاد (مثل 000146M03) — ثابت للاعب
  fifaId: text("fifa_id"), // المعرّف الدولي في FIFA Connect (FIFA ID) — التفرد يُفحص في الإدخال والاستيراد
  passportNo: text("passport_no"),
  passportIssueDate: d("passport_issue_date"),
  passportExpiry: d("passport_expiry"),
  passportIssuePlace: text("passport_issue_place"),
  dateOfBirth: d("date_of_birth").notNull(),
  placeOfBirth: text("place_of_birth"),
  gender: genderEnum("gender").notNull().default("MALE"),
  nationality: text("nationality").notNull().default("ليبي"),
  isForeign: boolean("is_foreign").notNull().default(false),
  fromAbroad: boolean("from_abroad").notNull().default(false), // قادم من خارج ليبيا (ولو ليبيًا) — تلزمه شهادة الانتقال الدولية ITC
  position: positionEnum("position").notNull().default("UNKNOWN"),
  professionalLevel: proLevelEnum("professional_level").notNull().default("AMATEUR"),
  phone: text("phone"),
  address: text("address"),
  city: text("city"),
  photoKey: text("photo_key"),
  photoHash: text("photo_hash"),
  medicalExamDate: d("medical_exam_date"), // تاريخ آخر كشف طبي دوري
  medicalNotifiedFor: d("medical_notified_for"), // آخر تاريخ كشف أُرسل عنه تنبيه قرب الانتهاء
  status: playerStatusEnum("status").notNull().default("ACTIVE"),
  notes: text("notes"),
  createdAt: ts("created_at").notNull().defaultNow(),
  createdByClubId: integer("created_by_club_id"),
}, (t) => [index("players_name_idx").on(t.fullName), index("players_dob_idx").on(t.dateOfBirth), uniqueIndex("players_card_no_uq").on(t.cardNo)]);

export const regTypeEnum = pgEnum("reg_type", ["NEW", "RENEWAL", "TRANSFER", "LOAN", "LOAN_RETURN"]);
export const regStatusEnum = pgEnum("reg_status", [
  "DRAFT", "SUBMITTED", "NEEDS_CORRECTION", "APPROVED", "REJECTED", "CANCELLED", "TRANSFERRED", "EXPIRED",
]);
export const originResponseEnum = pgEnum("origin_response", ["NOT_REQUIRED", "PENDING", "AGREED", "OBJECTED"]);

export const registrations = pgTable("registrations", {
  id: serial("id").primaryKey(),
  number: text("number").unique(),
  playerId: integer("player_id").notNull().references(() => players.id),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  seasonId: integer("season_id").notNull().references(() => seasons.id),
  type: regTypeEnum("type").notNull().default("NEW"),
  status: regStatusEnum("status").notNull().default("DRAFT"),
  categoryId: integer("category_id").references(() => ageCategories.id),
  shirtNumber: integer("shirt_number"),
  contractStart: d("contract_start"),
  contractEnd: d("contract_end"),
  fromClubId: integer("from_club_id").references(() => clubs.id),
  originResponse: originResponseEnum("origin_response").notNull().default("NOT_REQUIRED"),
  originReason: text("origin_reason"),
  originRespondedAt: ts("origin_responded_at"),
  originDeadline: ts("origin_deadline"), // آخر موعد لرد النادي السابق (افتراضيًا 48 ساعة من الإرسال، وتعدّله اللجنة)
  originExpiredAt: ts("origin_expired_at"), // متى أُبلغت اللجنة بانتهاء المهلة دون رد
  loanEndDate: d("loan_end_date"),
  level: text("level"), // مستوى اللاعب لحظة الاعتماد (لجواز اللاعب)
  transferFee: numeric("transfer_fee", { precision: 14, scale: 2 }),
  // أساس تسجيل المحترف: الحالة FINAL|TEMP، والأساس (انظر lib/regbasis)، وبيانات الانتقال/الإعارة
  regTerm: text("reg_term"),
  regBasis: text("reg_basis"),
  prevClubName: text("prev_club_name"), // النادي السابق/المعير إن لم يكن في المنظومة (أجنبي أو غير مسجل)
  feeDueDate: d("fee_due_date"),
  feePayment: text("fee_payment"), // IMMEDIATE | DEFERRED
  solidarityFee: numeric("solidarity_fee", { precision: 14, scale: 2 }),
  loanStartDate: d("loan_start_date"),
  loanFee: numeric("loan_fee", { precision: 14, scale: 2 }),
  loanFree: boolean("loan_free").notNull().default(false),
  parentalConsent: boolean("parental_consent").notNull().default(false),
  notes: text("notes"),
  possibleDuplicates: text("possible_duplicates"),
  submittedAt: ts("submitted_at"),
  submittedBy: text("submitted_by"),
  decidedAt: ts("decided_at"),
  decidedBy: text("decided_by"),
  decisionReason: text("decision_reason"),
  corrections: jsonb("corrections").$type<{ key: string; label: string }[]>(), // النواقص التي حددتها اللجنة عند الإعادة
  verifyToken: uuid("verify_token").notNull().unique().default(sql`gen_random_uuid()`),
  correctionReminders: integer("correction_reminders").notNull().default(0), // تذكيرات النادي بالطلب المعاد للتصحيح
  cardPrintCount: integer("card_print_count").notNull().default(0),
  lastCardPrintedAt: ts("last_card_printed_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("reg_club_season_idx").on(t.clubId, t.seasonId, t.status), index("reg_player_idx").on(t.playerId)]);

export const documentTypes = pgTable("document_types", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  requiredFor: text("required_for").array().notNull().default(sql`'{}'::text[]`),
  onlyProfessional: boolean("only_professional").notNull().default(false),
  onlyMinor: boolean("only_minor").notNull().default(false),
  onlyForeign: boolean("only_foreign").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  // PLAYER: مستندات قيد اللاعب (requiredFor = أنواع الطلب) — STAFF: مستندات المدربين والإداريين (requiredFor = COACH / OFFICIAL)
  scope: text("scope").notNull().default("PLAYER"),
  /** خانة في «ملف اللاعب»: PASSPORT | MEDICAL | CONTRACT | ITC | OTHER (انظر lib/playerFile) */
  fileSlot: text("file_slot"),
});

export const docStatusEnum = pgEnum("doc_status", ["PENDING", "APPROVED", "REJECTED"]);

export const registrationDocuments = pgTable("registration_documents", {
  id: serial("id").primaryKey(),
  registrationId: integer("registration_id").notNull().references(() => registrations.id, { onDelete: "cascade" }),
  documentTypeId: integer("document_type_id").notNull().references(() => documentTypes.id),
  fileKey: text("file_key").notNull(),
  originalName: text("original_name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  status: docStatusEnum("status").notNull().default("PENDING"),
  rejectionReason: text("rejection_reason"),
  label: text("label"), // اسم «مستند آخر» كما كتبه الرافع
  uploadedAt: ts("uploaded_at").notNull().defaultNow(),
  uploadedBy: text("uploaded_by").notNull(),
  reviewedAt: ts("reviewed_at"),
  reviewedBy: text("reviewed_by"),
});

export const registrationEvents = pgTable("registration_events", {
  id: serial("id").primaryKey(),
  registrationId: integer("registration_id").notNull().references(() => registrations.id, { onDelete: "cascade" }),
  at: ts("at").notNull().defaultNow(),
  userName: text("user_name").notNull(),
  action: text("action").notNull(),
  note: text("note"),
});

export const suspensionKindEnum = pgEnum("suspension_kind", ["ADMIN", "MATCHES"]);

export const suspensions = pgTable("suspensions", {
  id: serial("id").primaryKey(),
  playerId: integer("player_id").notNull().references(() => players.id),
  kind: suspensionKindEnum("kind").notNull(),
  reason: text("reason").notNull(),
  startDate: d("start_date").notNull().default(sql`CURRENT_DATE`),
  endDate: d("end_date"),
  matchesTotal: integer("matches_total"),
  matchesServed: integer("matches_served").notNull().default(0),
  competitionId: integer("competition_id").references(() => competitions.id),
  sourceMatchId: integer("source_match_id").references(() => matches.id),
  isAutomatic: boolean("is_automatic").notNull().default(false),
  isLifted: boolean("is_lifted").notNull().default(false),
  liftedAt: ts("lifted_at"),
  liftedBy: text("lifted_by"),
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("susp_player_idx").on(t.playerId)]);

export const listTemplates = pgTable("list_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  columns: jsonb("columns").$type<string[]>().notNull(),
  options: jsonb("options").$type<ListOptions>(),
  createdAt: ts("created_at").notNull().defaultNow(),
});
export type ListOptions = { title?: string; landscape?: boolean; signatures?: string[]; showStamp?: boolean };

export type CardElement = {
  id: string;
  kind: "field" | "text" | "image" | "qr" | "photo" | "logo" | "rect";
  field?: string; // اسم الحقل للبيانات
  text?: string; // نص ثابت أو بادئة
  x: number; y: number; w: number; h: number; // بالملّيمتر
  fontSize?: number; bold?: boolean; color?: string; align?: "right" | "center" | "left";
  bg?: string; radius?: number; imageKey?: string;
};

export const cardTemplates = pgTable("card_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  widthMm: real("width_mm").notNull().default(85.6),
  heightMm: real("height_mm").notNull().default(54),
  frontBg: text("front_bg"),
  backBg: text("back_bg"),
  front: jsonb("front").$type<CardElement[]>().notNull(),
  back: jsonb("back").$type<CardElement[]>(),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const cardPrints = pgTable("card_prints", {
  id: serial("id").primaryKey(),
  registrationId: integer("registration_id").notNull().references(() => registrations.id, { onDelete: "cascade" }),
  templateId: integer("template_id").references(() => cardTemplates.id, { onDelete: "set null" }),
  printedAt: ts("printed_at").notNull().defaultNow(),
  printedBy: text("printed_by").notNull(),
  isReplacement: boolean("is_replacement").notNull().default(false),
  reason: text("reason"),
});

// ======================= المسابقات =======================
export const compTypeEnum = pgEnum("competition_type", ["LEAGUE", "GROUPS", "CUP", "GROUPS_KNOCKOUT"]);
export const compStatusEnum = pgEnum("competition_status", ["DRAFT", "ACTIVE", "FINISHED"]);

export const competitions = pgTable("competitions", {
  id: serial("id").primaryKey(),
  sponsorHeaderKey: text("sponsor_header_key"), // شعار الراعي أعلى تقرير المباراة
  sponsorFooterKey: text("sponsor_footer_key"), // وأسفله
  divisionId: integer("division_id").references(() => divisions.id, { onDelete: "set null" }), // null = مسابقة اتحادية (الكأس مثلًا)
  seasonId: integer("season_id").notNull().references(() => seasons.id),
  name: text("name").notNull(),
  type: compTypeEnum("type").notNull().default("LEAGUE"),
  categoryId: integer("category_id").references(() => ageCategories.id),
  legs: integer("legs").notNull().default(2),
  pointsWin: integer("points_win").notNull().default(3),
  pointsDraw: integer("points_draw").notNull().default(1),
  squadMax: integer("squad_max").notNull().default(18), // م65: 11 أساسيًا + 7 بدلاء
  startersCount: integer("starters_count").notNull().default(11),
  maxForeign: integer("max_foreign"), // الأجانب في قائمة المباراة
  maxForeignOnPitch: integer("max_foreign_on_pitch"), // الأجانب داخل الملعب في نفس الوقت
  maxPlayerAge: integer("max_player_age"), // أقصى عمر للاعب (الدوري الرديف: 23 فأقل) — يُحسب بسنة الميلاد مقابل سنة بداية الموسم
  maxPros: integer("max_pros"), // المحترفون المسموح بهم (مثل الدوري الرديف: عدد اختياري من لاعبي الأكابر المحترفين والباقي هواة) — null = بلا حد
  squadListMax: integer("squad_list_max"), // قائمة الموسم (null = غير مطلوبة)
  yellowThreshold: integer("yellow_threshold").notNull().default(3),
  yellowRules: text("yellow_rules"), // مستويات: "3:1,5:2,7:3"
  entryFee: numeric("entry_fee", { precision: 12, scale: 2 }),
  redBanMatches: integer("red_ban_matches").notNull().default(1),
  tiebreak: text("tiebreak").notNull().default("LFF"), // LFF = المادة 24 من لائحة المسابقات، GD = فارق الأهداف أولًا، H2H = المواجهات المباشرة أولًا
  maxSubs: integer("max_subs").notNull().default(3), // م65: التبديلات المسموحة
  maxSubsExtra: integer("max_subs_extra").notNull().default(1), // م65: تبديل إضافي في الوقت الإضافي
  maxLowerCategory: integer("max_lower_category").default(3), // م69: لاعبو الفئة الأدنى في القائمة
  noForeignGK: boolean("no_foreign_gk").notNull().default(true), // م71: لا يحرس المرمى لاعب أجنبي
  forfeitGoals: integer("forfeit_goals").notNull().default(2), // م42/43/68: النتيجة الاعتبارية (صفر - 2)
  status: compStatusEnum("status").notNull().default("DRAFT"),
  startDate: d("start_date"),
  notes: text("notes"),
  isPublic: boolean("is_public").notNull().default(false), // تُنشر في الموقع العام (/league): الترتيب والنتائج والهدافون والقرارات
});

export const competitionTeams = pgTable("competition_teams", {
  id: serial("id").primaryKey(),
  competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  groupName: text("group_name"),
}, (t) => [uniqueIndex("comp_team_uq").on(t.competitionId, t.clubId)]);

// مراحل المسابقة: دوري، مجموعات، خروج المغلوب — بالترتيب، مع تأهل الفرق من مرحلة لأخرى
export const stageFormatEnum = pgEnum("stage_format", ["LEAGUE", "GROUPS", "KNOCKOUT"]);
export const stageStatusEnum = pgEnum("stage_status", ["PENDING", "ACTIVE", "DONE"]);
export const competitionStages = pgTable("competition_stages", {
  id: serial("id").primaryKey(),
  competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull().default(1),
  name: text("name").notNull(),
  format: stageFormatEnum("format").notNull().default("LEAGUE"),
  legs: integer("legs").notNull().default(2), // دوري/مجموعات: عدد الأدوار — خروج المغلوب: مباراة أو ذهاب وإياب
  finalLegs: integer("final_legs").notNull().default(1), // خروج المغلوب: النهائي مباراة واحدة أو ذهاب وإياب
  groupsCount: integer("groups_count"),
  qualifyPerGroup: integer("qualify_per_group"), // عدد المتأهلين من كل مجموعة للمرحلة التالية
  qualifyBest: integer("qualify_best"), // متأهلون إضافيون: أفضل أصحاب المركز التالي من كل المجموعات (مثل أفضل الثوالث)
  pointsWin: integer("points_win"), // نقاط الفوز في هذه المرحلة (فارغ = نقاط المسابقة)
  pointsDraw: integer("points_draw"),
  carryPoints: text("carry_points").notNull().default("NONE"), // ترحيل نقاط المرحلة السابقة: NONE | FULL | HALF (نصفها مقربًا لأعلى)
  koPairing: text("ko_pairing").notNull().default("SEEDED"), // خروج المغلوب: SEEDED (أول × ثاني المجموعة المجاورة) | DRAW (قرعة) | MANUAL (يدوي)
  tieDecider: text("tie_decider").notNull().default("ET_PENS"), // حسم التعادل: ET_PENS (وقت إضافي ثم ترجيح) | PENS (ترجيح مباشرة)
  thirdPlace: boolean("third_place").notNull().default(false), // مباراة تحديد المركز الثالث
  resetYellows: boolean("reset_yellows").notNull().default(false), // لا تُحتسب إنذارات المراحل السابقة (الإيقافات المستحقة تبقى)
  finalVenue: text("final_venue"), // ملعب محايد للنهائي (فارغ = ملعب الفريق الأول)
  status: stageStatusEnum("status").notNull().default("PENDING"),
  notes: text("notes"),
}, (t) => [index("stage_comp_idx").on(t.competitionId, t.seq)]);

export const stageTeams = pgTable("stage_teams", {
  id: serial("id").primaryKey(),
  stageId: integer("stage_id").notNull().references(() => competitionStages.id, { onDelete: "cascade" }),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  groupName: text("group_name"),
  seed: integer("seed"), // الترتيب في المرحلة السابقة (1 = الأول)
  fromGroup: text("from_group"), // المجموعة التي تأهل منها
  bonusPts: integer("bonus_pts").notNull().default(0), // نقاط مرحّلة من المرحلة السابقة
}, (t) => [uniqueIndex("stage_team_uq").on(t.stageId, t.clubId)]);

export const matchStatusEnum = pgEnum("match_status", ["SCHEDULED", "PLAYED", "POSTPONED", "CANCELLED", "FORFEIT"]);
export const reportStatusEnum = pgEnum("report_status", ["NONE", "SUBMITTED", "RETURNED", "APPROVED"]);

export const matches = pgTable("matches", {
  id: serial("id").primaryKey(),
  competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
  stageId: integer("stage_id").references(() => competitionStages.id, { onDelete: "cascade" }),
  stadiumId: integer("stadium_id").references(() => stadiums.id, { onDelete: "set null" }),
  round: integer("round").notNull().default(1),
  groupName: text("group_name"),
  tieNo: integer("tie_no"), // رقم المواجهة في خروج المغلوب (يجمع الذهاب والإياب)
  leg: integer("leg"),
  isThirdPlace: boolean("is_third_place").notNull().default(false), // مباراة المركز الثالث (خارج شجرة الأدوار)
  homePens: integer("home_pens"),
  awayPens: integer("away_pens"),
  homeClubId: integer("home_club_id").notNull().references(() => clubs.id),
  awayClubId: integer("away_club_id").notNull().references(() => clubs.id),
  kickoff: ts("kickoff"),
  venue: text("venue"),
  city: text("city"),
  status: matchStatusEnum("status").notNull().default("SCHEDULED"),
  homeScore: integer("home_score"),
  awayScore: integer("away_score"),
  reportStatus: reportStatusEnum("report_status").notNull().default("NONE"),
  reportNotes: text("report_notes"),
  reportReturn: text("report_return"),
  reportSubmittedAt: ts("report_submitted_at"),
  attendance: integer("attendance"),
  approvedAt: ts("approved_at"),
  approvedBy: text("approved_by"),
  notes: text("notes"),
}, (t) => [index("match_comp_idx").on(t.competitionId, t.round)]);

export const matchSquads = pgTable("match_squads", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  playerId: integer("player_id").notNull().references(() => players.id),
  registrationId: integer("registration_id").notNull().references(() => registrations.id),
  isStarter: boolean("is_starter").notNull().default(true),
  isCaptain: boolean("is_captain").notNull().default(false),
  shirtNumber: integer("shirt_number"),
}, (t) => [uniqueIndex("squad_uq").on(t.matchId, t.playerId)]);

export const eventTypeEnum = pgEnum("event_type", [
  "GOAL", "PENALTY_GOAL", "OWN_GOAL", "YELLOW", "SECOND_YELLOW", "RED", "SUB_IN", "SUB_OUT", "INCIDENT",
]);

export const matchEvents = pgTable("match_events", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  playerId: integer("player_id").references(() => players.id),
  type: eventTypeEnum("type").notNull(),
  minute: integer("minute"),
  note: text("note"), // سبب البطاقة أو ملاحظة
  // بطاقات المرافقين (الجهاز الفني والإداري): من الجهاز المسجّل للنادي أو بالاسم يدويًا
  staffId: integer("staff_id").references(() => staff.id, { onDelete: "set null" }),
  staffName: text("staff_name"),
  staffRole: text("staff_role"),
});

// ======================= الحكام والمراقبون =======================
export const officialTypeEnum = pgEnum("official_type", ["REFEREE", "ASSISTANT", "VAR", "REF_OBSERVER", "COMMISSIONER"]);
export const officialGradeEnum = pgEnum("official_grade", ["INTERNATIONAL", "FIRST", "SECOND", "THIRD", "TRAINEE", "ELITE", "NSL", "UNSET"]); // كدرجات FIFA Connect: FIFA / Elite / NSL / 1st / 2nd / 3rd
export const fitnessEnum = pgEnum("fitness", ["NOT_TESTED", "PASSED", "FAILED"]);
export const officialStatusEnum = pgEnum("official_status", ["ACTIVE", "SUSPENDED", "INJURED", "RETIRED"]);

export const officials = pgTable("officials", {
  id: serial("id").primaryKey(),
  divisionId: integer("division_id").references(() => divisions.id, { onDelete: "set null" }), // null = القائمة الاتحادية (متاح لكل الدرجات)
  fullName: text("full_name").notNull(),
  type: officialTypeEnum("type").notNull(),
  grade: officialGradeEnum("grade").notNull().default("THIRD"),
  fifaId: text("fifa_id"), // المعرّف الدولي في FIFA Connect
  city: text("city"),
  region: text("region"), // الاتحاد الفرعي/المنطقة التي ينتمي إليها (REGIONS في labels)
  phone: text("phone"),
  email: text("email"),
  dateOfBirth: d("date_of_birth"),
  licenseNo: text("license_no"), // يظهر في الواجهة «رقم العضوية»
  licenseExpiry: d("license_expiry"),
  fitness: fitnessEnum("fitness").notNull().default("NOT_TESTED"),
  lastTestAt: d("last_test_at"),
  status: officialStatusEnum("status").notNull().default("ACTIVE"),
  suspendedUntil: d("suspended_until"),
  notes: text("notes"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const officialTests = pgTable("official_tests", {
  id: serial("id").primaryKey(),
  officialId: integer("official_id").notNull().references(() => officials.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  kind: text("kind").notNull(),
  date: d("date").notNull(),
  passed: boolean("passed").notNull(),
  score: real("score"),
  notes: text("notes"),
});

export const assignRoleEnum = pgEnum("assign_role", ["REFEREE", "AR1", "AR2", "FOURTH", "VAR", "REF_OBSERVER", "COMMISSIONER"]);
export const assignStatusEnum = pgEnum("assign_status", ["DRAFT", "APPROVED", "DECLINED"]);

export const assignments = pgTable("assignments", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  officialId: integer("official_id").notNull().references(() => officials.id),
  role: assignRoleEnum("role").notNull(),
  status: assignStatusEnum("status").notNull().default("DRAFT"),
  assignedBy: text("assigned_by").notNull(),
  assignedAt: ts("assigned_at").notNull().defaultNow(),
  approvedBy: text("approved_by"),
  approvedAt: ts("approved_at"),
  declineReason: text("decline_reason"),
  fee: numeric("fee", { precision: 10, scale: 2 }),
}, (t) => [uniqueIndex("assign_uq").on(t.matchId, t.role)]);

export const evaluations = pgTable("evaluations", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  observerId: integer("observer_id").notNull().references(() => officials.id),
  officialId: integer("official_id").notNull().references(() => officials.id),
  role: assignRoleEnum("role").notNull(),
  score: real("score").notNull(),
  positioning: integer("positioning"),
  fitness: integer("fitness"),
  decisions: integer("decisions"),
  control: integer("control"),
  notes: text("notes"),
  isSubmitted: boolean("is_submitted").notNull().default(false),
  submittedAt: ts("submitted_at"),
}, (t) => [uniqueIndex("eval_uq").on(t.matchId, t.officialId)]);

export const commissionerReports = pgTable("commissioner_reports", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().unique().references(() => matches.id, { onDelete: "cascade" }),
  officialId: integer("official_id").notNull().references(() => officials.id),
  actualKickoff: text("actual_kickoff"),
  attendance: integer("attendance"),
  pitch: text("pitch"),
  organization: text("organization"),
  security: text("security"),
  incidents: text("incidents"),
  recommendations: text("recommendations"),
  isSubmitted: boolean("is_submitted").notNull().default(false),
  submittedAt: ts("submitted_at"),
});

// نموذج تقرير مراقب المباراة المعتمد (4 صفحات): النتائج، الإنذارات والطرد، الهدافون، التقييم الفني للطاقم، الملاحظات
export type ObserverCard = { playerId?: number | null; name: string; cardNo?: string; clubId: number | null; category?: string; reason: string; minute: string };
export type ObserverReport = {
  ht: [string, string]; ft: [string, string]; et: [string, string]; pens: [string, string];
  cautions: ObserverCard[]; sendoffs: ObserverCard[];
  scorers: { clubId: number; shirt: string; goals: string; notes: string }[];
  evals: Record<string, { s: string[]; n: string[] }>; // REFEREE | AR1 | AR2 | FOURTH → درجات وملاحظات البنود
  adminNotes: string; generalNotes: string;
};

// نماذج التقارير التي تصممها لجنة المسابقات (تقرير الحكم وتقرير مراقب المباراة)
export type ReportField = {
  id: string;
  type: "section" | "text" | "textarea" | "number" | "yesno" | "select" | "time" | "date" | "rating";
  label: string; required?: boolean; options?: string[]; help?: string;
};
export const reportKindEnum = pgEnum("report_kind", ["REFEREE", "COMMISSIONER"]);
export const reportTemplates = pgTable("report_templates", {
  id: serial("id").primaryKey(),
  kind: reportKindEnum("kind").notNull().unique(), // نموذج عام واحد لكل نوع
  title: text("title").notNull(),
  fields: jsonb("fields").$type<ReportField[]>().notNull(),
  requireAttachment: boolean("require_attachment").notNull().default(false), // إلزام إرفاق التقرير الورقي (صورة/PDF)
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: text("updated_by"),
});
// التقرير المعبأ: يحتفظ بنسخة من خانات النموذج وقت كتابته (تعديل النموذج لاحقًا لا يغيّر التقارير السابقة)
export const matchReportForms = pgTable("match_report_forms", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  kind: reportKindEnum("kind").notNull(),
  officialId: integer("official_id").notNull().references(() => officials.id),
  fields: jsonb("fields").$type<ReportField[]>().notNull(),
  answers: jsonb("answers").$type<Record<string, string>>().notNull(),
  data: jsonb("data").$type<ObserverReport>(), // نموذج تقرير مراقب المباراة المعتمد (للمراقب فقط)
  adoptedAt: ts("adopted_at"), adoptedBy: text("adopted_by"), // اعتماد إنذارات المراقب في أحداث المباراة
  isSubmitted: boolean("is_submitted").notNull().default(false),
  submittedAt: ts("submitted_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("match_report_form_uq").on(t.matchId, t.kind)]);
export const reportFiles = pgTable("report_files", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  kind: reportKindEnum("kind").notNull(),
  officialId: integer("official_id").notNull().references(() => officials.id),
  fileKey: text("file_key").notNull(),
  originalName: text("original_name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  uploadedAt: ts("uploaded_at").notNull().defaultNow(),
}, (t) => [index("report_files_match_idx").on(t.matchId, t.kind)]);

// قرار لجنة المسابقات لكل جولة (اعتماد النتائج والإنذارات وعقوبات الأندية)
export type DecisionRow = Record<string, string> & { manual?: string };
export type DecisionContent = {
  subject: string; // بشأن ...
  preamble: string[]; // بعد الاطلاع
  resultsIntro: string;
  results: { group: string; rows: DecisionRow[] }[]; // teams, score, result
  playersIntro: string; players: DecisionRow[]; // name, cardNo, category, club, opponent, reason
  staffIntro: string; staff: DecisionRow[]; // name, cardNo, category, club, role, reason
  banArticle: string; // نص المادة للإيقاف التلقائي (طرد / تراكم إنذارات) — يُنقل للقرارات التالية
  playerSanctions: string[]; // عقوبات اللاعبين
  staffSanctions: string[]; // عقوبات المرافقين
  clubSanctions: string[]; // عقوبات الأندية
  fanSanctions: string[]; // عقوبات الجمهور
  protestRefs?: string[]; // بنود «بعد الاطلاع» الخاصة بالاحتجاجات (تُدرج قبل «وعلى ما أقرته…»)
  protests?: string[]; // مادة «الاحتجاجات»
  extra: { title: string; body: string }[];
  closing: string;
  signerName: string; signerTitle: string;
};
export const decisionStatusEnum = pgEnum("decision_status", ["DRAFT", "ISSUED"]);
export const roundDecisions = pgTable("round_decisions", {
  id: serial("id").primaryKey(),
  competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
  stageId: integer("stage_id").notNull().references(() => competitionStages.id, { onDelete: "cascade" }),
  round: integer("round").notNull(),
  groupName: text("group_name"), // المجموعة (قرار لكل مجموعة) — فارغ = كل مباريات الجولة
  matchIds: jsonb("match_ids").$type<number[]>(), // مباريات القرار (القرار التالي للجولة نفسها يشمل المؤجلات فقط)
  number: text("number"), // رقم القرار (يُعطى عند الإصدار أو يُكتب يدويًا)
  issueDate: d("issue_date"),
  status: decisionStatusEnum("status").notNull().default("DRAFT"),
  content: jsonb("content").$type<DecisionContent>().notNull(),
  createdBy: text("created_by").notNull(),
  issuedBy: text("issued_by"),
  issuedAt: ts("issued_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("round_decision_idx").on(t.stageId, t.round)]);

// ======================= المرحلة الثانية =======================

// رموز التحقق: تفعيل الحساب، استعادة كلمة المرور، تغيير البريد
export const tokenKindEnum = pgEnum("token_kind", ["VERIFY", "RESET", "EMAIL_CHANGE"]);
export const userTokens = pgTable("user_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: tokenKindEnum("kind").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  newEmail: text("new_email"),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// صندوق الرسائل الصادرة (بريد / SMS) — يحفظ كل رسالة ونتيجة إرسالها
export const outbox = pgTable("outbox", {
  id: serial("id").primaryKey(),
  channel: text("channel").notNull(), // EMAIL | SMS
  to: text("to").notNull(),
  subject: text("subject"),
  body: text("body").notNull(),
  link: text("link"),
  userId: integer("user_id"),
  status: text("status").notNull().default("PENDING"), // PENDING | SENT | FAILED | NOT_CONFIGURED
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
  sentAt: ts("sent_at"),
});

// العقود
export const contractStatusEnum = pgEnum("contract_status", ["ACTIVE", "TERMINATED", "EXPIRED", "DRAFT", "SUBMITTED", "RETURNED"]);
/** بيانات عقد اللاعب المحترف الإلكتروني (نموذج الاتحاد الموحد) — ما لا يُحسب أو يُفرز عليه */
export type ContractDoc = {
  signDate: string; signCity: string; signCountry: string;
  club: { address: string; phone: string; email: string; repName: string; repTitle: string };
  player: { nameEn: string; nationality: string; birthPlace: string; birthDate: string; idType: string; idNumber: string; idIssuePlace: string; idIssueDate: string; idExpiry: string; address: string; phone: string; email: string };
  agent: { name: string; nationality: string; passportNo: string; passportPlace: string; passportIssue: string; passportExpiry: string; licenseNo: string; licenseIssuer: string; licenseExpiry: string } | null;
  duration: string; termType: "SEASON" | "DATE"; endSeason: string;
  /** عقد الإعارة: النادي الأصلي الذي يبقى عقد اللاعب معه ساريًا */
  loan?: { parentClub: string } | null;
};
export const contracts = pgTable("contracts", {
  id: serial("id").primaryKey(),
  registrationId: integer("registration_id").notNull().unique().references(() => registrations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().default("PRO"), // PRO عقد لاعب محترف | LOAN عقد إعارة مع النادي المعار إليه (يبقى عقده الأصلي ساريًا)
  playerId: integer("player_id").notNull().references(() => players.id),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  startDate: d("start_date").notNull(),
  endDate: d("end_date").notNull(),
  currency: text("currency").notNull().default("LYD"),
  totalValue: numeric("total_value", { precision: 14, scale: 2 }),
  monthlySalary: numeric("monthly_salary", { precision: 12, scale: 2 }),
  signingBonus: numeric("signing_bonus", { precision: 12, scale: 2 }),
  bonuses: text("bonuses"),
  housing: boolean("housing").notNull().default(false),
  transport: boolean("transport").notNull().default(false),
  otherBenefits: text("other_benefits"),
  releaseClause: numeric("release_clause", { precision: 14, scale: 2 }),
  renewalOption: text("renewal_option"),
  notes: text("notes"),
  status: contractStatusEnum("status").notNull().default("DRAFT"),
  // العقد الإلكتروني: DRAFT/RETURNED يحرره النادي ← SUBMITTED بعد رفع النسخة الموقعة ← ACTIVE باعتماد لجنة أوضاع اللاعبين
  number: text("number"),
  doc: jsonb("doc").$type<ContractDoc>(),
  housingAmount: numeric("housing_amount", { precision: 12, scale: 2 }),
  transportAmount: numeric("transport_amount", { precision: 12, scale: 2 }),
  signedFileKey: text("signed_file_key"),
  submittedAt: ts("submitted_at"),
  reviewedAt: ts("reviewed_at"),
  reviewedBy: text("reviewed_by"),
  returnNote: text("return_note"),
  feeChargeId: integer("fee_charge_id"),
  terminatedAt: ts("terminated_at"),
  terminationReason: text("termination_reason"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// الإداريون والجهاز الفني
export const staffRoleEnum = pgEnum("staff_role", [
  "COACH", "ASSISTANT_COACH", "GK_COACH", "FITNESS_COACH", "TEAM_MANAGER", "DOCTOR", "PHYSIO", "ADMIN", "OTHER",
  // الأدوار الفرعية لإداري النادي كما في FIFA Connect (Club Official Sub Role)
  "PRESIDENT", "SECRETARY_GENERAL", "TREASURER", "SPORTS_DIRECTOR", "MEDIA_OFFICER", "BOARD_MEMBER", "HEAD_OF_COACHING", "YOUTH_HEAD",
  // إداري الفريق (Team Official) في FIFA Connect
  "TEAM_SECRETARY", "KIT_MANAGER",
]);
export const staff = pgTable("staff", {
  id: serial("id").primaryKey(),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  seasonId: integer("season_id").notNull().references(() => seasons.id),
  fullName: text("full_name").notNull(),
  role: staffRoleEnum("role").notNull(),
  nationalId: text("national_id"),
  fifaId: text("fifa_id"), // المعرّف الدولي في FIFA Connect
  nationality: text("nationality").notNull().default("ليبي"),
  dateOfBirth: d("date_of_birth"),
  phone: text("phone"),
  licenseNo: text("license_no"),
  licenseLevel: text("license_level"),
  licenseFrom: d("license_from"), // صلاحية الرخصة التدريبية (Certification valid from/until)
  licenseUntil: d("license_until"),
  level: text("level"), // المدرب: AMATEUR / PROFESSIONAL
  email: text("email"),
  address: text("address"),
  cardNo: text("card_no"), // رقم بطاقة المرافق
  photoKey: text("photo_key"),
  documentKey: text("document_key"),
  status: regStatusEnum("status").notNull().default("DRAFT"),
  decisionReason: text("decision_reason"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  submittedAt: ts("submitted_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// مستندات قيد المدربين والإداريين (حسب الدور — كما في FIFA Connect)
export const staffDocuments = pgTable("staff_documents", {
  id: serial("id").primaryKey(),
  staffId: integer("staff_id").notNull().references(() => staff.id, { onDelete: "cascade" }),
  documentTypeId: integer("document_type_id").notNull().references(() => documentTypes.id),
  fileKey: text("file_key").notNull(),
  originalName: text("original_name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  status: docStatusEnum("status").notNull().default("PENDING"),
  rejectionReason: text("rejection_reason"),
  uploadedAt: ts("uploaded_at").notNull().defaultNow(),
  uploadedBy: text("uploaded_by").notNull(),
  reviewedAt: ts("reviewed_at"),
  reviewedBy: text("reviewed_by"),
});

// لائحة العقوبات (تُعبأ لاحقًا من اللائحة الرسمية)
export const sanctionTypeEnum = pgEnum("sanction_type", [
  "WARNING", "FINE", "MATCH_BAN", "TIME_BAN", "STADIUM_BAN", "POINTS_DEDUCTION", "CLOSED_DOORS", "VENUE_CHANGE", "FORFEIT", "REGISTRATION_BAN",
]);
export const sanctionArticles = pgTable("sanction_articles", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(), // رقم المادة
  title: text("title").notNull(),
  body: text("body"),
  target: text("target"), // PLAYER | STAFF | CLUB | ANY
  defaultType: sanctionTypeEnum("default_type"),
  minMatches: integer("min_matches"),
  maxMatches: integer("max_matches"),
  minFine: numeric("min_fine", { precision: 12, scale: 2 }),
  maxFine: numeric("max_fine", { precision: 12, scale: 2 }),
  isActive: boolean("is_active").notNull().default(true),
});

export const sanctionTargetEnum = pgEnum("sanction_target", ["PLAYER", "STAFF", "CLUB"]);
export const sanctionStatusEnum = pgEnum("sanction_status", ["ACTIVE", "APPEALED", "REVOKED", "COMPLETED"]);
export const sanctions = pgTable("sanctions", {
  id: serial("id").primaryKey(),
  number: text("number").notNull().unique(),
  targetType: sanctionTargetEnum("target_type").notNull(),
  playerId: integer("player_id").references(() => players.id),
  staffId: integer("staff_id").references(() => staff.id),
  clubId: integer("club_id").notNull().references(() => clubs.id), // نادي المعاقَب (أو النادي نفسه)
  competitionId: integer("competition_id").references(() => competitions.id),
  stageId: integer("stage_id").references(() => competitionStages.id, { onDelete: "set null" }), // خصم النقاط يُطبق على هذه المرحلة
  matchId: integer("match_id").references(() => matches.id),
  articleId: integer("article_id").references(() => sanctionArticles.id),
  articleText: text("article_text"),
  type: sanctionTypeEnum("type").notNull(),
  matchesCount: integer("matches_count"),
  fromDate: d("from_date"),
  toDate: d("to_date"),
  points: integer("points"),
  fineAmount: numeric("fine_amount", { precision: 12, scale: 2 }),
  reason: text("reason").notNull(),
  decisionDate: d("decision_date").notNull(),
  appealDeadline: d("appeal_deadline"),
  status: sanctionStatusEnum("status").notNull().default("ACTIVE"),
  suspensionId: integer("suspension_id").references(() => suspensions.id),
  chargeId: integer("charge_id"),
  prevMatch: text("prev_match"), // حالة المباراة قبل الخسارة الاعتبارية (JSON) لاستعادتها عند إلغاء القرار
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  notes: text("notes"),
}, (t) => [index("sanction_club_idx").on(t.clubId)]);

export const appealStatusEnum = pgEnum("appeal_status", ["PENDING", "ACCEPTED", "REJECTED", "REDUCED"]);
export const appeals = pgTable("appeals", {
  id: serial("id").primaryKey(),
  sanctionId: integer("sanction_id").notNull().references(() => sanctions.id, { onDelete: "cascade" }),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  text: text("text").notNull(),
  documentKey: text("document_key"),
  submittedBy: text("submitted_by").notNull(),
  submittedAt: ts("submitted_at").notNull().defaultNow(),
  status: appealStatusEnum("status").notNull().default("PENDING"),
  decision: text("decision"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
});

// قائمة الفريق الموسمية لكل مسابقة
export const competitionSquads = pgTable("competition_squads", {
  id: serial("id").primaryKey(),
  competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  playerId: integer("player_id").notNull().references(() => players.id),
  addedAt: ts("added_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("comp_squad_uq").on(t.competitionId, t.playerId)]);

// احتجاجات الأندية على المباريات — تُضاف تلقائيًا لقرار الجولة (بنود «بعد الاطلاع» ومادة «الاحتجاجات»)
// ruling: PENDING قيد الدراسة | REJECTED_FORM يرفض شكلًا | REJECTED_MERIT يقبل شكلًا ويرفض موضوعًا | ACCEPTED يقبل شكلًا وموضوعًا
export const matchProtests = pgTable("match_protests", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  filedOn: d("filed_on"),
  subject: text("subject"), // موضوع الاحتجاج (للمتابعة الداخلية)
  ruling: text("ruling").notNull().default("PENDING"),
  rulingText: text("ruling_text"), // نص الحكم في القرار (اختياري — يحل محل النص التلقائي)
  refs: jsonb("refs").$type<string[]>().notNull().default([]), // بنود إضافية في «بعد الاطلاع» (المراسلات والردود)
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// طلبات الأندية على المباريات (تأجيل)
export const matchRequests = pgTable("match_requests", {
  id: serial("id").primaryKey(),
  matchId: integer("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  kind: text("kind").notNull().default("POSTPONE"),
  reason: text("reason").notNull(),
  proposedDate: ts("proposed_date"),
  documentKey: text("document_key"),
  status: text("status").notNull().default("PENDING"), // PENDING | APPROVED | REJECTED
  decision: text("decision"),
  decidedBy: text("decided_by"),
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// ======================= اللجنة المالية =======================
export const feeTypes = pgTable("fee_types", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(), // REG_NEW, REG_RENEWAL, REG_TRANSFER, REG_LOAN, REG_LOAN_RETURN, CARD_REPLACEMENT, STAFF_REG
  name: text("name").notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull().default("0"),
  amountPro: numeric("amount_pro", { precision: 12, scale: 2 }), // قيمة مختلفة للمحترف
  isActive: boolean("is_active").notNull().default(true),
});

export const refereeRates = pgTable("referee_rates", {
  id: serial("id").primaryKey(),
  role: assignRoleEnum("role").notNull(),
  grade: officialGradeEnum("grade"), // null = كل الدرجات
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
}, (t) => [uniqueIndex("rate_uq").on(t.role, t.grade)]);

export const chargeDirectionEnum = pgEnum("charge_direction", ["IN", "OUT"]); // IN مستحق للاتحاد، OUT مستحق على الاتحاد (للحكام)
export const chargeStatusEnum = pgEnum("charge_status", ["OPEN", "PARTIAL", "PAID", "WAIVED", "CANCELLED"]);
export const charges = pgTable("charges", {
  id: serial("id").primaryKey(),
  direction: chargeDirectionEnum("direction").notNull().default("IN"),
  clubId: integer("club_id").references(() => clubs.id),
  officialId: integer("official_id").references(() => officials.id),
  category: text("category").notNull(), // FINE | REG_FEE | CARD_FEE | ENTRY_FEE | STAFF_FEE | REFEREE_FEE | OTHER
  description: text("description").notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  paidAmount: numeric("paid_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  refType: text("ref_type"),
  refId: integer("ref_id"),
  dueDate: d("due_date"),
  status: chargeStatusEnum("status").notNull().default("OPEN"),
  waiveReason: text("waive_reason"),
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("charge_club_idx").on(t.clubId, t.status), uniqueIndex("charge_ref_uq").on(t.refType, t.refId, t.officialId)]);

export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  receiptNo: text("receipt_no").notNull().unique(),
  direction: chargeDirectionEnum("direction").notNull().default("IN"),
  chargeId: integer("charge_id").notNull().references(() => charges.id),
  clubId: integer("club_id").references(() => clubs.id),
  officialId: integer("official_id").references(() => officials.id),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  method: text("method").notNull(), // CASH | CHEQUE | TRANSFER
  reference: text("reference"),
  date: d("date").notNull(),
  attachmentKey: text("attachment_key"),
  notes: text("notes"),
  receivedBy: text("received_by").notNull(),
  isVoided: boolean("is_voided").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// ======================= العلاقات =======================
export const usersRel = relations(users, ({ one }) => ({
  club: one(clubs, { fields: [users.clubId], references: [clubs.id] }),
  official: one(officials, { fields: [users.officialId], references: [officials.id] }),
}));
export const seasonsRel = relations(seasons, ({ many }) => ({ windows: many(registrationWindows) }));
export const windowsRel = relations(registrationWindows, ({ one }) => ({
  season: one(seasons, { fields: [registrationWindows.seasonId], references: [seasons.id] }),
  club: one(clubs, { fields: [registrationWindows.clubId], references: [clubs.id] }),
}));
export const playersRel = relations(players, ({ many }) => ({ registrations: many(registrations), suspensions: many(suspensions) }));
export const registrationsRel = relations(registrations, ({ one, many }) => ({
  player: one(players, { fields: [registrations.playerId], references: [players.id] }),
  club: one(clubs, { fields: [registrations.clubId], references: [clubs.id], relationName: "regClub" }),
  fromClub: one(clubs, { fields: [registrations.fromClubId], references: [clubs.id], relationName: "regFrom" }),
  season: one(seasons, { fields: [registrations.seasonId], references: [seasons.id] }),
  category: one(ageCategories, { fields: [registrations.categoryId], references: [ageCategories.id] }),
  documents: many(registrationDocuments),
  events: many(registrationEvents),
  prints: many(cardPrints),
}));
export const clubsRel = relations(clubs, ({ many }) => ({
  registrations: many(registrations, { relationName: "regClub" }),
  fromRegs: many(registrations, { relationName: "regFrom" }),
}));
export const regDocsRel = relations(registrationDocuments, ({ one }) => ({
  registration: one(registrations, { fields: [registrationDocuments.registrationId], references: [registrations.id] }),
  documentType: one(documentTypes, { fields: [registrationDocuments.documentTypeId], references: [documentTypes.id] }),
}));
export const regEventsRel = relations(registrationEvents, ({ one }) => ({
  registration: one(registrations, { fields: [registrationEvents.registrationId], references: [registrations.id] }),
}));
export const cardPrintsRel = relations(cardPrints, ({ one }) => ({
  registration: one(registrations, { fields: [cardPrints.registrationId], references: [registrations.id] }),
}));
export const suspensionsRel = relations(suspensions, ({ one }) => ({
  player: one(players, { fields: [suspensions.playerId], references: [players.id] }),
  competition: one(competitions, { fields: [suspensions.competitionId], references: [competitions.id] }),
  sourceMatch: one(matches, { fields: [suspensions.sourceMatchId], references: [matches.id] }),
}));
export const competitionsRel = relations(competitions, ({ one, many }) => ({
  season: one(seasons, { fields: [competitions.seasonId], references: [seasons.id] }),
  category: one(ageCategories, { fields: [competitions.categoryId], references: [ageCategories.id] }),
  teams: many(competitionTeams),
  matches: many(matches),
}));
export const compTeamsRel = relations(competitionTeams, ({ one }) => ({
  competition: one(competitions, { fields: [competitionTeams.competitionId], references: [competitions.id] }),
  club: one(clubs, { fields: [competitionTeams.clubId], references: [clubs.id] }),
}));
export const matchesRel = relations(matches, ({ one, many }) => ({
  competition: one(competitions, { fields: [matches.competitionId], references: [competitions.id] }),
  homeClub: one(clubs, { fields: [matches.homeClubId], references: [clubs.id], relationName: "home" }),
  awayClub: one(clubs, { fields: [matches.awayClubId], references: [clubs.id], relationName: "away" }),
  squads: many(matchSquads),
  events: many(matchEvents),
  assignments: many(assignments),
  evaluations: many(evaluations),
}));
export const squadsRel = relations(matchSquads, ({ one }) => ({
  match: one(matches, { fields: [matchSquads.matchId], references: [matches.id] }),
  player: one(players, { fields: [matchSquads.playerId], references: [players.id] }),
  registration: one(registrations, { fields: [matchSquads.registrationId], references: [registrations.id] }),
}));
export const eventsRel = relations(matchEvents, ({ one }) => ({
  match: one(matches, { fields: [matchEvents.matchId], references: [matches.id] }),
  player: one(players, { fields: [matchEvents.playerId], references: [players.id] }),
}));
export const officialsRel = relations(officials, ({ many }) => ({ tests: many(officialTests), assignments: many(assignments) }));
export const testsRel = relations(officialTests, ({ one }) => ({ official: one(officials, { fields: [officialTests.officialId], references: [officials.id] }) }));
export const assignmentsRel = relations(assignments, ({ one }) => ({
  match: one(matches, { fields: [assignments.matchId], references: [matches.id] }),
  official: one(officials, { fields: [assignments.officialId], references: [officials.id] }),
}));
export const evaluationsRel = relations(evaluations, ({ one }) => ({
  match: one(matches, { fields: [evaluations.matchId], references: [matches.id] }),
  observer: one(officials, { fields: [evaluations.observerId], references: [officials.id], relationName: "evaluator" }),
  official: one(officials, { fields: [evaluations.officialId], references: [officials.id], relationName: "evaluated" }),
}));
export const commReportsRel = relations(commissionerReports, ({ one }) => ({
  match: one(matches, { fields: [commissionerReports.matchId], references: [matches.id] }),
  official: one(officials, { fields: [commissionerReports.officialId], references: [officials.id] }),
}));

export type Role = (typeof roleEnum.enumValues)[number];
export type RegStatus = (typeof regStatusEnum.enumValues)[number];
export type RegType = (typeof regTypeEnum.enumValues)[number];

// مكتبة اللوائح (لائحة تنظيم المسابقات، لائحة الانضباط، أوضاع اللاعبين ...) — متاحة لكل المستخدمين
export const regulations = pgTable("regulations", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  kind: text("kind").notNull().default("OTHER"), // COMPETITIONS | DISCIPLINE | STATUS | REFEREES | FINANCE | OTHER
  fileKey: text("file_key").notNull(),
  fileName: text("file_name"),
  approvedOn: d("approved_on"),
  notes: text("notes"),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
});


// ======================= سجل الملاعب =======================
export const stadiums = pgTable("stadiums", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  city: text("city"),
  capacity: integer("capacity"),
  clubId: integer("club_id").references(() => clubs.id, { onDelete: "set null" }), // غير مستخدم: الأندية تختار ملاعبها (الأساسي والاحتياطي)
  surface: text("surface").notNull().default("NATURAL"), // NATURAL | ARTIFICIAL
  hasLights: boolean("has_lights").notNull().default(false),
  status: text("status").notNull().default("APPROVED"), // APPROVED | CONDITIONAL | SUSPENDED | CLOSED
  approvalUntil: d("approval_until"),
  lastInspection: d("last_inspection"),
  suspendedUntil: d("suspended_until"),
  suspensionReason: text("suspension_reason"),
  decisionRef: text("decision_ref"),
  notes: text("notes"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const stadiumInspections = pgTable("stadium_inspections", {
  id: serial("id").primaryKey(),
  stadiumId: integer("stadium_id").notNull().references(() => stadiums.id, { onDelete: "cascade" }),
  date: d("date").notNull(),
  result: text("result").notNull(), // PASS | CONDITIONAL | FAIL
  inspector: text("inspector"),
  notes: text("notes"),
  fileKey: text("file_key"),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// ======================= الأمانة العامة =======================
export const correspondence = pgTable("correspondence", {
  id: serial("id").primaryKey(),
  direction: text("direction").notNull(), // IN وارد | OUT صادر
  number: text("number").notNull().unique(),
  refNumber: text("ref_number"), // رقم الجهة المرسلة
  date: d("date").notNull(),
  subject: text("subject").notNull(),
  party: text("party").notNull(), // من / إلى
  committee: text("committee"), // الجهة المختصة داخل الاتحاد
  clubId: integer("club_id").references(() => clubs.id, { onDelete: "set null" }),
  playerId: integer("player_id").references(() => players.id, { onDelete: "set null" }),
  matchId: integer("match_id").references(() => matches.id, { onDelete: "set null" }),
  summary: text("summary"),
  fileKey: text("file_key"),
  fileName: text("file_name"),
  status: text("status").notNull().default("OPEN"), // OPEN | REPLIED | CLOSED
  replyToId: integer("reply_to_id"),
  dueDate: d("due_date"),
  visibleToClub: boolean("visible_to_club").notNull().default(false),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("corr_date_idx").on(t.date)]);

export const meetings = pgTable("meetings", {
  id: serial("id").primaryKey(),
  body: text("body").notNull(), // BOARD | REG | COMP | REF | FIN | DISC | OTHER
  number: text("number").notNull().unique(),
  date: d("date").notNull(),
  location: text("location"),
  attendees: text("attendees"),
  agenda: text("agenda"),
  minutes: text("minutes"),
  fileKey: text("file_key"),
  status: text("status").notNull().default("DRAFT"), // DRAFT | APPROVED
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const decisions = pgTable("decisions", {
  id: serial("id").primaryKey(),
  number: text("number").notNull().unique(),
  meetingId: integer("meeting_id").references(() => meetings.id, { onDelete: "set null" }),
  body: text("body").notNull(), // الجهة المصدرة
  date: d("date").notNull(),
  title: text("title").notNull(),
  text: text("text"),
  assignee: text("assignee"), // الجهة المكلفة بالتنفيذ
  dueDate: d("due_date"),
  status: text("status").notNull().default("PENDING"), // PENDING | IN_PROGRESS | DONE | CANCELLED
  followUp: text("follow_up"),
  clubId: integer("club_id").references(() => clubs.id, { onDelete: "set null" }),
  fileKey: text("file_key"),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// ======================= الأرشيف الإلكتروني =======================
export const archiveDocs = pgTable("archive_docs", {
  id: serial("id").primaryKey(),
  number: text("number").notNull().unique(), // أر/2026/00001
  title: text("title").notNull(),
  category: text("category").notNull().default("OTHER"),
  committee: text("committee"),
  docDate: d("doc_date"),
  refNumber: text("ref_number"), // رقم الوثيقة الأصلي
  description: text("description"),
  tags: text("tags"),
  confidentiality: text("confidentiality").notNull().default("GENERAL"), // GENERAL | COMMITTEE | SECRET
  clubId: integer("club_id").references(() => clubs.id, { onDelete: "set null" }),
  playerId: integer("player_id").references(() => players.id, { onDelete: "set null" }),
  matchId: integer("match_id").references(() => matches.id, { onDelete: "set null" }),
  officialId: integer("official_id").references(() => officials.id, { onDelete: "set null" }),
  competitionId: integer("competition_id").references(() => competitions.id, { onDelete: "set null" }),
  seasonId: integer("season_id").references(() => seasons.id, { onDelete: "set null" }),
  physicalLocation: text("physical_location"), // موقع النسخة الورقية (الخزانة/الرف/الملف)
  retentionUntil: d("retention_until"),
  fileKey: text("file_key").notNull(),
  fileName: text("file_name"),
  mime: text("mime"),
  size: integer("size"),
  hash: text("hash"),
  isDeleted: boolean("is_deleted").notNull().default(false),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("archive_cat_idx").on(t.category, t.docDate), index("archive_hash_idx").on(t.hash)]);

export const archiveVersions = pgTable("archive_versions", {
  id: serial("id").primaryKey(),
  docId: integer("doc_id").notNull().references(() => archiveDocs.id, { onDelete: "cascade" }),
  fileKey: text("file_key").notNull(),
  fileName: text("file_name"),
  replacedBy: text("replaced_by"),
  replacedAt: ts("replaced_at").notNull().defaultNow(),
  note: text("note"),
});

// رسائل واتساب الناتجة عن أزرار التأكيد: تظهر لمن ضغط الزر ليرسلها بضغطة (wa.me)، أو تُرسل تلقائيًا إن ضُبط WhatsApp Cloud API
export const waOutbox = pgTable("wa_outbox", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }), // من ضغط الزر
  toName: text("to_name").notNull(),
  phone: text("phone"), // فارغ = لا يوجد رقم مسجّل
  body: text("body").notNull(),
  status: text("status").notNull().default("PENDING"), // PENDING | DONE | DISMISSED | SENT | FAILED | NO_PHONE
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
  doneAt: ts("done_at"),
});

// سجلات تاريخية تُضاف يدويًا لجواز اللاعب (أندية سبقت المنظومة) — كما في FIFA Connect
export const passportRecords = pgTable("passport_records", {
  id: serial("id").primaryKey(),
  playerId: integer("player_id").notNull().references(() => players.id, { onDelete: "cascade" }),
  clubName: text("club_name").notNull(),
  country: text("country").notNull().default("ليبيا"),
  level: text("level"), // AMATEUR / PROFESSIONAL
  isLoan: boolean("is_loan").notNull().default(false),
  startDate: d("start_date").notNull(),
  endDate: d("end_date").notNull(),
  notes: text("notes"),
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// محفظة النادي (Club Wallet) كما في FIFA Connect: يشحنها الاتحاد بالنقد، ويُدفع منها للمستحقات
export const walletTx = pgTable("wallet_tx", {
  id: serial("id").primaryKey(),
  clubId: integer("club_id").notNull().references(() => clubs.id),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(), // موجب = شحن، سالب = دفع
  kind: text("kind").notNull(), // TOPUP | PAYMENT | REFUND
  chargeId: integer("charge_id").references(() => charges.id),
  receiptNo: text("receipt_no"),
  method: text("method"),
  reference: text("reference"),
  notes: text("notes"),
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// مصاريف الحكام والمراقبين للمباراة: يقدّمها الحكم من بوابته ويعتمدها مدير الحكام فتصبح مستحقًا ماليًا
export const officialExpenses = pgTable("official_expenses", {
  id: serial("id").primaryKey(),
  officialId: integer("official_id").notNull().references(() => officials.id),
  matchId: integer("match_id").notNull().references(() => matches.id),
  kind: text("kind").notNull(), // TRAVEL | ACCOMMODATION | MEALS | OTHER
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  description: text("description"),
  attachmentKey: text("attachment_key"),
  status: text("status").notNull().default("SUBMITTED"), // SUBMITTED | APPROVED | REJECTED
  reviewNote: text("review_note"),
  reviewedBy: text("reviewed_by"),
  reviewedAt: ts("reviewed_at"),
  chargeId: integer("charge_id").references(() => charges.id),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// تصنيف الأندية لحساب تعويضات التدريب (Club Training Category) — سجل تاريخي
export const clubCategories = pgTable("club_categories", {
  id: serial("id").primaryKey(),
  clubId: integer("club_id").notNull().references(() => clubs.id, { onDelete: "cascade" }),
  category: text("category").notNull(), // 1 | 2 | 3 | 4 | NA
  validFrom: d("valid_from").notNull(),
  notes: text("notes"),
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// [ميزة ملغاة — الجدول باقٍ لحفظ أي بيانات سابقة] التسجيل الذاتي (Self-Registration): طلب يقدّمه اللاعب أو الحكم بنفسه من صفحة عامة،
// فيعتمده النادي المختار (للاعب) أو لجنة الحكام (للحكم/المراقب) ليتحول إلى سجل ثم طلب قيد
export const selfApplications = pgTable("self_applications", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(), // PLAYER | OFFICIAL
  fullName: text("full_name").notNull(),
  fullNameEn: text("full_name_en"),
  motherName: text("mother_name"),
  dateOfBirth: d("date_of_birth").notNull(),
  placeOfBirth: text("place_of_birth"),
  gender: text("gender").notNull().default("MALE"),
  nationality: text("nationality").notNull().default("ليبي"),
  nationalId: text("national_id"),
  passportNo: text("passport_no"),
  phone: text("phone").notNull(),
  email: text("email"),
  city: text("city"),
  address: text("address"),
  clubId: integer("club_id").references(() => clubs.id, { onDelete: "set null" }),
  position: text("position"),
  officialType: text("official_type"),
  experience: text("experience"),
  photoKey: text("photo_key"),
  photoHash: text("photo_hash"),
  idDocKey: text("id_doc_key"),
  status: text("status").notNull().default("NEW"), // NEW | ACCEPTED | REJECTED
  reviewNote: text("review_note"),
  handledBy: text("handled_by"),
  handledAt: ts("handled_at"),
  playerId: integer("player_id"),
  officialId: integer("official_id"),
  registrationId: integer("registration_id"),
  refNo: text("ref_no").notNull(),
  ip: text("ip"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("self_app_status_idx").on(t.status, t.kind)]);

// ملاحظات البيانات: ما يحتاج تصحيحًا من لجنة القيد أو المسابقات (من إدخال القرارات أو يضيفها الموظفون) حتى تُعالج وتُغلق
export const dataNotes = pgTable("data_notes", {
  id: serial("id").primaryKey(),
  scope: text("scope").notNull(), // REG | COMP | REF
  title: text("title").notNull(),
  body: text("body"),
  link: text("link"),
  playerId: integer("player_id"),
  clubId: integer("club_id"),
  matchId: integer("match_id"),
  source: text("source"), // مثال: قرار لجنة المسابقات (11)
  status: text("status").notNull().default("OPEN"), // OPEN | RESOLVED
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  resolvedBy: text("resolved_by"),
  resolvedAt: ts("resolved_at"),
  resolveNote: text("resolve_note"),
}, (t) => [index("data_notes_idx").on(t.scope, t.status)]);
