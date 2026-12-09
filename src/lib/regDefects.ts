// نواقص طلب القيد التي تحددها لجنة القيد بالضغط عليها عند إعادة الطلب للنادي — وأين يستكملها النادي
export const DEFECTS: { key: string; label: string; where: string }[] = [
  { key: "PHOTO", label: "الصورة الشخصية (خلفية بيضاء، حديثة)", where: "#file" },
  { key: "PASSPORT", label: "صورة جواز السفر (واضحة وسارية)", where: "#file" },
  { key: "MEDICAL", label: "الكشف الطبي (ساري المفعول)", where: "#file" },
  { key: "ITC", label: "شهادة الانتقال الدولية (ITC)", where: "#file" },
  { key: "CONTRACT", label: "العقد الإلكتروني (ناقص أو يحتاج تصحيحًا)", where: "#contract" },
  { key: "BASIS", label: "بيانات تسجيل المحترف (نوع التسجيل، النادي السابق، الرسوم)", where: "#basis" },
  { key: "DATA", label: "بيانات اللاعب (الاسم، تاريخ الميلاد، الجنسية) لا تطابق الجواز", where: "#data" },
  { key: "SHIRT", label: "رقم القميص", where: "#data" },
  { key: "ORIGIN", label: "موافقة أو مخالصة النادي السابق", where: "#file" },
  { key: "FEES", label: "سداد الرسوم المستحقة على النادي", where: "/club/finance" },
  { key: "OTHER_DOC", label: "مستند آخر مطلوب (موضح في الملاحظة)", where: "#file" },
];
export type Defect = { key: string; label: string };
export const defectWhere = (key: string) => DEFECTS.find((d) => d.key === key)?.where ?? "#file";

/** النواقص المكتشفة آليًا من الطلب — تظهر محددة مسبقًا في قائمة اللجنة */
export function suggestDefects(a: { missingDocs: string[]; basisMissing: string[]; contractMissing: boolean; noPhoto: boolean }) {
  const s = new Set<string>();
  const others: string[] = [];
  for (const m of a.missingDocs) {
    if (/جواز/.test(m)) s.add("PASSPORT");
    else if (/طب/.test(m)) s.add("MEDICAL");
    else if (/ITC|الدولية/.test(m)) s.add("ITC");
    else if (/صورة شخصية|الصورة/.test(m)) s.add("PHOTO");
    else if (/عقد/.test(m)) s.add("CONTRACT");
    else if (/مخالصة|موافقة/.test(m)) s.add("ORIGIN");
    else { s.add("OTHER_DOC"); others.push(m); }
  }
  if (a.noPhoto) s.add("PHOTO");
  if (a.basisMissing.length) s.add("BASIS");
  if (a.contractMissing) s.add("CONTRACT");
  return Object.assign(s, { others });
}
