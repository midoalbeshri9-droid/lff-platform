"use server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { clubs, contracts, players, registrations } from "@/db/schema";
import { requireUser, requireClubUser } from "@/lib/auth";
import { guard, inScopeClub } from "@/lib/scope";
import { audit, notifyClub, notifyStaff } from "@/lib/audit";
import { saveUpload, deleteObject } from "@/lib/storage";
import { getCurrentSeason, logEvent } from "@/lib/registration";
import { attempt, int, str, UserError, today } from "@/lib/util";

/** م82: النادي يرفع لائحته الداخلية لاعتمادها من لجنة القيد */
export async function uploadInternalReg(f: FormData) {
  const u = await requireClubUser("club.edit");
  await attempt("/club", async () => {
    const s = await saveUpload(f.get("file") as File, `docs/${u.clubId}`);
    const [old] = await db.select({ k: clubs.internalRegKey, st: clubs.internalRegStatus }).from(clubs).where(eq(clubs.id, u.clubId));
    if (old?.st === "APPROVED" && !str(f, "replace")) throw new UserError("اللائحة الحالية معتمدة — أكّد الاستبدال لرفع لائحة معدّلة");
    await db.update(clubs).set({ internalRegKey: s.key, internalRegStatus: "PENDING", internalRegNote: null, internalRegAt: new Date() }).where(eq(clubs.id, u.clubId));
    if (old?.k) await deleteObject(old.k).catch(() => {});
    await notifyStaff(["REG_HEAD", "REG_STAFF"], `لائحة داخلية للاعتماد — ${u.clubName}`, null, "/registration/club-rules", { clubId: u.clubId });
    await audit(u, "رفع اللائحة الداخلية", "Club", u.clubId);
    return "أُرسلت اللائحة الداخلية إلى لجنة القيد للاعتماد";
  });
}

/** م82: اعتماد أو رفض اللائحة الداخلية للنادي */
export async function reviewInternalReg(f: FormData) {
  const u = await requireUser("reg.edit");
  await attempt("/registration/club-rules", async () => {
    const clubId = int(f, "clubId")!;
    guard(await inScopeClub(u, clubId));
    const ok = str(f, "decision") === "approve";
    const note = str(f, "note");
    if (!ok && !note) throw new UserError("اكتب سبب الرفض ليظهر للنادي");
    await db.update(clubs).set({ internalRegStatus: ok ? "APPROVED" : "REJECTED", internalRegNote: note }).where(eq(clubs.id, clubId));
    await notifyClub(clubId, ok ? "اعتُمدت اللائحة الداخلية للنادي" : "رُفضت اللائحة الداخلية للنادي", note, "/club#rules");
    await audit(u, ok ? "اعتماد لائحة داخلية" : "رفض لائحة داخلية", "Club", clubId, note);
    return ok ? "اعتُمدت اللائحة" : "رُفضت اللائحة وأُبلغ النادي";
  });
}

/** م16–17: تحديد الأندية الصاعدة والهابطة للموسم الحالي */
export async function setTierChange(f: FormData) {
  const u = await requireUser("reg.edit");
  await attempt("/registration/tier-changes", async () => {
    const clubId = int(f, "clubId")!;
    guard(await inScopeClub(u, clubId));
    const v = str(f, "tier");
    const season = await getCurrentSeason();
    if (!season) throw new UserError("لا يوجد موسم حالي");
    const tier = v === "PROMOTED" || v === "RELEGATED" ? v : null;
    await db.update(clubs).set({ tierChange: tier, tierChangeSeasonId: tier ? season.id : null }).where(eq(clubs.id, clubId));
    await audit(u, "صعود/هبوط نادٍ", "Club", clubId, tier);
    return tier ? `تم تسجيل النادي ${tier === "PROMOTED" ? "صاعدًا" : "هابطًا"}` : "أُزيل التسجيل";
  });
}

/**
 * م16: لاعب محترف في نادٍ هابط إلى درجة الهواة —
 * AMATEUR: يتحول هاويًا ويُلغى عقده (ويدفع النادي مستحقاته حتى نهاية الموسم)
 * FREE: يُنهى عقده ويصبح حرًّا في الانتقال (عقده منتهٍ أو بقرار اللجنة)
 */
export async function relegatedPlayer(f: FormData) {
  const u = await requireUser("reg.edit");
  await attempt("/registration/tier-changes", async () => {
    const contractId = int(f, "contractId")!;
    const op = str(f, "op");
    const [c] = await db.select().from(contracts).where(eq(contracts.id, contractId));
    if (!c || c.status !== "ACTIVE") throw new UserError("العقد غير ساري");
    guard(await inScopeClub(u, c.clubId));
    const [cl] = await db.select({ t: clubs.tierChange }).from(clubs).where(eq(clubs.id, c.clubId));
    if (cl?.t !== "RELEGATED") throw new UserError("النادي غير مسجل هابطًا");
    const [p] = await db.select({ name: players.fullName }).from(players).where(eq(players.id, c.playerId));
    const reason = op === "AMATEUR"
      ? "هبوط النادي لدرجة الهواة — تحول اللاعب إلى هاوٍ وأُلغي العقد، ويلتزم النادي بمستحقاته حتى نهاية الموسم (المادة 16)"
      : `هبوط النادي لدرجة الهواة — اللاعب حر في الانتقال${c.endDate <= today() ? " (انتهى عقده)" : ""} (المادة 16)`;
    if (op !== "AMATEUR" && op !== "FREE") throw new UserError("اختر الإجراء");
    const [reg] = await db.select({ id: registrations.id }).from(registrations).where(and(eq(registrations.playerId, c.playerId), eq(registrations.clubId, c.clubId), eq(registrations.status, "APPROVED")));
    await db.transaction(async (tx) => {
      await tx.update(contracts).set({ status: "TERMINATED", terminatedAt: new Date(), terminationReason: reason, updatedAt: new Date() }).where(eq(contracts.id, c.id));
      if (op === "AMATEUR") await tx.update(players).set({ professionalLevel: "AMATEUR" }).where(eq(players.id, c.playerId));
      if (reg) await logEvent(tx, reg.id, u.fullName, op === "AMATEUR" ? "تحويل إلى هاوٍ (هبوط النادي)" : "إنهاء العقد — حر في الانتقال (هبوط النادي)", reason);
      await audit(u, "إجراء هبوط", "Contract", c.id, { op, player: p?.name }, tx);
    });
    await notifyClub(c.clubId, op === "AMATEUR" ? "تحويل لاعب إلى هاوٍ بسبب الهبوط" : "إنهاء عقد لاعب بسبب الهبوط", `${p?.name}: ${reason}`, "/club/contracts");
    return op === "AMATEUR" ? `تحول ${p?.name} إلى هاوٍ وأُلغي عقده` : `أُنهي عقد ${p?.name} — حر في الانتقال`;
  });
}
