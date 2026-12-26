import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { count, inArray } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { getCurrentUser, homeFor } from "@/lib/auth";
import { Countdown, Counter, Partners, RevealOnScroll, Tilt } from "@/components/landing/LandingFx";
import { LibyaMap } from "@/components/landing/LibyaMap";
import { landingData, type TickerItem } from "@/lib/landing";
import css from "./landing.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "منصّة الاتحاد الليبي لكرة القدم" } };

async function stats() {
  try {
    const [[c], [p], [m], [o]] = await Promise.all([
      db.select({ n: count() }).from(s.clubs),
      db.select({ n: count() }).from(s.players),
      db.select({ n: count() }).from(s.matches).where(inArray(s.matches.status, ["PLAYED", "FORFEIT"])),
      db.select({ n: count() }).from(s.officials),
    ]);
    return { clubs: c.n, players: p.n, matches: m.n, officials: o.n };
  } catch {
    return null;
  }
}

const MODULES = [
  { icon: "🪪", title: "قيد وأوضاع اللاعبين", text: "النادي يبعت طلب القيد بمستنداته من حسابه، واللجنة تراجع وتعتمد وتطبع البطاقة." },
  { icon: "🏆", title: "المسابقات", text: "جدول المباريات، النتائج، والترتيب يتحدّث أوتوماتيك أول ما يصدر القرار." },
  { icon: "🟨", title: "الإنذارات والعقوبات", text: "تراكم البطاقات والإيقافات والغرامات تنحسب بروحها، وما فيش موقوف يدخل القائمة." },
  { icon: "🧑‍⚖️", title: "الحكام والمراقبين", text: "التكليفات، تقرير المباراة الإلكتروني، والتقييم والدرجات في مكان واحد." },
  { icon: "📨", title: "الأمانة العامة", text: "القرارات والمراسلات مرقّمة ومتابَعة، وكل لجنة يوصلها المطلوب منها." },
  { icon: "💰", title: "اللجنة المالية", text: "الغرامات والرسوم ومستحقات الحكام مسجّلة على حساب كل نادي بوضوح." },
];

const TZ = "Africa/Tripoli";
const dayLbl = (iso: string) => {
  const d = new Date(iso), n = new Date();
  const f = (x: Date) => x.toLocaleDateString("en-CA", { timeZone: TZ });
  const diff = Math.round((Date.parse(f(d)) - Date.parse(f(n))) / 864e5);
  if (diff === 0) return "اليوم";
  if (diff === 1) return "غدًا";
  if (diff === -1) return "أمس";
  return d.toLocaleDateString("ar-LY", { weekday: "long", day: "numeric", month: "numeric", timeZone: TZ });
};
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ });

function TickerRow({ m }: { m: TickerItem }) {
  const done = m.status === "PLAYED" || m.status === "FORFEIT";
  return (
    <span className={css.tick}>
      <span className={css.tickDay}>{m.kickoff ? dayLbl(m.kickoff) : ""}</span>
      <b>{m.home}</b>
      {done ? <span className={css.tickScore}>{m.hs} – {m.as}</span>
        : m.status === "POSTPONED" ? <span className={css.tickPost}>مؤجلة</span>
        : <span className={css.tickTime}>{m.kickoff ? hhmm(m.kickoff) : "—"}</span>}
      <b>{m.away}</b>
      {m.venue && <span className={css.tickVenue}>📍 {m.venue}</span>}
    </span>
  );
}

const FLOW = [
  { k: "النادي", t: "يقدّم القوائم والطلبات" },
  { k: "لجنة القيد", t: "تراجع وتعتمد" },
  { k: "لجنة المسابقات", t: "تجدول وتصدر القرارات" },
  { k: "لجنة الحكام", t: "تكلّف وتستلم التقارير" },
  { k: "الجمهور", t: "يتابع النتائج والترتيب" },
];

export default async function Root() {
  const u = await getCurrentUser();
  if (u) redirect(homeFor(u));
  const [st, L] = await Promise.all([stats(), landingData()]);

  return (
    <div className={css.page}>
      <RevealOnScroll />

      {/* ───────── الواجهة ───────── */}
      <header className={css.hero}>
        <div className={css.sky} aria-hidden />
        <div className={`${css.beam} ${css.beamL}`} aria-hidden />
        <div className={`${css.beam} ${css.beamR}`} aria-hidden />
        <div className={css.flagWave} aria-hidden><i /><i /><i /></div>
        <div className={css.dust} aria-hidden>{Array.from({ length: 28 }, (_, i) => <span key={i} style={{ ["--i" as string]: i }} />)}</div>
        <svg className={css.pitch} viewBox="0 0 1000 420" aria-hidden>
          <rect x="20" y="20" width="960" height="380" rx="6" />
          <line x1="500" y1="20" x2="500" y2="400" />
          <circle cx="500" cy="210" r="70" />
          <rect x="20" y="110" width="140" height="200" />
          <rect x="840" y="110" width="140" height="200" />
          <rect x="20" y="160" width="50" height="100" />
          <rect x="930" y="160" width="50" height="100" />
        </svg>

        {L.ticker.length > 0 && (
          <div className={css.ticker} aria-label="مباريات الدوري">
            <span className={css.tickerTag}><i />مباريات الدوري</span>
            <div className={css.tickerTrack}>
              <div className={css.tickerMove} style={{ animationDuration: `${Math.max(30, L.ticker.length * 7)}s` }}>
                {[0, 1].map((k) => <div key={k} className={css.tickerSet} aria-hidden={k === 1}>{L.ticker.map((m) => <TickerRow key={`${k}-${m.id}`} m={m} />)}</div>)}
              </div>
            </div>
          </div>
        )}
        <nav className={css.nav}>
          <div className={css.brand}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/img/logo-128.png" alt="" />
            <span>الاتحاد الليبي لكرة القدم</span>
          </div>
          <div className={css.navLinks}>
            <a href="#modules">المنصّة</a>
            <a href="#video">الفيديو</a>
            <Link href="/league">الدوري الممتاز</Link>
            <Link href="/login" className={css.navCta}>تسجيل الدخول</Link>
          </div>
        </nav>

        <div className={css.heroBody}>
          <div className={css.crest}>
            <div className={css.ring} aria-hidden />
            <div className={css.ring2} aria-hidden />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/img/logo-256.png" alt="شعار الاتحاد الليبي لكرة القدم" />
          </div>
          <p className={css.kicker}>Libyan Football Federation</p>
          <h1 className={css.title}>
            <span className={css.l1}>منصّة الاتحاد الليبي لكرة القدم</span>
            <span className={css.l2}>كورة ليبية… <em>بنظام واحد</em></span>
          </h1>
          <p className={css.lead}>القيد، المسابقات، الحكام، العقوبات، والقرارات — كلها مترابطة وأونلاين، من الأندية إلى لجان الاتحاد.</p>
          <div className={css.ctas}>
            <Link href="/login" className={css.btnGold}>الدخول للمنصّة</Link>
            <a href="#video" className={css.btnGhost}>▶ شوف كيف تخدم</a>
            <Link href="/league" className={css.btnGhost}>🏆 الدوري الممتاز</Link>
          </div>
        </div>

        <Partners className={css.partners} labelClass={css.partnersLabel} logoClass={css.partner} />
        <a href="#stats" className={css.scrollHint} aria-label="انزل">
          <span />
        </a>
      </header>

      {/* ───────── أرقام ───────── */}
      {st && (
        <section id="stats" className={css.stats}>
          {[
            { n: st.clubs, l: "نادي" },
            { n: st.players, l: "لاعب مسجّل" },
            { n: st.matches, l: "مباراة معتمدة" },
            { n: st.officials, l: "حكم ومراقب" },
          ].map((x, i) => (
            <div key={x.l} className={css.stat} data-reveal style={{ transitionDelay: `${i * 90}ms` }}>
              <b><Counter to={x.n} /></b>
              <span>{x.l}</span>
            </div>
          ))}
        </section>
      )}

      {/* ───────── المباراة القادمة ───────── */}
      {L.next && L.next.kickoff && (
        <section className={css.section}>
          <div className={css.nextCard} data-reveal>
            <span className={css.eyebrow}>المباراة الجاية</span>
            <div className={css.nextTeams}>
              <b>{L.next.home}</b><span className={css.vs}>VS</span><b>{L.next.away}</b>
            </div>
            <p className={css.nextMeta}>{dayLbl(L.next.kickoff)} — {hhmm(L.next.kickoff)}{L.next.venue ? ` — 📍 ${L.next.venue}` : ""}{L.next.group ? ` — المجموعة ${L.next.group}` : ""}</p>
            <Countdown to={L.next.kickoff} className={css.cd} cellClass={css.cdCell} />
          </div>
        </section>
      )}

      {/* ───────── الوحدات ───────── */}
      <section id="modules" className={css.section}>
        <div className={css.head} data-reveal>
          <span className={css.eyebrow}>المنصّة</span>
          <h2>كل لجنة في مكانها… <em>وكلهم يشوفوا نفس الصورة</em></h2>
        </div>
        <div className={css.grid}>
          {MODULES.map((m, i) => (
            <div key={m.title} data-reveal style={{ transitionDelay: `${(i % 3) * 110}ms` }}>
              <Tilt className={css.card}>
                <div className={css.cardIcon}>{m.icon}</div>
                <h3>{m.title}</h3>
                <p>{m.text}</p>
              </Tilt>
            </div>
          ))}
        </div>
      </section>

      {/* ───────── الخريطة ───────── */}
      {L.cities.length > 0 && (
        <section className={css.section}>
          <div className={css.head} data-reveal>
            <span className={css.eyebrow}>من الشرق للغرب</span>
            <h2>أندية الدوري الممتاز <em>على خريطة ليبيا</em></h2>
          </div>
          <div data-reveal><LibyaMap cities={L.cities} /></div>
        </section>
      )}

      {/* ───────── الترتيب والهدافون ───────── */}
      {L.competition && (L.groups.some((g) => g.rows.length) || L.scorers.length > 0) && (
        <section className={css.section}>
          <div className={css.head} data-reveal>
            <span className={css.eyebrow}>{L.competition.name}</span>
            <h2>الترتيب <em>والهدّافين</em></h2>
          </div>
          <div className={css.tables}>
            {L.groups.filter((g) => g.rows.length).map((g, gi) => (
              <div key={g.group} className={css.tBox} data-reveal style={{ transitionDelay: `${gi * 120}ms` }}>
                <h3>{g.group ? `المجموعة ${g.group}` : "الترتيب"}</h3>
                <table>
                  <thead><tr><th>#</th><th className={css.tl}>الفريق</th><th>لعب</th><th>الفارق</th><th>النقاط</th></tr></thead>
                  <tbody>{g.rows.map((r, i) => (
                    <tr key={r.name}><td><span className={i === 0 ? css.rk1 : css.rk}>{i + 1}</span></td><td className={css.tl}>{r.name}</td><td>{r.p}</td><td dir="ltr">{r.gd > 0 ? "+" : ""}{r.gd}</td><td className={css.pts}>{r.pts}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            ))}
            {L.scorers.length > 0 && (
              <div className={css.tBox} data-reveal style={{ transitionDelay: "240ms" }}>
                <h3>⚽ الهدّافين</h3>
                <ol className={css.scorers}>{L.scorers.map((x, i) => (
                  <li key={x.name + i}><span className={i === 0 ? css.rk1 : css.rk}>{i + 1}</span><div><b>{x.name}</b><small>{x.club}</small></div><em>{x.goals}</em></li>
                ))}</ol>
              </div>
            )}
          </div>
          <div className={css.ctas} style={{ animation: "none" }}><Link href={`/league/${L.competition.id}`} className={css.btnGhost}>الترتيب الكامل والنتائج ←</Link></div>
        </section>
      )}

      {/* ───────── الفيديو ───────── */}
      <section id="video" className={`${css.section} ${css.videoSec}`}>
        <div className={css.head} data-reveal>
          <span className={css.eyebrow}>في أقل من دقيقة</span>
          <h2>شوف المنصّة <em>كيف تخدم</em></h2>
        </div>
        <div className={css.videoWrap} data-reveal>
          <video src="/video/intro.mp4" poster="/video/poster.jpg" controls playsInline preload="metadata" />
        </div>
      </section>

      {/* ───────── المسار ───────── */}
      <section className={css.section}>
        <div className={css.head} data-reveal>
          <span className={css.eyebrow}>المسار</span>
          <h2>من النادي… <em>إلى الجمهور</em></h2>
        </div>
        <ol className={css.flow}>
          {FLOW.map((f, i) => (
            <li key={f.k} data-reveal style={{ transitionDelay: `${i * 120}ms` }}>
              <span className={css.flowNum}>{i + 1}</span>
              <b>{f.k}</b>
              <small>{f.t}</small>
            </li>
          ))}
        </ol>
      </section>

      {/* ───────── دعوة ───────── */}
      <section className={css.final} data-reveal>
        <h2>جاهز؟</h2>
        <p>ادخل بحساب ناديك أو لجنتك وكمّل شغلك من أي مكان.</p>
        <div className={css.ctas}>
          <Link href="/login" className={css.btnGold}>تسجيل الدخول</Link>
          <Link href="/league" className={css.btnGhost}>نتائج وترتيب الدوري</Link>
        </div>
      </section>

      <footer className={css.footer}>
        <div className={css.footFlag} aria-hidden><i /><i /><i /></div>
        <p>© {new Date().getFullYear()} منصّة الاتحاد الليبي لكرة القدم</p>
      </footer>
    </div>
  );
}
