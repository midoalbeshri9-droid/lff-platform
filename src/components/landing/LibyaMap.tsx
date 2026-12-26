"use client";
import { useMemo, useState } from "react";
import { LIBYA, project } from "./libyaPath";
import type { MapCity } from "@/lib/landing";
import css from "@/app/landing.module.css";

// نعرض الشمال حتى خط عرض 24.5° تقريبًا (حيث الأندية) ويتلاشى الجنوب تدريجيًا
const CROP_H = Math.round((LIBYA.T0 - 24.5) * LIBYA.k) + 20;

export function LibyaMap({ cities }: { cities: MapCity[] }) {
  const pts = useMemo(() => cities.map((c) => { const [x, y] = project(c.lat, c.lon); return { ...c, x, y }; }).sort((a, b) => b.clubs.length - a.clubs.length), [cities]);
  const [sel, setSel] = useState<string | null>(pts[0]?.city ?? null);
  const cur = pts.find((p) => p.city === sel) ?? null;
  const total = pts.reduce((n, p) => n + p.clubs.length, 0);

  return (
    <div className={css.mapWrap}>
      <div className={css.mapSvgBox}>
        <svg viewBox={`-20 -20 ${LIBYA.W + 40} ${CROP_H}`} className={css.mapSvg} role="img" aria-label="خريطة ليبيا وأندية الدوري">
          <defs>
            <linearGradient id="lyFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#1d2a16" />
              <stop offset="1" stopColor="#0e140b" />
            </linearGradient>
            <radialGradient id="lyGlow"><stop offset="0" stopColor="#f3d27a" stopOpacity=".9" /><stop offset="1" stopColor="#f3d27a" stopOpacity="0" /></radialGradient>
            <pattern id="lyGrid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="rgba(227,189,92,.06)" strokeWidth="1" /></pattern>
          </defs>
          <path d={LIBYA.d} fill="url(#lyFill)" />
          <path d={LIBYA.d} fill="url(#lyGrid)" />
          <path d={LIBYA.d} className={css.mapEdge} />
          {pts.map((p, i) => {
            const r = 13 + Math.min(10, p.clubs.length * 2);
            const on = p.city === sel;
            return (
              <g key={p.city} className={css.mapPin} style={{ animationDelay: `${0.25 * i + 1.2}s` }}
                onMouseEnter={() => setSel(p.city)} onClick={() => setSel(p.city)} tabIndex={0} onFocus={() => setSel(p.city)} role="button" aria-label={p.city}>
                <circle cx={p.x} cy={p.y} r={r * 3.2} fill="url(#lyGlow)" className={css.mapPulse} style={{ animationDelay: `${i * 0.37}s` }} />
                <circle cx={p.x} cy={p.y} r={r} fill={on ? "#f3d27a" : "#c9a23f"} stroke="#0a0c09" strokeWidth="3" />
                <text x={p.x} y={p.y + 6} textAnchor="middle" className={css.mapCount}>{p.clubs.length}</text>
                {on && <text x={p.x} y={p.y - r - 12} textAnchor="middle" className={css.mapLabel}>{p.city}</text>}
              </g>
            );
          })}
        </svg>
      </div>
      <aside className={css.mapPanel}>
        <div className={css.mapTotal}><b>{total}</b> نادي في <b>{pts.length}</b> مدينة</div>
        {cur ? (
          <>
            <h3>{cur.city}</h3>
            <ul>{cur.clubs.map((c) => <li key={c}>⚽ {c}</li>)}</ul>
          </>
        ) : <p>مرّر على أي مدينة في الخريطة.</p>}
        <div className={css.mapChips}>
          {pts.map((p) => <button key={p.city} type="button" onClick={() => setSel(p.city)} className={p.city === sel ? css.chipOn : ""}>{p.city} <small>{p.clubs.length}</small></button>)}
        </div>
      </aside>
    </div>
  );
}
