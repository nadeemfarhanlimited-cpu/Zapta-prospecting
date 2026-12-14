import Link from "next/link";
import { Badge, PageHeader, Pager, Empty } from "@/components/ui";
import BulkTable from "@/components/BulkTable";
import FilterBar from "@/components/FilterBar";
import VerifyAll from "./VerifyAll";
import { q } from "@/lib/db";

const PER = 50;
type SP = { job?: string; state?: string; review?: string; email?: string; search?: string; page?: string };

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? 1));
  const w: string[] = [], p: unknown[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); w.push(sql.replaceAll("?", `$${p.length}`)); };
  if (sp.job) add("jp.job_id = ?", sp.job);
  if (sp.state) add("jp.state = ?", sp.state);
  if (sp.review) add("c.review_status = ?", sp.review);
  if (sp.email) add("c.email_status = ?", sp.email);
  if (sp.search) add("(c.email_normalized ilike ? or co.name ilike ? or (c.first_name || ' ' || coalesce(c.last_name,'')) ilike ?)", `%${sp.search}%`);
  const where = w.length ? `where ${w.join(" and ")}` : "";
  const jpJoin = `left join lateral (select job_id, state, evaluation, reject_reason from job_people x where x.contact_id = c.id ${sp.job ? "and x.job_id = $1" : ""} order by x.updated_at desc limit 1) jp on true`;
  const rows = await q<Record<string, string | null> & { evaluation: { reasons?: string[] } | null }>(
    `select c.id, c.first_name, c.last_name, c.title, c.email, c.email_status, c.review_status, c.usage_status, c.data_source, c.state, c.linkedin_url,
            co.name company, co.domain, jp.state as qstate, jp.evaluation, jp.reject_reason
     from contacts c left join companies co on co.id = c.company_id ${jpJoin} ${where}
     order by c.created_at desc limit ${PER} offset ${(page - 1) * PER}`, p);
  const total = (await q<{ n: number }>(`select count(*)::int n from contacts c left join companies co on co.id = c.company_id ${jpJoin} ${where}`, p))[0].n;
  const unchecked = (await q<{ n: number }>("select count(*)::int n from contacts c where c.email_normalized is not null and c.email_status = 'unverified' and not exists (select 1 from email_verification_jobs j where j.email_normalized = c.email_normalized and j.status = 'pending')"))[0].n;
  const qs = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "page") as [string, string][]).toString();
  return (
    <>
      <PageHeader title="Contacts" subtitle="Inspect, approve or reject records. Only approved contacts can go to Smartlead." actions={<div className="flex items-start gap-2"><VerifyAll count={unchecked} /><Link className="btn-ghost" href={`/export?${sp.job ? `job_id=${sp.job}` : ""}`}>Export</Link></div>} />
      <FilterBar values={sp} fields={[
        { name: "search", label: "Search", placeholder: "name, email, company" },
        { name: "state", label: "ICP result", options: [["", "Any"], ["qualified", "Qualified"], ["review", "Needs review"], ["rejected", "Rejected"]] },
        { name: "review", label: "Review status", options: [["", "Any"], ["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"]] },
        { name: "email", label: "Email status", options: [["", "Any"], ["valid", "Valid"], ["catch_all", "Catch-all"], ["unknown", "Unknown"], ["unverified", "Unverified"], ["invalid", "Invalid"], ["no_email", "No email"]] },
      ]} />
      {sp.job && <p className="mb-2 text-xs text-slate-500">Filtered to job <Link className="underline" href={`/processing/${sp.job}`}>{sp.job.slice(0, 8)}</Link> · <Link className="underline" href="/contacts">clear</Link></p>}
      <div className="card overflow-hidden">
        {rows.length ? (
          <BulkTable
            head={["Name", "Title", "Company", "Email", "ICP result", "Review", "Source"]}
            actions={[
              { label: "Approve", endpoint: "/api/contacts/review", payload: { status: "approved" }, tone: "primary" },
              { label: "Reject", endpoint: "/api/contacts/review", payload: { status: "rejected" }, tone: "danger" },
              { label: "Reset to pending", endpoint: "/api/contacts/review", payload: { status: "pending" } },
              { label: "Verify emails", endpoint: "/api/contacts/verify", payload: {} },
            ]}
            rows={rows.map((r) => ({
              id: r.id!,
              cells: [
                <div key="n"><div className="font-medium">{[r.first_name, r.last_name].filter(Boolean).join(" ") || "—"}</div>{r.linkedin_url && <a className="text-xs text-[var(--color-accent)] underline" href={r.linkedin_url} target="_blank" rel="noreferrer">LinkedIn</a>}</div>,
                r.title ?? "—",
                <div key="c">{r.company ?? "—"}<div className="text-xs text-slate-400">{r.domain}{r.state ? ` · ${r.state}` : ""}</div></div>,
                <div key="e" className="text-xs">{r.email ?? "—"}<div className="mt-0.5"><Badge>{r.email_status}</Badge></div></div>,
                <div key="q">{r.qstate ? <Badge>{r.qstate}</Badge> : <span className="text-xs text-slate-400">imported</span>}{r.reject_reason && <div className="mt-0.5 max-w-[220px] text-xs text-slate-500">{r.reject_reason}</div>}</div>,
                <div key="r"><Badge>{r.review_status}</Badge> <Badge>{r.usage_status}</Badge></div>,
                <span key="s" className="text-xs">{r.data_source}</span>,
              ],
            }))}
          />
        ) : <Empty>No contacts match.</Empty>}
        <Pager page={page} total={total} perPage={PER} base={`/contacts?${qs}`} />
      </div>
    </>
  );
}
