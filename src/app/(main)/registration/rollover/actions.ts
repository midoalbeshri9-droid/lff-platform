"use server";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { registrations, registrationDocuments, seasons } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { scopeOf } from "@/lib/scope";
import { audit, notifyClub } from "@/lib/audit";
import { logEvent } from "@/lib/registration";
import { rolloverCandidates } from "@/lib/rollover";
import { attempt, int, str, UserError } from "@/lib/util";

/** ترحيل اللاعبين المختارين للموسم الجديد: طلب «تجديد» لكل لاعب بفئته الجديدة مع نقل مستنداته المعتمدة —
 *  DRAFT: يذهب للنادي ليستكمل ويرسل، SUBMITTED: يدخل مباشرة قائمة المراجعة لدى اللجنة */
export async function rollover(f: FormData) {
  const u = await requireUser("reg.edit");
  const fromId = int(f, "from")!, toId = int(f, "to")!;
  const back = `/registration/rollover?from=${fromId}&to=${toId}`;
  await attempt(back, async () => {
    const ids = new Set(f.getAll("playerId").map(Number).filter(Boolean));
    if (!ids.size) throw new UserError("اختر لاعبًا واحدًا على الأقل");
    if (ids.size > 500) throw new UserError("الحد 500 لاعب في الدفعة");
    if (fromId === toId) throw new UserError("اختر موسمين مختلفين");
    const [to] = await db.select().from(seasons).where(eq(seasons.id, toId));
    if (!to) throw new UserError("الموسم الجديد غير موجود");
    const mode = str(f, "mode") === "SUBMITTED" ? "SUBMITTED" : "DRAFT";
    const { rows } = await rolloverCandidates(await scopeOf(u), fromId, toId);
    const pick = rows.filter((r) => ids.has(r.playerId));
    if (!pick.length) throw new UserError("اللاعبون المختارون لديهم قيود أو طلبات في الموسم الجديد");
    const perClub = new Map<number, number>();
    for (const x of pick) {
      await db.transaction(async (tx) => {
        const [nr] = await tx.insert(registrations).values({ playerId: x.playerId, clubId: x.clubId, seasonId: toId, type: "RENEWAL", status: mode, categoryId: x.newCatId, shirtNumber: x.shirt,
          ...(mode === "SUBMITTED" ? { submittedAt: new Date(), submittedBy: u.fullName } : {}), notes: `ترحيل من لجنة القيد${x.moved ? ` — انتقل من فئة ${x.oldCat} إلى ${x.newCat}` : ""}` }).returning();
        const old = await tx.select().from(registrationDocuments).where(and(eq(registrationDocuments.registrationId, x.regId), eq(registrationDocuments.status, "APPROVED")));
        if (old.length) await tx.insert(registrationDocuments).values(old.map((d) => ({ registrationId: nr.id, documentTypeId: d.documentTypeId, fileKey: d.fileKey, originalName: d.originalName,
          mime: d.mime, size: d.size, status: "APPROVED" as const, uploadedBy: d.uploadedBy, label: d.label, reviewedBy: d.reviewedBy, reviewedAt: d.reviewedAt })));
        await logEvent(tx, nr.id, u.fullName, "ترحيل للموسم الجديد (لجنة القيد)", `${x.moved ? `الفئة: ${x.oldCat} ← ${x.newCat}` : `الفئة: ${x.newCat}`}${old.length ? ` — نُقل ${old.length} مستند معتمد` : ""}`);
      });
      perClub.set(x.clubId, (perClub.get(x.clubId) ?? 0) + 1);
    }
    for (const [clubId, n] of perClub) await notifyClub(clubId, `ترحيل اللاعبين لموسم ${to.name}`,
      mode === "DRAFT" ? `جهّزت لجنة القيد ${n} طلب تجديد — راجعها واستكمل النواقص ثم أرسلها` : `رحّلت لجنة القيد ${n} لاعبًا وطلباتهم قيد المراجعة`, "/club/requests");
    await audit(u, "ترحيل القيود للموسم الجديد", "Registration", 0, { from: fromId, to: toId, n: pick.length, mode });
    const moved = pick.filter((x) => x.moved).length;
    return `رُحّل ${pick.length} لاعبًا (${perClub.size} نادٍ)${moved ? `، منهم ${moved} انتقلوا لفئة أكبر` : ""} — ${mode === "DRAFT" ? "أُرسلت مسودات للأندية" : "في قائمة المراجعة"}`;
  });
}
