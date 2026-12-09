"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";

type Contact = { id: string; name: string; email: string; title: string | null; company: string | null; email_status: string };
type Campaign = { id: number; name: string; status?: string };

export default function Handoff({ contacts, configured }: { contacts: Contact[]; configured: boolean }) {
  const router = useRouter();
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null), [cid, setCid] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set()), [catchAll, setCatchAll] = useState(false);
  const [msg, setMsg] = useState<string | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (configured) api<{ campaigns: Campaign[] }>("/api/smartlead/campaigns").then((r) => setCampaigns(r.campaigns)).catch((e) => setErr(e.message)); }, [configured]);
  const visible = contacts.filter((c) => catchAll || c.email_status === "valid");
  async function push() {
    const camp = campaigns?.find((c) => String(c.id) === cid);
    if (!camp || !confirm(`Send ${sel.size} contact(s) to Smartlead campaign “${camp.name}”?`)) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api<Record<string, number>>("/api/smartlead/handoff", { campaign_id: cid, campaign_name: camp.name, contact_ids: [...sel], allow_catch_all: catchAll });
      setMsg(`Sent ${r.sent} · failed ${r.failed} · rejected by Smartlead ${r.rejected_by_provider} · skipped (ineligible or already in this campaign) ${r.skipped_ineligible_or_duplicate}`);
      setSel(new Set()); router.refresh();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  if (!configured) return <div className="card p-4 text-sm">Smartlead is not configured. Add the API key in Source Integrations.</div>;
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-3">
        <select className="field w-72" value={cid} onChange={(e) => setCid(e.target.value)}>
          <option value="">{campaigns ? "Choose destination campaign" : "Loading campaigns…"}</option>
          {campaigns?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status ? ` (${c.status})` : ""}</option>)}
        </select>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={catchAll} onChange={(e) => setCatchAll(e.target.checked)} /> include catch-all emails</label>
        <span className="text-xs text-slate-500">{sel.size} selected of {visible.length} eligible</span>
        <button className="btn-primary ml-auto" disabled={busy || !cid || !sel.size} onClick={push}>{busy ? "Sending…" : "Send to Smartlead"}</button>
      </div>
      {msg && <p className="px-3 py-2 text-sm text-emerald-700">{msg}</p>}
      {err && <p className="px-3 py-2 text-sm text-red-700">{err}</p>}
      <table className="w-full">
        <thead className="bg-slate-50"><tr><th className="th w-8"><input type="checkbox" checked={visible.length > 0 && sel.size === visible.length} onChange={() => setSel(sel.size === visible.length ? new Set() : new Set(visible.map((c) => c.id)))} /></th><th className="th">Name</th><th className="th">Email</th><th className="th">Title</th><th className="th">Company</th></tr></thead>
        <tbody>{visible.map((c) => (
          <tr key={c.id} className="border-t border-slate-100">
            <td className="td"><input type="checkbox" checked={sel.has(c.id)} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })} /></td>
            <td className="td">{c.name}</td><td className="td text-xs">{c.email} <span className="text-slate-400">({c.email_status})</span></td><td className="td">{c.title}</td><td className="td">{c.company}</td>
          </tr>))}
          {!visible.length && <tr><td colSpan={5} className="td py-8 text-center text-slate-500">No approved, verified, unused contacts. Approve contacts in Contacts first.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
