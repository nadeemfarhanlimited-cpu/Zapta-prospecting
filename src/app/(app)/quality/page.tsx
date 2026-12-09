import Link from "next/link";
import { Badge, PageHeader, Empty, fmt, when } from "@/components/ui";
import { q, q1 } from "@/lib/db";
import { DuplicateActions, RemoveSuppression, SuppressionForm } from "./QualityClient";

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

export default async function Page() {
  const comp = (await q1<Record<string, number>>(`select count(*)::int total, count(email)::int email, count(phone)::int phone, count(linkedin_url)::int linkedin, count(title)::int title,
      count(company_id)::int company, count(state)::int state, count(*) filter (where email_status='valid')::int valid, count(*) filter (where email_status='invalid')::int invalid,
      count(*) filter (where email_status='catch_all')::int catch_all, count(*) filter (where email_status='unverified')::int unverified from contacts`))!;
  const reasons = await q<{ stage: string; reason: string; n: number }>(
    `select stage, key reason, sum(value::int)::int n from job_steps, jsonb_each_text(reasons) where stage in ('company_qualification','hiring_signals','qualification','contact_enrichment')
     group by stage, key order by n desc limit 15`);
  const reviewCompanies = await q<{ job_id: string; name: string; n: number }>(
    `select jc.job_id, j.name, count(*)::int n from job_companies jc join search_jobs j on j.id = jc.job_id where jc.state='review' group by jc.job_id, j.name order by max(jc.created_at) desc limit 20`);
  const reviewContacts = (await q1<{ n: number }>("select count(distinct contact_id)::int n from job_people where state='review'"))!.n;
  const dups = await q<{ id: string; match_key: string; candidate: Record<string, string>; created_at: string; existing: Record<string, string> }>(
    `select d.id, d.match_key, d.candidate, d.created_at, to_jsonb(c) - 'field_provenance' as existing from duplicate_reviews d join contacts c on c.id = d.existing_id where d.status='open' order by d.created_at desc limit 50`);
  const supp = await q<{ id: string; type: string; value: string; reason: string | null; created_at: string }>("select id, type, value, reason, created_at from suppression_list order by created_at desc limit 100");
  const suppTotal = (await q1<{ n: number }>("select count(*)::int n from suppression_list"))!.n;
  return (
    <>
      <PageHeader title="Data Quality Center" subtitle="Completeness, rejection reasons, review queues, duplicates and suppression." />
      <div className="grid gap-6 xl:grid-cols-2">
        <section className="card p-4">
          <h2 className="mb-3 text-sm font-semibold">Field completeness ({fmt(comp.total)} contacts)</h2>
          <div className="grid grid-cols-3 gap-3 text-sm">
            {(["email", "title", "company", "linkedin", "phone", "state"] as const).map((k) => (
              <div key={k}><div className="text-xs uppercase text-slate-500">{k}</div><div className="tabular text-lg font-semibold">{pct(comp[k], comp.total)}</div>
                <div className="h-1 rounded bg-slate-100"><div className="h-1 rounded bg-[var(--color-accent)]" style={{ width: pct(comp[k], comp.total) === "—" ? 0 : pct(comp[k], comp.total) }} /></div></div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-3 text-xs">
            <span><Badge>valid</Badge> {fmt(comp.valid)}</span><span><Badge>catch_all</Badge> {fmt(comp.catch_all)}</span><span><Badge>invalid</Badge> {fmt(comp.invalid)}</span><span><Badge>unverified</Badge> {fmt(comp.unverified)}</span>
          </div>
        </section>
        <section className="card p-4">
          <h2 className="mb-3 text-sm font-semibold">Top rejection reasons (all jobs)</h2>
          {reasons.length ? <ul className="space-y-1 text-sm">{reasons.map((r) => <li key={r.stage + r.reason} className="flex justify-between gap-3"><span className="text-slate-600"><span className="text-xs text-slate-400">{r.stage.replace(/_/g, " ")} · </span>{r.reason}</span><span className="tabular">{fmt(r.n)}</span></li>)}</ul> : <Empty>No rejections recorded yet.</Empty>}
        </section>
        <section className="card p-4">
          <h2 className="mb-1 text-sm font-semibold">Review queues</h2>
          <p className="mb-3 text-xs text-slate-500">Records whose required criteria could not be confirmed (Unknown). They are never auto-qualified.</p>
          <div className="mb-3 text-sm"><Link className="text-[var(--color-accent)] underline" href="/contacts?state=review">{fmt(reviewContacts)} contacts need review</Link></div>
          {reviewCompanies.length ? <ul className="space-y-1 text-sm">{reviewCompanies.map((r) => <li key={r.job_id}><Link className="underline" href={`/companies?job=${r.job_id}&state=review`}>{fmt(r.n)} companies</Link> <span className="text-slate-500">in “{r.name}”</span></li>)}</ul> : <p className="text-sm text-slate-500">No companies awaiting review.</p>}
        </section>
        <section className="card overflow-hidden">
          <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Suppression / DNC list ({fmt(suppTotal)})</h2>
          <SuppressionForm />
          <ul className="max-h-56 divide-y divide-slate-100 overflow-auto border-t border-slate-100 text-sm">
            {supp.map((s) => <li key={s.id} className="flex items-center justify-between px-4 py-1.5"><span><Badge tone="gray">{s.type}</Badge> {s.value} {s.reason && <span className="text-xs text-slate-400">— {s.reason}</span>}</span><RemoveSuppression id={s.id} /></li>)}
          </ul>
        </section>
      </div>
      <section id="duplicates" className="card mt-6 overflow-hidden">
        <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Possible duplicates ({dups.length} open)</h2>
        {dups.length ? (
          <table className="w-full"><thead className="bg-slate-50"><tr><th className="th">Matched on</th><th className="th">Existing record</th><th className="th">Incoming candidate</th><th className="th">Action</th></tr></thead>
            <tbody>{dups.map((d) => (
              <tr key={d.id} className="border-t border-slate-100">
                <td className="td"><Badge>{d.match_key}</Badge><div className="text-xs text-slate-400">{when(d.created_at)}</div></td>
                <td className="td text-xs">{d.existing.first_name} {d.existing.last_name} · {d.existing.title}<br />{d.existing.email} <span className="text-slate-400">({d.existing.data_source})</span></td>
                <td className="td text-xs">{d.candidate.first_name} {d.candidate.last_name} · {d.candidate.title}<br />{d.candidate.email} <span className="text-slate-400">({d.candidate.source})</span></td>
                <td className="td"><DuplicateActions id={d.id} /></td>
              </tr>))}</tbody></table>
        ) : <Empty>No open duplicate reviews.</Empty>}
      </section>
    </>
  );
}
