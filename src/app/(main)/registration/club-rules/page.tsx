import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { clubs } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { scopeOf, clubIn } from "@/lib/scope";
import { getSetting } from "@/lib/registration";
import { fileUrl } from "@/lib/storage";
import { fmtDateTime } from "@/lib/util";
import { PageHead, Flash, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { reviewInternalReg } from "./actions";

const ST: Record<string, [string, string]> = { PENDING: ["بانتظار الاعتماد", "amber"], APPROVED: ["معتمدة", "green"], REJECTED: ["مرفوضة", "red"] };

/** م82: اللوائح الداخلية للأندية — تُعتمد من لجنة القيد قبل قيد اللاعبين */
export default async function ClubRules({ searchParams }: { searchParams: SP }) {
  const u = await requireUser("reg.view");
  const sp = await searchParams;
  const sc = await scopeOf(u);
  const req = (await getSetting("require_internal_reg", "0")) === "1";
  const cl = await db.select().from(clubs).where(and(eq(clubs.isActive, true), clubIn(sc, clubs.id))).orderBy(clubs.name);
  const order = (s: string | null) => (s === "PENDING" ? 0 : s === "REJECTED" ? 1 : s === "APPROVED" ? 3 : 2);
  cl.sort((a, b) => order(a.internalRegStatus) - order(b.internalRegStatus));
  const can = u.can("reg.edit");
  const n = (s: string | null) => cl.filter((c) => c.internalRegStatus === s).length;
  return (
    <>
      <PageHead title="اللوائح الداخلية للأندية" sub="المادة 82: يُشترط اعتماد اللائحة الداخلية للنادي من اللجنة قبل قيد لاعبيه" />
      <Flash sp={sp} />
      <div className={`alert ${req ? "info" : "warn"}`}>{req ? "الشرط مفعّل: لا تُرسل طلبات قيد نادٍ لائحته غير معتمدة." : "الشرط غير مفعّل حاليًا — تُستقبل اللوائح وتُعتمد دون منع القيد. يُفعّل من إعدادات القيد."}
        {" "}معتمدة {n("APPROVED")} — بانتظار {n("PENDING")} — مرفوضة {n("REJECTED")} — لم تُرفع {n(null)}</div>
      <div className="card table-wrap">
        <table className="t"><thead><tr><th>النادي</th><th>الحالة</th><th>الملف</th>{can && <th>القرار</th>}</tr></thead>
          <tbody>{cl.map((c) => (
            <tr key={c.id}>
              <td><strong>{c.name}</strong></td>
              <td>{c.internalRegStatus ? <span className={`b b-${ST[c.internalRegStatus][1]}`}>{ST[c.internalRegStatus][0]}</span> : <span className="muted">لم تُرفع</span>}
                {c.internalRegNote && <div className="muted" style={{ fontSize: ".8rem" }}>{c.internalRegNote}</div>}</td>
              <td>{c.internalRegKey ? <><a href={fileUrl(c.internalRegKey)!} target="_blank" rel="noreferrer">📄 فتح اللائحة</a> <span className="muted" style={{ fontSize: ".75rem" }}>{fmtDateTime(c.internalRegAt)}</span></> : "—"}</td>
              {can && <td>{c.internalRegKey && c.internalRegStatus !== "APPROVED" && (
                <div className="row" style={{ gap: ".3rem" }}>
                  <form action={reviewInternalReg}><input type="hidden" name="clubId" value={c.id} /><input type="hidden" name="decision" value="approve" /><Submit className="btn btn-sm btn-primary">اعتماد</Submit></form>
                  <form action={reviewInternalReg} className="row" style={{ gap: ".3rem" }}><input type="hidden" name="clubId" value={c.id} /><input type="hidden" name="decision" value="reject" />
                    <input type="text" name="note" placeholder="سبب الرفض" required style={{ width: 160 }} /><Submit className="btn btn-sm btn-ghost">رفض</Submit></form>
                </div>)}</td>}
            </tr>))}</tbody></table>
      </div>
    </>
  );
}
