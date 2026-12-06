import Link from "next/link";
import { notFound } from "next/navigation";
import { eq, desc, and, asc } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { players, registrations, clubs, seasons, suspensions, matchEvents, matches, competitions, registrationDocuments, documentTypes } from "@/db/schema";
import { scopeOf, clubIn, regIn, guardPage, inScopeReg, inScopePlayer } from "@/lib/scope";
import { requireUser } from "@/lib/auth";
import { REG_STATUS, REG_TYPE, PLAYER_STATUS, EVENT_TYPE } from "@/lib/labels";
import { fmtDate, fmtDateTime, today } from "@/lib/util";
import { fileUrl } from "@/lib/storage";
import { PageHead, Flash, Badge, Field, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { PlayerFields } from "@/components/PlayerForm";
import { medicalMonths, medicalExpiry, nidMismatch } from "@/lib/regchecks";
import { PlayerFilesUploader } from "@/components/PlayerFilesUploader";
import { PlayerFileCard } from "@/components/PlayerFile";
import { playerFile } from "@/lib/playerFile";
import { regUploadFileDoc, regReviewFileDoc, regDeleteFileDoc, regSetFromAbroad } from "../../player-file-actions";
import { requiredDocTypes } from "@/lib/registration";
import { setFifaId } from "../../fifa-ids/actions";
import { addPassportRecord, deletePassportRecord } from "../../passport-actions";
import { playerPassport } from "@/lib/passport";
import { PRO_LEVEL } from "@/lib/labels";
import { setShirtNumber, editPlayer, setPlayerStatus, addSuspension, liftSuspension, uploadPlayerDocs, deletePlayerDoc } from "../../actions";

export default async function PlayerFile({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const u = await requireUser("reg.view", "comp.view");
  const id = Number((await params).id);
  const sp = await searchParams;
  const [p] = await db.select().from(players).where(eq(players.id, id));
  if (!p) notFound();
  guardPage(await inScopePlayer(u, id));
  const months = await medicalMonths();
  const mexp = medicalExpiry(p.medicalExamDate, months);
  const medical = { months, expiry: mexp, expired: !!mexp && mexp < today() };
  const nidBad = nidMismatch(p.nationalId, p.dateOfBirth, p.gender);
  const fc = alias(clubs, "fc");
  const [regs, susp, evs] = await Promise.all([
    db.select({ r: registrations, club: clubs.name, from: fc.name, season: seasons.name }).from(registrations)
      .innerJoin(clubs, eq(clubs.id, registrations.clubId)).innerJoin(seasons, eq(seasons.id, registrations.seasonId)).leftJoin(fc, eq(fc.id, registrations.fromClubId))
      .where(eq(registrations.playerId, id)).orderBy(desc(registrations.id)),
    db.select().from(suspensions).where(eq(suspensions.playerId, id)).orderBy(desc(suspensions.id)),
    db.select({ e: matchEvents, m: matches, comp: competitions.name }).from(matchEvents).innerJoin(matches, eq(matches.id, matchEvents.matchId))
      .innerJoin(competitions, eq(competitions.id, matches.competitionId))
      .where(and(eq(matchEvents.playerId, id), eq(matches.reportStatus, "APPROVED"))).orderBy(desc(matches.kickoff)).limit(100),
  ]);
  const docs = await db.select({ d: registrationDocuments, type: documentTypes.name, season: seasons.name, club: clubs.name }).from(registrationDocuments)
    .innerJoin(registrations, eq(registrations.id, registrationDocuments.registrationId)).innerJoin(documentTypes, eq(documentTypes.id, registrationDocuments.documentTypeId))
    .innerJoin(seasons, eq(seasons.id, registrations.seasonId)).innerJoin(clubs, eq(clubs.id, registrations.clubId))
    .where(eq(registrations.playerId, id)).orderBy(desc(registrationDocuments.uploadedAt));
  const types = await db.select({ id: documentTypes.id, name: documentTypes.name }).from(documentTypes).where(and(eq(documentTypes.isActive, true), eq(documentTypes.scope, "PLAYER"))).orderBy(asc(documentTypes.sortOrder), asc(documentTypes.name));
  // المستندات المطلوبة حسب آخر قيد للاعب (نوع الطلب وصفة اللاعب وأساس تسجيل المحترف)
  const lastReg = regs.find((x) => !["CANCELLED", "REJECTED"].includes(x.r.status))?.r ?? regs[0]?.r;
  const reqTypes = lastReg ? await requiredDocTypes(lastReg.type, p, lastReg.regBasis) : [];
  const haveIds = new Set(docs.filter((x) => x.d.registrationId === lastReg?.id && x.d.status !== "REJECTED").map((x) => x.d.documentTypeId));
  const pf = lastReg ? await playerFile(p, lastReg.id, lastReg.clubId) : null;
  const DOC_ST: Record<string, [string, string]> = { PENDING: ["قيد المراجعة", "amber"], APPROVED: ["مقبول", "green"], REJECTED: ["مرفوض", "red"] };
  const kb = (n: number) => n > 1048576 ? `${(n / 1048576).toFixed(1)} م.ب` : `${Math.max(1, Math.round(n / 1024))} ك.ب`;
  const t = today();
  const pass = await playerPassport(id);
  const isActive = (s: (typeof susp)[number]) => !s.isLifted && (s.kind === "ADMIN" ? !s.endDate || s.endDate >= t : (s.matchesTotal ?? 0) > s.matchesServed);
  const back = `/registration/players/${id}`;
  return (
    <>
      <PageHead title={p.fullName} sub={<>{p.fifaId && <>FIFA ID <span className="kbd">{p.fifaId}</span> — </>}{p.cardNo && <>رقم البطاقة (MA ID) <span className="kbd">{p.cardNo}</span> — </>}الرقم الوطني <span className="kbd">{p.nationalId ?? "—"}</span> — مواليد {fmtDate(p.dateOfBirth)}</>} crumbs={[["سجل اللاعبين", "/registration/players"], [p.fullName]]}
        actions={<>{u.can("reg.view") && <a className="btn btn-light" href={`/print/player/${p.id}`} target="_blank" rel="noreferrer">🖨 بطاقة اللاعب</a>}{u.can("archive.view") && <Link className="btn btn-light" href={`/archive?player=${p.id}`}>🗄 وثائق اللاعب في الأرشيف</Link>}</>} />
      <Flash sp={sp} />
      {nidBad && <div className="alert warn">🪪 {nidBad}</div>}
      {medical.expired && <div className="alert warn">🩺 الكشف الطبي منتهٍ منذ {mexp}</div>}
      <div className="grid g-side">
        <div>
          <div className="card row" style={{ alignItems: "flex-start", gap: "1.2rem" }}>
            {p.photoKey ? <img className="photo-lg" src={fileUrl(p.photoKey)!} alt="" /> : <div className="photo-lg ph" style={{ width: 130, height: 160 }}>👤</div>}
            <div>
              <Badge v={PLAYER_STATUS[p.status]} /> {p.isForeign && <span className="b b-purple">أجنبي</span>}
              <p className="muted">{p.nationality} — {p.placeOfBirth ?? ""}</p>
              {p.notes && <p>{p.notes}</p>}
              <div className="tag-list">
                <span className="b b-gray">أهداف: {evs.filter((x) => ["GOAL", "PENALTY_GOAL"].includes(x.e.type)).length}</span>
                <span className="b b-amber">إنذارات: {evs.filter((x) => x.e.type === "YELLOW").length}</span>
                <span className="b b-red">طرد: {evs.filter((x) => ["RED", "SECOND_YELLOW"].includes(x.e.type)).length}</span>
              </div>
            </div>
          </div>
          {pf && lastReg && u.canAny("reg.review", "reg.edit") && (
            <PlayerFileCard mode="reg" regId={lastReg.id} playerId={id} photoKey={p.photoKey} fromAbroad={p.fromAbroad} rows={pf.rows} others={pf.others} missing={pf.missing}
              canEdit={u.can("reg.edit")} upload={regUploadFileDoc} remove={regDeleteFileDoc} review={u.can("reg.review") ? regReviewFileDoc : undefined} toggleAbroad={regSetFromAbroad} names={pf.names} />
          )}
          {u.canAny("reg.review", "reg.edit") && <div className="card table-wrap" id="docs">
            <h2>🗂 كل مستندات اللاعب في كل القيود ({docs.length})</h2>
            {docs.length === 0 ? <p className="muted">لا توجد مستندات بعد{u.can("reg.edit") ? " — أضفها من النموذج أدناه" : ""}</p> : (
              <table className="t"><thead><tr><th>المستند</th><th>الملف</th><th>القيد</th><th>الحالة</th><th>أُضيف</th><th></th></tr></thead>
                <tbody>{docs.map(({ d, type, season, club }) => (
                  <tr key={d.id}><td><strong>{type}</strong></td>
                    <td><a href={fileUrl(d.fileKey)!} target="_blank" rel="noreferrer">{d.mime.startsWith("image/") ? "🖼" : "📄"} {d.originalName}</a> <span className="muted" style={{ fontSize: ".8rem" }}>{kb(d.size)}</span></td>
                    <td style={{ fontSize: ".85rem" }}>{club} — {season}</td>
                    <td><span className={`b b-${DOC_ST[d.status][1]}`}>{DOC_ST[d.status][0]}</span>{d.rejectionReason && <div className="muted" style={{ fontSize: ".8rem" }}>{d.rejectionReason}</div>}</td>
                    <td style={{ fontSize: ".8rem" }}>{d.uploadedBy}<div className="muted">{fmtDateTime(d.uploadedAt)}</div></td>
                    <td>{u.can("reg.edit") && (
                      <form action={deletePlayerDoc}><input type="hidden" name="playerId" value={id} /><input type="hidden" name="docId" value={d.id} />
                        <Submit className="btn btn-sm btn-ghost" confirm={`حذف «${d.originalName}» من ملف اللاعب؟`}>حذف</Submit></form>)}</td></tr>
                ))}</tbody></table>
            )}
            {lastReg && reqTypes.length > 0 && (
              <div className="box mt" style={{ padding: ".6rem .8rem" }}>
                <strong>المستندات المطلوبة</strong> <span className="muted" style={{ fontSize: ".82rem" }}>— حسب آخر قيد ({REG_TYPE[lastReg.type]}، {regs[0]?.season})</span>
                <div className="tag-list" style={{ marginTop: ".4rem" }}>
                  {reqTypes.map((t) => <span key={t.id} className={`b ${haveIds.has(t.id) ? "b-green" : "b-red"}`}>{haveIds.has(t.id) ? "✓" : "✗"} {t.name}</span>)}
                </div>
              </div>
            )}
            {u.can("reg.edit") && regs.length > 0 && (
              <details className="mt" open={docs.length === 0 || reqTypes.some((t) => !haveIds.has(t.id))}>
                <summary>+ إضافة مستند (اختر نوعه ثم الملف)</summary>
                <div className="mt"><PlayerFilesUploader types={types} playerId={id} required={reqTypes.map((t) => ({ id: t.id, done: haveIds.has(t.id) }))} /></div>
              </details>
            )}
          </div>}
          <div className="card table-wrap">
            <div className="card-head"><h2>🛂 جواز اللاعب</h2><Link className="btn btn-sm btn-light" href={`/print/passport/${id}`} target="_blank">🖨 طباعة / PDF</Link></div>
            <p className="muted" style={{ fontSize: ".82rem", marginTop: 0 }}>الأندية التي سُجّل لها لاعبًا منذ سن 12{pass.from12 ? ` (${fmtDate(pass.from12)})` : ""}، وتُدمج المواسم المتتالية بنفس النادي والمستوى ونوع القيد — كما في FIFA Connect.</p>
            {pass.rows.length === 0 ? <p className="muted">لا توجد سجلات.</p> : (
              <table className="t no-num"><thead><tr><th>النادي</th><th>الدولة</th><th>المستوى</th><th>النوع</th><th>من</th><th>إلى</th><th></th></tr></thead>
                <tbody>{pass.rows.map((r, i) => (
                  <tr key={i} style={r.manual ? { fontStyle: "italic" } : undefined}><td>{r.club}</td><td>{r.country}</td><td>{r.level ? PRO_LEVEL[r.level] ?? r.level : "—"}</td><td>{r.loan ? "إعارة" : "دائم"}</td>
                    <td>{fmtDate(r.from)}</td><td>{r.to ? fmtDate(r.to) : "حتى الآن"}</td>
                    <td>{r.manual && u.can("reg.edit") && <form action={deletePassportRecord}><input type="hidden" name="playerId" value={id} /><input type="hidden" name="id" value={r.manualId} /><Submit className="btn btn-sm btn-ghost" confirm="حذف هذا السجل اليدوي؟">حذف</Submit></form>}</td></tr>))}</tbody></table>
            )}
            {u.can("reg.edit") && (
              <details className="box mt"><summary>+ إضافة سجل تاريخي (نادٍ قبل المنظومة أو خارج ليبيا)</summary>
                <form action={addPassportRecord} className="form f3 mt">
                  <input type="hidden" name="playerId" value={id} />
                  <Field label="النادي *"><input name="clubName" required /></Field>
                  <Field label="الدولة"><input name="country" defaultValue="ليبيا" /></Field>
                  <Field label="المستوى"><select name="level"><option value="">—</option>{Object.entries(PRO_LEVEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
                  <Field label="من *"><input type="date" name="startDate" required /></Field>
                  <Field label="إلى *"><input type="date" name="endDate" required /></Field>
                  <Field label=" "><label className="check"><input type="checkbox" name="isLoan" /> إعارة</label></Field>
                  <Field label="ملاحظات" full><input name="notes" /></Field>
                  <div className="full"><Submit>حفظ السجل</Submit></div>
                </form>
              </details>
            )}
          </div>
          <div className="card table-wrap">
            <h2>سجل القيد والانتقالات</h2>
            <table className="t"><thead><tr><th>الموسم</th><th>النادي</th><th>النوع</th><th>من</th><th>رقم القيد</th><th>رقم الغلالة</th><th>الحالة</th><th>البطاقة</th><th></th></tr></thead>
              <tbody>{regs.map(({ r, club, from, season }) => (
                <tr key={r.id}><td>{season}</td><td>{club}</td><td>{REG_TYPE[r.type]}</td><td>{from ?? "—"}</td><td className="kbd">{r.number ?? "—"}</td>
                  <td>{u.can("reg.edit") && r.status === "APPROVED" ? (
                    <form action={setShirtNumber} className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                      <input type="hidden" name="regId" value={r.id} /><input type="hidden" name="playerId" value={id} />
                      <input type="number" name="shirtNumber" min={1} max={99} defaultValue={r.shirtNumber ?? ""} style={{ width: 64 }} />
                      <Submit className="btn btn-sm btn-light">حفظ</Submit>
                    </form>) : <strong>{r.shirtNumber ?? "—"}</strong>}</td>
                  <td><Badge v={REG_STATUS[r.status]} /></td><td>{r.cardPrintCount ? `طُبعت ${r.cardPrintCount}` : "—"}</td>
                  <td><Link href={`/registration/requests/${r.id}`}>عرض</Link></td></tr>
              ))}</tbody></table>
          </div>
          <div className="card table-wrap">
            <h2>الإيقافات</h2>
            {susp.length === 0 ? <p className="muted">لا توجد إيقافات</p> : (
              <table className="t"><thead><tr><th>النوع</th><th>السبب</th><th>المدة</th><th>الحالة</th><th></th></tr></thead>
                <tbody>{susp.map((s) => (
                  <tr key={s.id} className={isActive(s) ? "danger" : ""}>
                    <td>{s.kind === "ADMIN" ? "إداري" : "مباريات"}{s.isAutomatic && " (تلقائي)"}</td><td>{s.reason}</td>
                    <td>{s.kind === "ADMIN" ? `${fmtDate(s.startDate)} ← ${s.endDate ? fmtDate(s.endDate) : "مفتوح"}` : `${s.matchesServed} / ${s.matchesTotal} مباراة`}</td>
                    <td>{s.isLifted ? <span className="b b-gray">مرفوع</span> : isActive(s) ? <span className="b b-red">ساري</span> : <span className="b b-green">منتهٍ</span>}</td>
                    <td>{isActive(s) && u.can(s.kind === "ADMIN" ? "reg.suspend" : "comp.suspend") && (
                      <form action={liftSuspension}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="back" value={back} /><Submit className="btn btn-sm btn-light" confirm="رفع الإيقاف؟">رفع</Submit></form>)}</td>
                  </tr>))}</tbody></table>
            )}
          </div>
          <div className="card table-wrap">
            <h2>سجل المباريات</h2>
            {evs.length === 0 ? <p className="muted">لا أحداث مسجلة</p> : (
              <table className="t"><tbody>{evs.map(({ e, m, comp }) => (
                <tr key={e.id}><td>{fmtDateTime(m.kickoff)}</td><td>{comp} — ج{m.round}</td><td>{EVENT_TYPE[e.type]}</td><td>{e.minute ? `د ${e.minute}` : ""}</td><td><Link href={`/matches/${m.id}`}>المباراة</Link></td></tr>
              ))}</tbody></table>
            )}
          </div>
        </div>
        <div>
          {u.can("reg.suspend") && (
            <details className="box card">
              <summary>⛔ إيقاف إداري</summary>
              <form action={addSuspension} className="form f1 mt">
                <input type="hidden" name="playerId" value={id} /><input type="hidden" name="kind" value="ADMIN" /><input type="hidden" name="back" value={back} />
                <Field label="السبب"><textarea name="reason" required /></Field>
                <Field label="من"><input type="date" name="startDate" defaultValue={t} /></Field>
                <Field label="إلى (فارغ = حتى إشعار آخر)"><input type="date" name="endDate" /></Field>
                <Submit className="btn btn-danger">تسجيل الإيقاف</Submit>
              </form>
            </details>
          )}
          {u.can("reg.edit") && (
            <details className="box card">
              <summary>🌐 رقم FIFA ID {p.fifaId ? <span className="kbd">{p.fifaId}</span> : <span className="muted">— غير مسجّل</span>}</summary>
              <form action={setFifaId} className="row mt">
                <input type="hidden" name="target" value="players" /><input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} />
                <input name="fifaId" dir="ltr" defaultValue={p.fifaId ?? ""} placeholder="مثل 105C408" style={{ flex: 1 }} />
                <Submit className="btn btn-sm">حفظ</Submit>
              </form>
            </details>
          )}
          {u.can("reg.edit") && (
            <details className="box card">
              <summary>حالة اللاعب</summary>
              <form action={setPlayerStatus} className="form f1 mt">
                <input type="hidden" name="playerId" value={id} />
                <Field label="الحالة"><select name="status" defaultValue={p.status}>{Object.entries(PLAYER_STATUS).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select></Field>
                <Field label="ملاحظات"><textarea name="notes" defaultValue={p.notes ?? ""} /></Field>
                <Submit>حفظ</Submit>
              </form>
            </details>
          )}
          {u.can("reg.edit") && (
            <details className="box card">
              <summary>✎ تعديل بيانات اللاعب</summary>
              <form action={editPlayer} className="form f1 mt">
                <input type="hidden" name="playerId" value={id} />
                <PlayerFields p={p} federation medical={medical} />
                <Submit>حفظ التعديلات</Submit>
              </form>
            </details>
          )}
        </div>
      </div>
    </>
  );
}
