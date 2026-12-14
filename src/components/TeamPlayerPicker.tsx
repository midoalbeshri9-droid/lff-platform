"use client";
import { useState } from "react";

export type PickPlayer = { id: number; name: string; card: string | null; shirt: number | null; clubId: number };

/** اختيار الفريق ثم اللاعب: قائمة اللاعبين تعرض لاعبي الفريق المختار فقط، مع رقم القميص ورقم البطاقة */
export function TeamPlayerPicker({ teams, players, hint }: { teams: { id: number; name: string; note?: string }[]; players: PickPlayer[]; hint?: string }) {
  const [team, setTeam] = useState<number>(teams[0]?.id ?? 0);
  const list = players.filter((p) => p.clubId === team);
  const t = teams.find((x) => x.id === team);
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
    </>
  );
}
