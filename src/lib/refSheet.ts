// بيانات تقرير حكم المباراة الإضافية (كنموذج لجنة المسابقات): حالة المباراة، الطقس، ركلة البداية،
// توقيت كل شوط (بداية/نهاية/وقت بدل ضائع) للأشواط الأصلية والإضافية، وركلات الترجيح.
// تُحفظ داخل إجابات نموذج تقرير الحكم بمفاتيح تبدأ بـ "_" فلا تتعارض مع خانات النموذج المصمم.
export const MATCH_STATE = ["أقيمت وانتهت بشكل طبيعي", "توقفت ولم تُستكمل", "لم تُقم", "انسحاب أحد الفريقين", "أُقيمت مع أحداث شغب"];
export const WEATHER = ["صحو", "غائم جزئيًا", "غائم", "ممطر", "رياح قوية", "حار", "بارد"];
export const PERIODS = [["h1", "الشوط الأول"], ["h2", "الشوط الثاني"], ["e1", "الإضافي الأول"], ["e2", "الإضافي الثاني"]] as const;
export type Period = (typeof PERIODS)[number][0];
/** خانات نموذج الحكم المصمم التي تغني عنها بيانات التوقيت هنا (لا تُعرض ولا تُشترط) */
export const SUPERSEDED = ["kickoff", "ht", "added1", "added2"];

const KEYS = ["_state", "_weather", "_toss", "_penH", "_penA", ...PERIODS.flatMap(([p]) => [`_${p}s`, `_${p}e`, `_${p}a`])];
export function sheetFrom(f: FormData) {
  const a: Record<string, string> = {};
  for (const k of KEYS) { const v = String(f.get(k) ?? "").trim(); if (v) a[k] = v.slice(0, 100); }
  return a;
}
export function sheetError(a: Record<string, string>) {
  if (!a._state) return "اختر حالة المباراة";
  if (!a._h1s || !a._h2s) return "أدخل زمن بداية الشوطين الأول والثاني";
  if ((a._penH && !a._penA) || (!a._penH && a._penA)) return "أدخل نتيجة ركلات الترجيح للفريقين";
  return null;
}
/** شوط الحدث من الدقيقة: حتى 45 أول، حتى 90 ثانٍ، حتى 105 إضافي أول، بعدها إضافي ثانٍ */
export function periodOf(minute: number | null | undefined): Period | null {
  if (minute == null) return null;
  return minute <= 45 ? "h1" : minute <= 90 ? "h2" : minute <= 105 ? "e1" : "e2";
}
type Ev = { type: string; clubId: number; minute: number | null };
/** نتيجة كل شوط من جدول الأهداف (الهدف العكسي يُحسب للفريق الآخر) */
export function periodScores(evs: Ev[], home: number, away: number) {
  const r = Object.fromEntries(PERIODS.map(([p]) => [p, { h: 0, a: 0 }])) as Record<Period, { h: number; a: number }>;
  for (const e of evs) {
    const p = periodOf(e.minute); if (!p) continue;
    const forClub = ["GOAL", "PENALTY_GOAL"].includes(e.type) ? e.clubId : e.type === "OWN_GOAL" ? (e.clubId === home ? away : home) : null;
    if (forClub === home) r[p].h++; else if (forClub === away) r[p].a++;
  }
  return r;
}
export const GOAL_KIND: Record<string, string> = { GOAL: "عادي", PENALTY_GOAL: "ركلة جزاء", OWN_GOAL: "عكسي" };
