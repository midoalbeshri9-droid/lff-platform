import "server-only";
import { and, eq, inArray, isNotNull, ne, desc } from "drizzle-orm";
import { db } from "@/db";
import { documentTypes, registrationDocuments, contracts } from "@/db/schema";

// «ملف اللاعب»: المستندات الثابتة المطلوبة لكل لاعب في قائمة ناديه (اجتماع لجنة القيد)
export const SLOTS = [
  { slot: "PHOTO", label: "الصورة الشخصية" },
  { slot: "PASSPORT", label: "صورة جواز السفر" },
  { slot: "MEDICAL", label: "الكشف الطبي" },
  { slot: "CONTRACT", label: "العقد (إلكتروني)" },
  { slot: "ITC", label: "شهادة الانتقال الدولية (ITC)" },
] as const;
export type Slot = (typeof SLOTS)[number]["slot"];
export type SlotState = "MISSING" | "DRAFT" | "PENDING" | "APPROVED" | "REJECTED" | "NA";
export const SLOT_STATE: Record<SlotState, [string, string]> = {
  MISSING: ["ناقص", "red"], DRAFT: ["قيد الإعداد", "amber"], PENDING: ["بانتظار المراجعة", "amber"], APPROVED: ["مقبول", "green"], REJECTED: ["مرفوض", "red"], NA: ["غير مطلوب", "gray"],
};

/** أرقام أنواع المستندات لكل خانة */
export async function slotTypes() {
  const ts = await db.select({ id: documentTypes.id, slot: documentTypes.fileSlot }).from(documentTypes).where(isNotNull(documentTypes.fileSlot));
  return Object.fromEntries(ts.map((t) => [t.slot!, t.id])) as Partial<Record<Slot | "OTHER", number>>;
}

type P = { id: number; photoKey: string | null; professionalLevel: string; fromAbroad: boolean };
type D = typeof registrationDocuments.$inferSelect;
type C = typeof contracts.$inferSelect;

/** حالة كل خانة من بيانات جاهزة (للصفحة الواحدة ولقائمة اللاعبين) */
export function fileState(p: P, docs: D[], contract: C | null, types: Partial<Record<string, number>>) {
  const docState = (typeId?: number): { state: SlotState; doc?: D } => {
    const ds = docs.filter((d) => d.documentTypeId === typeId);
    const d = ds.find((x) => x.status === "APPROVED") ?? ds.find((x) => x.status === "PENDING") ?? ds[0];
    return d ? { state: d.status as SlotState, doc: d } : { state: "MISSING" };
  };
  const rows = SLOTS.map(({ slot, label }) => {
    if (slot === "PHOTO") return { slot, label, required: true, state: (p.photoKey ? "APPROVED" : "MISSING") as SlotState };
    if (slot === "CONTRACT") {
      const required = p.professionalLevel === "PROFESSIONAL";
      const st: SlotState = !contract ? (required ? "MISSING" : "NA") : contract.status === "ACTIVE" ? "APPROVED" : contract.status === "SUBMITTED" ? "PENDING" : contract.status === "RETURNED" ? "REJECTED" : "DRAFT";
      return { slot, label, required, state: st, contract };
    }
    const required = slot !== "ITC" || p.fromAbroad;
    const r = docState(types[slot]);
    return { slot, label, required, state: !required && r.state === "MISSING" ? ("NA" as SlotState) : r.state, doc: r.doc };
  });
  const others = docs.filter((d) => !Object.entries(types).some(([k, id]) => k !== "OTHER" && id === d.documentTypeId));
  const missing = rows.filter((r) => r.required && (r.state === "MISSING" || r.state === "REJECTED" || r.state === "DRAFT")).length;
  return { rows, others, missing };
}

/** بيانات ملف لاعب واحد في قيد معيّن */
export async function playerFile(p: P, regId: number, clubId: number) {
  const types = await slotTypes();
  const docs = await db.select().from(registrationDocuments).where(eq(registrationDocuments.registrationId, regId)).orderBy(desc(registrationDocuments.uploadedAt));
  const [contract] = await db.select().from(contracts)
    .where(and(eq(contracts.playerId, p.id), eq(contracts.clubId, clubId), ne(contracts.status, "TERMINATED"), ne(contracts.status, "EXPIRED")))
    .orderBy(desc(contracts.id)).limit(1);
  const names = Object.fromEntries((await db.select({ id: documentTypes.id, n: documentTypes.name }).from(documentTypes)).map((t) => [t.id, t.n]));
  return { ...fileState(p, docs, contract ?? null, types), types, names };
}

/** عدد النواقص لعدة لاعبين دفعة واحدة (قائمة النادي) */
export async function missingCounts(items: { p: P; regId: number; clubId: number }[]) {
  if (!items.length) return new Map<number, number>();
  const types = await slotTypes();
  const docs = await db.select().from(registrationDocuments).where(inArray(registrationDocuments.registrationId, items.map((x) => x.regId)));
  const cs = await db.select().from(contracts).where(and(inArray(contracts.playerId, items.map((x) => x.p.id)), ne(contracts.status, "TERMINATED"), ne(contracts.status, "EXPIRED")));
  return new Map(items.map((x) => [x.regId, fileState(x.p, docs.filter((d) => d.registrationId === x.regId), cs.filter((c) => c.playerId === x.p.id && c.clubId === x.clubId).sort((a, b) => b.id - a.id)[0] ?? null, types).missing]));
}

/** رفع ملف إلى خانة في ملف اللاعب (الصورة تُحفظ في سجل اللاعب، والباقي مستند على القيد) — يستبدل غير المقبول من نفس الخانة */
export async function saveFileDoc(a: { regId: number; playerId: number; clubId: number; slot: string; label?: string | null; file: File; by: string; approved: boolean }) {
  const { saveUpload, deleteObject, ALLOWED_IMG, ALLOWED_DOC } = await import("./storage");
  const { players } = await import("@/db/schema");
  const { UserError } = await import("./util");
  if (a.slot === "PHOTO") {
    const s = await saveUpload(a.file, "photos", ALLOWED_IMG, 4 * 1048576);
    await db.update(players).set({ photoKey: s.key, photoHash: s.hash }).where(eq(players.id, a.playerId));
    return "الصورة الشخصية";
  }
  const types = await slotTypes();
  const typeId = types[a.slot as Slot | "OTHER"];
  if (!typeId) throw new UserError("خانة المستند غير معرّفة — راجع إعدادات أنواع المستندات");
  if (a.slot === "OTHER" && !a.label?.trim()) throw new UserError("اكتب اسم المستند");
  if (a.slot !== "OTHER") {
    const [ok] = await db.select({ id: registrationDocuments.id }).from(registrationDocuments)
      .where(and(eq(registrationDocuments.registrationId, a.regId), eq(registrationDocuments.documentTypeId, typeId), eq(registrationDocuments.status, "APPROVED")));
    if (ok && !a.approved) throw new UserError("هذا المستند مقبول مسبقًا — لا حاجة لإعادة رفعه");
    // استبدال النسخ غير المقبولة من نفس الخانة
    const old = await db.select().from(registrationDocuments).where(and(eq(registrationDocuments.registrationId, a.regId), eq(registrationDocuments.documentTypeId, typeId), ne(registrationDocuments.status, "APPROVED")));
    for (const d of old) { await db.delete(registrationDocuments).where(eq(registrationDocuments.id, d.id)); await deleteObject(d.fileKey).catch(() => null); }
  }
  const s = await saveUpload(a.file, `docs/${a.clubId}`, ALLOWED_DOC);
  const now = new Date();
  await db.insert(registrationDocuments).values({
    registrationId: a.regId, documentTypeId: typeId, fileKey: s.key, originalName: s.name, mime: s.mime, size: s.size, uploadedBy: a.by, label: a.slot === "OTHER" ? a.label!.trim() : null,
    ...(a.approved ? { status: "APPROVED" as const, reviewedAt: now, reviewedBy: a.by } : {}),
  });
  return a.slot === "OTHER" ? a.label!.trim() : SLOTS.find((x) => x.slot === a.slot)?.label ?? a.slot;
}
