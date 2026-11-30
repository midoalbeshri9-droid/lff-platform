// أساس تسجيل اللاعب المحترف (قرار لجنة القيد): الحالة (نهائي/مؤقت) والأساس، وبيانات الانتقال والإعارة
// ملف مشترك بين الخادم والمتصفح — لا يستورد قاعدة البيانات

export const REG_TERM: Record<string, string> = { FINAL: "نهائي", TEMP: "مؤقت" };

/** أساس التسجيل النهائي، والإعارة للمؤقت. الرمز يُستخدم أيضًا في «إلزامي في» لأنواع المستندات */
export const REG_BASIS: Record<string, string> = {
  CONTRACT_EXPIRED: "عقده منتهي",
  MUTUAL_TERMINATION: "فسخ عقد بالتراضي",
  UNILATERAL_PLAYER: "فسخ عقد بإرادة منفردة — من قبل اللاعب",
  UNILATERAL_CLUB: "فسخ عقد بإرادة منفردة — من قبل النادي",
  TRIPARTITE: "انتقال نهائي (الاتفاقية الثلاثية)",
  LOAN: "انتقال مؤقت (إعارة)",
};
export const FINAL_BASES = ["CONTRACT_EXPIRED", "MUTUAL_TERMINATION", "UNILATERAL_PLAYER", "UNILATERAL_CLUB", "TRIPARTITE"] as const;
export const FEE_PAYMENT: Record<string, string> = { IMMEDIATE: "فوري", DEFERRED: "آجل" };
export const SOLIDARITY_PCT = 5;

/** يُطلب أساس التسجيل للمحترف في التسجيل الجديد والانتقال والإعارة (لا في التجديد والعودة من الإعارة) */
export const needsBasis = (level: string, type: string) => level === "PROFESSIONAL" && ["NEW", "TRANSFER", "LOAN"].includes(type);

export const solidarityOf = (fee: number | string | null | undefined, pct = SOLIDARITY_PCT) => {
  const n = Number(fee);
  return Number.isFinite(n) && n > 0 ? Math.round(n * pct) / 100 : 0;
};

type B = {
  type: string; regTerm: string | null; regBasis: string | null; fromClubId: number | null; prevClubName: string | null;
  transferFee: string | null; feeDueDate: string | null; feePayment: string | null;
  loanStartDate: string | null; loanEndDate: string | null; loanFee: string | null; loanFree: boolean;
};

/** ما ينقص من بيانات أساس التسجيل قبل الإرسال */
export function basisMissing(r: B): string[] {
  const m: string[] = [];
  if (!r.regTerm) return ["حالة التسجيل (نهائي أو مؤقت)"];
  if (!r.regBasis) return [r.regTerm === "FINAL" ? "أساس التسجيل النهائي" : "اتفاقية الانتقال المؤقت"];
  if (r.type === "LOAN" && r.regBasis !== "LOAN") m.push("الطلب طلب إعارة — اختر «مؤقت (إعارة)»");
  if (r.type === "TRANSFER" && r.regBasis === "LOAN") m.push("الطلب طلب انتقال نهائي — لا يكون أساسه إعارة");
  const hasClub = !!r.fromClubId || !!r.prevClubName?.trim();
  if (r.regBasis === "TRIPARTITE") {
    if (!hasClub) m.push("النادي السابق");
    if (r.transferFee == null || r.transferFee === "") m.push("رسوم الانتقال");
    if (!r.feePayment) m.push("نوع السداد (فوري أو آجل)");
    if (!r.feeDueDate) m.push("تاريخ السداد");
  }
  if (r.regBasis === "LOAN") {
    if (!hasClub) m.push("النادي المعار منه");
    if (!r.loanStartDate) m.push("تاريخ بداية الإعارة");
    if (!r.loanEndDate) m.push("تاريخ نهاية الإعارة");
    if (r.loanStartDate && r.loanEndDate && r.loanEndDate <= r.loanStartDate) m.push("نهاية الإعارة يجب أن تكون بعد بدايتها");
    if (!r.loanFree && !(Number(r.loanFee) > 0)) m.push("رسوم الإعارة (أو اختر «بدون قيمة»)");
    if (!r.loanFree && Number(r.loanFee) > 0 && !r.feeDueDate) m.push("تاريخ سداد رسوم الإعارة");
  }
  return m;
}
