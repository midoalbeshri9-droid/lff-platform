import ExcelJS from "exceljs";
import { getCurrentUser } from "@/lib/auth";
import { scopeOf } from "@/lib/scope";
import { getCurrentSeason } from "@/lib/registration";
import { feesReport, ageReport, nationalityReport, expiryReport, AGE_BANDS, daysLeft } from "@/lib/regReports";
import { today } from "@/lib/util";

export async function GET(req: Request) {
  const u = await getCurrentUser();
  if (!u || u.isClub || !u.canAny("reg.view", "reports.view")) return new Response("غير مصرح", { status: 403 });
  const sp = new URL(req.url).searchParams;
  const sc = await scopeOf(u);
  const tab = sp.get("tab") ?? "fees";
  const seasonId = Number(sp.get("season")) || (await getCurrentSeason())?.id || 0;
  const clubId = Number(sp.get("club")) || null;
  const level = sp.get("level") === "PRO" || sp.get("level") === "AMATEUR" ? sp.get("level") : null;
  const wb = new ExcelJS.Workbook();
  const sheet = (name: string, title: string, head: string[], rows: (string | number | null)[][]) => {
    const ws = wb.addWorksheet(name, { views: [{ rightToLeft: true, state: "frozen", ySplit: 3 }] });
    ws.mergeCells(1, 1, 1, Math.max(head.length, 1));
    ws.getCell(1, 1).value = title; ws.getCell(1, 1).font = { bold: true, size: 14 };
    ws.getRow(3).values = head; ws.getRow(3).font = { bold: true };
    ws.getRow(3).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF0EEE6" } };
    rows.forEach((r) => ws.addRow(r));
    head.forEach((_, i) => (ws.getColumn(i + 1).width = i === 0 || i === 1 ? 28 : 15));
  };
  let file = "تقرير";
  if (tab === "fees") {
    if (!u.canAny("reg.contracts", "fin.view")) return new Response("غير مصرح", { status: 403 });
    const r = await feesReport(sc, seasonId, clubId);
    sheet("حسب النادي", "رسوم 3% من عقود المحترفين", ["النادي", "العقود", "قيمة العقود", "رسوم 3%", "المسدد", "المتبقي"], r.clubs.map((g) => [g.club, g.n, g.value, g.due, g.paid, g.left]));
    sheet("العقود", "تفاصيل العقود", ["النادي", "اللاعب", "رقم العقد", "النوع", "العملة", "القيمة", "3%", "المسدد", "المتبقي", "ملاحظة"],
      r.list.map((x) => [x.club, x.player, x.number, x.kind === "LOAN" ? "إعارة" : "احتراف", x.currency, x.value, x.exempt ? 0 : x.fee, x.paid, x.left, x.exempt ? "معفى" : x.manual ? "تُسجل يدويًا" : x.waived ? "معفى/ملغى" : ""]));
    file = "رسوم-العقود";
  } else if (tab === "age") {
    const r = await ageReport(sc, seasonId, clubId, level);
    sheet("الأعمار", "اللاعبون حسب العمر", ["النادي", ...AGE_BANDS.map(([l]) => l), "المتوسط", "المجموع"], r.clubs.map((g) => [g.club, ...g.bands, Number(g.avg.toFixed(1)), g.n]));
    sheet("سنة الميلاد", "حسب سنة الميلاد", ["سنة الميلاد", "العدد"], r.years.map(([y, n]) => [y, n]));
    file = "الأعمار";
  } else if (tab === "nat") {
    const r = await nationalityReport(sc, seasonId, clubId, level);
    sheet("الجنسيات", "اللاعبون حسب الجنسية", ["الجنسية", "العدد", "محترفون", "هواة", "الأندية"], r.list.map((g) => [g.nat, g.n, g.pro, g.am, g.clubs.map(([c, n]) => `${c} (${n})`).join("، ")]));
    file = "الجنسيات";
  } else {
    const mode = sp.get("mode") === "year" ? "year" : "season";
    const r = await expiryReport(sc, mode, mode === "year" ? Number(sp.get("year")) || new Date().getFullYear() : seasonId, clubId);
    const t = today();
    sheet("نهاية العقود", `العقود التي تنتهي خلال ${r.label}`, ["النادي", "اللاعب", "رقم البطاقة", "الجنسية", "رقم العقد", "النوع", "البداية", "النهاية", "الأيام المتبقية"],
      r.list.map((x) => [x.club, x.player, x.cardNo, x.nat, x.c.number, x.c.kind === "LOAN" ? "إعارة" : "احتراف", x.c.startDate, x.c.endDate, daysLeft(x.c.endDate, t)]));
    file = `نهاية-العقود-${r.label}`;
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Response(buf as ArrayBuffer, { headers: {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file + ".xlsx")}`,
  } });
}
