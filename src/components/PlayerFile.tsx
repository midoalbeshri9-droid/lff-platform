import Link from "next/link";
import { fileUrl } from "@/lib/storage";
import { fmtDateTime } from "@/lib/util";
import { SLOT_STATE, type SlotState } from "@/lib/playerFile";
import { Submit } from "@/components/Client";
import type { registrationDocuments, contracts } from "@/db/schema";

type D = typeof registrationDocuments.$inferSelect;
type Row = { slot: string; label: string; required: boolean; state: SlotState; doc?: D; contract?: (typeof contracts.$inferSelect) | null };
type Act = (f: FormData) => Promise<void>;

const Badge = ({ s }: { s: SlotState }) => <span className={`b b-${SLOT_STATE[s][1]}`}>{SLOT_STATE[s][0]}</span>;
const FileLink = ({ d, name }: { d: D; name?: string }) => (
  <a href={fileUrl(d.fileKey)!} target="_blank" rel="noreferrer" style={{ fontSize: ".85rem" }}>{d.mime.startsWith("image/") ? "🖼" : "📄"} {d.label || name || d.originalName}</a>
);

/**
 * «ملف اللاعب»: خانات المستندات الثابتة (الصورة، الجواز، الكشف الطبي، العقد الإلكتروني، ITC) ومستندات أخرى.
 * mode=club: النادي يرفع ويحذف غير المقبول ويكتب العقد — mode=reg: لجنة القيد ترفع (مقبولًا) وتقبل وترفض.
 */
export function PlayerFileCard({ mode, regId, playerId, photoKey, fromAbroad, rows, others, missing, canEdit, upload, remove, review, toggleAbroad, createContract, names = {} }: {
  mode: "club" | "reg"; regId: number; playerId: number; photoKey: string | null; fromAbroad: boolean;
  rows: Row[]; others: D[]; missing: number; canEdit: boolean;
  upload: Act; remove?: Act; review?: Act; toggleAbroad?: Act; createContract?: Act; names?: Record<number, string>;
}) {
  const hidden = <><input type="hidden" name="regId" value={regId} /><input type="hidden" name="playerId" value={playerId} /></>;
  const contractHref = (id: number) => (mode === "club" ? `/club/contracts/${id}` : `/registration/contracts/${id}`);
  const Up = ({ slot, label }: { slot: string; label?: boolean }) => (
    <form action={upload} className="row" style={{ gap: ".4rem", alignItems: "center", flexWrap: "wrap" }}>
      {hidden}<input type="hidden" name="slot" value={slot} />
      {label && <input type="text" name="label" placeholder="اسم المستند" required style={{ width: 170 }} />}
      <input type="file" name="file" required accept={slot === "PHOTO" ? "image/jpeg,image/png,image/webp" : "application/pdf,image/jpeg,image/png,image/webp"} style={{ maxWidth: 220 }} />
      <Submit className="btn btn-sm btn-light">رفع</Submit>
    </form>
  );
  const Review = ({ d }: { d: D }) => review && d.status !== "APPROVED" ? (
    <div className="row" style={{ gap: ".3rem", marginTop: ".3rem" }}>
      <form action={review}>{hidden}<input type="hidden" name="docId" value={d.id} /><input type="hidden" name="decision" value="approve" /><Submit className="btn btn-sm btn-primary">قبول</Submit></form>
      <form action={review} className="row" style={{ gap: ".3rem" }}>{hidden}<input type="hidden" name="docId" value={d.id} /><input type="hidden" name="decision" value="reject" />
        <input type="text" name="reason" placeholder="سبب الرفض" required style={{ width: 150 }} /><Submit className="btn btn-sm btn-ghost">رفض</Submit></form>
    </div>
  ) : null;
  const Del = ({ d }: { d: D }) => remove && canEdit && d.status !== "APPROVED" ? (
    <form action={remove} style={{ display: "inline" }}>{hidden}<input type="hidden" name="docId" value={d.id} /><Submit className="btn btn-sm btn-ghost" confirm="حذف هذا الملف؟">حذف</Submit></form>
  ) : null;
  return (
    <div className="card" id="file">
      <div className="card-head"><h2>📁 ملف اللاعب</h2>{missing ? <span className="b b-red">ناقص {missing}</span> : rows.some((r) => r.required && r.state === "PENDING") ? <span className="b b-amber">مكتمل — بانتظار مراجعة اللجنة</span> : <span className="b b-green">مكتمل ✓</span>}</div>
      <div className="table-wrap"><table className="t no-num">
        <thead><tr><th>المستند</th><th>الحالة</th><th>الملف</th><th></th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.slot}>
            <td><strong>{r.label}</strong>{r.required ? " *" : ""}
              {r.slot === "ITC" && (
                <div style={{ fontSize: ".8rem" }}>
                  {toggleAbroad && canEdit ? (
                    <form action={toggleAbroad}>{hidden}<input type="hidden" name="v" value={fromAbroad ? "0" : "1"} />
                      <Submit className="btn btn-sm btn-ghost">{fromAbroad ? "☑ قادم من خارج ليبيا" : "☐ قادم من خارج ليبيا"}</Submit></form>
                  ) : <span className="muted">{fromAbroad ? "قادم من خارج ليبيا" : "مطلوبة فقط للقادم من خارج ليبيا"}</span>}
                </div>)}</td>
            <td><Badge s={r.state} />{r.doc?.status === "REJECTED" && r.doc.rejectionReason && <div className="danger-text" style={{ fontSize: ".8rem" }}>{r.doc.rejectionReason}</div>}</td>
            <td>
              {r.slot === "PHOTO" && photoKey && <img src={fileUrl(photoKey)!} alt="" style={{ height: 60, borderRadius: 6 }} />}
              {r.doc && <><FileLink d={r.doc} /> <span className="muted" style={{ fontSize: ".75rem" }}>{r.doc.uploadedBy} — {fmtDateTime(r.doc.uploadedAt)}</span> <Del d={r.doc} /><Review d={r.doc} /></>}
              {r.slot === "CONTRACT" && r.contract && <Link href={contractHref(r.contract.id)}>فتح العقد ←</Link>}
            </td>
            <td style={{ minWidth: 300 }}>
              {canEdit && r.slot === "CONTRACT" && r.state !== "APPROVED" && r.state !== "PENDING" && r.state !== "NA" && mode === "club" && (
                r.contract ? <Link className="btn btn-sm btn-primary" href={contractHref(r.contract.id)}>✍ إكمال العقد الإلكتروني</Link>
                  : createContract && <form action={createContract}><input type="hidden" name="regId" value={regId} /><Submit className="btn btn-sm btn-primary">✍ كتابة العقد إلكترونيًا</Submit></form>)}
              {canEdit && r.slot === "PHOTO" && (!photoKey || mode === "reg") && <Up slot="PHOTO" />}
              {canEdit && !["PHOTO", "CONTRACT"].includes(r.slot) && r.state !== "APPROVED" && r.state !== "NA" && <Up slot={r.slot} />}
              {canEdit && r.slot === "ITC" && r.state === "NA" && <span className="muted" style={{ fontSize: ".8rem" }}>غير مطلوبة</span>}
            </td>
          </tr>))}</tbody>
      </table></div>
      <h3 style={{ marginBottom: ".4rem" }}>مستندات أخرى ({others.length})</h3>
      {others.length > 0 && (
        <table className="t no-num"><tbody>{others.map((d) => (
          <tr key={d.id}><td><FileLink d={d} name={names[d.documentTypeId]} /></td><td><span className={`b b-${SLOT_STATE[d.status as SlotState][1]}`}>{SLOT_STATE[d.status as SlotState][0]}</span>{d.rejectionReason && <div className="danger-text" style={{ fontSize: ".8rem" }}>{d.rejectionReason}</div>}</td>
            <td style={{ fontSize: ".8rem" }} className="muted">{d.uploadedBy} — {fmtDateTime(d.uploadedAt)}</td><td><Del d={d} /><Review d={d} /></td></tr>))}</tbody></table>
      )}
      {canEdit && <div className="mt"><strong style={{ fontSize: ".9rem" }}>+ إضافة مستند آخر</strong><Up slot="OTHER" label /></div>}
      {mode === "club" && <p className="muted" style={{ fontSize: ".82rem", marginBottom: 0 }}>المستندات المرفوعة تُراجعها لجنة القيد. يمكن حذف الملف واستبداله ما لم يُقبل.</p>}
    </div>
  );
}
