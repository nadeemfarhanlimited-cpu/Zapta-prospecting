import { PageHeader, fmt, Badge } from "@/components/ui";
import FilterBar from "@/components/FilterBar";
import { q } from "@/lib/db";
import Importer from "./Importer";

export default async function Page({ searchParams }: { searchParams: Promise<{ search?: string }> }) {
  const { search } = await searchParams;
  const bySource = await q<{ data_source: string; n: number; used: number; valid: number }>(
    "select data_source, count(*)::int n, count(*) filter (where usage_status='Used')::int used, count(*) filter (where email_status='valid')::int valid from contacts group by data_source order by n desc");
  const hits = search ? await q<Record<string, string | null>>(
    `select c.id, c.first_name, c.last_name, c.title, c.email, c.email_status, c.usage_status, c.data_source, co.name company, co.domain,
       (select string_agg(distinct h.campaign_name, ', ') from campaign_handoffs h where h.contact_id=c.id and h.status='sent') campaigns
     from contacts c left join companies co on co.id=c.company_id
     where c.email_normalized ilike $1 or co.name ilike $1 or co.domain ilike $1 or (c.first_name||' '||coalesce(c.last_name,'')) ilike $1 or c.linkedin_normalized ilike $1
     order by c.updated_at desc limit 100`, [`%${search}%`]) : [];
  return (
    <>
      <PageHeader title="Central Database" subtitle="Every company and contact ever extracted or imported — searchable, reusable and deduplicated across campaigns." />
      <div className="grid gap-6 xl:grid-cols-[1fr_420px]">
        <div className="space-y-4">
          <FilterBar values={{ search }} fields={[{ name: "search", label: "Search everything", placeholder: "email, name, company, domain, LinkedIn" }]} />
          {search && (
            <div className="card overflow-hidden">
              <table className="w-full"><thead className="bg-slate-50"><tr><th className="th">Contact</th><th className="th">Company</th><th className="th">Email</th><th className="th">Usage</th><th className="th">Source</th></tr></thead>
                <tbody>{hits.map((h) => (
                  <tr key={h.id} className="border-t border-slate-100">
                    <td className="td"><div className="font-medium">{h.first_name} {h.last_name}</div><div className="text-xs text-slate-400">{h.title}</div></td>
                    <td className="td">{h.company}<div className="text-xs text-slate-400">{h.domain}</div></td>
                    <td className="td text-xs">{h.email}<div><Badge>{h.email_status}</Badge></div></td>
                    <td className="td"><Badge>{h.usage_status}</Badge>{h.campaigns && <div className="text-xs text-slate-400">{h.campaigns}</div>}</td>
                    <td className="td text-xs">{h.data_source}</td>
                  </tr>))}
                  {!hits.length && <tr><td className="td text-slate-500" colSpan={5}>No matches.</td></tr>}
                </tbody></table>
            </div>
          )}
          <div className="card overflow-hidden">
            <div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Records by source</div>
            <table className="w-full"><thead className="bg-slate-50"><tr><th className="th">Source</th><th className="th text-right">Contacts</th><th className="th text-right">Verified valid</th><th className="th text-right">Used in campaigns</th></tr></thead>
              <tbody>{bySource.map((s) => <tr key={s.data_source} className="border-t border-slate-100"><td className="td">{s.data_source}</td><td className="td tabular text-right">{fmt(s.n)}</td><td className="td tabular text-right">{fmt(s.valid)}</td><td className="td tabular text-right">{fmt(s.used)}</td></tr>)}
                {!bySource.length && <tr><td className="td text-slate-500" colSpan={4}>Empty — import a historical list or run a job.</td></tr>}</tbody></table>
          </div>
        </div>
        <div className="card self-start overflow-hidden"><div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Import CSV</div><Importer /></div>
      </div>
    </>
  );
}
