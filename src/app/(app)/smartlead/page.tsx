import { PageHeader, Badge, when } from "@/components/ui";
import { q } from "@/lib/db";
import { providerReady } from "@/lib/integrations";
import Handoff from "./Handoff";

export default async function Page() {
  const ready = await providerReady("smartlead");
  const contacts = await q<{ id: string; name: string; email: string; title: string | null; company: string | null; email_status: string }>(
    `select c.id, trim(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'')) as name, c.email, c.title, co.name company, c.email_status
     from contacts c left join companies co on co.id=c.company_id
     where c.review_status='approved' and c.usage_status='Unused' and c.email is not null and c.email_status in ('valid','catch_all')
     order by c.updated_at desc limit 2000`);
  const history = await q<{ batch_id: string; campaign_name: string | null; campaign_id: string; created_at: string; sent: number; failed: number; rejected: number; error: string | null }>(
    `select batch_id, max(campaign_name) campaign_name, max(campaign_id) campaign_id, min(created_at) created_at,
       count(*) filter (where status='sent')::int sent, count(*) filter (where status='failed')::int failed, count(*) filter (where status='rejected_by_provider')::int rejected, max(error) error
     from campaign_handoffs group by batch_id order by min(created_at) desc limit 30`);
  return (
    <>
      <PageHeader title="Smartlead Handoff" subtitle="Send approved, verified contacts to a Smartlead campaign. A contact is never submitted twice to the same campaign." />
      <Handoff contacts={contacts} configured={ready.ready} />
      <div className="card mt-6 overflow-hidden">
        <div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Transfer history</div>
        <table className="w-full"><thead className="bg-slate-50"><tr><th className="th">When</th><th className="th">Campaign</th><th className="th text-right">Sent</th><th className="th text-right">Failed</th><th className="th text-right">Rejected by Smartlead</th><th className="th">Error</th></tr></thead>
          <tbody>{history.map((h) => (
            <tr key={h.batch_id} className="border-t border-slate-100"><td className="td">{when(h.created_at)}</td><td className="td">{h.campaign_name ?? h.campaign_id}</td>
              <td className="td tabular text-right">{h.sent}</td><td className="td tabular text-right">{h.failed ? <Badge>failed</Badge> : 0} {h.failed || ""}</td><td className="td tabular text-right">{h.rejected}</td><td className="td max-w-xs truncate text-xs text-red-700" title={h.error ?? ""}>{h.error}</td></tr>))}
            {!history.length && <tr><td colSpan={6} className="td text-slate-500">No transfers yet.</td></tr>}</tbody></table>
      </div>
    </>
  );
}
