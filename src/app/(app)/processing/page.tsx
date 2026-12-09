import Link from "next/link";
import { Badge, Empty, PageHeader, fmt, when } from "@/components/ui";
import { q } from "@/lib/db";
import { STAGES } from "@/lib/pipeline/stages";

export default async function Page() {
  const jobs = await q<{ id: string; name: string; status: string; current_stage: string | null; created_at: string; finished_at: string | null; error: string | null; done: number; companies: number; people: number; qualified: number }>(
    `select j.id, j.name, j.status, j.current_stage, j.created_at, j.finished_at, j.error,
      (select count(*) from job_steps s where s.job_id=j.id and s.status in ('completed','skipped'))::int done,
      (select count(*) from job_companies c where c.job_id=j.id)::int companies,
      (select count(*) from job_people p where p.job_id=j.id)::int people,
      (select count(*) from job_people p where p.job_id=j.id and p.state='qualified')::int qualified
     from search_jobs j order by j.created_at desc limit 200`);
  return (
    <>
      <PageHeader title="Processing Center" subtitle="Every extraction job, its stage and its outcome." actions={<Link className="btn-primary" href="/search">New job</Link>} />
      <div className="card overflow-hidden">
        {jobs.length ? (
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Job</th><th className="th">Status</th><th className="th">Progress</th><th className="th text-right">Companies</th><th className="th text-right">People</th><th className="th text-right">Qualified</th></tr></thead>
            <tbody>{jobs.map((j) => (
              <tr key={j.id} className="border-t border-slate-100">
                <td className="td"><Link className="font-medium text-[var(--color-accent)] hover:underline" href={`/processing/${j.id}`}>{j.name}</Link><div className="text-xs text-slate-400">{when(j.created_at)}</div></td>
                <td className="td"><Badge>{j.status}</Badge>{j.error && <div className="mt-1 max-w-xs truncate text-xs text-red-600" title={j.error}>{j.error}</div>}</td>
                <td className="td w-56"><div className="h-1.5 rounded bg-slate-100"><div className="h-1.5 rounded bg-[var(--color-accent)]" style={{ width: `${(j.done / STAGES.length) * 100}%` }} /></div><div className="mt-1 text-xs text-slate-400">{j.done}/{STAGES.length} stages{j.current_stage && j.status === "running" ? ` · ${j.current_stage.replace(/_/g, " ")}` : ""}</div></td>
                <td className="td tabular text-right">{fmt(j.companies)}</td><td className="td tabular text-right">{fmt(j.people)}</td><td className="td tabular text-right">{fmt(j.qualified)}</td>
              </tr>))}
            </tbody>
          </table>
        ) : <Empty>No jobs yet.</Empty>}
      </div>
    </>
  );
}
