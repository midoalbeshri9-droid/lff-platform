"use client";
import { useState } from "react";

export type PickPlayer = { id: number; name: string; card: string | null; shirt: number | null; clubId: number };
export type PickStaff = { id: number; name: string; role: string; clubId: number };

/** اختيار الفريق ثم اللاعب: قائمة اللاعبين تعرض لاعبي الفريق المختار فقط، مع رقم القميص ورقم البطاقة */
export function TeamPlayerPicker({ teams, players, hint, subOut = true, staff, staffRoles }: { teams: { id: number; name: string; note?: string }[]; players: PickPlayer[]; hint?: string; subOut?: boolean; staff?: PickStaff[]; staffRoles?: string[] }) {
  const [team, setTeam] = useState<number>(teams[0]?.id ?? 0);
  const list = players.filter((p) => p.clubId === team);
  const t = teams.find((x) => x.id === team);
  const sList = (staff ?? []).filter((x) => x.clubId === team);
  return (
    <>
      <div className="field">
        <label>الفريق</label>
        <select name="clubId" value={team} onChange={(e) => setTeam(Number(e.target.value))}>
          {teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </div>
      <div className="field">
        <label>اللاعب{t?.note ? ` — ${t.note}` : ""}</label>
        <select name="playerId" key={team} defaultValue="">
          <option value="">— {list.length ? `اختر من ${list.length} لاعبًا` : "لا لاعبين"} —</option>
          {list.map((p) => <option key={p.id} value={p.id}>{p.shirt ? `${p.shirt} - ` : ""}{p.name}{p.card ? ` — ${p.card}` : ""}</option>)}
        </select>
        {hint && <div className="hint">{hint}</div>}
      </div>
      {subOut && (
        <div className="field">
          <label>اللاعب الخارج (للتبديل فقط)</label>
          <select name="playerOutId" key={`o${team}`} defaultValue="">
            <option value="">—</option>
            {list.map((p) => <option key={p.id} value={p.id}>{p.shirt ? `${p.shirt} - ` : ""}{p.name}{p.card ? ` — ${p.card}` : ""}</option>)}
          </select>
          <div className="hint">عند اختيار «دخول»: اللاعب أعلاه هو الداخل، وهذا هو الخارج</div>
        </div>
      )}
      {staff && (
        <fieldset className="full box" style={{ padding: ".3rem .6rem" }}>
          <legend style={{ fontSize: ".82rem" }}>بطاقة لمرافق (جهاز فني أو إداري) بدل اللاعب — نادي «{t?.name}»</legend>
          <div className="form f3">
            <div className="field">
              <label>من الجهاز المسجّل لـ{t?.name}</label>
              <select name="staffId" key={`s${team}`} defaultValue="">
                <option value="">— {sList.length ? `اختر من ${sList.length}` : "لا مرافقين مسجّلين"} —</option>
                {sList.map((x) => <option key={x.id} value={x.id}>{x.name} — {x.role}</option>)}
              </select>
              <div className="hint">لتغيير النادي اختر «الفريق» في الأعلى</div>
            </div>
            <div className="field">
              <label>أو الاسم يدويًا</label>
              <input type="text" name="staffName" key={`n${team}`} placeholder={`مرافق من ${t?.name ?? ""}`} />
            </div>
            <div className="field">
              <label>الصفة</label>
              <input type="text" name="staffRole" list="staff-roles" placeholder="مدير فني، إداري..." />
              <datalist id="staff-roles">{(staffRoles ?? []).map((x) => <option key={x} value={x} />)}</datalist>
            </div>
          </div>
        </fieldset>
      )}
    </>
  );
}
