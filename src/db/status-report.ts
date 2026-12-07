// تقرير حالة (قراءة فقط): آخر أسبوع أُدخل في كل مسابقة وآخر قرارات الجولات — لا يغيّر شيئًا
// npx tsx --require ./scripts/no-server-only.cjs src/db/status-report.ts data/status-report.txt
import "dotenv/config";
import { writeFileSync } from "fs";
import { sql } from "drizzle-orm";
import { db } from "./index";

const rows = async <T,>(q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { rows: T[] }).rows;
(async () => {
  const out: string[] = [`تقرير الحالة — ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`, ""];
  type C = { id: number; name: string; season: string };
  const comps = await rows<C>(sql`select c.id, c.name, s.name season from competitions c join seasons s on s.id = c.season_id where s.is_current order by c.id`);
  for (const c of comps) {
    const st = await rows<{ round: number; total: number; played: number; approved: number; sched: number; postponed: number; first: string | null; last: string | null }>(sql`
      select round, count(*)::int total,
        sum(case when status in ('PLAYED','FORFEIT') then 1 else 0 end)::int played,
        sum(case when report_status = 'APPROVED' then 1 else 0 end)::int approved,
        sum(case when status = 'SCHEDULED' then 1 else 0 end)::int sched,
        sum(case when status = 'POSTPONED' then 1 else 0 end)::int postponed,
        to_char(min(kickoff at time zone 'Africa/Tripoli'), 'YYYY-MM-DD') first, to_char(max(kickoff at time zone 'Africa/Tripoli'), 'YYYY-MM-DD') last
      from matches where competition_id = ${c.id} group by round order by round`);
    if (!st.length) continue;
    const lastPlayed = [...st].reverse().find((r) => r.played > 0);
    const lastApproved = [...st].reverse().find((r) => r.approved > 0);
    out.push(`■ ${c.name} (${c.season})`);
    out.push(`  آخر أسبوع أُدخلت نتائجه: ${lastPlayed ? `الأسبوع ${lastPlayed.round} (${lastPlayed.played}/${lastPlayed.total} مباراة، ${lastPlayed.first ?? "—"} إلى ${lastPlayed.last ?? "—"})` : "لا يوجد"}`);
    out.push(`  آخر أسبوع معتمد تقاريره: ${lastApproved ? `الأسبوع ${lastApproved.round} (${lastApproved.approved}/${lastApproved.total})` : "لا يوجد"}`);
    out.push(`  الأسابيع في الجدول: ${st.length} — الأسابيع:`);
    for (const r of st) out.push(`    أ${r.round}: ${r.total} مباراة | لُعبت ${r.played} | معتمدة ${r.approved} | مجدولة ${r.sched} | مؤجلة ${r.postponed} | ${r.first ?? "—"}${r.last && r.last !== r.first ? " → " + r.last : ""}`);
    const pend = await rows<{ round: number; h: string; a: string; status: string; k: string | null }>(sql`
      select m.round, h.name h, a.name a, m.status, to_char(m.kickoff at time zone 'Africa/Tripoli', 'YYYY-MM-DD') k from matches m
      join clubs h on h.id = m.home_club_id join clubs a on a.id = m.away_club_id
      where m.competition_id = ${c.id} and m.status in ('POSTPONED') order by m.round`);
    if (pend.length) { out.push("  المباريات المؤجلة:"); pend.forEach((p) => out.push(`    أ${p.round}: ${p.h} × ${p.a} ${p.k ?? ""}`)); }
    const decs = await rows<{ number: string | null; round: number; grp: string | null; status: string; d: string | null; n: number }>(sql`
      select number, round, group_name grp, status, to_char(issue_date, 'YYYY-MM-DD') d, coalesce(jsonb_array_length(match_ids), 0)::int n
      from round_decisions where competition_id = ${c.id} order by round desc, coalesce(issue_date, '1900-01-01') desc, id desc limit 12`);
    out.push(`  آخر قرارات الجولات (${decs.length}):`);
    if (!decs.length) out.push("    لا توجد");
    decs.forEach((x) => out.push(`    قرار ${x.number ?? "(بلا رقم)"} — الأسبوع ${x.round}${x.grp ? ` — المجموعة ${x.grp}` : ""} — ${x.status === "ISSUED" ? "صادر" : "مسودة"} ${x.d ?? ""}${x.n ? ` — ${x.n} مباراة` : ""}`));
    out.push("");
  }
  const susp = await rows<{ n: number; last: string | null }>(sql`select count(*)::int n, to_char(max(created_at at time zone 'Africa/Tripoli'), 'YYYY-MM-DD HH24:MI') last from suspensions`);
  out.push(`الإيقافات المسجلة: ${susp[0].n} — آخر إدخال: ${susp[0].last ?? "—"}`);
  const gd = await rows<{ number: string; date: string; title: string; status: string }>(sql`select number, to_char(date, 'YYYY-MM-DD') date, title, status from decisions order by date desc, id desc limit 10`);
  if (gd.length) { out.push("", "آخر القرارات الإدارية (سجل القرارات):"); gd.forEach((x) => out.push(`  ${x.number} — ${x.date} — ${x.title} (${x.status})`)); }
  const file = process.argv[2] || "data/status-report.txt";
  writeFileSync(file, out.join("\n"), "utf8");
  console.log(out.join("\n"));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
