/** النسخة التجريبية (المحاكاة): تُفعَّل بمتغير DEMO_MODE=1 في مشروع Vercel المنفصل — قاعدة بيانات مستقلة وبيانات وهمية */
export const IS_DEMO = process.env.DEMO_MODE === "1";
export const DEMO_PASSWORD = "Demo@2026";
export const DEMO_ACCOUNTS: { u: string; role: string }[] = [
  { u: "admin", role: "مدير المنظومة" },
  { u: "president", role: "رئيس الاتحاد" },
  { u: "sec.gen", role: "الأمين العام" },
  { u: "reg.head", role: "رئيس لجنة القيد" },
  { u: "reg.staff", role: "موظف لجنة القيد" },
  { u: "comp.head", role: "رئيس لجنة المسابقات" },
  { u: "comp.staff", role: "موظف لجنة المسابقات" },
  { u: "ref.head", role: "رئيس لجنة الحكام" },
  { u: "ref.staff", role: "موظف لجنة الحكام" },
  { u: "fin.head", role: "رئيس اللجنة المالية" },
  { u: "fin.staff", role: "موظف اللجنة المالية" },
  { u: "club01 … club26", role: "مدير حساب نادٍ (لكل نادٍ حساب، بلاعبين وهميين)" },
  { u: "club27", role: "الاتحاد العسكري — بلا لاعبين لتجربة القيد من البداية" },
  { u: "referee1", role: "حكم" },
  { u: "observer1", role: "مراقب مباراة" },
];
