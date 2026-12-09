"use server";
import { DEFECTS } from "@/lib/regDefects";
import { assertLevelChange, regulationIssues, seniorLocked } from "@/lib/regulation";
import { STAFF_ROLE, LICENSED_ROLES } from "@/lib/labels";
import { and, eq, inArray, ne, desc } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import {
  registrations, registrationDocuments, players, suspensions, seasons, registrationWindows, ageCategories, documentTypes,
  listTemplates, cardTemplates, cardPrints, settings, staff, contracts, staffDocuments, clubs, type CardElement,
} from "@/db/schema";
import { guard, scopeOf, inScopeReg, inScopePlayer, inScopeComp, inScopeStaff } from "@/lib/scope";
import { requireUser } from "@/lib/auth";
import { audit, notifyClub } from "@/lib/audit";
import { assertShirtFree } from "@/lib/regchecks";
import { approveRegistration, logEvent, missingDocs, categoryFor, assertForeignQuota, assertPlayerCap, assertNotSuspended, contractRequired } from "@/lib/registration";
import { approveInTx, runningContract } from "@/lib/contracts";
import { staffRequiredDocs } from "@/lib/staffreg";
import { addCharge, feeAmount } from "@/lib/finance";
import { saveUpload, ALLOWED_IMG, ALLOWED_DOC } from "@/lib/storage";
import { attempt, str, req, int, bool, UserError } from "@/lib/util";

// ======================= مراجعة الطلبات =======================
export async function reviewDoc(f: FormData) {
  const u = await requireUser("reg.review");
  const id = int(f, "id")!, docId = int(f, "docId")!;
  const ok = f.get("decision") === "approve";
  await attempt(`/registration/requests/${id}`, async () => {
    guard(await inScopeReg(u, id));
    const reason = str(f, "reason");
    if (!ok && !reason) throw new UserError("اكتب سبب رفض المستند ليظهر للنادي");
    const [d] = await db.select().from(registrationDocuments).where(and(eq(registrationDocuments.id, docId), eq(registrationDocuments.registrationId, id)));
    if (!d) throw new UserError("المستند غير موجود");
    await db.update(registrationDocuments)
      .set({ status: ok ? "APPROVED" : "REJECTED", rejectionReason: ok ? null : reason, reviewedAt: new Date(), reviewedBy: u.fullName })
      .where(eq(registrationDocuments.id, docId));
    await logEvent(db, id, u.fullName, ok ? "قبول مستند" : "رفض مستند", ok ? null : reason);
    await audit(u, ok ? "قبول مستند" : "رفض مستند", "RegistrationDocument", docId, reason);
    return ok ? "تم قبول المستند" : "تم رفض المستند";
  });
}

export async function approveAllDocs(f: FormData) {
  const u = await requireUser("reg.review");
  const id = int(f, "id")!;
  await attempt(`/registration/requests/${id}`, async () => {
    guard(await inScopeReg(u, id));
    await db.update(registrationDocuments)
      .set({ status: "APPROVED", reviewedAt: new Date(), reviewedBy: u.fullName, rejectionReason: null })
      .where(and(eq(registrationDocuments.registrationId, id), eq(registrationDocuments.status, "PENDING")));
    await logEvent(db, id, u.fullName, "قبول كل المستندات المعلقة");
    return "تم قبول المستندات المعلقة";
  });
}

export async function decide(f: FormData) {
  const u = await requireUser("reg.review");
  const id = int(f, "id")!;
  const decision = String(f.get("decision"));
  await attempt(`/registration/requests/${id}`, async () => {
    guard(await inScopeReg(u, id));
    const reason = str(f, "reason");
    const [r] = await db.select().from(registrations).where(eq(registrations.id, id));
    if (!r) throw new UserError("الطلب غير موجود");
    const [p] = await db.select().from(players).where(eq(players.id, r.playerId));
    if (decision === "approve") {
      const override = bool(f, "override");
      // تجاوز الشروط (المستندات، رد النادي السابق، حصة الأجانب) قرار لا يملكه إلا من له صلاحية تعديل بيانات اللاعبين
      if (override && !u.can("reg.edit")) throw new UserError("تجاوز الشروط يحتاج صلاحية رئيس اللجنة (تعديل بيانات اللاعبين)");
      const pending = await db.select({ id: registrationDocuments.id }).from(registrationDocuments)
        .where(and(eq(registrationDocuments.registrationId, id), ne(registrationDocuments.status, "APPROVED"), ne(registrationDocuments.status, "REJECTED")));
      const miss = await missingDocs(id);
      if (!override) {
        if (miss.length) throw new UserError("مستندات إلزامية ناقصة أو مرفوضة: " + miss.map((m) => m.name).join("، "));
        if (pending.length) throw new UserError("توجد مستندات لم تُراجع بعد — اقبلها أو ارفضها أولًا");
        if (r.originResponse === "PENDING") throw new UserError("بانتظار رد النادي السابق — أو فعّل خيار تجاوز الشروط");
        if (r.originResponse === "OBJECTED") throw new UserError("النادي السابق معترض — اعتماد الطلب يحتاج تجاوز الشروط بقرار اللجنة");
      }
      await assertNotSuspended(r.playerId); // الإيقاف الإداري لا يتجاوزه أي خيار — يُرفع الإيقاف أولًا
      if (!override) {
        await assertForeignQuota(id); await assertPlayerCap(id);
        const ri = await regulationIssues(id);
        if (ri.length) throw new UserError(ri.join(" — ") + " — أو فعّل تجاوز الشروط بقرار اللجنة");
      }
      // العقد جزء من طلب القيد (كما في FIFA Connect): يُعتمد معه
      const [ct] = await db.select().from(contracts).where(eq(contracts.registrationId, id));
      if (!override && contractRequired(p.professionalLevel) && ct?.status !== "SUBMITTED" && ct?.status !== "ACTIVE" && !(await runningContract(r.playerId, r.clubId)))
        throw new UserError("عقد اللاعب غير مرفق بالطلب — أعد الطلب للنادي لإرفاق العقد، أو فعّل تجاوز الشروط");
      const fee = await feeAmount(`REG_${r.type}`, p.professionalLevel !== "AMATEUR");
      let number = "";
      await db.transaction(async (tx) => {
        number = await approveRegistration(tx, id, u.fullName, override ? `[بتجاوز الشروط] ${reason ?? ""}`.trim() : reason);
        if (ct?.status === "SUBMITTED") {
          const k = await approveInTx(tx, ct.id, u.fullName);
          await logEvent(tx, id, u.fullName, "اعتماد عقد اللاعب", `عقد رقم ${k.number}${k.fee ? " — رسوم 3% على النادي" : ""}`);
        }
        await addCharge(tx, { clubId: r.clubId, category: "REG_FEE", description: `رسوم ${p.fullName} — ${number}`, amount: fee, refType: "registration", refId: id, createdBy: u.fullName });
        await notifyClub(r.clubId, "تم اعتماد قيد لاعب", `${p.fullName} — رقم القيد ${number}`, `/club/registrations/${id}`, tx);
        if (r.fromClubId) await notifyClub(r.fromClubId, "اعتُمد انتقال/إعارة أحد لاعبيكم", p.fullName, "/club/origin", tx);
        await audit(u, "اعتماد قيد", "Registration", id, { number, override }, tx);
      });
      return `تم اعتماد القيد برقم ${number}`;
    }
    // النواقص المحددة بالضغط (عند الإعادة) — تُحفظ قائمةً يراها النادي وتُضاف لنص الملاحظة
    const defects = decision === "return" ? f.getAll("defect").map(String).map((k) => DEFECTS.find((d) => d.key === k)).filter((d): d is (typeof DEFECTS)[number] => !!d)
      .map(({ key, label }) => ({ key, label: key === "OTHER_DOC" && str(f, "otherDocs") ? `مستندات ناقصة: ${str(f, "otherDocs")}` : label })) : [];
    if (!reason && !defects.length) throw new UserError(decision === "return" ? "حدد النواقص بالضغط عليها أو اكتب ملاحظة للنادي" : "سبب القرار مطلوب ليظهر للنادي");
    const fullReason = defects.length ? `النواقص: ${defects.map((d) => d.label).join("، ")}${reason ? ` — ${reason}` : ""}` : reason!;
    if (!["SUBMITTED", "NEEDS_CORRECTION"].includes(r.status)) throw new UserError("لا يمكن اتخاذ قرار في هذه الحالة");
    const status = decision === "return" ? "NEEDS_CORRECTION" : "REJECTED";
    await db.transaction(async (tx) => {
      await tx.update(registrations).set({ status, decisionReason: reason || null, corrections: defects.length ? defects : null, decidedAt: new Date(), decidedBy: u.fullName, correctionReminders: 0, updatedAt: new Date() }).where(eq(registrations.id, id));
      await logEvent(tx, id, u.fullName, status === "REJECTED" ? "رفض الطلب" : "إعادة للنادي للاستكمال", fullReason);
      await tx.update(contracts).set(status === "REJECTED"
        ? { status: "TERMINATED", terminatedAt: new Date(), terminationReason: "رُفض طلب القيد", updatedAt: new Date() }
        : { status: "RETURNED", returnNote: fullReason, updatedAt: new Date() })
        .where(and(eq(contracts.registrationId, id), eq(contracts.status, "SUBMITTED")));
      await notifyClub(r.clubId, status === "REJECTED" ? "رُفض طلب قيد" : "طلب قيد يحتاج استكمال", `${p.fullName}: ${fullReason}`, `/club/registrations/${id}`, tx);
      await audit(u, status === "REJECTED" ? "رفض طلب" : "إعادة طلب", "Registration", id, fullReason, tx);
    });
    return status === "REJECTED" ? "تم رفض الطلب وإبلاغ النادي" : "أُعيد الطلب للنادي للاستكمال";
  });
}

/** تعديل لجنة القيد لبيانات لاعب (حتى بعد الاعتماد) */
export async function editPlayer(f: FormData) {
  const u = await requireUser("reg.edit");
  const id = int(f, "playerId")!;
  await attempt(`/registration/players/${id}`, async () => {
    guard(await inScopePlayer(u, id));
    const [before] = await db.select().from(players).where(eq(players.id, id));
    const nid = str(f, "nationalId");
    if (nid && !/^[0-9]{12}$/.test(nid)) throw new UserError("الرقم الوطني 12 رقمًا");
    const cardNo = str(f, "cardNo")?.replace(/\s+/g, "").toUpperCase() ?? null;
    if (cardNo) {
      const [dup] = await db.select({ id: players.id, n: players.fullName }).from(players).where(eq(players.cardNo, cardNo));
      if (dup && dup.id !== id) throw new UserError(`رقم البطاقة مستخدم للاعب آخر: ${dup.n}`);
    }
    const data = {
      ...(f.has("cardNo") ? { cardNo } : {}),
      fullName: req(f, "fullName", "الاسم").replace(/\s+/g, " "), fullNameEn: str(f, "fullNameEn"), motherName: str(f, "motherName"),
      nationalId: nid, passportNo: str(f, "passportNo")?.replace(/\s+/g, "").toUpperCase() ?? null, dateOfBirth: req(f, "dateOfBirth", "تاريخ الميلاد"),
      passportIssueDate: str(f, "passportIssueDate"), passportExpiry: str(f, "passportExpiry"), passportIssuePlace: str(f, "passportIssuePlace"),
      placeOfBirth: str(f, "placeOfBirth"), gender: (str(f, "gender") ?? "MALE") as "MALE", nationality: str(f, "nationality") ?? "ليبي",
      isForeign: bool(f, "isForeign"), position: (str(f, "position") ?? "UNKNOWN") as "UNKNOWN",
      professionalLevel: (str(f, "professionalLevel") ?? "AMATEUR") as "AMATEUR", phone: str(f, "phone"), address: str(f, "address"), city: str(f, "city"),
      ...(f.has("medicalExamDate") ? { medicalExamDate: str(f, "medicalExamDate") } : {}),
    };
    if (data.professionalLevel !== before.professionalLevel || (data.professionalLevel !== "AMATEUR" && data.dateOfBirth !== before.dateOfBirth)) {
      const [cur] = await db.select({ c: registrations.clubId }).from(registrations).where(and(eq(registrations.playerId, id), eq(registrations.status, "APPROVED"))).orderBy(desc(registrations.id)).limit(1);
      await assertLevelChange({ id, dateOfBirth: data.dateOfBirth, professionalLevel: before.professionalLevel }, data.professionalLevel, cur?.c ?? null);
    }
    // تصحيح تاريخ الميلاد التقريبي يزيل علامة «يُستكمل»
    const fixedApprox = before.dateOfBirth !== data.dateOfBirth && before.notes?.includes("تاريخ الميلاد تقريبي")
      ? { notes: before.notes.replace(/\s*تاريخ الميلاد تقريبي \(السنة من رقم البطاقة\) — يُستكمل\s*/, "").trim() || null } : {};
    const photo = f.get("photo") as File | null;
    const saved = photo && photo.size ? await saveUpload(photo, "photos", ALLOWED_IMG) : null;
    // الفئات الجديدة تُحسب قبل المعاملة (قاعدة البيانات المدمجة اتصال واحد)
    const recat: { regId: number; catId: number | null }[] = [];
    if (before.dateOfBirth !== data.dateOfBirth) {
      const regs = await db.select({ r: registrations, s: seasons }).from(registrations).innerJoin(seasons, eq(seasons.id, registrations.seasonId)).where(eq(registrations.playerId, id));
      for (const { r, s } of regs) recat.push({ regId: r.id, catId: (await categoryFor(data.dateOfBirth, s.startDate))?.id ?? null });
    }
    await db.transaction(async (tx) => {
      await tx.update(players).set({ ...data, ...fixedApprox }).where(eq(players.id, id));
      if (saved) await tx.update(players).set({ photoKey: saved.key, photoHash: saved.hash }).where(eq(players.id, id));
      for (const x of recat) await tx.update(registrations).set({ categoryId: x.catId }).where(eq(registrations.id, x.regId));
      const changed = Object.fromEntries(Object.entries(data).filter(([k, v]) => (before as Record<string, unknown>)[k] !== v).map(([k, v]) => [k, [(before as Record<string, unknown>)[k], v]]));
      await audit(u, "تعديل بيانات لاعب", "Player", id, changed, tx);
    });
    return "تم حفظ بيانات اللاعب";
  });
}

export async function setPlayerStatus(f: FormData) {
  const u = await requireUser("reg.edit");
  const id = int(f, "playerId")!;
  await attempt(`/registration/players/${id}`, async () => {
    guard(await inScopePlayer(u, id));
    const status = str(f, "status") as "ACTIVE" | "RETIRED" | "BLOCKED";
    await db.update(players).set({ status, notes: str(f, "notes") }).where(eq(players.id, id));
    await audit(u, "تغيير حالة لاعب", "Player", id, status);
    return "تم تحديث حالة اللاعب";
  });
}

/** رقم الغلالة: 1–99 ولا يتكرر بين القيود السارية للنادي نفسه في الموسم نفسه */
async function checkShirt(regId: number, shirt: number | null) {
  if (shirt == null) return;
  const [r] = await db.select().from(registrations).where(eq(registrations.id, regId));
  if (!r) throw new UserError("القيد غير موجود");
  await assertShirtFree({ clubId: r.clubId, seasonId: r.seasonId, categoryId: r.categoryId, shirt, exceptRegId: regId });
}

/** تعديل رقم الغلالة من ملف اللاعب (لجنة القيد) */
export async function setShirtNumber(f: FormData) {
  const u = await requireUser("reg.edit");
  const regId = int(f, "regId")!, playerId = int(f, "playerId")!;
  await attempt(`/registration/players/${playerId}`, async () => {
    guard(await inScopeReg(u, regId));
    const shirt = int(f, "shirtNumber");
    await checkShirt(regId, shirt);
    const [old] = await db.select({ s: registrations.shirtNumber }).from(registrations).where(eq(registrations.id, regId));
    await db.update(registrations).set({ shirtNumber: shirt, updatedAt: new Date() }).where(eq(registrations.id, regId));
    await logEvent(db, regId, u.fullName, "تعديل رقم الغلالة", `${old?.s ?? "—"} ← ${shirt ?? "—"}`);
    await audit(u, "تعديل رقم الغلالة", "Registration", regId, { from: old?.s, to: shirt });
    return `تم حفظ رقم الغلالة${shirt ? ` (${shirt})` : ""}`;
  });
}

export async function updateRegistrationMeta(f: FormData) {
  const u = await requireUser("reg.edit");
  const id = int(f, "id")!;
  await attempt(`/registration/requests/${id}`, async () => {
    guard(await inScopeReg(u, id));
    await checkShirt(id, int(f, "shirtNumber"));
    const catId = int(f, "categoryId");
    const [cur] = await db.select({ r: registrations }).from(registrations).where(eq(registrations.id, id));
    if (catId && catId !== cur.r.categoryId) {
      const [c] = await db.select().from(ageCategories).where(eq(ageCategories.id, catId));
      // م25: لا يُعاد من قُيّد في الأكابر بعد 18 لفئة أدنى
      if (c?.maxAge != null && (await seniorLocked(cur.r.playerId))) throw new UserError("اللاعب سبق قيده في قائمة الأكابر بعد بلوغه 18 سنة — لا يُعاد لفئة أدنى (المادة 25)");
    }
    await db.update(registrations).set({
      shirtNumber: int(f, "shirtNumber"),
      loanEndDate: str(f, "loanEndDate"), categoryId: int(f, "categoryId"), updatedAt: new Date(),
    }).where(eq(registrations.id, id));
    await logEvent(db, id, u.fullName, "تعديل بيانات القيد من اللجنة");
    await audit(u, "تعديل بيانات قيد", "Registration", id);
    return "تم الحفظ";
  });
}

/** شطب/إنهاء قيد معتمد (مثلاً بطلب النادي أو قرار اللجنة) */
export async function endRegistration(f: FormData) {
  const u = await requireUser("reg.edit");
  const id = int(f, "id")!;
  await attempt(`/registration/requests/${id}`, async () => {
    guard(await inScopeReg(u, id));
    const reason = req(f, "reason", "السبب");
    const [r] = await db.select().from(registrations).where(eq(registrations.id, id));
    if (r.status !== "APPROVED") throw new UserError("القيد غير ساري");
    await db.update(registrations).set({ status: "EXPIRED", decisionReason: reason, updatedAt: new Date() }).where(eq(registrations.id, id));
    await logEvent(db, id, u.fullName, "إنهاء / شطب القيد", reason);
    await notifyClub(r.clubId, "تم إنهاء قيد لاعب", reason, `/club/registrations/${id}`);
    await audit(u, "شطب قيد", "Registration", id, reason);
    return "تم إنهاء القيد";
  });
}

// ======================= الإيقافات =======================
export async function addSuspension(f: FormData) {
  const kind = str(f, "kind") === "MATCHES" ? "MATCHES" : "ADMIN";
  const u = await requireUser(kind === "ADMIN" ? "reg.suspend" : "comp.suspend");
  const back = str(f, "back") ?? "/registration/suspensions";
  await attempt(back, async () => {
    const playerId = int(f, "playerId");
    if (!playerId) throw new UserError("اختر اللاعب");
    guard(await inScopePlayer(u, playerId));
    if (int(f, "competitionId")) guard(await inScopeComp(u, int(f, "competitionId")));
    const reason = req(f, "reason", "السبب");
    const matchesTotal = kind === "MATCHES" ? int(f, "matchesTotal") : null;
    if (kind === "MATCHES" && (!matchesTotal || matchesTotal < 1)) throw new UserError("عدد المباريات مطلوب");
    const [s] = await db.insert(suspensions).values({
      playerId, kind, reason, matchesTotal, startDate: str(f, "startDate") ?? undefined, endDate: kind === "ADMIN" ? str(f, "endDate") : null,
      competitionId: int(f, "competitionId"), createdBy: u.fullName,
    }).returning();
    await audit(u, "إيقاف لاعب", "Suspension", s.id, { playerId, kind, reason, matchesTotal });
    const [r] = await db.select({ clubId: registrations.clubId }).from(registrations).where(and(eq(registrations.playerId, playerId), eq(registrations.status, "APPROVED"))).limit(1);
    if (r) await notifyClub(r.clubId, "إيقاف لاعب", reason, "/club/players");
    return "تم تسجيل الإيقاف";
  });
}

export async function liftSuspension(f: FormData) {
  const u = await requireUser("reg.suspend", "comp.suspend");
  const id = int(f, "id")!;
  const back = str(f, "back") ?? "/registration/suspensions";
  await attempt(back, async () => {
    const [s] = await db.select().from(suspensions).where(eq(suspensions.id, id));
    if (!s) throw new UserError("غير موجود");
    guard(await inScopePlayer(u, s.playerId));
    if (!u.can(s.kind === "ADMIN" ? "reg.suspend" : "comp.suspend")) throw new UserError("لا تملك صلاحية رفع هذا النوع من الإيقاف");
    await db.update(suspensions).set({ isLifted: true, liftedAt: new Date(), liftedBy: u.fullName }).where(eq(suspensions.id, id));
    await audit(u, "رفع إيقاف", "Suspension", id);
    return "تم رفع الإيقاف";
  });
}

// ======================= المواسم والفترات والإعدادات =======================
export async function saveSeason(f: FormData) {
  const u = await requireFedUser("reg.windows");
  await attempt("/registration/settings", async () => {
    const id = int(f, "id");
    const data = { name: req(f, "name", "اسم الموسم"), startDate: req(f, "startDate", "البداية"), endDate: req(f, "endDate", "النهاية"), notes: str(f, "notes"), maxPlayersPerClub: int(f, "maxPlayersPerClub") || null };
    if (data.endDate <= data.startDate) throw new UserError("نهاية الموسم يجب أن تكون بعد بدايته");
    if (id) await db.update(seasons).set(data).where(eq(seasons.id, id));
    else await db.insert(seasons).values(data);
    await audit(u, id ? "تعديل موسم" : "إضافة موسم", "Season", id, data);
    return "تم حفظ الموسم";
  });
}

export async function setCurrentSeason(f: FormData) {
  const u = await requireFedUser("reg.windows");
  await attempt("/registration/settings", async () => {
    const id = int(f, "id")!;
    await db.transaction(async (tx) => {
      await tx.update(seasons).set({ isCurrent: false });
      await tx.update(seasons).set({ isCurrent: true }).where(eq(seasons.id, id));
    });
    await audit(u, "تعيين الموسم الحالي", "Season", id);
    // التدوير (Rollover): إبلاغ الأندية بتجديد قيود لاعبيها للموسم الجديد
    if (f.get("notify") === "on") {
      const [s] = await db.select({ name: seasons.name }).from(seasons).where(eq(seasons.id, id));
      const cl = await db.select({ id: clubs.id }).from(clubs).where(eq(clubs.isActive, true));
      for (const c of cl) await notifyClub(c.id, `بدأ الموسم ${s.name}`, "جدّدوا قيود لاعبيكم ومدربيكم للموسم الجديد — يمكنكم استخدام «التجديد الجماعي»", "/club/renew");
      return `تم تعيين الموسم الحالي وإبلاغ ${cl.length} نادٍ بالتجديد`;
    }
    return "تم تعيين الموسم الحالي";
  });
}

/** إغلاق موسم: القيود المعتمدة فيه تصبح منتهية (ليُجدّدها النادي في الموسم الجديد) */
export async function closeSeason(f: FormData) {
  const u = await requireFedUser("reg.windows");
  await attempt("/registration/settings", async () => {
    const id = int(f, "id")!;
    const [s] = await db.select().from(seasons).where(eq(seasons.id, id));
    if (s.isCurrent) throw new UserError("لا يمكن إغلاق الموسم الحالي — عيّن موسمًا جديدًا أولًا");
    const res = await db.update(registrations).set({ status: "EXPIRED", updatedAt: new Date() })
      .where(and(eq(registrations.seasonId, id), eq(registrations.status, "APPROVED"))).returning({ id: registrations.id });
    await db.update(registrations).set({ status: "CANCELLED", decisionReason: "أُغلق الموسم", updatedAt: new Date() })
      .where(and(eq(registrations.seasonId, id), inArray(registrations.status, ["DRAFT", "SUBMITTED", "NEEDS_CORRECTION"])));
    await audit(u, "إغلاق موسم", "Season", id, { expired: res.length });
    return `أُغلق الموسم — ${res.length} قيد أصبح منتهيًا`;
  });
}

/** إعدادات القيد العامة (المواسم، الفئات، المستندات): للاتحاد فقط لا لمستخدمي الدرجات */
async function requireFedUser(p: string) {
  const u = await requireUser(p);
  if (u.divisionId) redirect("/denied");
  return u;
}

/** مدير الدرجة يدير فترات درجته وأنديتها فقط؛ الاتحاد يدير كل الفترات */
async function windowScope(u: Awaited<ReturnType<typeof requireUser>>, w: { divisionId: number | null; clubId: number | null }) {
  if (!u.divisionId) return;
  const sc = await scopeOf(u);
  const ok = w.clubId ? !!sc && sc.clubIds.includes(w.clubId) : w.divisionId === u.divisionId;
  if (!ok) throw new UserError("هذه الفترة خارج نطاق درجتك — الفترات العامة لكل الدرجات يديرها الاتحاد");
}

export async function saveWindow(f: FormData) {
  const u = await requireUser("reg.windows");
  await attempt("/registration/settings", async () => {
    const id = int(f, "id");
    const clubId = int(f, "clubId");
    const data = {
      seasonId: int(f, "seasonId")!, label: req(f, "label", "اسم الفترة"), startDate: req(f, "startDate", "البداية"), endDate: req(f, "endDate", "النهاية"),
      isException: bool(f, "isException") || !!clubId, clubId,
      // فترة نادٍ تتبع درجته، وفترة مدير الدرجة لدرجته دائمًا
      divisionId: clubId ? null : u.divisionId ?? int(f, "divisionId"),
      isClosed: bool(f, "isClosed"),
    };
    if (data.endDate < data.startDate) throw new UserError("تاريخ النهاية قبل البداية");
    await windowScope(u, data);
    if (id) {
      const [old] = await db.select().from(registrationWindows).where(eq(registrationWindows.id, id));
      if (!old) throw new UserError("الفترة غير موجودة");
      await windowScope(u, old);
      await db.update(registrationWindows).set(data).where(eq(registrationWindows.id, id));
    } else await db.insert(registrationWindows).values(data);
    await audit(u, id ? "تعديل فترة قيد" : "فتح فترة قيد", "RegistrationWindow", id, data);
    return "تم حفظ فترة القيد";
  });
}

export async function toggleWindow(f: FormData) {
  const u = await requireUser("reg.windows");
  await attempt("/registration/settings", async () => {
    const id = int(f, "id")!;
    const [w] = await db.select().from(registrationWindows).where(eq(registrationWindows.id, id));
    if (!w) throw new UserError("الفترة غير موجودة");
    await windowScope(u, w);
    await db.update(registrationWindows).set({ isClosed: !w.isClosed }).where(eq(registrationWindows.id, id));
    await audit(u, w.isClosed ? "إعادة فتح فترة" : "إغلاق فترة يدويًا", "RegistrationWindow", id);
    return w.isClosed ? "أُعيد فتح الفترة" : "أُغلقت الفترة";
  });
}

export async function deleteWindow(f: FormData) {
  const u = await requireUser("reg.windows");
  await attempt("/registration/settings", async () => {
    const id = int(f, "id")!;
    const [w] = await db.select().from(registrationWindows).where(eq(registrationWindows.id, id));
    if (!w) throw new UserError("الفترة غير موجودة");
    await windowScope(u, w);
    await db.delete(registrationWindows).where(eq(registrationWindows.id, id));
    await audit(u, "حذف فترة", "RegistrationWindow", id);
    return "تم حذف الفترة";
  });
}

export async function saveCategory(f: FormData) {
  const u = await requireFedUser("reg.windows");
  await attempt("/registration/settings#cats", async () => {
    const id = int(f, "id");
    const data = { name: req(f, "name", "الاسم"), maxAge: int(f, "maxAge"), maxForeign: int(f, "maxForeign"), sortOrder: int(f, "sortOrder") ?? 0, isActive: f.get("isActive") ? bool(f, "isActive") : true };
    if (id) await db.update(ageCategories).set(data).where(eq(ageCategories.id, id));
    else await db.insert(ageCategories).values(data);
    await audit(u, "حفظ فئة عمرية", "AgeCategory", id, data);
    return "تم الحفظ";
  });
}

export async function saveDocType(f: FormData) {
  const u = await requireFedUser("reg.windows");
  await attempt("/registration/settings#docs", async () => {
    const id = int(f, "id");
    const data = {
      name: req(f, "name", "الاسم"), requiredFor: f.getAll("requiredFor").map(String), onlyProfessional: bool(f, "onlyProfessional"),
      onlyMinor: bool(f, "onlyMinor"), onlyForeign: bool(f, "onlyForeign"), sortOrder: int(f, "sortOrder") ?? 0, isActive: bool(f, "isActive"),
      scope: f.get("scope") === "STAFF" ? "STAFF" : "PLAYER",
    };
    if (id) await db.update(documentTypes).set(data).where(eq(documentTypes.id, id));
    else await db.insert(documentTypes).values(data);
    await audit(u, "حفظ نوع مستند", "DocumentType", id, data);
    return "تم الحفظ";
  });
}

export async function saveRegSettings(f: FormData) {
  const u = await requireFedUser("reg.windows");
  await attempt("/registration/settings", async () => {
    for (const k of ["require_origin_consent", "require_internal_reg"]) {
      const v = bool(f, k) ? "1" : "0";
      await db.insert(settings).values({ key: k, value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v } });
    }
    // المهل والتحققات: 0 يعني إيقاف الميزة
    for (const [k, max] of [["origin_deadline_hours", 720], ["review_sla_days", 60], ["medical_valid_months", 60]] as const) {
      if (!f.has(k)) continue;
      const n = int(f, k) ?? 0;
      if (n < 0 || n > max) throw new UserError("قيمة غير صحيحة في المهل");
      await db.insert(settings).values({ key: k, value: String(n) }).onConflictDoUpdate({ target: settings.key, set: { value: String(n) } });
    }
    if (f.has("nid_check")) {
      const v = str(f, "nid_check") === "BLOCK" ? "BLOCK" : "WARN";
      await db.insert(settings).values({ key: "nid_check", value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v } });
    }
    await audit(u, "تعديل إعدادات القيد", "Setting", null);
    return "تم الحفظ";
  });
}

// ======================= قوائم الفرق =======================
export async function saveListTemplate(f: FormData) {
  const u = await requireUser("reg.lists");
  await attempt("/registration/lists", async () => {
    guard(!u.divisionId);
    const id = int(f, "id");
    const columns = f.getAll("col").map(String);
    if (!columns.length) throw new UserError("اختر عمودًا واحدًا على الأقل");
    const data = {
      name: req(f, "name", "اسم القالب"), columns,
      options: { title: str(f, "title") ?? undefined, landscape: bool(f, "landscape"), showStamp: bool(f, "showStamp"), signatures: (str(f, "signatures") ?? "").split("\n").map((x) => x.trim()).filter(Boolean) },
    };
    if (id) await db.update(listTemplates).set(data).where(eq(listTemplates.id, id));
    else await db.insert(listTemplates).values(data);
    await audit(u, "حفظ قالب قائمة", "ListTemplate", id, data.name);
    return "تم حفظ القالب";
  });
}

export async function deleteListTemplate(f: FormData) {
  const u = await requireUser("reg.lists");
  await attempt("/registration/lists", async () => {
    guard(!u.divisionId);
    await db.delete(listTemplates).where(eq(listTemplates.id, int(f, "id")!));
    await audit(u, "حذف قالب قائمة", "ListTemplate", int(f, "id"));
    return "تم الحذف";
  });
}

// ======================= البطاقات =======================
export async function saveCardTemplate(data: { id?: number; name: string; widthMm: number; heightMm: number; front: CardElement[]; back: CardElement[] | null; frontBg: string | null; backBg: string | null; isDefault: boolean }) {
  const u = await requireUser("cards.design");
  if (!data.name.trim()) return { error: "اسم القالب مطلوب" };
  const clean = (els: CardElement[] | null) =>
    els?.map((e) => ({ ...e, x: +e.x.toFixed(2), y: +e.y.toFixed(2), w: +e.w.toFixed(2), h: +e.h.toFixed(2) })) ?? null;
  const row = { name: data.name.trim(), widthMm: data.widthMm, heightMm: data.heightMm, front: clean(data.front)!, back: clean(data.back), frontBg: data.frontBg, backBg: data.backBg, isDefault: data.isDefault, updatedAt: new Date() };
  let id = data.id;
  await db.transaction(async (tx) => {
    if (row.isDefault) await tx.update(cardTemplates).set({ isDefault: false });
    if (id) await tx.update(cardTemplates).set(row).where(eq(cardTemplates.id, id));
    else id = (await tx.insert(cardTemplates).values(row).returning())[0].id;
  });
  await audit(u, "حفظ قالب بطاقة", "CardTemplate", id, row.name);
  revalidatePath("/registration/cards/templates");
  return { id };
}

export async function uploadCardImage(f: FormData) {
  await requireUser("cards.design");
  try {
    const s = await saveUpload(f.get("file") as File, "cards", ALLOWED_IMG);
    return { key: s.key };
  } catch (e) {
    return { error: e instanceof UserError ? e.message : "تعذّر رفع الصورة" };
  }
}

export async function deleteCardTemplate(f: FormData) {
  const u = await requireUser("cards.design");
  await attempt("/registration/cards/templates", async () => {
    await db.delete(cardTemplates).where(eq(cardTemplates.id, int(f, "id")!));
    await audit(u, "حذف قالب بطاقة", "CardTemplate", int(f, "id"));
    return "تم الحذف";
  });
}

/** تسجيل طباعة البطاقات (يُستدعى من صفحة الطباعة بعد الطباعة) */
export async function recordPrints(regIds: number[], templateId: number | null, isReplacement: boolean, reason: string | null) {
  const u = await requireUser("cards.print");
  const sc = await scopeOf(u);
  let ids = regIds.filter((n) => Number.isInteger(n));
  if (sc && ids.length) ids = (await db.select({ id: registrations.id }).from(registrations).where(and(inArray(registrations.id, ids), inArray(registrations.clubId, sc.clubIds.length ? sc.clubIds : [-1])))).map((x) => x.id);
  if (!ids.length) return { count: 0 };
  const fee = isReplacement ? await feeAmount("CARD_REPLACEMENT") : 0;
  await db.transaction(async (tx) => {
    const printed = await tx.insert(cardPrints).values(ids.map((registrationId) => ({ registrationId, templateId, printedBy: u.fullName, isReplacement, reason }))).returning();
    if (fee > 0)
      for (const p of printed) {
        const [r] = await tx.select({ clubId: registrations.clubId, number: registrations.number }).from(registrations).where(eq(registrations.id, p.registrationId));
        await addCharge(tx, { clubId: r.clubId, category: "CARD_FEE", description: `بطاقة بديلة — ${r.number}`, amount: fee, refType: "cardprint", refId: p.id, createdBy: u.fullName });
      }
    for (const id of ids) {
      const [r] = await tx.select({ c: registrations.cardPrintCount }).from(registrations).where(eq(registrations.id, id));
      await tx.update(registrations).set({ cardPrintCount: (r?.c ?? 0) + 1, lastCardPrintedAt: new Date() }).where(eq(registrations.id, id));
    }
  });
  await audit(u, isReplacement ? "طباعة بطاقة بديلة" : "طباعة بطاقات", "CardPrint", null, { count: ids.length, templateId });
  return { count: ids.length };
}

// ======================= الإداريون والجهاز الفني =======================
export async function decideStaff(f: FormData) {
  const u = await requireUser("reg.staff");
  const id = int(f, "id")!;
  await attempt(() => (f.get("back") ? String(f.get("back")) : `/registration/staff/${id}`), async () => {
    guard(await inScopeStaff(u, id));
    const decision = String(f.get("decision"));
    const reason = str(f, "reason");
    const [s] = await db.select().from(staff).where(eq(staff.id, id));
    if (!s || s.status !== "SUBMITTED") throw new UserError("الطلب غير متاح");
    if (decision !== "approve" && !reason) throw new UserError("اكتب السبب ليظهر للنادي");
    const status = decision === "approve" ? "APPROVED" : decision === "return" ? "NEEDS_CORRECTION" : "REJECTED";
    if (status === "APPROVED") {
      const req = await staffRequiredDocs(s);
      const docs = await db.select().from(staffDocuments).where(eq(staffDocuments.staffId, id));
      const notOk = req.filter((t) => !docs.some((d) => d.documentTypeId === t.id && d.status === "APPROVED"));
      if (notOk.length) throw new UserError("اقبل المستندات الإلزامية أولًا: " + notOk.map((t) => t.name).join("، "));
    }
    // الرسوم للمدربين فقط (الإداريون بلا رسوم — كما في FIFA Connect)، وقيمة المحترف إن حُددت
    const fee = status === "APPROVED" && LICENSED_ROLES.includes(s.role) ? await feeAmount("STAFF_REG", s.level === "PROFESSIONAL") : 0;
    await db.transaction(async (tx) => {
      await tx.update(staff).set({ status, decisionReason: reason, decidedBy: u.fullName, decidedAt: new Date() }).where(eq(staff.id, id));
      if (fee > 0) await addCharge(tx, { clubId: s.clubId, category: "STAFF_FEE", description: `رسوم قيد ${STAFF_ROLE[s.role]} — ${s.fullName}`, amount: fee, refType: "staff", refId: id, createdBy: u.fullName });
      await notifyClub(s.clubId, status === "APPROVED" ? `اعتُمد قيد ${STAFF_ROLE[s.role]}` : `قرار بشأن قيد ${STAFF_ROLE[s.role]}`, `${s.fullName}${reason ? ": " + reason : ""}`, `/club/staff/${id}`, tx);
      await audit(u, "قرار قيد مدرب/إداري", "Staff", id, { status, reason }, tx);
    });
    return status === "APPROVED" ? `تم الاعتماد${fee > 0 ? ` وسُجّلت رسوم ${fee} د.ل على النادي` : ""}` : "تم إبلاغ النادي";
  });
}

/** قبول/رفض مستند مدرب أو إداري */
export async function reviewStaffDoc(f: FormData) {
  const u = await requireUser("reg.staff");
  const id = int(f, "id")!, docId = int(f, "docId")!;
  const ok = f.get("decision") === "approve";
  await attempt(`/registration/staff/${id}`, async () => {
    guard(await inScopeStaff(u, id));
    const reason = str(f, "reason");
    if (!ok && !reason) throw new UserError("اكتب سبب رفض المستند ليظهر للنادي");
    await db.update(staffDocuments).set({ status: ok ? "APPROVED" : "REJECTED", rejectionReason: ok ? null : reason, reviewedAt: new Date(), reviewedBy: u.fullName })
      .where(and(eq(staffDocuments.id, docId), eq(staffDocuments.staffId, id)));
    return ok ? "تم قبول المستند" : "تم رفض المستند";
  });
}

export async function approveAllStaffDocs(f: FormData) {
  const u = await requireUser("reg.staff");
  const id = int(f, "id")!;
  await attempt(`/registration/staff/${id}`, async () => {
    guard(await inScopeStaff(u, id));
    await db.update(staffDocuments).set({ status: "APPROVED", reviewedAt: new Date(), reviewedBy: u.fullName }).where(and(eq(staffDocuments.staffId, id), eq(staffDocuments.status, "PENDING")));
    return "قُبلت كل المستندات المعلّقة";
  });
}

/** رقم بطاقة المرافق (الإداري / الجهاز الفني) — يظهر في قرارات الإنذار */
export async function setStaffCard(f: FormData) {
  const u = await requireUser("reg.staff");
  await attempt(() => String(f.get("back") ?? "/registration/staff"), async () => {
    const id = int(f, "id")!;
    guard(await inScopeStaff(u, id));
    const cardNo = str(f, "cardNo");
    await db.update(staff).set({ cardNo }).where(eq(staff.id, id));
    await audit(u, "رقم بطاقة مرافق", "Staff", id, { cardNo });
    return "حُفظ رقم البطاقة";
  });
}

/** ملف اللاعب: رفع مستندات من لجنة القيد في أي وقت (تُلحق بقيد اللاعب وتُعتمد مباشرة) */
export async function uploadPlayerDocs(f: FormData) {
  const u = await requireUser("reg.edit");
  const playerId = int(f, "playerId")!;
  await attempt(`/registration/players/${playerId}#docs`, async () => {
    guard(await inScopePlayer(u, playerId));
    const regId = int(f, "registrationId");
    const typeId = int(f, "documentTypeId");
    if (!regId || !typeId) throw new UserError("اختر القيد ونوع المستند");
    guard(await inScopeReg(u, regId));
    const [r] = await db.select({ clubId: registrations.clubId }).from(registrations).where(and(eq(registrations.id, regId), eq(registrations.playerId, playerId)));
    if (!r) throw new UserError("القيد لا يخص هذا اللاعب");
    const [t] = await db.select({ name: documentTypes.name }).from(documentTypes).where(eq(documentTypes.id, typeId));
    if (!t) throw new UserError("نوع المستند غير موجود");
    const files = f.getAll("files").filter((x): x is File => x instanceof File && x.size > 0);
    if (!files.length) throw new UserError("اختر ملفًا واحدًا على الأقل");
    if (files.length > 10) throw new UserError("الحد الأقصى 10 ملفات في المرة الواحدة");
    const saved = [];
    for (const file of files) saved.push({ ...(await saveUpload(file, `docs/${r.clubId}`, ALLOWED_DOC)), name: file.name, type: file.type, size: file.size });
    const now = new Date();
    await db.insert(registrationDocuments).values(saved.map((x) => ({
      registrationId: regId, documentTypeId: typeId, fileKey: x.key, originalName: x.name, mime: x.type, size: x.size,
      status: "APPROVED" as const, uploadedBy: u.fullName, reviewedAt: now, reviewedBy: u.fullName,
    })));
    await logEvent(db, regId, u.fullName, "إضافة مستند لملف اللاعب", `${t.name} (${saved.length})`);
    await audit(u, "إضافة مستندات لملف اللاعب", "Player", playerId, { type: t.name, files: saved.map((x) => x.name) });
    return `أُضيف ${saved.length} مستند — ${t.name}`;
  });
}

export async function deletePlayerDoc(f: FormData) {
  const u = await requireUser("reg.edit");
  const playerId = int(f, "playerId")!, docId = int(f, "docId")!;
  await attempt(`/registration/players/${playerId}#docs`, async () => {
    guard(await inScopePlayer(u, playerId));
    const [d] = await db.select({ d: registrationDocuments, p: registrations.playerId }).from(registrationDocuments)
      .innerJoin(registrations, eq(registrations.id, registrationDocuments.registrationId)).where(eq(registrationDocuments.id, docId));
    if (!d || d.p !== playerId) throw new UserError("المستند غير موجود");
    guard(await inScopeReg(u, d.d.registrationId));
    await db.delete(registrationDocuments).where(eq(registrationDocuments.id, docId));
    await logEvent(db, d.d.registrationId, u.fullName, "حذف مستند من ملف اللاعب", d.d.originalName);
    await audit(u, "حذف مستند من ملف اللاعب", "Player", playerId, { file: d.d.originalName, key: d.d.fileKey });
    return "تم حذف المستند";
  });
}

/** مهلة رد النادي السابق على طلب: تمديدها أو تحديدها من اللجنة، أو اعتبار عدم الرد عدم اعتراض بقرار اللجنة */
export async function originAction(f: FormData) {
  const u = await requireUser("reg.review");
  const id = int(f, "id")!;
  await attempt(`/registration/requests/${id}`, async () => {
    if (!(await inScopeReg(u, id))) throw new UserError("غير مصرح");
    const [r] = await db.select().from(registrations).where(eq(registrations.id, id));
    if (!r || r.originResponse !== "PENDING") throw new UserError("لا يوجد طلب رأي معلّق لدى النادي السابق");
    const [p] = await db.select({ n: players.fullName }).from(players).where(eq(players.id, r.playerId));
    if (str(f, "op") === "noresponse") {
      const why = str(f, "reason") ?? "انتهت المهلة دون رد";
      await db.update(registrations).set({ originResponse: "AGREED", originReason: `قرار اللجنة: ${why} (لم يرد النادي السابق)`, originRespondedAt: new Date(), updatedAt: new Date() }).where(eq(registrations.id, id));
      await logEvent(db, id, u.fullName, "اعتبار عدم رد النادي السابق عدم اعتراض (قرار اللجنة)", why);
      if (r.fromClubId) await notifyClub(r.fromClubId, "قرار لجنة القيد في طلب انتقال", `${p.n}: لم تردوا خلال المهلة واعتبرت اللجنة ذلك عدم اعتراض`, "/club/origin");
      await audit(u, "اعتبار عدم الرد عدم اعتراض", "Registration", id, why);
      return "سُجّل قرار اللجنة — يمكن الآن مراجعة الطلب واعتماده";
    }
    const until = str(f, "until");
    const hours = int(f, "hours");
    const due = until ? new Date(until + ":00+02:00") : hours ? new Date(Date.now() + hours * 3600e3) : null;
    if (!due || Number.isNaN(due.getTime()) || due.getTime() <= Date.now()) throw new UserError("حدد موعدًا في المستقبل أو عدد ساعات");
    const at = due.toLocaleString("en-GB", { timeZone: "Africa/Tripoli" });
    await db.update(registrations).set({ originDeadline: due, originExpiredAt: null, updatedAt: new Date() }).where(eq(registrations.id, id));
    await logEvent(db, id, u.fullName, "تحديد مهلة رد النادي السابق", `حتى ${at}`);
    if (r.fromClubId) await notifyClub(r.fromClubId, "مهلة الرد على طلب انتقال", `${p.n}: حددت لجنة القيد آخر موعد للرد ${at}`, "/club/origin");
    return "تم تحديد المهلة وإبلاغ النادي السابق";
  });
}
