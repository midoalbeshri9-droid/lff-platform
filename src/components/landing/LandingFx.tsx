"use client";
import { useEffect, useRef, useState } from "react";

/** يُظهر العناصر بحركة عند وصولها لمجال الرؤية (كل عنصر يحمل data-reveal) */
export function RevealOnScroll() {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
    if (!("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("is-in")); return; }
    const io = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) { en.target.classList.add("is-in"); io.unobserve(en.target); }
    }, { threshold: 0.15 });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
  return null;
}

/** عدّاد يرتفع من الصفر إلى القيمة عند ظهوره */
export function Counter({ to, suffix = "" }: { to: number; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [v, setV] = useState(0);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    let raf = 0;
    const run = () => {
      const t0 = performance.now(), dur = 1600;
      const step = (now: number) => {
        const k = Math.min(1, (now - t0) / dur);
        setV(Math.round(to * (1 - Math.pow(1 - k, 3))));
        if (k < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };
    const io = new IntersectionObserver(([en]) => { if (en.isIntersecting) { run(); io.disconnect(); } }, { threshold: 0.4 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [to]);
  return <span ref={ref}>{v.toLocaleString("en-US")}{suffix}</span>;
}

/** شعارا الفيفا والكاف: يظهران فقط إن وُضع ملفاهما في public/img (fifa.png و caf.png) */
export function Partners({ className, labelClass, logoClass }: { className?: string; labelClass?: string; logoClass?: string }) {
  const [found, setFound] = useState<{ src: string; alt: string }[]>([]);
  useEffect(() => {
    const list = [{ src: "/img/fifa.png", alt: "FIFA" }, { src: "/img/caf.png", alt: "CAF" }];
    let alive = true;
    Promise.all(list.map((x) => new Promise<typeof x | null>((res) => { const im = new Image(); im.onload = () => res(x); im.onerror = () => res(null); im.src = x.src; })))
      .then((r) => { if (alive) setFound(r.filter((x): x is { src: string; alt: string } => !!x)); });
    return () => { alive = false; };
  }, []);
  if (!found.length) return null;
  return (
    <div className={className}>
      <span className={labelClass}>عضو في</span>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {found.map((x) => <img key={x.src} src={x.src} alt={x.alt} className={logoClass} />)}
    </div>
  );
}

/** ميل خفيف للبطاقة مع حركة الماوس */
export function Tilt({ children, className }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      className={className}
      onMouseMove={(e) => {
        const el = ref.current; if (!el) return;
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
        el.style.transform = `perspective(800px) rotateX(${(-y * 6).toFixed(2)}deg) rotateY(${(x * 8).toFixed(2)}deg) translateY(-4px)`;
        el.style.setProperty("--mx", `${(x + 0.5) * 100}%`); el.style.setProperty("--my", `${(y + 0.5) * 100}%`);
      }}
      onMouseLeave={() => { if (ref.current) ref.current.style.transform = ""; }}
    >
      {children}
    </div>
  );
}
