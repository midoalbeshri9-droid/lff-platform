import type { Metadata } from "next";
import "./globals.css";
import { IS_DEMO } from "@/lib/demo";

export const metadata: Metadata = {
  title: { default: "منظومة اللجان — الاتحاد الليبي لكرة القدم", template: "%s — الاتحاد الليبي لكرة القدم" },
  description: "منظومة القيد وأوضاع اللاعبين والمسابقات والحكام — الاتحاد الليبي لكرة القدم",
  ...(IS_DEMO ? { robots: { index: false, follow: false } } : {}),
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <body>
        {IS_DEMO && (
          <div style={{ background: "#e8890c", color: "#fff", textAlign: "center", padding: "6px 10px", fontWeight: 700, fontSize: ".9rem", position: "sticky", top: 0, zIndex: 1000 }}>
            🧪 نسخة تجريبية للمحاكاة — كل البيانات وهمية ولا علاقة لها بمنظومة الاتحاد الحقيقية
          </div>
        )}
        {children}
      </body>
    </html>
  );
}
