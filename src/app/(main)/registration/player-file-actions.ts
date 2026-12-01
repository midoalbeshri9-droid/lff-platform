"use server";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { registrations, registrationDocuments, players } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { audit, notifyClub } from "@/lib/audit";
import { logEvent } from "@/lib/registration";
import { saveFileDoc } from "@/lib/playerFile";
import { inScopePlayer } from "@/lib/scope";
import { deleteObject } from "@/lib/storage";
import { attempt, UserError, int, str } from "@/lib/util";

async function reg(u: Awaited<ReturnType<typeof requireUser>>, playerId: number, regId: number) {
  if (!(await inScopePlayer(u, playerId))) throw new UserError("اللاعب خارج نطاق درجتك");
  const [r] = await db.select().from(registrations).where(and(eq(registrations.id, regId), eq(registrations.playerId, playerId)));
  if (!r) throw new UserError("القيد غير موجود");
  return r;
}

/** رفع لجنة القيد مستندًا لملف اللاعب — يُعتمد مباشرة */
export async function regUploadFileDoc(f: FormData) {
  const u = await requireUser("reg.edit");
  const playerId = int(f, "playerId")!, regId = int(f, "regId")!;
  await attempt(`/registration/players/${playerId}#file`, async () => {
    const r = await reg(u, playerId, regId);
    const name = await saveFileDoc({ regId, playerId, clubId: r.clubId, slot: str(f, "slot") ?? "", label: str(f, "label"), file: f.get("file") as File, by: u.fullName, approved: true });
    await logEvent(db, regId, u.fullName, "إضافة مستند لملف اللاعب (لجنة القيد)", name);
    await audit(u, "إضافة مستند لملف اللاعب", "Player", playerId, name);
    return `أُضيف: ${name}`;
  });
}

/** قبول أو رفض مستند رفعه النادي في ملف اللاعب */
export async function regReviewFileDoc(f: FormData) {
  const u = await requireUser("reg.review");
  const playerId = int(f, "playerId")!, regId = int(f, "regId")!, docId = int(f, "docId")!;
  const ok = f.get("decision") === "approve";
  await attempt(`/registration/players/${playerId}#file`, async () => {
    const r = await reg(u, playerId, regId);
    const reason = str(f, "reason");
    if (!ok && !reason) throw new UserError("اكتب سبب الرفض ليظهر للنادي");
    const [d] = await db.select().from(registrationDocuments).where(and(eq(registrationDocuments.id, docId), eq(registrationDocuments.registrationId, regId)));
    if (!d) throw new UserError("المستند غير موجود");
    await db.update(registrationDocuments).set({ status: ok ? "APPROVED" : "REJECTED", rejectionReason: ok ? null : reason, reviewedAt: new Date(), reviewedBy: u.fullName }).where(eq(registrationDocuments.id, docId));
    await logEvent(db, regId, u.fullName, ok ? "قبول مستند في ملف اللاعب" : "رفض مستند في ملف اللاعب", ok ? (d.label ?? d.originalName) : reason);
    await audit(u, ok ? "قبول مستند" : "رفض مستند", "RegistrationDocument", docId, reason);
    if (!ok) {
      const [p] = await db.select({ n: players.fullName }).from(players).where(eq(players.id, playerId));
      await notifyClub(r.clubId, "رُفض مستند في ملف لاعب", `${p.n}: ${reason}`, `/club/players/${regId}#file`);
    }
    return ok ? "تم قبول المستند" : "تم رفض المستند وإبلاغ النادي";
  });
}

export async function regDeleteFileDoc(f: FormData) {
  const u = await requireUser("reg.edit");
  const playerId = int(f, "playerId")!, regId = int(f, "regId")!, docId = int(f, "docId")!;
  await attempt(`/registration/players/${playerId}#file`, async () => {
    await reg(u, playerId, regId);
    const [d] = await db.select().from(registrationDocuments).where(and(eq(registrationDocuments.id, docId), eq(registrationDocuments.registrationId, regId)));
    if (!d || d.status === "APPROVED") throw new UserError("لا يُحذف مستند مقبول من هنا");
    await db.delete(registrationDocuments).where(eq(registrationDocuments.id, docId));
    await deleteObject(d.fileKey).catch(() => null);
    return "تم حذف الملف";
  });
}

export async function regSetFromAbroad(f: FormData) {
  const u = await requireUser("reg.edit");
  const playerId = int(f, "playerId")!;
  await attempt(`/registration/players/${playerId}#file`, async () => {
    if (!(await inScopePlayer(u, playerId))) throw new UserError("اللاعب خارج نطاق درجتك");
    const v = str(f, "v") === "1";
    await db.update(players).set({ fromAbroad: v }).where(eq(players.id, playerId));
    await audit(u, v ? "تحديد اللاعب قادمًا من خارج ليبيا" : "إلغاء «قادم من خارج ليبيا»", "Player", playerId);
    return v ? "تم — شهادة ITC مطلوبة" : "تم — لا تلزمه شهادة ITC";
  });
}

/** تغيير صفة عدة لاعبين دفعة واحدة (مثل تحويل لاعبي الدوري الرديف إلى هواة) */
export async function setLevelBulk(f: FormData) {
  const u = await requireUser("reg.edit");
  const back = String(f.get("back") ?? "/registration/players");
  await attempt(back.startsWith("/registration/players") ? back : "/registration/players", async () => {
    const level = str(f, "level");
    if (level !== "AMATEUR" && level !== "PROFESSIONAL") throw new UserError("اختر الصفة");
    const ids = f.getAll("ids").map(Number).filter((n) => n > 0);
    if (!ids.length) throw new UserError("حدد لاعبًا واحدًا على الأقل");
    const ok: number[] = [];
    for (const id of ids) if (await inScopePlayer(u, id)) ok.push(id);
    if (!ok.length) throw new UserError("اللاعبون المحددون خارج نطاق درجتك");
    await db.update(players).set({ professionalLevel: level }).where(inArray(players.id, ok));
    await audit(u, level === "AMATEUR" ? "تحويل لاعبين إلى هواة" : "تحويل لاعبين إلى محترفين", "Player", 0, { count: ok.length, ids: ok });
    return `تم تحويل ${ok.length} لاعب إلى ${level === "AMATEUR" ? "هاوٍ" : "محترف"}`;
  });
}
