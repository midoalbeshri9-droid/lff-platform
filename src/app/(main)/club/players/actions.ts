"use server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { registrations, registrationDocuments, players } from "@/db/schema";
import { requireClubUser } from "@/lib/auth";
import { audit, notifyStaff } from "@/lib/audit";
import { logEvent } from "@/lib/registration";
import { saveFileDoc } from "@/lib/playerFile";
import { deleteObject } from "@/lib/storage";
import { attempt, UserError, int, str } from "@/lib/util";

/** قيد اللاعب لدى النادي (أي حالة عدا الملغى والمرفوض) */
async function ownFileReg(regId: number, clubId: number) {
  const [r] = await db.select().from(registrations).where(and(eq(registrations.id, regId), eq(registrations.clubId, clubId)));
  if (!r || ["CANCELLED", "REJECTED", "TRANSFERRED"].includes(r.status)) throw new UserError("اللاعب غير موجود في قائمة ناديكم");
  return r;
}

/** رفع مستند إلى ملف لاعب في قائمة النادي — يُراجَع من لجنة القيد */
export async function clubUploadFileDoc(f: FormData) {
  const u = await requireClubUser("club.edit");
  const regId = int(f, "regId")!;
  await attempt(`/club/players/${regId}#file`, async () => {
    const r = await ownFileReg(regId, u.clubId);
    const slot = str(f, "slot") ?? "";
    if (slot === "PHOTO") {
      const [p] = await db.select({ k: players.photoKey }).from(players).where(eq(players.id, r.playerId));
      if (p?.k) throw new UserError("للاعب صورة شخصية — لتغييرها تواصل مع لجنة القيد");
    }
    const name = await saveFileDoc({ regId, playerId: r.playerId, clubId: u.clubId, slot, label: str(f, "label"), file: f.get("file") as File, by: u.fullName, approved: false });
    await logEvent(db, regId, u.fullName, "رفع مستند لملف اللاعب", name);
    if (slot !== "PHOTO") {
      const [p] = await db.select({ n: players.fullName }).from(players).where(eq(players.id, r.playerId));
      await notifyStaff(["REG_HEAD", "REG_STAFF"], "📎 مستند جديد في ملف لاعب", `${p.n} — ${name} (${u.clubName})`, `/registration/players/${r.playerId}#file`, { clubId: u.clubId });
    }
    return `تم رفع: ${name}${slot === "PHOTO" ? "" : " — بانتظار مراجعة لجنة القيد"}`;
  });
}

export async function clubDeleteFileDoc(f: FormData) {
  const u = await requireClubUser("club.edit");
  const regId = int(f, "regId")!, docId = int(f, "docId")!;
  await attempt(`/club/players/${regId}#file`, async () => {
    await ownFileReg(regId, u.clubId);
    const [d] = await db.select().from(registrationDocuments).where(and(eq(registrationDocuments.id, docId), eq(registrationDocuments.registrationId, regId)));
    if (!d || d.status === "APPROVED") throw new UserError("لا يمكن حذف مستند مقبول");
    await db.delete(registrationDocuments).where(eq(registrationDocuments.id, docId));
    await deleteObject(d.fileKey).catch(() => null);
    return "تم حذف الملف";
  });
}

/** قادم من خارج ليبيا: تلزمه شهادة الانتقال الدولية */
export async function clubSetFromAbroad(f: FormData) {
  const u = await requireClubUser("club.edit");
  const regId = int(f, "regId")!;
  await attempt(`/club/players/${regId}#file`, async () => {
    const r = await ownFileReg(regId, u.clubId);
    const v = str(f, "v") === "1";
    await db.update(players).set({ fromAbroad: v }).where(eq(players.id, r.playerId));
    await audit(u, v ? "تحديد اللاعب قادمًا من خارج ليبيا" : "إلغاء «قادم من خارج ليبيا»", "Player", r.playerId);
    return v ? "تم — شهادة الانتقال الدولية (ITC) مطلوبة لهذا اللاعب" : "تم — لا تلزمه شهادة ITC";
  });
}

/** بيانات الاتصال والمركز والجواز والكشف الطبي (الاسم وتاريخ الميلاد والجنسية تعدّلها لجنة القيد) */
export async function clubSavePlayerBasics(f: FormData) {
  const u = await requireClubUser("club.edit");
  const regId = int(f, "regId")!;
  await attempt(`/club/players/${regId}`, async () => {
    const r = await ownFileReg(regId, u.clubId);
    const issue = str(f, "passportIssueDate"), exp = str(f, "passportExpiry");
    if (issue && exp && exp <= issue) throw new UserError("تاريخ انتهاء الجواز يجب أن يكون بعد تاريخ إصداره");
    const pass = str(f, "passportNo")?.replace(/\s+/g, "").toUpperCase() ?? null;
    if (pass) {
      const [dup] = await db.select({ id: players.id }).from(players).where(eq(players.passportNo, pass));
      if (dup && dup.id !== r.playerId) throw new UserError("رقم الجواز مسجّل للاعب آخر");
    }
    await db.update(players).set({
      phone: str(f, "phone"), address: str(f, "address"), city: str(f, "city"), position: (str(f, "position") ?? "UNKNOWN") as NonNullable<typeof players.$inferInsert.position>,
      passportNo: pass, passportIssueDate: issue, passportExpiry: exp, passportIssuePlace: str(f, "passportIssuePlace"), medicalExamDate: str(f, "medicalExamDate"),
    }).where(eq(players.id, r.playerId));
    await audit(u, "تحديث بيانات لاعب من النادي", "Player", r.playerId);
    return "تم حفظ البيانات";
  });
}
