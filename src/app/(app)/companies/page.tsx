import { Badge, PageHeader, Pager, Empty, fmt } from "@/components/ui";
import FilterBar from "@/components/FilterBar";
import BulkTable from "@/components/BulkTable";
import { q } from "@/lib/db";
import type { Decision } from "@/lib/qualify";

const PER = 50;
type SP = { job?: string; state?: string; search?: string; page?: string };

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? 1));
  const p: unknown[] = []; const w: string[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); w.push(sql.replaceAll("?", `$${p.length}`)); };
  if (sp.job) add("jc.job_id = ?", sp.job);
  if (sp.state) add("jc.state = ?", sp.state);
  if (sp.search) add("(co.name ilike ? or co.domain ilike ?)", `%${sp.search}%`);
  const from = sp.job || sp.state ? "companies co join job_companies jc on jc.company_id = co.id" : "companies co left join lateral (select * from job_companies x where x.company_id = co.id order by created_at desc limit 1) jc on true";
  const where = w.length ? `where ${w.join(" and ")}` : "";
  const rows = await q<Record<string, unknown>>(
    `select co.id, co.name, co.domain, co.industry, co.subindustry, co.employee_count, co.hq_city, co.hq_state, co.hq_country, co.phone, jc.state, jc.score, jc.evaluation, jc.job_id,
       (select count(*) from contacts c where c.company_id = co.id)::int contacts, (select count(*) from hiring_signals h where h.company_id = co.id and h.is_active)::int jobs_open
     from ${from} ${where} order by co.updated_at desc limit ${PER} offset ${(page - 1) * PER}`, p);
  const total = (await q<{ n: number }>(`select count(*)::int n from ${from} ${where}`, p))[0].n;
  const qs = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "page") as [string, string][]).toString();
  const cells = (r: Record<string, unknown>) => {
    const ev = r.evaluation as Decision | null;
    return [
      <div key="n"><div className="font-medium">{r.name ? String(r.name) : <span className="text-slate-400">(no name)</span>}</div><div className="text-xs text-slate-400">{String(r.domain ?? "")}</div></div>,
      <div key="i">{String(r.industry ?? "—")}<div className="text-xs text-slate-400">{String(r.subindustry ?? "")}</div></div>,
      <span key="e" className="tabular">{fmt(r.employee_count as number)}</span>,
      [r.hq_city, r.hq_state, r.hq_country].filter(Boolean).join(", ") || "—",
      <div key="s">{r.state ? <Badge>{String(r.state)}</Badge> : "—"}{ev?.reasons?.length ? <div className="mt-0.5 max-w-[260px] text-xs text-slate-500">{ev.reasons.slice(0, 2).join("; ")}</div> : null}</div>,
      <span key="c" className="tabular">{fmt(r.contacts as number)}{(r.jobs_open as number) ? <span className="ml-1 text-xs text-emerald-700">· {String(r.jobs_open)} open roles</span> : null}</span>,
    ];
  };
  const head = ["Company", "Industry", "Employees", "HQ", "ICP result", "Contacts"];
  return (
    <>
      <PageHeader title="Companies" subtitle="Discovered companies and their qualification outcome." />
      <FilterBar values={sp} fields={[
        { name: "search", label: "Search", placeholder: "name or domain" },
        { name: "state", label: "Result", options: [["", "Any"], ["qualified", "Qualified"], ["people_searched", "People searched"], ["review", "Needs review"], ["rejected", "Rejected"]] },
        { name: "job", label: "Job id", placeholder: "optional" },
      ]} />
      <div className="card overflow-hidden">
        {!rows.length ? <Empty>No companies match.</Empty> : sp.job && sp.state === "review" ? (
          <BulkTable head={head} rows={rows.map((r) => ({ id: String(r.id), cells: cells(r) }))} actions={[
            { label: "Approve (qualify)", endpoint: "/api/companies/review", payload: { job_id: sp.job, decision: "qualified" }, idsKey: "company_ids", tone: "primary" },
            { label: "Reject", endpoint: "/api/companies/review", payload: { job_id: sp.job, decision: "rejected" }, idsKey: "company_ids", tone: "danger" },
          ]} />
        ) : (
          <table className="w-full"><thead className="bg-slate-50"><tr>{head.map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{rows.map((r) => <tr key={String(r.id)} className="border-t border-slate-100">{cells(r).map((c, i) => <td key={i} className="td">{c}</td>)}</tr>)}</tbody></table>
        )}
        <Pager page={page} total={total} perPage={PER} base={`/companies?${qs}`} />
      </div>
      {sp.job && sp.state !== "review" && <p className="mt-2 text-xs text-slate-500">To approve companies whose criteria were unknown, filter Result = Needs review for this job. Then use Retry on the job to search their people.</p>}
    </>
  );
}
