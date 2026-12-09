"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api-client";
import { coerceFilters, validateForRun, type IcpFilters } from "@/lib/icp/schema";
import { companySearchParams, peopleSearchPasses, peopleSearchParams } from "@/lib/providers/apollo-params";
import { spSearchBody } from "@/lib/providers/smartprospect-params";
import { DEFAULT_OPTIONS, type JobOptions } from "@/lib/pipeline/stages";
import { UNSUPPORTED_REQUIRED } from "@/lib/explain";

type Profile = { id: string; name: string; raw_text?: string; filters: IcpFilters; version: number };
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
  const [source, setSource] = useState<"apollo" | "smartprospect">(ready.apollo?.ready || !ready.smartprospect?.ready ? "apollo" : "smartprospect");
  const srcLabel = source === "smartprospect" ? "SmartProspect" : "Apollo";
  const [o, setO] = useState<JobOptions>(DEFAULT_OPTIONS);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  type Diag = { request: Record<string, unknown>; results: { label: string; total: number | null; error?: string; sample?: Record<string, string>[] }[] };
  const [diag, setDiag] = useState<Diag | null>(null), [diagBusy, setDiagBusy] = useState(false);
  async function checkCount() {
    setDiagBusy(true); setDiag(null); setErr(null);
    try { setDiag(await api<Diag>("/api/smartprospect/preview", { icp_profile_id: pid })); } catch (e) { setErr((e as Error).message); }
    setDiagBusy(false);
  }
  const profile = profiles.find((p) => p.id === pid);
  const f = useMemo(() => (profile ? coerceFilters(profile.filters) : null), [profile]);
  const issues = f ? validateForRun(f) : ["Choose an ICP profile."];
  const badFields = f ? f.required_fields.filter((x) => UNSUPPORTED_REQUIRED[source]?.[x]) : [];
  const [fixing, setFixing] = useState(false);
  async function fixRequired() {
    if (!profile || !f) return;
    setFixing(true); setErr(null);
    try {
      await api("/api/icp/profiles", { id: profile.id, name: profile.name, raw_text: profile.raw_text ?? "", filters: { ...f, required_fields: f.required_fields.filter((x) => !badFields.includes(x)) }, instruction: `Removed ${badFields.join(", ")} from required fields (not provided by ${srcLabel})` });
      router.refresh();
    } catch (e) { setErr((e as Error).message); }
    setFixing(false);
  }
  const num = (k: keyof JobOptions) => (e: React.ChangeEvent<HTMLInputElement>) => setO({ ...o, [k]: Number(e.target.value) });
  const lookups = Math.min(o.max_enrichment_credits, o.max_companies * o.max_contacts_per_company);
  const estCredits = source === "smartprospect" ? lookups : o.max_companies / 100 + (o.enrich_companies ? Math.ceil(o.max_companies * 0.3) : 0) + lookups + (f && f.hiring_signals.state !== "off" ? o.max_companies : 0);

  async function launch() {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ id: string }>("/api/jobs", { icp_profile_id: pid, name: name || profile?.name, options: o, source });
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
        {badFields.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            <div className="font-semibold">Heads up — this ICP will reject almost every contact</div>
            <ul className="mt-1 list-disc pl-5">{badFields.map((x) => <li key={x}><b>{x}</b> is required, but {UNSUPPORTED_REQUIRED[source][x].replace(/^\w+ /, (w) => w.toLowerCase())}.</li>)}</ul>
            <button className="btn-primary mt-3" disabled={fixing} onClick={fixRequired}>{fixing ? "Fixing…" : `Fix it: stop requiring ${badFields.join(" & ")}`}</button>
          </div>
        )}
        {f && <div className="card overflow-hidden"><Summary f={f} /></div>}
        {f && source === "smartprospect" && (
          <div className="card p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <div><div className="font-semibold">Check match count (free)</div><div className="text-xs text-slate-500">Asks SmartProspect how many contacts match — and how many match with each filter removed — before you run a job. No credits used.</div></div>
              <button className="btn-ghost shrink-0" disabled={diagBusy || !ready.smartprospect?.ready} onClick={checkCount}>{diagBusy ? "Checking…" : "Check match count"}</button>
            </div>
            {diag && (
              <table className="mt-3 w-full">
                <thead><tr><th className="th">Search</th><th className="th text-right">Matches</th><th className="th">Example results</th></tr></thead>
                <tbody>{diag.results.map((r) => (
                  <tr key={r.label} className="border-t border-slate-100">
                    <td className="td font-medium">{r.label}{r.label.startsWith("Without") && <div className="text-xs font-normal text-slate-400">{JSON.stringify(diag.request[r.label.replace("Without ", "")])}</div>}</td>
                    <td className={`td tabular text-right ${r.total === 0 ? "text-red-700" : ""}`}>{r.total == null ? <span className="text-red-700">{r.error}</span> : r.total.toLocaleString()}</td>
                    <td className="td text-xs text-slate-500">{r.sample?.map((x, i) => <div key={i}>{[x.name, x.title, x.company, [x.city, x.state, x.country].filter(Boolean).join(", "), x.industry, x.headcount].filter(Boolean).join(" · ")}</div>)}</td>
                  </tr>))}</tbody>
              </table>
            )}
          </div>
        )}
        {f && (
          <details className="card p-4 text-sm">
            <summary className="cursor-pointer font-medium">Provider request preview ({srcLabel})</summary>
            {source === "smartprospect" ? (
              <p className="mt-2 text-xs text-slate-500">SmartProspect search is free, so it is kept broad (titles, industry, person location). Every result is then checked strictly against all your required and excluded filters before any paid email lookup. Location is checked on each contact, because SmartProspect knows where the person is, not the company HQ.</p>
            ) : (
              <p className="mt-2 text-xs text-slate-500">Only required and excluded criteria are sent to Apollo. Preferred criteria are applied afterwards for ranking. Title and seniority requirements run as separate passes so either can qualify a person.</p>
            )}
            <pre className="mt-2 overflow-auto rounded bg-slate-50 p-3 text-xs">{JSON.stringify(source === "smartprospect" ? { search_contacts: spSearchBody(f, 100) } : { company_search: companySearchParams(f, 1), people_search: peopleSearchPasses(f).map((pf) => peopleSearchParams(pf, ["<qualified company ids>"], 1)) }, null, 2)}</pre>
          </details>
        )}
      </div>
      <div className="space-y-4">
        <div className="card space-y-3 p-4 text-sm">
          <h3 className="font-semibold">Run settings</h3>
          <label className="block">Data source
            <select className="field mt-1" value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
              <option value="apollo">Apollo{ready.apollo?.ready ? "" : " (not ready)"}</option>
              <option value="smartprospect">SmartProspect (Smartlead){ready.smartprospect?.ready ? "" : " (not ready)"}</option>
            </select>
          </label>
          <label className="block">Job name<input className="field mt-1" value={name} placeholder={profile?.name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">Max companies<input className="field mt-1" type="number" min={1} value={o.max_companies} onChange={num("max_companies")} /></label>
            <label className="block">Contacts / company<input className="field mt-1" type="number" min={1} value={o.max_contacts_per_company} onChange={num("max_contacts_per_company")} /></label>
            <label className="block">{source === "smartprospect" ? "Email-lookup cap" : "Enrichment credit cap"}<input className="field mt-1" type="number" min={0} value={o.max_enrichment_credits} onChange={num("max_enrichment_credits")} /></label>
            <label className="block">Re-verify after (days)<input className="field mt-1" type="number" min={1} value={o.verification_ttl_days} onChange={num("verification_ttl_days")} /></label>
          </div>
          <label className="block">Export “Tier” label<input className="field mt-1" value={o.tier_label} placeholder="e.g. Owner Level" onChange={(e) => setO({ ...o, tier_label: e.target.value })} /></label>
          {source === "apollo" && <label className="flex items-center gap-2"><input type="checkbox" checked={o.enrich_companies} onChange={(e) => setO({ ...o, enrich_companies: e.target.checked })} /> Fill missing company facts via Apollo (credits)</label>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={o.search_review_companies} onChange={(e) => setO({ ...o, search_review_companies: e.target.checked })} /> Also search people at “unknown” companies</label>
          <p className="text-xs text-slate-500">{source === "smartprospect"
            ? <>SmartProspect: search is free; at most ~{Math.ceil(estCredits)} email lookups, and a credit is charged only when a verified valid email is found.</>
            : <>Rough Apollo credit ceiling for this run: ~{Math.ceil(estCredits)} (search pages, company enrichment, people enrichment{f?.hiring_signals.state !== "off" ? ", job postings" : ""}).</>}</p>
        </div>
        <div className="card space-y-2 p-4 text-sm">
          <h3 className="font-semibold">Providers</h3>
          {Object.entries(ready).map(([p, r]) => (
            <div key={p} className="flex items-center justify-between"><span className="capitalize">{p}</span><span className={r.ready ? "text-emerald-700" : "text-amber-700"}>{r.ready ? "ready" : r.reason}</span></div>
          ))}
        </div>
        {issues.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-800">{issues.map((i) => <li key={i}>{i}</li>)}</ul>}
        {err && <p className="text-sm text-red-700">{err}</p>}
        <button className="btn-primary w-full justify-center py-2" disabled={busy || issues.length > 0 || !ready[source]?.ready} onClick={launch}>{busy ? "Starting…" : "Start extraction job"}</button>
        {!ready[source]?.ready && <p className="text-xs text-slate-500">{srcLabel} isn&apos;t ready: {ready[source]?.reason}. Configure it in <Link className="underline" href="/integrations">Source Integrations</Link>.</p>}
      </div>
    </div>
  );
}
