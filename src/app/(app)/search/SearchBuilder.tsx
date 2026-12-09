"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api-client";
import { coerceFilters, validateForRun, type IcpFilters } from "@/lib/icp/schema";
import { companySearchParams, peopleSearchPasses, peopleSearchParams } from "@/lib/providers/apollo-params";
import { DEFAULT_OPTIONS, type JobOptions } from "@/lib/pipeline/stages";

type Profile = { id: string; name: string; filters: IcpFilters; version: number };
type Ready = Record<string, { ready: boolean; reason?: string }>;

function Summary({ f }: { f: IcpFilters }) {
  const rows: [string, string[], string[], string[]][] = [
    ["Industry / keywords", [...f.industries.required, ...f.subindustries.required, ...f.company_keywords.required], [...f.industries.preferred, ...f.company_keywords.preferred], [...f.industries.excluded, ...f.company_keywords.excluded, ...f.excluded_company_types]],
    ["Location", [...f.cities.required, ...f.states.required, ...f.countries.required], [...f.cities.preferred, ...f.states.preferred], [...f.cities.excluded, ...f.states.excluded, ...f.countries.excluded]],
    ["Titles", f.titles.required, f.titles.preferred, f.titles.excluded],
    ["Seniority", f.seniorities.required, f.seniorities.preferred, f.seniorities.excluded],
  ];
  return (
    <table className="w-full text-sm">
      <thead><tr><th className="th">Criterion</th><th className="th">Required</th><th className="th">Preferred</th><th className="th">Excluded</th></tr></thead>
      <tbody>
        {rows.map(([k, r, p, e]) => <tr key={k} className="border-t border-slate-100"><td className="td font-medium">{k}</td><td className="td">{r.join(", ") || "—"}</td><td className="td">{p.join(", ") || "—"}</td><td className="td">{e.join(", ") || "—"}</td></tr>)}
        <tr className="border-t border-slate-100"><td className="td font-medium">Employees</td><td className="td" colSpan={3}>{f.employee_range.min ?? "any"}–{f.employee_range.max ?? "any"} ({f.employee_range.state})</td></tr>
        <tr className="border-t border-slate-100"><td className="td font-medium">Hiring signals</td><td className="td" colSpan={3}>{f.hiring_signals.state === "off" ? "off" : `${f.hiring_signals.state}: ${f.hiring_signals.job_titles.join(", ")}`}</td></tr>
        <tr className="border-t border-slate-100"><td className="td font-medium">Email policy</td><td className="td" colSpan={3}>accept {f.email_policy.allowed_statuses.join(", ")}; required fields: {f.required_fields.join(", ") || "none"}</td></tr>
      </tbody>
    </table>
  );
}

export default function SearchBuilder({ profiles, initialId, ready }: { profiles: Profile[]; initialId?: string; ready: Ready }) {
  const router = useRouter();
  const [pid, setPid] = useState(initialId ?? profiles[0]?.id ?? "");
  const [o, setO] = useState<JobOptions>(DEFAULT_OPTIONS);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const profile = profiles.find((p) => p.id === pid);
  const f = useMemo(() => (profile ? coerceFilters(profile.filters) : null), [profile]);
  const issues = f ? validateForRun(f) : ["Choose an ICP profile."];
  const num = (k: keyof JobOptions) => (e: React.ChangeEvent<HTMLInputElement>) => setO({ ...o, [k]: Number(e.target.value) });
  const estCredits = o.max_companies / 100 + (o.enrich_companies ? Math.ceil(o.max_companies * 0.3) : 0) + Math.min(o.max_enrichment_credits, o.max_companies * o.max_contacts_per_company) + (f && f.hiring_signals.state !== "off" ? o.max_companies : 0);

  async function launch() {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ id: string }>("/api/jobs", { icp_profile_id: pid, name: name || profile?.name, options: o });
      router.push(`/processing/${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  if (!profiles.length) return <div className="card p-6 text-sm">No ICP profiles yet. <Link className="text-[var(--color-accent)] underline" href="/icp">Create one in ICP Studio</Link>.</div>;
  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
      <div className="space-y-4">
        <div className="card flex items-center gap-3 p-4">
          <select className="field" value={pid} onChange={(e) => setPid(e.target.value)}>{profiles.map((p) => <option key={p.id} value={p.id}>{p.name} (v{p.version})</option>)}</select>
          <Link className="btn-ghost shrink-0" href={`/icp?id=${pid}`}>Edit filters</Link>
        </div>
        {f && <div className="card overflow-hidden"><Summary f={f} /></div>}
        {f && (
          <details className="card p-4 text-sm">
            <summary className="cursor-pointer font-medium">Provider request preview (Apollo)</summary>
            <p className="mt-2 text-xs text-slate-500">Only required and excluded criteria are sent to Apollo. Preferred criteria are applied afterwards for ranking. Title and seniority requirements run as separate passes so either can qualify a person.</p>
            <pre className="mt-2 overflow-auto rounded bg-slate-50 p-3 text-xs">{JSON.stringify({ company_search: companySearchParams(f, 1), people_search: peopleSearchPasses(f).map((pf) => peopleSearchParams(pf, ["<qualified company ids>"], 1)) }, null, 2)}</pre>
          </details>
        )}
      </div>
      <div className="space-y-4">
        <div className="card space-y-3 p-4 text-sm">
          <h3 className="font-semibold">Run settings</h3>
          <label className="block">Job name<input className="field mt-1" value={name} placeholder={profile?.name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">Max companies<input className="field mt-1" type="number" min={1} value={o.max_companies} onChange={num("max_companies")} /></label>
            <label className="block">Contacts / company<input className="field mt-1" type="number" min={1} value={o.max_contacts_per_company} onChange={num("max_contacts_per_company")} /></label>
            <label className="block">Enrichment credit cap<input className="field mt-1" type="number" min={0} value={o.max_enrichment_credits} onChange={num("max_enrichment_credits")} /></label>
            <label className="block">Re-verify after (days)<input className="field mt-1" type="number" min={1} value={o.verification_ttl_days} onChange={num("verification_ttl_days")} /></label>
          </div>
          <label className="block">Export “Tier” label<input className="field mt-1" value={o.tier_label} placeholder="e.g. Owner Level" onChange={(e) => setO({ ...o, tier_label: e.target.value })} /></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={o.enrich_companies} onChange={(e) => setO({ ...o, enrich_companies: e.target.checked })} /> Fill missing company facts via Apollo (credits)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={o.search_review_companies} onChange={(e) => setO({ ...o, search_review_companies: e.target.checked })} /> Also search people at “unknown” companies</label>
          <p className="text-xs text-slate-500">Rough Apollo credit ceiling for this run: ~{Math.ceil(estCredits)} (search pages, company enrichment, people enrichment{f?.hiring_signals.state !== "off" ? ", job postings" : ""}).</p>
        </div>
        <div className="card space-y-2 p-4 text-sm">
          <h3 className="font-semibold">Providers</h3>
          {Object.entries(ready).map(([p, r]) => (
            <div key={p} className="flex items-center justify-between"><span className="capitalize">{p}</span><span className={r.ready ? "text-emerald-700" : "text-amber-700"}>{r.ready ? "ready" : r.reason}</span></div>
          ))}
        </div>
        {issues.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-800">{issues.map((i) => <li key={i}>{i}</li>)}</ul>}
        {err && <p className="text-sm text-red-700">{err}</p>}
        <button className="btn-primary w-full justify-center py-2" disabled={busy || issues.length > 0 || !ready.apollo?.ready} onClick={launch}>{busy ? "Starting…" : "Start extraction job"}</button>
        {!ready.apollo?.ready && <p className="text-xs text-slate-500">Live discovery needs Apollo. Configure it in <Link className="underline" href="/integrations">Source Integrations</Link>.</p>}
      </div>
    </div>
  );
}
