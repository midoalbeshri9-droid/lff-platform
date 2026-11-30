import "server-only";
/** أدوات المطابقة مع ملفات FIFA Connect المصدّرة */

export const cleanFifaId = (v: unknown) => {
  const s = String(v ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9]{4,12}$/.test(s) ? s : null;
};

/** توحيد الاسم للمقارنة: عربي (أإآ→ا، ة→ه، ى→ي) ولاتيني (أحرف صغيرة) بلا مسافات ولا تشكيل */
export function normName(v: unknown) {
  return String(v ?? "")
    .normalize("NFKD").replace(/[̀-ًͯ-ْـ]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .toLowerCase().replace(/\b(bin|ben|ibn|el|al)\b/g, "").replace(/^ال|\sال/g, " ")
    .replace(/[^a-zء-ي]/g, "");
}

/** تاريخ من خلية Excel (تاريخ أو نص dd/mm/yyyy أو yyyy-mm-dd) */
export function cellDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(+v)) return v.toISOString().slice(0, 10);
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

export type Cols = { fifa: number; ma: number; nid: number; pass: number; name: number; first: number; last: number; dob: number; club: number; nat: number };

/** التعرف على الأعمدة من عناوينها (FIFA Connect يصدّر بالإنجليزية، وقد تكون عربية) */
export function detectCols(headers: string[]): Cols {
  const h = headers.map((x) => String(x ?? "").trim().toLowerCase());
  const find = (...res: RegExp[]) => h.findIndex((x) => res.some((r) => r.test(x)));
  return {
    fifa: find(/fifa.?id/, /connect.?id/, /رقم.*فيفا/, /^id fifa/, /معرف.*فيفا/, /معرّف.*فيفا/),
    ma: find(/^ma.?id/, /ma id number/, /رقم البطاقة/, /card.?no/),
    nid: find(/national.?id/, /الرقم الوطني/, /national.?number/, /identification/, /personal.?id/),
    pass: find(/passport/, /جواز/),
    name: find(/^full.?name/, /^name$/, /^الاسم$/, /^الاسم الكامل/, /^الاسم الرباعي/, /person.?name/),
    first: find(/first.?name/, /given.?name/, /الاسم الأول/, /الاسم الاول/),
    last: find(/last.?name/, /family.?name/, /surname/, /اللقب/, /اسم العائلة/),
    dob: find(/birth/, /dob/, /ميلاد/),
    nat: find(/^nationality/, /primary.?nationality/, /هوية اللاعب الأساسية/, /^الجنسية/),
    club: find(/^club/, /organi[sz]ation/, /النادي/),
  };
}

/** عمود «National Identification Number» في FIFA Connect قد يحمل الرقم الوطني أو رقم الجواز */
export function classifyDoc(v: unknown): { kind: "NID" | "PASS" | "BAD" | "NONE"; value: string; why?: string } {
  const s = String(v ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!s) return { kind: "NONE", value: "" };
  if (/^\d+$/.test(s)) {
    if (/^[12]\d{11}$/.test(s)) return { kind: "NID", value: s };
    return { kind: "BAD", value: s, why: s.length !== 12 ? `رقم وطني من ${s.length} خانة (الصحيح 12)` : "رقم وطني لا يبدأ بـ 1 أو 2" };
  }
  if (/^[A-Z0-9]{5,12}$/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) return { kind: "PASS", value: s };
  return { kind: "BAD", value: s, why: "صيغة غير معروفة (ليست رقمًا وطنيًا ولا جوازًا)" };
}
/** سنة الميلاد من الرقم الوطني الليبي (الخانات 2–5) */
export const nidYear = (nid: string) => Number(nid.slice(1, 5));

/** رموز الاسم بعد التوحيد: «عبد X» و«أبو X» و«بن X» كلمة واحدة */
export function nameTokens(v: unknown) {
  return String(v ?? "").normalize("NFKD").replace(/[\u0300-\u036f\u064b-\u0655\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ؤ/g, "و").replace(/ئ/g, "ي").toLowerCase()
    .replace(/(^|\s)(عبد|ابو|بو|بن|ben|bin|el|al)\s+/g, "$1$2").replace(/(^|\s)ال/g, "$1").replace(/(^|\s)بو/g, "$1ابو")
    .split(/[^a-zء-ي]+/).filter(Boolean);
}

const NAT: Record<string, string> = {
  ليبيا: "ليبي", تونس: "تونسي", مصر: "مصري", المغرب: "مغربي", الجزائر: "جزائري", السودان: "سوداني", موريتانيا: "موريتاني", جامبيا: "غامبي", غامبيا: "غامبي",
  السنغال: "سنغالي", نيجيريا: "نيجيري", غانا: "غاني", بنين: "بنيني", أنغولا: "أنغولي", انغولا: "أنغولي", "ساحل العاج": "إيفواري", مالي: "مالي", الكاميرون: "كاميروني", تشاد: "تشادي", النيجر: "نيجري",
};
/** الجنسية بصيغة المنظومة («ليبي») من اسم الدولة في FIFA Connect («ليبيا») */
export const natFromCountry = (v: unknown) => { const t = String(v ?? "").trim(); return NAT[t] ?? t; };
export const sameNat = (a: string, b: string) => { const n = (x: string) => x.replace(/[أإآ]/g, "ا").replace(/ي$|ية$/, "").replace(/ه$|ة$/, "").trim(); return n(a) === n(b) || n(a).startsWith(n(b)) || n(b).startsWith(n(a)); };
