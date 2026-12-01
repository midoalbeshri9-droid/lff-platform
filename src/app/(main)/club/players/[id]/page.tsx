import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { registrations, players, seasons } from "@/db/schema";
import { requireClubUser } from "@/lib/auth";
import { playerFile } from "@/lib/playerFile";
import { fileUrl } from "@/lib/storage";
import { fmtDate, today } from "@/lib/util";
import { PRO_LEVEL, POSITION, REG_STATUS } from "@/lib/labels";
import { PageHead, Flash, Field, Options, type SP } from "@/components/ui";
import { Submit } from "@/components/Client";
import { PlayerFileCard } from "@/components/PlayerFile";
import { createContract } from "../../contracts/actions";
import { clubUploadFileDoc, clubDeleteFileDoc, clubSetFromAbroad, clubSavePlayerBasics } from "../actions";

export const metadata = { title: "ملف اللاعب" };

/** ملف لاعب في قائمة النادي: البيانات والمستندات المطلوبة والعقد الإلكتروني */
export default async function ClubPlayerFile({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const u = await requireClubUser("club.view");
  const regId = Number((await params).id);
  const sp = await searchParams;
  const [row] = await db.select({ r: registrations, p: players, season: seasons.name }).from(registrations)
    .innerJoin(players, eq(players.id, registrations.playerId)).innerJoin(seasons, eq(seasons.id, registrations.seasonId))
    .where(and(eq(registrations.id, regId), eq(registrations.clubId, u.clubId)));
  if (!row) notFound();
  const { r, p } = row;
  const f = await playerFile(p, r.id, u.clubId);
  const canEdit = u.can("club.edit") && !["CANCELLED", "REJECTED", "TRANSFERRED"].includes(r.status);
  const expired = p.passportExpiry && p.passportExpiry < today();
  return (
    <>
      <PageHead title={p.fullName} sub={<>{PRO_LEVEL[p.professionalLevel]} — {REG_STATUS[r.status][0]} — موسم {row.season}{p.cardNo && <> — رقم البطاقة <span className="kbd">{p.cardNo}</span></>}</>}
        crumbs={[["لاعبو النادي", "/club/players"], [p.fullName]]} actions={<Link className="btn btn-light" href={`/club/registrations/${r.id}`}>تفاصيل القيد</Link>} />
      <Flash sp={sp} />
      {f.missing > 0 && <div className="alert warn">ملف اللاعب ناقص {f.missing} — أكمل المستندات المطلوبة{p.professionalLevel === "PROFESSIONAL" ? " والعقد الإلكتروني" : ""}.</div>}
      <div className="grid g-side">
        <div>
          <PlayerFileCard mode="club" regId={r.id} playerId={p.id} photoKey={p.photoKey} fromAbroad={p.fromAbroad} rows={f.rows} others={f.others} missing={f.missing} canEdit={canEdit}
            upload={clubUploadFileDoc} remove={clubDeleteFileDoc} toggleAbroad={clubSetFromAbroad} createContract={createContract} names={f.names} />
        </div>
        <div>
          <div className="card">
            <div className="row" style={{ gap: ".8rem", alignItems: "center" }}>
              {p.photoKey ? <img src={fileUrl(p.photoKey)!} alt="" style={{ width: 80, height: 100, objectFit: "cover", borderRadius: 8 }} /> : <div className="photo-lg ph" style={{ width: 80, height: 100 }}>👤</div>}
              <dl className="dl" style={{ margin: 0 }}>
                <dt>الميلاد</dt><dd>{fmtDate(p.dateOfBirth)}</dd>
                <dt>الجنسية</dt><dd>{p.nationality}</dd>
                <dt>الرقم الوطني</dt><dd className="kbd">{p.nationalId ?? "—"}</dd>
              </dl>
            </div>
            <p className="muted" style={{ fontSize: ".8rem" }}>الاسم وتاريخ الميلاد والجنسية تعدّلها لجنة القيد.</p>
          </div>
          {canEdit && (
            <form action={clubSavePlayerBasics} className="card form f1">
              <h3 style={{ margin: 0 }}>بيانات اللاعب</h3>
              <input type="hidden" name="regId" value={r.id} />
              <Field label="رقم جواز السفر"><input type="text" name="passportNo" dir="ltr" defaultValue={p.passportNo ?? ""} /></Field>
              <div className="form f2">
                <Field label="تاريخ إصدار الجواز"><input type="date" name="passportIssueDate" defaultValue={p.passportIssueDate ?? ""} /></Field>
                <Field label="تاريخ انتهاء الجواز" hint={expired ? "⛔ منتهي الصلاحية" : undefined}><input type="date" name="passportExpiry" defaultValue={p.passportExpiry ?? ""} /></Field>
              </div>
              <Field label="مكان إصدار الجواز"><input type="text" name="passportIssuePlace" defaultValue={p.passportIssuePlace ?? ""} /></Field>
              <Field label="تاريخ الكشف الطبي"><input type="date" name="medicalExamDate" defaultValue={p.medicalExamDate ?? ""} /></Field>
              <Field label="المركز"><select name="position" defaultValue={p.position ?? "UNKNOWN"}><Options map={POSITION} /></select></Field>
              <Field label="الهاتف"><input type="text" name="phone" dir="ltr" defaultValue={p.phone ?? ""} /></Field>
              <Field label="المدينة"><input type="text" name="city" defaultValue={p.city ?? ""} /></Field>
              <Field label="العنوان"><input type="text" name="address" defaultValue={p.address ?? ""} /></Field>
              <Submit>حفظ البيانات</Submit>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
