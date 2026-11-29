import Link from "next/link";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { dataNotes } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { scopeOf } from "@/lib/scope";
import { runChecks } from "@/lib/dataChecks";
import { fmtDateTime } from "@/lib/util";
import { PageHead, Flash, Field, Empty, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { addNote, resolveNote, reopenNote } from "./actions";

export const metadata = { title: "ملاحظات البيانات" };
const LEVEL = { high: ["عاجل", "b-red"], mid: ["مهم", "b-amber"], low: ["تحسين", "b-gray"] } as const;

/** لوحة ملاحظات البيانات: ما يحتاج تصحيحًا لدى لجنة القيد ولجنة المسابقات — فحوصات حيّة + ملاحظات مسجّلة (من إدخال القرارات أو يدوية) */
export default async function DataNotes({ searchParams }: { searchParams: SP }) {
  const u = await requireUser();
  const sp = await searchParams;
  const tabs = [...(u.can("reg.view") ? (["REG"] as const) : []), ...(u.can("comp.view") ? (["COMP"] as const) : []), ...(u.can("ref.view") ? (["REF"] as const) : [])];
  if (!tabs.length) return <Empty>غير مصرح</Empty>;
  const tab = (tabs as readonly string[]).includes(sp.tab ?? "") ? (sp.tab as "REG" | "COMP" | "REF") : tabs[0];
  const sc = await scopeOf(u);
  const checks = (await runChecks(tab, sc)).filter((c) => c.items.length);
  const closed = !!sp.closed;
  const notes = await db.select().from(dataNotes).where(and(eq(dataNotes.scope, tab), eq(dataNotes.status, closed ? "RESOLVED" : "OPEN"))).orderBy(desc(dataNotes.id)).limit(300)
    .then((r) => (sc ? r.filter((n) => n.clubId && sc.clubIds.includes(n.clubId)) : r)); // مدير الدرجة يرى ملاحظات أندية درجته فقط
  const canClose = tab === "REG" ? u.can("reg.edit") : tab === "REF" ? u.can("ref.manage") : u.can("comp.manage");
  const total = checks.reduce((a, c) => a + c.items.length, 0) + (closed ? 0 : notes.length);
  return (
    <>
      <PageHead title="📋 ملاحظات البيانات" sub="ما يحتاج تصحيحًا أو متابعة — الفحوصات تتحدث تلقائيًا وتختفي الملاحظة بمجرد تصحيح البيانات" />
      <Flash sp={sp} />
      <div className="tabs">
        {tabs.map((t) => <Link key={t} className={`tab ${tab === t ? "active" : ""}`} href={`?tab=${t}`}>{t === "REG" ? "لجنة القيد" : t === "REF" ? "لجنة الحكام" : "لجنة المسابقات"}</Link>)}
      </div>
      {total === 0 && <div className="alert ok">✓ لا توجد ملاحظات مفتوحة</div>}

      <div className="card">
        <div className="card-head"><h2>📌 ملاحظات مسجّلة {closed ? "(مغلقة)" : `(${notes.length})`}</h2>
          <Link className="btn btn-sm btn-light" href={closed ? `?tab=${tab}` : `?tab=${tab}&closed=1`}>{closed ? "عرض المفتوحة" : "عرض المغلقة"}</Link></div>
        <p className="muted" style={{ fontSize: ".85rem", marginTop: 0 }}>تُضاف تلقائيًا عند إدخال قرارات لجنة المسابقات (لاعب لم يُعثر عليه، رقم بطاقة مختلف...) أو يضيفها الموظفون. تُغلق بعد المعالجة.</p>
        {notes.length === 0 ? <Empty>لا توجد ملاحظات</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>الملاحظة</th><th>المصدر</th><th>التاريخ</th><th></th></tr></thead>
            <tbody>{notes.map((n) => (
              <tr key={n.id}>
                <td><strong>{n.link ? <Link href={n.link}>{n.title}</Link> : n.title}</strong>{n.body && <div className="muted" style={{ fontSize: ".85rem" }}>{n.body}</div>}
                  {n.status === "RESOLVED" && <div className="muted" style={{ fontSize: ".78rem" }}>✓ أغلقها {n.resolvedBy} — {fmtDateTime(n.resolvedAt)}{n.resolveNote ? `: ${n.resolveNote}` : ""}</div>}</td>
                <td style={{ fontSize: ".82rem" }}>{n.source ?? "—"}<div className="muted">{n.createdBy}</div></td>
                <td style={{ fontSize: ".8rem" }}>{fmtDateTime(n.createdAt)}</td>
                <td>{n.status === "OPEN" ? ((canClose || n.createdBy === u.fullName) && (
                  <form action={resolveNote} className="row" style={{ gap: 4, flexWrap: "nowrap" }}><input type="hidden" name="id" value={n.id} /><input type="text" name="note" placeholder="ما الذي عُمل؟" style={{ width: 130 }} /><Submit className="btn btn-sm btn-primary">✓ تمت المعالجة</Submit></form>))
                  : <form action={reopenNote}><input type="hidden" name="id" value={n.id} /><Submit className="btn btn-sm btn-ghost">إعادة فتح</Submit></form>}</td>
              </tr>))}</tbody>
          </table></div>)}
        {!closed && (
          <details className="mt"><summary>+ إضافة ملاحظة</summary>
            <form action={addNote} className="form f2 mt">
              <input type="hidden" name="scope" value={tab} />
              <Field label="العنوان" full><input type="text" name="title" required placeholder="مثال: تصحيح رقم بطاقة اللاعب فلان (نادي ...)" /></Field>
              <Field label="التفاصيل" full><textarea name="body" rows={2} /></Field>
              <Field label="رابط داخل المنظومة (اختياري)" hint="مثل /registration/players/123"><input type="text" name="link" dir="ltr" /></Field>
              <div className="full"><Submit>إضافة</Submit></div>
            </form>
          </details>)}
      </div>

      {checks.map((c) => (
        <details key={c.key} className="card" open={c.level === "high"}>
          <summary style={{ cursor: "pointer" }}><span className={`b ${LEVEL[c.level][1]}`}>{LEVEL[c.level][0]}</span> <strong>{c.title}</strong> <span className="b b-blue">{c.items.length}</span></summary>
          <p className="muted" style={{ fontSize: ".85rem" }}>{c.hint}</p>
          <div className="table-wrap"><table className="t">
            <tbody>{c.items.slice(0, sp.all === c.key ? 2000 : 50).map((i, k) => (
              <tr key={k}><td><Link href={i.link}>{i.title}</Link></td><td>{i.club ?? ""}</td><td style={{ fontSize: ".85rem" }}>{i.detail ?? ""}</td></tr>))}</tbody>
          </table></div>
          {c.items.length > 50 && sp.all !== c.key && <p><Link href={`?tab=${tab}&all=${c.key}`}>عرض الكل ({c.items.length})</Link></p>}
        </details>
      ))}
    </>
  );
}
