import "server-only";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { contracts, counters, players, clubs, registrations, type ContractDoc } from "@/db/schema";
import { addCharge } from "./finance";
import { dinarsWords, tafqeet } from "./tafqeet";
import { today, UserError } from "./util";

export const CURRENCY: Record<string, string> = { LYD: "دينار ليبي", USD: "دولار أمريكي", EUR: "يورو" };
export const FEE_RATE = 0.03; // المادة (4) بند 5: 3% من إجمالي قيمة العقد لصالح الاتحاد

/** المبلغ بالحروف حسب العملة */
export function amountWords(v: string | number | null | undefined, currency = "LYD") {
  const n = Number(v);
  if (!v || !(n > 0)) return "";
  if (currency === "LYD") return `${dinarsWords(n)} ليبي`;
  return `${tafqeet(n)} ${currency === "USD" ? "دولار أمريكي" : "يورو"}`;
}

/** عدد الأشهر بين تاريخين (للتحقق من مجموع الرواتب) */
export function monthsBetween(a: string, b: string) {
  const s = new Date(a), e = new Date(b);
  return Math.max(0, (e.getFullYear() - s.getFullYear()) * 12 + e.getMonth() - s.getMonth() + (e.getDate() >= s.getDate() ? 0 : -1) + 1);
}

/** مسودة جديدة مع تعبئة ما تعرفه المنظومة عن النادي واللاعب */
export async function draftDoc(clubId: number, playerId: number): Promise<ContractDoc> {
  const [c] = await db.select().from(clubs).where(eq(clubs.id, clubId));
  const [p] = await db.select().from(players).where(eq(players.id, playerId));
  // وثيقة الإثبات: الجواز أولًا (التسجيل بجواز السفر) ثم الرقم الوطني
  const idType = p.passportNo ? "جواز سفر" : p.nationalId ? "الرقم الوطني" : "";
  return {
    signDate: today(), signCity: c.city ?? "", signCountry: "ليبيا",
    club: { address: c.city ?? "", phone: c.phone ?? "", email: c.email ?? "", repName: "", repTitle: "رئيس النادي" },
    player: {
      nameEn: p.fullNameEn ?? "", nationality: p.nationality ?? "", birthPlace: p.placeOfBirth ?? "", birthDate: p.dateOfBirth ?? "",
      idType, idNumber: p.passportNo ?? p.nationalId ?? "",
      idIssuePlace: p.passportNo ? p.passportIssuePlace ?? "" : "", idIssueDate: p.passportNo ? p.passportIssueDate ?? "" : "", idExpiry: p.passportNo ? p.passportExpiry ?? "" : "",
      address: p.address ?? "", phone: p.phone ?? "", email: "",
    },
    agent: null, duration: "", termType: "SEASON", endSeason: "",
  };
}

/** بيانات عقد الإعارة من طلب القيد: النادي الأصلي ومدة الإعارة */
export async function loanTerms(r: { fromClubId: number | null; prevClubName: string | null; loanStartDate: string | null; loanEndDate: string | null }) {
  const [fc] = r.fromClubId ? await db.select({ name: clubs.name }).from(clubs).where(eq(clubs.id, r.fromClubId)) : [];
  return { parentClub: fc?.name ?? r.prevClubName ?? "", start: r.loanStartDate, end: r.loanEndDate };
}

/** مزامنة مسودة العقد مع نوع الطلب: إعارة ← عقد إعارة بمدة الإعارة، وإلا عقد محترف */
export async function syncContractKind(regId: number) {
  const [r] = await db.select().from(registrations).where(eq(registrations.id, regId));
  const [c] = await db.select().from(contracts).where(eq(contracts.registrationId, regId));
  if (!r || !c || !["DRAFT", "RETURNED"].includes(c.status)) return;
  const loan = r.type === "LOAN" || r.regBasis === "LOAN";
  const t = loan ? await loanTerms(r) : null;
  const doc = c.doc ? { ...c.doc, loan: t ? { parentClub: t.parentClub } : null, ...(t ? { termType: "DATE" as const } : {}) } : c.doc;
  await db.update(contracts).set({ kind: loan ? "LOAN" : "PRO", doc, ...(t?.start ? { startDate: t.start } : {}), ...(t?.end ? { endDate: t.end } : {}), updatedAt: new Date() }).where(eq(contracts.id, c.id));
}

/** ما يلزم قبل الإرسال للاعتماد */
export function missingForSubmit(c: typeof contracts.$inferSelect): string[] {
  const d = c.doc, m: string[] = [];
  if (!d) return ["بيانات العقد"];
  if (!d.signCity) m.push("مدينة التوقيع");
  if (!d.club.repName) m.push("اسم ممثل النادي");
  if (!d.player.nationality) m.push("جنسية اللاعب");
  if (!d.player.birthPlace) m.push("مكان ميلاد اللاعب");
  if (!d.player.idNumber || !d.player.idType) m.push("رقم ونوع وثيقة إثبات اللاعب");
  if (!d.duration) m.push("مدة العقد");
  if (d.termType === "SEASON" && !d.endSeason) m.push("الموسم الذي ينتهي به العقد");
  if (c.kind === "LOAN" && !d.loan?.parentClub) m.push("النادي الأصلي (من بيانات الإعارة في الطلب)");
  if (!(Number(c.totalValue) > 0)) m.push("القيمة الإجمالية للعقد");
  if (!(Number(c.monthlySalary) > 0)) m.push("الراتب الشهري");
  if (d.agent && (!d.agent.name || !d.agent.licenseNo)) m.push("اسم الوكيل ورقم بطاقته");
  if (!c.signedFileKey) m.push("النسخة الموقّعة من العقد (صورة أو PDF)");
  return m;
}

/** اعتماد العقد داخل معاملة: رقم العقد + مطالبة 3% على النادي + ربطه بالقيد */
export async function approveInTx(tx: Tx, contractId: number, by: string) {
  const [c] = await tx.select().from(contracts).where(eq(contracts.id, contractId));
  if (!c || c.status !== "SUBMITTED") throw new UserError("العقد ليس بانتظار الاعتماد");
  const year = new Date().getFullYear();
  const [row] = await tx.insert(counters).values({ key: `contract:${year}`, value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } }).returning();
  const number = `${String(row.value).padStart(4, "0")}/${year}`;
  let feeChargeId: number | null = null;
  if (c.kind !== "LOAN" && c.currency === "LYD" && Number(c.totalValue) > 0) { // عقد الإعارة معفى من رسوم 3% (قرار لجنة القيد)
    const [p] = await tx.select({ name: players.fullName }).from(players).where(eq(players.id, c.playerId));
    feeChargeId = await addCharge(tx, {
      clubId: c.clubId, category: "CONTRACT_FEE", amount: (Math.round(Number(c.totalValue) * FEE_RATE * 100) / 100).toFixed(2),
      description: `رسوم اعتماد عقد محترف رقم ${number} — ${p.name} (3% من ${Number(c.totalValue).toLocaleString("en")} د.ل)`,
      refType: "contract", refId: c.id, createdBy: by,
    });
  }
  await tx.update(contracts).set({ status: "ACTIVE", number, feeChargeId, reviewedAt: new Date(), reviewedBy: by, returnNote: null, updatedAt: new Date() }).where(eq(contracts.id, c.id));
  await tx.update(registrations).set({ contractStart: c.startDate, contractEnd: c.endDate, updatedAt: new Date() }).where(eq(registrations.id, c.registrationId));
  return { number, fee: !!feeChargeId, currency: c.currency };
}

/** اعتماد عقد مستقل (لاعب قيده معتمد مسبقًا وتغيّر مستواه إلى عقد) */
export async function approve(contractId: number, by: string) {
  return db.transaction((tx) => approveInTx(tx, contractId, by));
}

/** عقد ساري معتمد للاعب مع النادي (عقد متعدد المواسم يغطي طلب التجديد) */
export async function runningContract(playerId: number, clubId: number) {
  const [c] = await db.select().from(contracts).where(and(eq(contracts.playerId, playerId), eq(contracts.clubId, clubId), eq(contracts.status, "ACTIVE"), gte(contracts.endDate, today())));
  return c ?? null;
}

/** العقود المعتمدة التي انتهت مدتها تصبح «منتهية» */
export async function expireContracts() {
  await db.update(contracts).set({ status: "EXPIRED", updatedAt: new Date() }).where(and(eq(contracts.status, "ACTIVE"), lt(contracts.endDate, today())));
}
