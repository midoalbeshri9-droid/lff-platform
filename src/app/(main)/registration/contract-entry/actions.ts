"use server";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { contracts, registrations, players } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { guard, inScopeReg } from "@/lib/scope";
import { audit, notifyClub } from "@/lib/audit";
import { saveUpload } from "@/lib/storage";
import { draftDoc, approveInTx, loanTerms } from "@/lib/contracts";
import { contractIssues } from "@/lib/regulation";
import { logEvent, isLoanReg } from "@/lib/registration";
import { attempt, int, num, str, UserError } from "@/lib/util";

/**
 * موظف إدخال العقود: إدخال عقد لاعب مسجل في FIFA Connect واعتماده مباشرة
 * (يُرقَّم العقد وتُنشأ مطالبة 3% على النادي كالمعتاد — الإعارة معفاة)
 */
export async function enterFifaContract(f: FormData) {
  const u = await requireUser("reg.contract_entry");
  const regId = int(f, "regId")!;
  const q = str(f, "q");
  await attempt(`/registration/contract-entry${q ? `?q=${encodeURIComponent(q)}` : ""}`, async () => {
    guard(await inScopeReg(u, regId));
    const [r] = await db.select().from(registrations).where(eq(registrations.id, regId));
    if (!r || !["APPROVED", "SUBMITTED", "NEEDS_CORRECTION"].includes(r.status)) throw new UserError("القيد غير موجود أو ليس معتمدًا/قيد المراجعة");
    const [p] = await db.select().from(players).where(eq(players.id, r.playerId));
    if (p.professionalLevel === "AMATEUR") throw new UserError("اللاعب هاوٍ — لا يُبرم له عقد (عدّل صفته أولًا)");
    const fifaRef = str(f, "fifaRef");
    if (!fifaRef) throw new UserError("أدخل رقم العقد في FIFA Connect");
    const [dup] = await db.select({ id: contracts.id }).from(contracts).where(and(eq(contracts.fifaRef, fifaRef), ne(contracts.registrationId, regId)));
    if (dup) throw new UserError(`رقم العقد ${fifaRef} مُدخل مسبقًا لعقد آخر`);
    const startDate = str(f, "startDate"), endDate = str(f, "endDate");
    if (!startDate || !endDate) throw new UserError("أدخل تاريخ بداية العقد ونهايته");
    if (endDate <= startDate) throw new UserError("نهاية العقد يجب أن تكون بعد بدايته");
    const currency = ["LYD", "USD", "EUR"].includes(str(f, "currency") ?? "") ? str(f, "currency")! : "LYD";
    const totalValue = num(f, "totalValue");
    if (!totalValue || Number(totalValue) <= 0) throw new UserError("أدخل القيمة الإجمالية للعقد");
    const file = f.get("file") as File | null;
    if (!file || file.size === 0) throw new UserError("ارفع نسخة العقد من FIFA Connect (PDF أو صورة)");
    const loan = isLoanReg(r);
    const kind = loan ? "LOAN" : "PRO";
    const issues = await contractIssues({ kind, startDate, endDate, playerId: r.playerId, clubId: r.clubId, registrationId: r.id });
    if (issues.length) throw new UserError(issues.join(" — "));
    const [ex] = await db.select().from(contracts).where(eq(contracts.registrationId, regId));
    if (ex?.status === "ACTIVE") throw new UserError("للاعب عقد معتمد على هذا القيد");
    const saved = await saveUpload(file, `contracts/${r.clubId}`);
    const doc = ex?.doc ?? await draftDoc(r.clubId, r.playerId);
    if (loan) { const lt = await loanTerms(r); if (lt) doc.loan = { parentClub: lt.parentClub }; doc.termType = "DATE"; }
    const vals = { kind, startDate, endDate, currency, totalValue, monthlySalary: num(f, "monthlySalary"), signingBonus: num(f, "signingBonus"),
      signedFileKey: saved.key, status: "SUBMITTED" as const, submittedAt: new Date(), source: "FIFA", fifaRef, enteredBy: u.fullName, notes: str(f, "notes"), doc, updatedAt: new Date() };
    let res: { number: string; fee: boolean; currency: string } = { number: "", fee: false, currency };
    let cid = 0;
    await db.transaction(async (tx) => {
      if (ex) { await tx.update(contracts).set(vals).where(eq(contracts.id, ex.id)); cid = ex.id; }
      else { const [n] = await tx.insert(contracts).values({ registrationId: r.id, playerId: r.playerId, clubId: r.clubId, ...vals }).returning(); cid = n.id; }
      res = await approveInTx(tx, cid, u.fullName);
      await logEvent(tx, r.id, u.fullName, "إدخال عقد من FIFA Connect واعتماده", `رقم الفيفا ${fifaRef} — رقم الاتحاد ${res.number} — ${startDate} إلى ${endDate}`);
      await audit(u, "إدخال عقد من FIFA Connect", "Contract", cid, { fifaRef, number: res.number, player: p.fullName }, tx);
    });
    await notifyClub(r.clubId, "اعتُمد عقد لاعب", `${p.fullName} — عقد رقم ${res.number} (أُدخل من FIFA Connect)${res.fee ? " — أُضيفت رسوم 3% لحسابكم" : ""}`, `/club/contracts/${cid}`);
    return `اعتُمد عقد ${p.fullName} برقم ${res.number}${res.fee ? " — وأُضيفت مطالبة 3% على النادي" : res.currency !== "LYD" ? " — عملة أجنبية: تُسجل رسوم 3% يدويًا من المالية" : ""}`;
  });
}
