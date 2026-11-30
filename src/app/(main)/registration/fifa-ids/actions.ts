"use server";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { players, staff, officials, clubs, settings, registrations } from "@/db/schema";
import { getCurrentSeason } from "@/lib/registration";
import { requireUser } from "@/lib/auth";
import { attempt, UserError, int, str } from "@/lib/util";
import { audit } from "@/lib/audit";
import { cleanFifaId, normName, cellDate, detectCols, classifyDoc, nidYear, nameTokens, natFromCountry, sameNat } from "@/lib/fifaid";

export type Target = "players" | "staff" | "officials" | "clubs";
type Entity = { ids: number[]; label: string; keys: string[]; fifaId: string | null };
export type ReportRow = { row: number; name: string; fifa: string | null; result: string; match?: string; href?: string; club?: string; changes?: string[]; pending?: string[]; issues?: string[] };
export type Report = { at: string; target: Target; file: string; applied: boolean; counts: Record<string, number>; rows: ReportRow[] };


/** قراءة CSV (كما يصدّره FIFA Connect): علامات تنصيص، فواصل داخل النص، BOM، وسطر الإحصاء الأخير يُتجاهل */
function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, "");
  const sep = (t.split("\n")[0].match(/;/g)?.length ?? 0) > (t.split("\n")[0].match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = []; let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; continue; }
    if (c === '"') q = true; else if (c === sep) { row.push(cur); cur = ""; } else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; } else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.length > 1 && r.some((x) => x.trim()));
}

async function entities(target: Target): Promise<Entity[]> {
  const nd = (n: string | null | undefined, dob: string | null | undefined) => (n && dob ? [`nd:${normName(n)}|${dob}`] : []);
  if (target === "players") {
    const rows = await db.select({ id: players.id, n: players.fullName, en: players.fullNameEn, nid: players.nationalId, pass: players.passportNo, card: players.cardNo, dob: players.dateOfBirth, f: players.fifaId }).from(players);
    return rows.map((p) => ({ ids: [p.id], label: p.n, fifaId: p.f, keys: [
      ...(p.card ? [`ma:${p.card.trim().toUpperCase()}`] : []), ...(p.nid ? [`nid:${p.nid.trim()}`] : []), ...(p.pass ? [`pass:${p.pass.trim().toUpperCase()}`] : []), ...nd(p.n, p.dob), ...nd(p.en, p.dob)] }));
  }
  if (target === "staff") {
    const rows = await db.select({ id: staff.id, n: staff.fullName, nid: staff.nationalId, dob: staff.dateOfBirth, f: staff.fifaId }).from(staff);
    const g = new Map<string, Entity>();
    for (const s of rows) {
      const k = s.nid ? `nid:${s.nid.trim()}` : `id:${s.id}`;
      const e = g.get(k) ?? { ids: [], label: s.n, fifaId: null, keys: [...(s.nid ? [k] : []), ...nd(s.n, s.dob)] };
      e.ids.push(s.id); e.fifaId = e.fifaId ?? s.f; g.set(k, e);
    }
    return [...g.values()];
  }
  if (target === "officials") {
    const rows = await db.select({ id: officials.id, n: officials.fullName, dob: officials.dateOfBirth, f: officials.fifaId }).from(officials);
    return rows.map((o) => ({ ids: [o.id], label: o.n, fifaId: o.f, keys: [...nd(o.n, o.dob), `n:${normName(o.n)}`] }));
  }
  const rows = await db.select({ id: clubs.id, n: clubs.name, en: clubs.nameEn, code: clubs.code, f: clubs.fifaId }).from(clubs);
  return rows.map((c) => ({ ids: [c.id], label: c.n, fifaId: c.f, keys: [`n:${normName(c.n)}`, ...(c.en ? [`n:${normName(c.en)}`] : []), ...(c.code ? [`code:${c.code.trim().toUpperCase()}`] : [])] }));
}

const CARD_RE = /^\d{6}[MF]\d{2}$/i;

const HREF: Record<Target, (id: number) => string> = {
  players: (id) => `/registration/players/${id}`, staff: (id) => `/registration/staff/${id}`, officials: () => `/referees/officials`, clubs: () => `/admin/clubs`,
};

/** فحص ملف FIFA Connect المصدّر ومطابقته، ثم (عند الاعتماد) حفظ أرقام FIFA ID — وللاعبين: إكمال البيانات الناقصة وكشف الأخطاء */
export async function importFifaIds(f: FormData) {
  const u = await requireUser("reg.edit");
  await attempt("/registration/fifa-ids", async () => {
    const target = String(f.get("target")) as Target;
    if (!["players", "staff", "officials", "clubs"].includes(target)) throw new UserError("اختر نوع البيانات");
    const apply = f.get("mode") === "apply", overwrite = f.get("overwrite") === "on";
    const file = f.get("file") as File | null;
    if (!file || !file.size) throw new UserError("اختر ملف Excel المصدّر من FIFA Connect");
    if (file.size > 20 * 1024 * 1024) throw new UserError("الملف أكبر من 20 ميغابايت");
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    try {
      if (/\.csv$/i.test(file.name)) { const sh = wb.addWorksheet("csv"); for (const r of parseCsv(Buffer.from(await file.arrayBuffer()).toString("utf8"))) sh.addRow(r); }
      else await wb.xlsx.load(await file.arrayBuffer());
    } catch { throw new UserError("تعذّرت قراءة الملف — احفظه بصيغة xlsx أو csv"); }
    const ws = wb.worksheets[0];
    if (!ws) throw new UserError("الملف فارغ");
    const val = (v: unknown): unknown => (v && typeof v === "object" && "text" in (v as object) ? (v as { text: unknown }).text : v && typeof v === "object" && "result" in (v as object) ? (v as { result: unknown }).result : v);
    // سطر العناوين: أول سطر (من أول 10) فيه عمود FIFA ID
    let hdr = 0, cols = detectCols([]);
    for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
      const hs: string[] = [];
      ws.getRow(r).eachCell({ includeEmpty: true }, (c, i) => { hs[i - 1] = String(val(c.value) ?? ""); });
      const d = detectCols(hs);
      if (d.fifa >= 0) { hdr = r; cols = d; break; }
    }
    if (!hdr) throw new UserError("لم أجد عمود «FIFA ID» في أول 10 أسطر من الملف");
    const cell = (row: import("exceljs").Row, i: number) => (i >= 0 ? val(row.getCell(i + 1).value) : null);
    if (target === "players") {
      const { rows, counts, applied } = await playersImport(ws, hdr, cols, cell, apply, overwrite, f.get("fill") === "on");
      const rep: Report = { at: new Date().toISOString(), target, file: file.name, applied: apply, counts, rows: rows.slice(0, 3000) };
      await db.insert(settings).values({ key: `fifa_import:${u.id}`, value: JSON.stringify(rep) }).onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(rep) } });
      if (apply) await audit(u, "استيراد بيانات FIFA Connect للاعبين", "FifaImport", 0, { file: file.name, ...applied });
      return apply ? `تم الحفظ: ${applied.fifa} رقم FIFA ID، و${applied.fields} بيان ناقص` : `اكتمل الفحص — راجع التقرير (التغييرات والملاحظات لكل لاعب) ثم اضغط «حفظ»`;
    }
    const ents = await entities(target);
    const idx = new Map<string, Entity[]>();
    for (const e of ents) for (const k of e.keys) idx.set(k, [...(idx.get(k) ?? []), e]);
    const byFifa = new Map(ents.filter((e) => e.fifaId).map((e) => [e.fifaId!, e]));
    const rows: ReportRow[] = [];
    const toSet: { e: Entity; fifa: string; over: boolean; ri: number }[] = [];
    const seen = new Set<string>();
    for (let r = hdr + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const nm = (cols.name >= 0 ? String(cell(row, cols.name) ?? "") : [cell(row, cols.first), cell(row, cols.last)].filter(Boolean).join(" ")).trim();
      const fifa = cleanFifaId(cell(row, cols.fifa));
      if (!nm && !fifa) continue;
      if (!fifa) { rows.push({ row: r, name: nm, fifa: null, result: "NO_ID" }); continue; }
      const dob = cellDate(cell(row, cols.dob));
      const nid = String(cell(row, cols.nid) ?? "").trim(), pass = String(cell(row, cols.pass) ?? "").trim().toUpperCase();
      const keys: string[] = [];
      const ma = String(cell(row, cols.ma) ?? "").trim().toUpperCase();
      if (ma) keys.push(`ma:${ma}`);
      if (nid) keys.push(`nid:${nid}`);
      if (pass) keys.push(`pass:${pass}`);
      if (nm && dob) keys.push(`nd:${normName(nm)}|${dob}`);
      if (cols.first >= 0 && cols.last >= 0 && dob) keys.push(`nd:${normName(`${cell(row, cols.last) ?? ""} ${cell(row, cols.first) ?? ""}`)}|${dob}`);
      if (nm) keys.push(`n:${normName(nm)}`);
      let hit: Entity | null = null, amb = false;
      for (const k of keys) {
        const c = idx.get(k);
        if (!c?.length) continue;
        if (c.length === 1) { hit = c[0]; amb = false; break; }
        amb = true;
      }
      if (!hit) { rows.push({ row: r, name: nm, fifa, result: amb ? "AMBIGUOUS" : "NOT_FOUND" }); continue; }
      const base = { row: r, name: nm, fifa, match: hit.label, href: HREF[target](hit.ids[0]) };
      const other = byFifa.get(fifa);
      if (hit.fifaId === fifa) { rows.push({ ...base, result: "SAME" }); continue; }
      if ((other && other !== hit) || seen.has(fifa)) { rows.push({ ...base, result: "TAKEN" }); continue; }
      seen.add(fifa);
      if (hit.fifaId) { rows.push({ ...base, result: "CONFLICT" }); if (overwrite) toSet.push({ e: hit, fifa, over: true, ri: rows.length - 1 }); continue; }
      if (toSet.some((x) => x.e === hit)) { rows.push({ ...base, result: "AMBIGUOUS" }); continue; }
      rows.push({ ...base, result: "NEW" });
      toSet.push({ e: hit, fifa, over: false, ri: rows.length - 1 });
    }
    if (apply && toSet.length) {
      const tbl = { players, staff, officials, clubs }[target];
      await db.transaction(async (tx) => {
        for (const s of toSet) await tx.update(tbl).set({ fifaId: s.fifa } as never).where(inArray(tbl.id, s.e.ids));
      });
      for (const t of toSet) rows[t.ri].result = t.over ? "OVERWRITTEN" : "SET";
      await audit(u, "استيراد أرقام FIFA ID", "FifaImport", 0, { target, file: file.name, set: toSet.length });
    }
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.result] = (counts[r.result] ?? 0) + 1;
    const rep: Report = { at: new Date().toISOString(), target, file: file.name, applied: apply, counts, rows: rows.slice(0, 3000) };
    const key = `fifa_import:${u.id}`;
    await db.insert(settings).values({ key, value: JSON.stringify(rep) }).onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(rep) } });
    return apply ? `تم الحفظ: ${toSet.length} رقم FIFA ID` : `اكتمل الفحص: ${counts.NEW ?? 0} جاهز للإضافة — راجع التقرير ثم اضغط «حفظ الأرقام»`;
  });
}

/**
 * اللاعبون: مطابقة بـ FIFA ID ثم رقم البطاقة (MA ID) ثم الرقم الوطني/الجواز ثم (الاسم الأول + اللقب + سنة الميلاد).
 * لا يُضاف أي لاعب. عند «إكمال البيانات» تُملأ الحقول الفارغة فقط (البطاقة، الرقم الوطني، الجواز) —
 * وأي اختلاف مع ما في المنظومة يُذكر في التقرير ولا يُستبدل.
 */
async function playersImport(
  ws: import("exceljs").Worksheet, hdr: number, cols: ReturnType<typeof detectCols>,
  cell: (row: import("exceljs").Row, i: number) => unknown, apply: boolean, overwrite: boolean, fill: boolean,
) {
  const season = await getCurrentSeason();
  const ps = await db.select({ id: players.id, n: players.fullName, en: players.fullNameEn, nid: players.nationalId, pass: players.passportNo, card: players.cardNo, dob: players.dateOfBirth, nat: players.nationality, f: players.fifaId }).from(players);
  const regs = season ? await db.select({ pid: registrations.playerId, club: clubs.name }).from(registrations).innerJoin(clubs, eq(clubs.id, registrations.clubId))
    .where(and(eq(registrations.seasonId, season.id), inArray(registrations.status, ["APPROVED", "SUBMITTED", "NEEDS_CORRECTION", "DRAFT"]))) : [];
  const clubOf = new Map(regs.map((r) => [r.pid, r.club]));
  type P = (typeof ps)[number];
  const idx = new Map<string, P[]>();
  const add = (k: string, p: P) => idx.set(k, [...(idx.get(k) ?? []), p]);
  const fl = (n: string | null, y: string | number) => { const t = nameTokens(n); return t.length >= 2 ? `fl:${t[0]}|${t[t.length - 1]}|${y}` : null; };
  for (const p of ps) {
    if (p.f) add(`f:${p.f.toUpperCase()}`, p);
    if (p.card) add(`ma:${p.card.trim().toUpperCase()}`, p);
    if (p.nid) add(`doc:${p.nid.trim()}`, p);
    if (p.pass) add(`doc:${p.pass.trim().toUpperCase()}`, p);
    const y = p.dob?.slice(0, 4);
    for (const n of [p.n, p.en]) { const k = n && y ? fl(n, y) : null; if (k) add(k, p); }
  }
  // قراءة الملف أولًا لكشف أخطائه الداخلية (رقم واحد لأشخاص مختلفين، تكرار الشخص)
  type Row = { r: number; name: string; first: string; last: string; fifa: string | null; ma: string; doc: ReturnType<typeof classifyDoc>; year: number | null; nat: string };
  const rowsIn: Row[] = [];
  for (let r = hdr + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const first = String(cell(row, cols.first) ?? "").trim(), last = String(cell(row, cols.last) ?? "").trim();
    const full = cols.name >= 0 ? String(cell(row, cols.name) ?? "").trim() : "";
    // الاسم الأول قد يحمل الاسم الكامل واللقب مكررًا في عمود اللقب
    const name = full || (first && last && nameTokens(first).at(-1) === nameTokens(last).at(-1) ? first : [first, last].filter(Boolean).join(" "));
    const fifa = cleanFifaId(cell(row, cols.fifa));
    if (!name && !fifa) continue;
    const yRaw = String(cell(row, cols.dob) ?? "").trim();
    const year = /^\d{4}$/.test(yRaw) ? Number(yRaw) : Number(cellDate(cell(row, cols.dob))?.slice(0, 4)) || null;
    const docRaw = cols.nid >= 0 ? cell(row, cols.nid) : cell(row, cols.pass);
    rowsIn.push({ r, name, first: first || name, last: last || name, fifa, ma: String(cell(row, cols.ma) ?? "").trim().toUpperCase(), doc: classifyDoc(docRaw), year, nat: String(cell(row, cols.nat) ?? "").trim() });
  }
  const personKey = (x: Row) => `${[...nameTokens(x.name)].sort().join(" ")}|${x.year}`;
  const byDoc = new Map<string, Row[]>(), byPerson = new Map<string, Row[]>();
  for (const x of rowsIn) {
    if (x.doc.kind === "NID" || x.doc.kind === "PASS") byDoc.set(x.doc.value, [...(byDoc.get(x.doc.value) ?? []), x]);
    byPerson.set(personKey(x), [...(byPerson.get(personKey(x)) ?? []), x]);
  }
  const out: ReportRow[] = [];
  const usedFifa = new Set<string>(), usedCard = new Set<string>(), usedDoc = new Set<string>();
  const sets: { id: number; v: Record<string, string> }[] = [];
  let nFifa = 0, nFields = 0;
  const taken = (k: string, id: number) => (idx.get(k) ?? []).some((p) => p.id !== id);
  for (const x of rowsIn) {
    const issues: string[] = [], changes: string[] = [];
    // أخطاء في ملف FIFA Connect نفسه
    if (x.doc.kind === "BAD") issues.push(`FIFA: ${x.doc.why} — ${x.doc.value}`);
    if (x.doc.kind === "NID" && x.year && nidYear(x.doc.value) !== x.year) issues.push(`FIFA: سنة الميلاد ${x.year} لا توافق الرقم الوطني (${nidYear(x.doc.value)})`);
    const sameDoc = (byDoc.get(x.doc.value) ?? []).filter((o) => o !== x && personKey(o) !== personKey(x));
    if (sameDoc.length) issues.push(`FIFA: الرقم ${x.doc.value} مسجّل أيضًا لـ ${sameDoc.map((o) => `«${o.name}» (سطر ${o.r})`).join("، ")}`);
    const dupes = (byPerson.get(personKey(x)) ?? []).filter((o) => o !== x);
    if (dupes.length) issues.push(`FIFA: الشخص مكرر في الملف (سطر ${dupes.map((o) => o.r).join("، ")})`);
    // المطابقة
    const keys = [x.fifa ? `f:${x.fifa}` : null, x.ma ? `ma:${x.ma}` : null, x.doc.kind === "NID" || x.doc.kind === "PASS" ? `doc:${x.doc.value}` : null,
      x.year ? fl(`${x.first} ${x.last}`, x.year) : null, x.year ? fl(x.name, x.year) : null].filter(Boolean) as string[];
    let hit: P | null = null, amb = false, via = "";
    for (const k of keys) { const c = idx.get(k); if (!c?.length) continue; if (c.length === 1) { hit = c[0]; via = k.split(":")[0]; amb = false; break; } amb = true; }
    if (!hit) { out.push({ row: x.r, name: x.name, fifa: x.fifa, result: amb ? "AMBIGUOUS" : x.fifa ? "NOT_FOUND" : "NO_ID", issues }); continue; }
    const base = { row: x.r, name: x.name, fifa: x.fifa, match: hit.n, href: `/registration/players/${hit.id}`, club: clubOf.get(hit.id) ?? "بلا قيد في الموسم الحالي" };
    // مقارنة البيانات
    const y = hit.dob?.slice(0, 4);
    if (x.year && y && Number(y) !== x.year) issues.push(`سنة الميلاد: المنظومة ${y} — FIFA ${x.year}`);
    if (x.nat && hit.nat && !sameNat(hit.nat, natFromCountry(x.nat))) issues.push(`الجنسية: المنظومة ${hit.nat} — FIFA ${x.nat}`);
    if (via !== "fl") { const t = nameTokens(hit.n), ft = nameTokens(`${x.first} ${x.last}`); if (!(t.includes(ft[0]) && t.includes(ft[ft.length - 1]))) issues.push(`الاسم مختلف: المنظومة «${hit.n}»`); }
    const v: Record<string, string> = {};
    if (x.ma) {
      // رقم بطاقة بصيغة خاطئة في المنظومة (مثل M00000286) يُصحَّح من FIFA Connect
      const badCard = !!hit.card && !CARD_RE.test(hit.card.trim()) && CARD_RE.test(x.ma);
      if (!hit.card || badCard) { if (taken(`ma:${x.ma}`, hit.id) || usedCard.has(x.ma)) issues.push(`رقم البطاقة ${x.ma} مسجّل للاعب آخر`); else { v.cardNo = x.ma; usedCard.add(x.ma); changes.push(badCard ? `تصحيح رقم البطاقة ${hit.card} ← ${x.ma}` : `رقم البطاقة ← ${x.ma}`); } }
      else if (hit.card.toUpperCase() !== x.ma) issues.push(`رقم البطاقة: المنظومة ${hit.card} — FIFA ${x.ma}`);
    }
    if ((x.doc.kind === "NID" || x.doc.kind === "PASS") && !sameDoc.length) {
      const fld = x.doc.kind === "NID" ? "nationalId" : "passportNo", cur = x.doc.kind === "NID" ? hit.nid : hit.pass, lbl = x.doc.kind === "NID" ? "الرقم الوطني" : "رقم الجواز";
      // رقم وطني بصيغة خاطئة في المنظومة (ليس 12 خانة) يُصحَّح من FIFA Connect
      const badCur = x.doc.kind === "NID" && !!cur && !/^[12]\d{11}$/.test(cur.trim());
      if (!cur || badCur) { if (taken(`doc:${x.doc.value}`, hit.id) || usedDoc.has(x.doc.value)) issues.push(`${lbl} ${x.doc.value} مسجّل للاعب آخر`); else { v[fld] = x.doc.value; usedDoc.add(x.doc.value); changes.push(badCur ? `تصحيح ${lbl} ${cur} ← ${x.doc.value}` : `${lbl} ← ${x.doc.value}`); } }
      else if (cur.trim().toUpperCase() !== x.doc.value) issues.push(`${lbl}: المنظومة ${cur} — FIFA ${x.doc.value}`);
    }
    let result = "SAME";
    if (x.fifa) {
      if (hit.f?.toUpperCase() === x.fifa) result = "SAME";
      else if (taken(`f:${x.fifa}`, hit.id) || usedFifa.has(x.fifa)) result = "TAKEN";
      else if (hit.f && !overwrite) result = "CONFLICT";
      else { v.fifaId = x.fifa; usedFifa.add(x.fifa); result = hit.f ? "CONFLICT" : "NEW"; changes.unshift(`FIFA ID ← ${x.fifa}`); }
    } else result = "NO_ID";
    // الحقول الأخرى تُملأ فقط عند اختيار «إكمال البيانات»
    const write: Record<string, string> = {};
    if (v.fifaId) write.fifaId = v.fifaId;
    if (fill) for (const k of ["cardNo", "nationalId", "passportNo"]) if (v[k]) write[k] = v[k];
    if (Object.keys(write).length) sets.push({ id: hit.id, v: write });
    out.push({ ...base, result, changes: fill ? changes : changes.filter((c) => c.startsWith("FIFA")), issues, pending: fill ? undefined : changes.filter((c) => !c.startsWith("FIFA")) });
  }
  if (apply && sets.length) {
    await db.transaction(async (tx) => { for (const s of sets) await tx.update(players).set({ ...s.v, updatedAt: new Date() } as never).where(eq(players.id, s.id)); });
    nFifa = sets.filter((s) => s.v.fifaId).length; nFields = sets.reduce((a, s) => a + Object.keys(s.v).filter((k) => k !== "fifaId").length, 0);
    for (const o of out) { if (o.result === "NEW") o.result = "SET"; else if (o.result === "CONFLICT" && overwrite && o.changes?.some((c) => c.startsWith("FIFA"))) o.result = "OVERWRITTEN"; }
  }
  // النادي: الأكثر تكرارًا بين المطابَقين، ومن قيده في نادٍ آخر يُنبَّه عليه
  const tally = new Map<string, number>();
  for (const o of out) if (o.club) tally.set(o.club, (tally.get(o.club) ?? 0) + 1);
  const main = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  for (const o of out) if (o.club && main && o.club !== main) o.issues = [...(o.issues ?? []), `مقيّد في المنظومة لدى ${o.club} (أغلب لاعبي الملف في ${main})`];
  const counts: Record<string, number> = {};
  for (const o of out) counts[o.result] = (counts[o.result] ?? 0) + 1;
  counts.ISSUES = out.filter((o) => o.issues?.length).length;
  return { rows: out, counts, applied: { fifa: nFifa, fields: nFields, club: main ?? "" } };
}

/** تعديل رقم FIFA ID يدويًا لشخص أو نادٍ */
export async function setFifaId(f: FormData) {
  const u = await requireUser("reg.edit");
  const target = String(f.get("target")) as Target, id = int(f, "id")!;
  const back = String(f.get("back") ?? "/registration/fifa-ids");
  await attempt(back, async () => {
    const raw = str(f, "fifaId");
    const fifa = raw ? cleanFifaId(raw) : null;
    if (raw && !fifa) throw new UserError("رقم FIFA ID غير صحيح (حروف وأرقام إنجليزية فقط)");
    const tbl = { players, staff, officials, clubs }[target];
    if (!tbl) throw new UserError("نوع غير صحيح");
    if (fifa) {
      const [dup] = await db.select({ id: tbl.id }).from(tbl).where(eq(tbl.fifaId, fifa)).limit(1);
      if (dup && dup.id !== id && target !== "staff") throw new UserError("هذا الرقم مسجّل لسجل آخر");
    }
    await db.update(tbl).set({ fifaId: fifa } as never).where(eq(tbl.id, id));
    await audit(u, "تعديل رقم FIFA ID", target, id, fifa);
    return fifa ? `حُفظ رقم FIFA ID: ${fifa}` : "حُذف رقم FIFA ID";
  });
}
