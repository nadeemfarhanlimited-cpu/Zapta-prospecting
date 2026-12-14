import Link from "next/link";
import { Badge, PageHeader, Stat, fmt, when, Empty } from "@/components/ui";
import { q, q1 } from "@/lib/db";
import { PROVIDERS, providerReady, type ProviderId } from "@/lib/integrations";

export default async function Dashboard() {
  const s = (await q1<Record<string, number>>(`select
    (select count(*) from companies)::int companies,
    (select count(*) from contacts)::int contacts,
    (select count(distinct contact_id) from job_people where state='qualified')::int qualified,
    (select count(*) from job_people where state='rejected')::int rejected,
    (select count(*) from job_people where state='review')::int review,
    (select greatest(count(*) - (select count(*) from contacts), 0) from contact_sources)::int merged,
    (select count(*) from duplicate_reviews where status='open')::int dup_open,
    (select count(*) from contacts where email_status='valid')::int verified,
    (select count(*) from search_jobs where status in ('queued','running'))::int active,
    (select count(*) from contacts where review_status='approved' and usage_status='Unused')::int ready`))!;
  const jobs = await q<{ id: string; name: string; status: string; current_stage: string | null; created_at: string; qualified: number; total: number }>(
    `select j.id, j.name, j.status, j.current_stage, j.created_at,
       (select count(*) from job_people p where p.job_id=j.id and p.state='qualified')::int qualified, (select count(*) from job_people p where p.job_id=j.id)::int total
     from search_jobs j order by j.created_at desc limit 8`);
  const providers = await Promise.all((["anthropic", "apollo", "millionverifier", "emailawesome", "smartlead", "growme", "salesnav"] as ProviderId[]).map(async (p) => ({ p, r: await providerReady(p) })));
  const usage = await q<{ provider: string; calls: number; credits: number; errors: number }>("select provider, sum(calls)::int calls, sum(credits)::float credits, sum(errors)::int errors from api_usage where day = current_date group by provider");
  return (
    <>
      <PageHeader title="Dashboard" subtitle="Live totals from the central database." actions={<Link href="/icp" className="btn-primary">New ICP</Link>} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Stat label="Companies discovered" value={fmt(s.companies)} href="/companies" />
        <Stat label="Contacts extracted" value={fmt(s.contacts)} href="/contacts" />
        <Stat label="Qualified records" value={fmt(s.qualified)} hint={`${fmt(s.review)} awaiting review`} href="/contacts?state=qualified" />
        <Stat label="Rejected records" value={fmt(s.rejected)} href="/quality" />
        <Stat label="Duplicates" value={fmt(s.merged)} hint={`source records merged · ${fmt(s.dup_open)} open reviews`} href="/quality#duplicates" />
        <Stat label="Verified emails" value={fmt(s.verified)} />
        <Stat label="Active jobs" value={fmt(s.active)} href="/processing" />
        <Stat label="Approved, unused" value={fmt(s.ready)} hint="ready for Smartlead" href="/smartlead" />
      </div>
      <div className="mt-6 grid gap-6 xl:grid-cols-[1fr_360px]">
        <div className="card overflow-hidden">
          <div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Recent extraction history</div>
          {jobs.length ? (
            <table className="w-full">
              <tbody>{jobs.map((j) => (
                <tr key={j.id} className="border-t border-slate-100 first:border-0">
                  <td className="td"><Link className="font-medium text-[var(--color-accent)] hover:underline" href={`/processing/${j.id}`}>{j.name}</Link><div className="text-xs text-slate-400">{when(j.created_at)}</div></td>
                  <td className="td"><Badge>{j.status}</Badge>{j.current_stage && j.status === "running" && <div className="mt-0.5 text-xs text-slate-400">{j.current_stage.replace(/_/g, " ")}</div>}</td>
                  <td className="td tabular text-right">{fmt(j.qualified)} qualified<div className="text-xs text-slate-400">of {fmt(j.total)} people</div></td>
                </tr>))}
              </tbody>
            </table>
          ) : <Empty>No jobs yet. Start with an ICP in ICP Studio.</Empty>}
        </div>
        <div className="card overflow-hidden">
          <div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Provider / API status</div>
          <ul className="divide-y divide-slate-100">
            {providers.map(({ p, r }) => {
              const u = usage.find((x) => x.provider === p);
              return (
                <li key={p} className="flex items-center justify-between px-4 py-2.5 text-sm">
                  <div>{PROVIDERS[p].label}{u && <div className="text-xs text-slate-400">today: {fmt(u.calls)} calls{u.credits ? ` · ${fmt(u.credits)} credits` : ""}{u.errors ? ` · ${u.errors} errors` : ""}</div>}</div>
                  <Badge tone={r.ready ? "green" : "gray"}>{r.ready ? "ready" : p === "salesnav" || r.reason?.includes("Disabled") ? "disabled" : p === "growme" ? "CSV import" : "not configured"}</Badge>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </>
  );
}
