// إدخال عقود المحترفين من النسخ الورقية (PDF) بعد قراءتها — للاعبين الموجودين في قائمة النادي فقط
// الفحص:   npx tsx --require ./scripts/no-server-only.cjs src/db/import-contracts.ts check data/import/contracts-ittihad.json data/contracts-report.txt
// التنفيذ: ... apply ...
// آمن للتكرار: لا يُدخل عقدًا للاعب له عقد معتمد ساري مع النادي، ولا يلمس لاعبًا خارج قائمة النادي في الموسم الحالي
import "dotenv/config";
import { readFileSync, writeFileSync } from "fs";
import { and, eq, inArray, gte, sql } from "drizzle-orm";
import * as s from "./schema";
import { db } from "./index";
import { draftDoc, approveInTx } from "../lib/contracts";

type C = {
  // بدون رقم بطاقة: المطابقة بالاسم (وتاريخ الميلاد إن وُجد) داخل قائمة النادي
  card?: string; dob?: string; file: string; name: string; signDate?: string | null; startDate: string; endDate: string; // endDate: تاريخ أو "SEASON_END"
  currency: "LYD" | "USD" | "EUR"; total: number; fee?: boolean; allowShort?: boolean; advance?: number | null; monthly?: number | null; duration?: string; note?: string; repName?: string;
};
type F = { club: string; contracts: C[]; notContracts: { card?: string; file: string; what: string }[] };
const BY = "إدخال العقود الورقية";
const norm = (x: string) => x.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[ً-ْ]/g, "").replace(/\s*عبد\s+/g, " عبد").toLowerCase();
const toks = (x: string) => norm(x).split(/[\s,.-]+/).filter((w) => w.length > 1).map((w) => w.replace(/^ال(?=..)/, ""));
function nameScore(a: string, b: string) {
  const A = toks(a), B = toks(b);
  if (!A.length || !B.length) return 0;
  // تطابق تام، أو اختلاف حرف أخير في كلمتين طويلتين (عبدالله/عبدالل…) — لا تُطابق كلمة قصيرة مثل «بن» بداية كلمة أخرى
  const near = (w: string, v: string) => w === v || (w.length > 3 && v.length > 3 && Math.abs(w.length - v.length) <= 1 && (v.startsWith(w.slice(0, -1)) || w.startsWith(v.slice(0, -1))));
  return A.filter((w) => B.some((v) => near(w, v))).length / Math.min(A.length, B.length);
}
const ageOn = (dob: string, on: string) => { const [y, m, d] = dob.split("-").map(Number), [Y, M, D] = on.split("-").map(Number); return Y - y - (M < m || (M === m && D < d) ? 1 : 0); };
const money = (n: number, cur: string) => `${n.toLocaleString("en")} ${cur === "LYD" ? "د.ل" : cur}`;

async function run(apply: boolean, file: string, reportFile: string) {
  const J = JSON.parse(readFileSync(file, "utf8")) as F;
  const out: string[] = [], warn: string[] = [];
  const [se] = await db.select().from(s.seasons).where(eq(s.seasons.isCurrent, true));
  const allClubs = await db.select().from(s.clubs);
  const club = allClubs.find((c) => norm(c.name).replace(/^نادي\s*/, "") === norm(J.club));
  if (!club) throw new Error(`النادي «${J.club}» غير موجود`);
  const t = new Date().toISOString().slice(0, 10);
  let ok = 0, skip = 0, feeSum = 0;
  out.push(`النادي: ${club.name} — الموسم الحالي ${se.name} (${se.startDate} إلى ${se.endDate})`, "");
  // قائمة النادي للموسم الحالي — للمطابقة بالاسم في العقود التي بلا رقم بطاقة
  const roster = await db.select({ p: s.players }).from(s.registrations).innerJoin(s.players, eq(s.players.id, s.registrations.playerId))
    .where(and(eq(s.registrations.seasonId, se.id), eq(s.registrations.clubId, club.id), inArray(s.registrations.status, ["APPROVED", "SUBMITTED", "NEEDS_CORRECTION"])));
  const used = new Set<number>();
  for (const c of J.contracts) {
    let head = `■ ${c.card || "بلا رقم"} — ${c.name} (${c.file})`;
    const lines: string[] = [];
    let p: typeof s.players.$inferSelect | undefined;
    if (c.card) [p] = await db.select().from(s.players).where(eq(s.players.cardNo, c.card.toUpperCase()));
    else {
      const sc = roster.map(({ p }) => ({ p, v: Math.max(nameScore(c.name, p.fullName), nameScore(c.name, p.fullNameEn ?? "")) + (c.dob ? (p.dateOfBirth === c.dob ? 0.5 : -0.5) : 0) }))
        .filter((x) => x.v >= 0.6).sort((a, b) => b.v - a.v);
      if (!sc.length) { out.push(head, `   ✗ لا يُدخل: لم يُعثر على لاعب بهذا الاسم${c.dob ? ` (مواليد ${c.dob})` : ""} في قائمة ${club.name} لهذا الموسم`); skip++; continue; }
      if (sc.length > 1 && sc[1].v >= sc[0].v - 0.15) {
        out.push(head, `   ✗ لا يُدخل: الاسم يطابق أكثر من لاعب — حدد رقم البطاقة:`, ...sc.slice(0, 4).map((x) => `      ${x.p.cardNo} — ${x.p.fullName} — مواليد ${x.p.dateOfBirth}`)); skip++; continue;
      }
      p = sc[0].p;
      head = `■ ${p.cardNo} (بالاسم) — ${c.name} (${c.file})`;
      if (c.dob && p.dateOfBirth !== c.dob) lines.push(`   ⚠ تاريخ الميلاد في العقد ${c.dob} يختلف عن المنظومة`);
    }
    if (!p) { out.push(head, "   ✗ لا يُدخل: رقم البطاقة غير موجود في المنظومة"); skip++; continue; }
    if (used.has(p.id)) { out.push(head, `   ✗ لا يُدخل: اللاعب ${p.cardNo} (${p.fullName}) له عقد آخر في هذا الملف — راجع المطابقة`); skip++; continue; }
    used.add(p.id);
    const sc = nameScore(c.name, p.fullName) || nameScore(c.name, p.fullNameEn ?? "");
    lines.push(`   في المنظومة: ${p.fullName}${p.fullNameEn ? ` / ${p.fullNameEn}` : ""} — مواليد ${p.dateOfBirth} — ${p.professionalLevel === "AMATEUR" ? "هاوٍ" : "محترف"}`);
    if (c.name && sc < 0.5) lines.push(`   ⚠ الاسم في العقد يختلف عن المنظومة — تأكد أن الملف للاعب الصحيح`);
    const [r] = await db.select().from(s.registrations).where(and(eq(s.registrations.playerId, p.id), eq(s.registrations.seasonId, se.id), eq(s.registrations.clubId, club.id),
      inArray(s.registrations.status, ["APPROVED", "SUBMITTED", "NEEDS_CORRECTION"])));
    if (!r) {
      const [other] = await db.select({ club: s.clubs.name, st: s.registrations.status }).from(s.registrations).innerJoin(s.clubs, eq(s.clubs.id, s.registrations.clubId))
        .where(and(eq(s.registrations.playerId, p.id), eq(s.registrations.seasonId, se.id))).limit(1);
      out.push(head, ...lines, `   ✗ لا يُدخل: ليس في قائمة ${club.name} لهذا الموسم${other ? ` (مقيد في ${other.club} — ${other.st})` : ""}`); skip++; continue;
    }
    const end = c.endDate === "SEASON_END" ? se.endDate : c.endDate;
    const [live] = await db.select().from(s.contracts).where(and(eq(s.contracts.playerId, p.id), eq(s.contracts.clubId, club.id), eq(s.contracts.status, "ACTIVE"), gte(s.contracts.endDate, t)));
    if (live) { out.push(head, ...lines, `   ✗ لا يُدخل: له عقد معتمد ساري رقم ${live.number} (${live.startDate} إلى ${live.endDate})`); skip++; continue; }
    const problems: string[] = [];
    if (end <= c.startDate) problems.push("نهاية العقد قبل بدايته");
    if (end < t) problems.push(`العقد منتهٍ (${end})`);
    if (ageOn(p.dateOfBirth, c.startDate) < 18) problems.push(`عمر اللاعب عند بداية العقد ${ageOn(p.dateOfBirth, c.startDate)} سنة — المادة 8 تمنع الاحتراف قبل 18`);
    if (end < se.endDate && !c.allowShort) problems.push(`ينتهي (${end}) قبل نهاية الموسم الحالي (${se.endDate}) — المادة 42`);
    if (problems.length) { out.push(head, ...lines, ...problems.map((x) => `   ✗ لا يُدخل: ${x}`)); skip++; continue; }
    // رسوم 3%: للعقود بالدينار التي تبدأ في الموسم الحالي أو بعده — القديمة يُفترض أنها سُددت وقت إبرامها
    // عقد يبدأ خلال فترة الانتقالات الصيفية (شهران قبل بداية الموسم) يُعد من عقود الموسم الحالي
    const feeFrom = new Date(Date.parse(se.startDate) - 62 * 864e5).toISOString().slice(0, 10);
    const fee = c.currency === "LYD" && (c.fee ?? c.startDate >= feeFrom);
    const feeAmt = fee ? Math.round(c.total * 3) / 100 : 0;
    feeSum += feeAmt;
    lines.push(`   العقد: ${c.startDate} إلى ${end}${c.endDate === "SEASON_END" ? " (نهاية الموسم)" : ""} — ${money(c.total, c.currency)}${c.advance ? ` — مقدم ${money(c.advance, c.currency)}` : ""}${c.monthly ? ` — راتب ${money(c.monthly, c.currency)}` : ""}`);
    lines.push(`   رسوم 3%: ${fee ? `${money(feeAmt, "LYD")} على النادي` : c.currency !== "LYD" ? "عملة أجنبية — تُسجل يدويًا من المالية" : "لا تُحتسب (عقد بدأ في موسم سابق)"}`);
    if (p.professionalLevel === "AMATEUR") lines.push("   ↻ صفة اللاعب في المنظومة «هاوٍ» وستتحول إلى «محترف»");
    const [draft] = await db.select().from(s.contracts).where(eq(s.contracts.registrationId, r.id));
    if (draft) lines.push(`   ↻ للنادي عقد على هذا القيد بحالة ${draft.status} — سيُستبدل ببيانات العقد الورقي`);
    if (c.note) lines.push(`   ملاحظة: ${c.note}`);
    lines.push("   ✓ يُدخل ويُعتمد");
    out.push(head, ...lines);
    ok++;
    if (apply) {
      const doc = draft?.doc ?? (await draftDoc(club.id, p.id));
      doc.signDate = c.signDate ?? ""; doc.duration = c.duration ?? ""; doc.termType = c.endDate === "SEASON_END" ? "SEASON" : "DATE";
      doc.endSeason = c.endDate === "SEASON_END" ? se.name : ""; if (c.repName) doc.club.repName = c.repName;
      const vals = { kind: "PRO", startDate: c.startDate, endDate: end, currency: c.currency, totalValue: String(c.total), signingBonus: c.advance ? String(c.advance) : null,
        monthlySalary: c.monthly ? String(c.monthly) : null, status: "SUBMITTED" as const, submittedAt: new Date(), doc, updatedAt: new Date(),
        notes: [`أُدخل من نسخة العقد الورقية (${c.file})`, c.note].filter(Boolean).join(" — ") };
      await db.transaction(async (tx) => {
        let cid: number;
        if (draft) { await tx.update(s.contracts).set(vals).where(eq(s.contracts.id, draft.id)); cid = draft.id; }
        else { const [n] = await tx.insert(s.contracts).values({ registrationId: r.id, playerId: p.id, clubId: club.id, ...vals }).returning(); cid = n.id; }
        if (p.professionalLevel === "AMATEUR") await tx.update(s.players).set({ professionalLevel: "PROFESSIONAL" }).where(eq(s.players.id, p.id));
        let number: string;
        if (fee || c.currency !== "LYD") number = (await approveInTx(tx, cid, BY)).number;
        else { // اعتماد دون رسوم (عقد موسم سابق)
          const year = new Date().getFullYear();
          const [row] = await tx.insert(s.counters).values({ key: `contract:${year}`, value: 1 })
            .onConflictDoUpdate({ target: s.counters.key, set: { value: sql`${s.counters.value} + 1` } }).returning();
          number = `${String(row.value).padStart(4, "0")}/${year}`;
          await tx.update(s.contracts).set({ status: "ACTIVE", number, reviewedAt: new Date(), reviewedBy: BY }).where(eq(s.contracts.id, cid));
          await tx.update(s.registrations).set({ contractStart: c.startDate, contractEnd: end, updatedAt: new Date() }).where(eq(s.registrations.id, r.id));
        }
        await tx.insert(s.registrationEvents).values({ registrationId: r.id, userName: BY, action: "إدخال عقد من النسخة الورقية واعتماده", note: `رقم ${number} — ${c.startDate} إلى ${end} — ${money(c.total, c.currency)}` });
        out.push(`   ← اعتُمد برقم ${number}`);
      });
    }
  }
  if (J.notContracts.length) {
    out.push("", "■ ملفات ليست عقود احتراف (لا تُدخل):");
    J.notContracts.forEach((x) => out.push(`   - ${x.card || "بلا رقم"} (${x.file}): ${x.what}`));
  }
  out.unshift(`${apply ? "تم التنفيذ" : "فحص فقط — لم يتغير شيء"} — عقود تُدخل: ${ok}، لا تُدخل: ${skip}، رسوم 3% الجديدة على النادي: ${feeSum.toLocaleString("en")} د.ل`, "");
  if (apply) await db.insert(s.auditLogs).values({ userName: BY, action: "إدخال عقود ورقية", entity: "Contract", details: JSON.stringify({ file, ok, skip }) });
  void warn;
  writeFileSync(reportFile, out.join("\n"), "utf8");
  console.log(out.join("\n"));
}

const [mode, file, rep] = process.argv.slice(2);
run(mode === "apply", file, rep ?? "data/contracts-report.txt").then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
