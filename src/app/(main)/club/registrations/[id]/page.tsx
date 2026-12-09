import { notFound } from "next/navigation";
import { defectWhere } from "@/lib/regDefects";
import { regulationIssues } from "@/lib/regulation";
import { requireClubUser } from "@/lib/auth";
import { loadRegistration } from "@/lib/regview";
import { lastApproved, openWindow } from "@/lib/registration";
import { fileUrl } from "@/lib/storage";
import { fmtDateTime } from "@/lib/util";
import { PageHead, Flash, Field, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { PlayerFields } from "@/components/PlayerForm";
import { RegSummary, Timeline, DocStatusBadge, docMissing } from "@/components/RegParts";
import { updateDraft, uploadDocument, deleteDocument, submitRequest, cancelRequest, saveRegBasis } from "../../actions";
import { asc, ne } from "drizzle-orm";
import { db } from "@/db";
import { clubs } from "@/db/schema";
import { RegBasisFields } from "@/components/RegBasis";
import { BasisSummary } from "@/components/RegParts";
import { needsBasis, basisMissing } from "@/lib/regbasis";
import { ContractBrief } from "@/components/EContract";
import { createContract } from "../../contracts/actions";
import { contractRequired, originHours, originDue, leftText } from "@/lib/registration";
import { medicalMonths, medicalExpiry, freeShirt } from "@/lib/regchecks";
import { today } from "@/lib/util";
import { missingForSubmit, runningContract } from "@/lib/contracts";

export default async function ClubReg({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const u = await requireClubUser("club.view");
  const { id } = await params;
  const sp = await searchParams;
  const x = await loadRegistration(Number(id));
  if (!x || x.r.clubId !== u.clubId) notFound();
  const { r, p } = x;
  const editable = (r.status === "DRAFT" || r.status === "NEEDS_CORRECTION") && u.can("club.edit");
  const limited = !(p.createdByClubId === u.clubId && !(await lastApproved(p.id)));
  const missing = docMissing(x);
  const win = await openWindow(r.seasonId, u.clubId);
  const running = !x.contract || x.contract.status === "TERMINATED" ? await runningContract(p.id, u.clubId) : null;
  const cMiss = running ? [] : x.contract ? missingForSubmit(x.contract) : ["العقد لم يُكتب بعد"];
  const months = await medicalMonths();
  const mexp = medicalExpiry(p.medicalExamDate, months);
  const medical = { months, expiry: mexp, expired: !!mexp && mexp < today() };
  const free = editable && !r.shirtNumber ? await freeShirt(u.clubId, r.seasonId, r.categoryId, r.id) : null;
  const oDue = r.originResponse === "PENDING" && r.status === "SUBMITTED" ? originDue(r, await originHours()) : null;
  const nb = needsBasis(p.professionalLevel, r.type);
  const bMiss = nb ? basisMissing(r) : [];
  const clubList = editable && nb ? await db.select({ id: clubs.id, name: clubs.name }).from(clubs).where(ne(clubs.id, u.clubId)).orderBy(asc(clubs.name)) : [];
  const fixedFrom = (r.type === "TRANSFER" || r.type === "LOAN") && r.originResponse !== "NOT_REQUIRED" ? x.fromClub : null;
  const cReq = contractRequired(p.professionalLevel);
  const oLeft = oDue ? leftText(oDue) : null;
  const rules = editable ? await regulationIssues(r.id) : [];

  return (
    <>
      <PageHead title={`طلب ${r.number ? "قيد " + r.number : "#" + r.id}`} crumbs={[["الطلبات", "/club/requests"], [p.fullName]]} />
      <Flash sp={sp} />
      {r.status === "NEEDS_CORRECTION" && (r.corrections?.length ?? 0) > 0 && (
        <div className="card" style={{ borderInlineStart: "4px solid var(--red)" }}>
          <h2 style={{ marginTop: 0 }}>🔧 النواقص التي حددتها لجنة القيد ({r.corrections!.length})</h2>
          <ol style={{ margin: 0, lineHeight: 2 }}>{r.corrections!.map((d) => {
            const w = defectWhere(d.key);
            return <li key={d.key}><strong>{d.label}</strong> — <a href={w === "#file" ? "#docs" : w}>{w === "/club/finance" ? "المالية" : w === "#contract" ? "العقد" : w === "#file" ? "المستندات" : "استكمال"} ←</a></li>;
          })}</ol>
          {r.decisionReason && <p style={{ marginBottom: 0 }}><strong>ملاحظة اللجنة:</strong> {r.decisionReason}</p>}
          <p className="muted" style={{ fontSize: ".82rem", marginBottom: 0 }}>بعد الاستكمال أعد إرسال الطلب من أسفل الصفحة.</p>
        </div>
      )}
      {rules.length > 0 && <div className="alert warn">⚖ مخالفات لائحة أوضاع اللاعبين وانتقالاتهم:<ul style={{ margin: ".3rem 0 0" }}>{rules.map((w) => <li key={w}>{w}</li>)}</ul></div>}
      <div className="grid g-side">
        <div>
          <RegSummary x={x} />
          {oDue && (oLeft ? <div className="alert info">⏳ بانتظار رد النادي السابق — متبقٍ {oLeft} (حتى {fmtDateTime(oDue)})، وإن لم يرد تُبلَّغ لجنة القيد لتقرر</div>
            : <div className="alert warn">⏰ انتهت مهلة رد النادي السابق دون رد — الطلب لدى لجنة القيد للقرار</div>)}
          {medical.expired && <div className="alert warn">🩺 الكشف الطبي للاعب منتهٍ منذ {mexp} — حدّث تاريخ الكشف بعد إجرائه</div>}

          {nb && (
            <div className="card" id="basis">
              <div className="card-head"><h2>بيانات تسجيل المحترف</h2>{editable && (bMiss.length ? <span className="b b-red">مطلوب قبل الإرسال</span> : <span className="b b-green">مكتمل ✓</span>)}</div>
              {editable ? (
                <form action={saveRegBasis} className="form">
                  <input type="hidden" name="id" value={r.id} />
                  <RegBasisFields v={r} clubs={clubList} level={p.professionalLevel} type={r.type} fixedFrom={fixedFrom} bare />
                  {bMiss.length > 0 && <p className="danger-text full" style={{ fontSize: ".85rem", margin: 0 }}>ناقص: {bMiss.join("، ")}</p>}
                  <div className="full"><Submit>حفظ بيانات التسجيل</Submit></div>
                </form>
              ) : <BasisSummary x={x} />}
            </div>
          )}

          {(cReq || x.contract) && (
            <div className="card" id="contract">
              <div className="card-head"><h2>العقد</h2>{editable && cReq && (cMiss.length ? <span className="b b-red">مطلوب قبل الإرسال</span> : <span className="b b-green">مكتمل ✓</span>)}</div>
              {running && <div className="alert ok">يغطي هذا الطلب عقدٌ ساري معتمد رقم {running.number} حتى {running.endDate} — <a href={`/club/contracts/${running.id}`}>عرضه</a></div>}
              {!running && <ContractBrief c={x.contract} href={x.contract ? `/club/contracts/${x.contract.id}` : "#"} showMoney
                createSlot={u.can("club.edit") && <form action={createContract}><input type="hidden" name="regId" value={r.id} /><Submit className="btn btn-gold">📄 كتابة العقد إلكترونيًا</Submit></form>} />}
              {editable && x.contract && cMiss.length > 0 && <p className="danger-text" style={{ fontSize: ".85rem" }}>ناقص في العقد: {cMiss.join("، ")}</p>}
              <p className="muted" style={{ fontSize: ".82rem" }}>العقد جزء من هذا الطلب (كما في FIFA Connect): يُكتب على نموذج الاتحاد، يُطبع ويوقّع، وتُرفع نسخته الموقّعة — ثم يُرسل مع الطلب ويُعتمد معه.</p>
            </div>
          )}

          <div className="card" id="docs">
            <div className="card-head"><h2>المستندات</h2>{missing.length > 0 && <span className="b b-red">ناقص {missing.length}</span>}</div>
            {x.required.map((t) => {
              const has = x.docs.filter((d) => d.d.documentTypeId === t.id);
              return (
                <div key={t.id} className="doc-row">
                  <div>
                    <div className="name">{t.name}<span className="req-star">*</span></div>
                    {has.length === 0 && <span className="bad-mark">لم يُرفع بعد</span>}
                  </div>
                  <div />
                </div>
              );
            })}
            {x.docs.map(({ d, type }) => (
              <div key={d.id} className="doc-row">
                <div>
                  <div><a href={fileUrl(d.fileKey)!} target="_blank">📎 {type}</a> <DocStatusBadge s={d.status} /></div>
                  <small>{d.originalName} — {fmtDateTime(d.uploadedAt)}</small>
                  {d.rejectionReason && <div className="danger-text" style={{ fontSize: ".85rem" }}>سبب الرفض: {d.rejectionReason}</div>}
                </div>
                {editable && d.status !== "APPROVED" && (
                  <form action={deleteDocument}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="docId" value={d.id} /><Submit className="btn btn-sm btn-light" confirm="حذف المستند؟">حذف</Submit></form>
                )}
              </div>
            ))}
            {editable && (
              <form key={`up-${x.docs.length}-${missing.map((m) => m.id).join(".")}`} action={uploadDocument} className="form mt">
                <input type="hidden" name="id" value={r.id} />
                <Field label="نوع المستند">
                  <select name="documentTypeId" required defaultValue={missing[0]?.id ?? ""}>
                    <option value="">— اختر —</option>
                    {x.allTypes.map((t) => <option key={t.id} value={t.id}>{t.name}{x.required.some((q) => q.id === t.id) ? " *" : ""}</option>)}
                  </select>
                </Field>
                <Field label="الملف (PDF أو صورة، حتى 8MB)"><input type="file" name="file" accept="application/pdf,image/*" required /></Field>
                <div className="full"><Submit className="btn btn-gold">⬆ رفع المستند</Submit></div>
              </form>
            )}
          </div>

          {editable && (
            <details className="box card" id="data" open={r.status === "NEEDS_CORRECTION"}>
              <summary>تعديل بيانات اللاعب والطلب</summary>
              {limited && <p className="muted">بيانات الهوية تعدّلها لجنة القيد فقط لأن اللاعب سبق اعتماده. يمكنك تعديل الاتصال والمركز والصورة.</p>}
              <form action={updateDraft} className="form mt">
                <input type="hidden" name="id" value={r.id} />
                <PlayerFields p={p} limited={limited} medical={medical} />
                <Field label="رقم القميص" hint={free ? `أول رقم شاغر: ${free}` : undefined}><input type="number" name="shirtNumber" min={1} max={99} defaultValue={r.shirtNumber ?? ""} /></Field>
                {r.type === "LOAN" && <Field label="نهاية الإعارة"><input type="date" name="loanEndDate" defaultValue={r.loanEndDate ?? ""} /></Field>}
                <Field label="موافقة ولي الأمر (للقاصر)"><label className="check"><input type="checkbox" name="parentalConsent" defaultChecked={r.parentalConsent} /> تم الحصول على الموافقة</label></Field>
                <Field label="ملاحظات للجنة" full><textarea name="notes" defaultValue={r.notes ?? ""} /></Field>
                <div className="full"><Submit>حفظ التعديلات</Submit></div>
              </form>
            </details>
          )}
        </div>

        <div>
          {editable && (
            <div className="card" style={{ borderTop: "4px solid var(--lff-gold)" }}>
              <h3>إرسال الطلب</h3>
              {!win && <div className="alert warn">فترة القيد مغلقة — لا يمكن الإرسال الآن.</div>}
              {missing.length > 0 && <div className="alert err">أكمل المستندات الإلزامية: {missing.map((m) => m.name).join("، ")}</div>}
              {!p.photoKey && <div className="alert err">الصورة الشخصية مطلوبة.</div>}
              {bMiss.length > 0 && <div className="alert err">أكمل بيانات تسجيل المحترف: {bMiss.join("، ")}</div>}
              {cReq && !x.contract && !running && <div className="alert err">أدخل بيانات العقد على نموذج العقد الإلكتروني (لاعب محترف).</div>}
              {r.originResponse === "PENDING" && <div className="alert info">سيُطلب رأي النادي السابق تلقائيًا بعد الإرسال.</div>}
              {u.can("club.submit") ? (
                <form action={submitRequest}><input type="hidden" name="id" value={r.id} />
                  <Submit className="btn btn-primary w100" confirm="بعد الإرسال لا يمكن التعديل حتى ترد لجنة القيد. متابعة؟">📤 إرسال إلى لجنة القيد</Submit></form>
              ) : <p className="muted">الإرسال لمدير حساب النادي.</p>}
            </div>
          )}
          {["DRAFT", "NEEDS_CORRECTION", "SUBMITTED"].includes(r.status) && u.can("club.edit") && (
            <form action={cancelRequest} className="card"><input type="hidden" name="id" value={r.id} />
              <Submit className="btn btn-light w100" confirm="إلغاء الطلب نهائيًا؟">إلغاء الطلب</Submit></form>
          )}
          <Timeline x={x} />
        </div>
      </div>
    </>
  );
}
