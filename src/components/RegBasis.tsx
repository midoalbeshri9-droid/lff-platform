"use client";
import { useState } from "react";
import { REG_TERM, REG_BASIS, FEE_PAYMENT, solidarityOf } from "@/lib/regbasis";

export type BasisValues = {
  regTerm: string | null; regBasis: string | null; fromClubId: number | null; prevClubName: string | null;
  transferFee: string | null; feeDueDate: string | null; feePayment: string | null;
  loanStartDate: string | null; loanEndDate: string | null; loanFee: string | null; loanFree: boolean;
};

const Pills = ({ name, value, set, map, keys }: { name: string; value: string; set: (v: string) => void; map: Record<string, string>; keys?: readonly string[] }) => (
  <div className="pills">
    {(keys ?? Object.keys(map)).map((k) => (
      <label key={k} className={`pill${value === k ? " on" : ""}`}>
        <input type="radio" name={name} value={k} checked={value === k} onChange={() => set(k)} /> {map[k]}
      </label>
    ))}
  </div>
);

/**
 * اختيار صفة اللاعب (هاوي/محترف) ثم للمحترف: حالة التسجيل (نهائي/مؤقت) وأساسه وبيانات الانتقال أو الإعارة.
 * withLevel: يعرض اختيار الصفة (في نموذج اللاعب الجديد). type: نوع الطلب إن كان محددًا (TRANSFER/LOAN يقيّد الخيارات).
 * fixedFrom: اسم النادي السابق إن حددته المنظومة (لاعب مقيّد لدى نادٍ آخر) فلا يُختار.
 */
export function RegBasisFields({ v, clubs, withLevel, level: level0 = "AMATEUR", type, fixedFrom, bare }: {
  v?: Partial<BasisValues>; clubs: { id: number; name: string }[]; withLevel?: boolean; level?: string; type?: string; fixedFrom?: string | null; bare?: boolean;
}) {
  const [level, setLevel] = useState(level0 === "PROFESSIONAL" ? "PROFESSIONAL" : level0);
  const [term, setTerm] = useState(v?.regTerm ?? (type === "LOAN" ? "TEMP" : type === "TRANSFER" ? "FINAL" : ""));
  const [basis, setBasis] = useState(v?.regBasis ?? (type === "LOAN" ? "LOAN" : ""));
  const [unil, setUnil] = useState(v?.regBasis === "UNILATERAL_CLUB" ? "UNILATERAL_CLUB" : "UNILATERAL_PLAYER");
  const [fee, setFee] = useState(v?.transferFee ?? "");
  const [free, setFree] = useState(!!v?.loanFree);
  const [lfee, setLfee] = useState(v?.loanFee ?? "");
  const [club, setClub] = useState(v?.fromClubId ? String(v.fromClubId) : v?.prevClubName ? "OTHER" : "");
  const pro = level === "PROFESSIONAL";
  // «فسخ بإرادة منفردة» خيار واحد في القائمة وتحته من قبل اللاعب / من قبل النادي
  const shownBasis = basis === "UNILATERAL_PLAYER" || basis === "UNILATERAL_CLUB" ? "UNILATERAL" : basis;
  const finalMap: Record<string, string> = { CONTRACT_EXPIRED: REG_BASIS.CONTRACT_EXPIRED, MUTUAL_TERMINATION: REG_BASIS.MUTUAL_TERMINATION, UNILATERAL: "فسخ عقد بإرادة منفردة", TRIPARTITE: REG_BASIS.TRIPARTITE };
  const realBasis = term === "TEMP" ? "LOAN" : shownBasis === "UNILATERAL" ? unil : basis;
  const lockTerm = type === "LOAN" || type === "TRANSFER";

  const clubPick = (label: string) => fixedFrom ? (
    <div className="field"><label>{label}</label><div className="kbd" style={{ padding: ".45rem 0" }}>{fixedFrom}</div><input type="hidden" name="fromClubSel" value="" /></div>
  ) : (
    <>
      <div className="field"><label>{label} *</label>
        <select name="fromClubSel" value={club} onChange={(e) => setClub(e.target.value)}>
          <option value="">— اختر —</option>
          {clubs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          <option value="OTHER">نادٍ آخر (خارج المنظومة / أجنبي)</option>
        </select></div>
      {club === "OTHER" && <div className="field"><label>اسم النادي *</label><input type="text" name="prevClubName" defaultValue={v?.prevClubName ?? ""} /></div>}
    </>
  );

  return (
    <>
      {withLevel && (
        <div className="field full"><label>صفة اللاعب *</label>
          <Pills name="professionalLevel" value={level} set={setLevel} map={{ AMATEUR: "هاوي", PROFESSIONAL: "محترف" }} />
        </div>
      )}
      {pro && (
        <fieldset className={bare ? "full" : "form-sec full"} style={bare ? { border: 0, padding: 0, margin: 0 } : undefined}>
          {!bare && <legend>بيانات تسجيل المحترف</legend>}
          <input type="hidden" name="regBasis" value={term ? realBasis : ""} />
          <div className="form">
            <div className="field full"><label>حالة التسجيل *</label>
              {lockTerm ? <><div><strong>{REG_TERM[term]}</strong> <span className="muted">— حسب نوع الطلب ({type === "LOAN" ? "إعارة" : "انتقال نهائي"})</span></div><input type="hidden" name="regTerm" value={term} /></>
                : <Pills name="regTerm" value={term} set={(t) => { setTerm(t); if (t === "TEMP") setBasis("LOAN"); else if (basis === "LOAN") setBasis(""); }} map={{ FINAL: "نهائي", TEMP: "مؤقت (إعارة)" }} />}
            </div>

            {term === "FINAL" && (
              <div className="field full"><label>أساس التسجيل النهائي *</label>
                <Pills name="_basis" value={shownBasis} set={(b) => setBasis(b === "UNILATERAL" ? unil : b)} map={finalMap} keys={["CONTRACT_EXPIRED", "MUTUAL_TERMINATION", "UNILATERAL", "TRIPARTITE"]} />
              </div>
            )}
            {term === "FINAL" && shownBasis === "UNILATERAL" && (
              <div className="field full"><label>الفسخ من قبل *</label>
                <Pills name="_unil" value={unil} set={(x) => { setUnil(x); setBasis(x); }} map={{ UNILATERAL_PLAYER: "اللاعب", UNILATERAL_CLUB: "النادي" }} />
              </div>
            )}

            {term === "FINAL" && basis === "TRIPARTITE" && (
              <>
                {clubPick("النادي السابق")}
                <div className="field"><label>رسوم الانتقال (د.ل) *</label><input type="number" name="transferFee" min={0} step="0.01" value={fee} onChange={(e) => setFee(e.target.value)} /></div>
                <div className="field"><label>نوع السداد *</label>
                  <select name="feePayment" defaultValue={v?.feePayment ?? ""}><option value="">— اختر —</option>{Object.entries(FEE_PAYMENT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                <div className="field"><label>تاريخ السداد *</label><input type="date" name="feeDueDate" defaultValue={v?.feeDueDate ?? ""} /></div>
                <div className="field"><label>المساهمة التضامنية (5% من رسوم الانتقال)</label>
                  <div className="kbd" style={{ padding: ".45rem 0", fontWeight: 700 }}>{solidarityOf(fee).toLocaleString("en-US", { minimumFractionDigits: 2 })} د.ل</div></div>
              </>
            )}

            {term === "TEMP" && (
              <>
                {clubPick("النادي المعار منه")}
                <div className="field"><label>تاريخ بداية الإعارة *</label><input type="date" name="loanStartDate" defaultValue={v?.loanStartDate ?? ""} /></div>
                <div className="field"><label>تاريخ نهاية الإعارة *</label><input type="date" name="loanEndDate" defaultValue={v?.loanEndDate ?? ""} /></div>
                <div className="field"><label>رسوم الإعارة</label>
                  <label className="check"><input type="checkbox" name="loanFree" checked={free} onChange={(e) => setFree(e.target.checked)} /> بدون قيمة</label>
                  {!free && <input type="number" name="loanFee" min={0} step="0.01" placeholder="القيمة (د.ل)" value={lfee} onChange={(e) => setLfee(e.target.value)} style={{ marginTop: ".35rem" }} />}
                </div>
                {!free && <div className="field"><label>تاريخ السداد *</label><input type="date" name="feeDueDate" defaultValue={v?.feeDueDate ?? ""} /></div>}
                <div className="alert info full" style={{ margin: 0, fontSize: ".85rem" }}>في الإعارة يُكتب <strong>عقد الإعارة مع ناديكم إلكترونيًا</strong> من قسم «العقد»، وتُرفع اتفاقية الانتقال المؤقت في المستندات — ويبقى عقد اللاعب مع ناديه الأصلي ساريًا.</div>
              </>
            )}
          </div>
          <p className="muted" style={{ fontSize: ".82rem", margin: ".5rem 0 0" }}>المستندات المطلوبة تتحدد حسب اختيارك وتظهر في قسم «المستندات» بعد الحفظ. {term === "TEMP" ? " ويُكتب عقد الإعارة على نموذج العقد الإلكتروني." : " ويُدخل عقد اللاعب على نموذج العقد الإلكتروني."}</p>
        </fieldset>
      )}
    </>
  );
}
