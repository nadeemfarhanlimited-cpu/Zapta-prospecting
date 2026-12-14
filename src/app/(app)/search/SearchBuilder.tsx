"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api-client";
import { coerceFilters, validateForRun, type IcpFilters } from "@/lib/icp/schema";
import { companySearchParams, peopleSearchPasses, peopleSearchParams, apolloPeoplePreviewParams } from "@/lib/providers/apollo-params";
import { spSearchBody } from "@/lib/providers/smartprospect-params";
import { instantlySearchFilters } from "@/lib/providers/instantly-params";
import { DEFAULT_OPTIONS, type JobOptions } from "@/lib/pipeline/stages";
import { UNSUPPORTED_REQUIRED } from "@/lib/explain";

type Profile = { id: string; name: string; raw_text?: string; filters: IcpFilters; version: number };
type Ready = Record<string, { ready: boolean; reason?: string }>;
type Src = "smartprospect" | "apollo" | "instantly" | "database";
type Row = { name: string; title: string; seniority: string; company: string; domain: string; city: string; state: string; country: string; industry: string; headcount: string; linkedin: string; email: string; email_status: string; origin: string };
type Preview = { source: Src; total: number | null; rows: Row[]; request?: unknown; error?: string; blocked?: boolean; note?: string };

const SOURCES: { id: Src; label: string; sub: string }[] = [
  { id: "smartprospect", label: "SmartProspect", sub: "Smartlead lead database" },
  { id: "apollo", label: "Apollo", sub: "People search" },
  { id: "instantly", label: "Instantly", sub: "SuperSearch lead database" },
  { id: "database", label: "Central Database", sub: "Imports · Growme Organic · past jobs" },
];

/* ───────────── filter overview ───────────── */

function Chip({ v, tone }: { v: string; tone: "req" | "pref" | "ex" | "plain" }) {
  const cls = { req: "bg-emerald-50 text-emerald-800 ring-emerald-200", pref: "bg-sky-50 text-sky-800 ring-sky-200", ex: "bg-red-50 text-red-700 ring-red-200 line-through decoration-red-300", plain: "bg-slate-100 text-slate-700 ring-slate-200" }[tone];
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs ring-1 ring-inset ${cls}`}>{v}</span>;
}

function FilterGroup({ title, items }: { title: string; items: { label: string; req?: string[]; pref?: string[]; ex?: string[]; plain?: string[] }[] }) {
  return (
    <div>
      <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{title}</div>
      <div className="space-y-2">
        {items.map((it) => {
          const empty = !it.req?.length && !it.pref?.length && !it.ex?.length && !it.plain?.length;
          return (
            <div key={it.label} className="grid grid-cols-[120px_1fr] items-start gap-2">
              <div className="pt-0.5 text-xs font-medium text-slate-500">{it.label}</div>
              <div className="flex flex-wrap gap-1">
                {empty && <span className="text-xs text-slate-300">any</span>}
                {it.req?.map((v) => <Chip key={"r" + v} v={v} tone="req" />)}
                {it.pref?.map((v) => <Chip key={"p" + v} v={v} tone="pref" />)}
                {it.ex?.map((v) => <Chip key={"e" + v} v={v} tone="ex" />)}
                {it.plain?.map((v) => <Chip key={"x" + v} v={v} tone="plain" />)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FilterOverview({ f }: { f: IcpFilters }) {
  const er = f.employee_range;
  const head = er.min == null && er.max == null ? [] : [`${er.min ?? 1}–${er.max ?? "∞"} employees${er.state === "required" ? "" : ` (${er.state})`}`];
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <FilterGroup title="Company" items={[
        { label: "Industry", req: [...f.industries.required, ...f.subindustries.required], pref: f.industries.preferred, ex: [...f.industries.excluded, ...f.excluded_company_types] },
        { label: "Keywords", req: f.company_keywords.required, pref: f.company_keywords.preferred, ex: f.company_keywords.excluded },
        { label: "Headcount", plain: head },
        { label: "Location", req: [...f.cities.required, ...f.states.required, ...f.countries.required], pref: [...f.cities.preferred, ...f.states.preferred], ex: [...f.cities.excluded, ...f.states.excluded, ...f.countries.excluded] },
        { label: "Hiring", plain: f.hiring_signals.state === "off" ? [] : [`${f.hiring_signals.state}: ${f.hiring_signals.job_titles.join(", ")}`] },
      ]} />
      <FilterGroup title="Person" items={[
        { label: "Job titles", req: f.titles.required, pref: f.titles.preferred, ex: f.titles.excluded },
        { label: "Seniority", req: f.seniorities.required, pref: f.seniorities.preferred, ex: f.seniorities.excluded },
        { label: "Department", req: f.departments.required, pref: f.departments.preferred, ex: f.departments.excluded },
        { label: "Must have", plain: f.required_fields },
        { label: "Email status", plain: f.email_policy.allowed_statuses },
      ]} />
    </div>
  );
}

/* How each filter is applied by each source — mirrors the code in providers/*-params.ts and lib/preview.ts. */
const MAP: [string, string, string, string, string][] = [
  ["Industry / keywords", "In search (industry or keyword)", "In search (keywords)", "In search (keyword filter)", "Industry, name & keywords"],
  ["Location", "Person's location", "Company HQ location", "Company HQ or person (your HQ setting)", "Person or company HQ"],
  ["Headcount", "Checked after search", "In search", "In search", "In search"],
  ["Job titles", "In search", "In search (+ similar titles)", "In search (contains)", "Title contains"],
  ["Seniority", "Turned into title keywords", "In search", "In search (level)", "Seniority or title"],
  ["Excluded titles / industries", "Titles in search · industries after", "In search", "In search", "In search"],
  ["Hiring signals", "Not available", "Job postings (credits)", "Not available", "Not available"],
  ["Email", "Found on job run (1 credit if valid)", "Revealed on job run (credits)", "Enrichment (Instantly credits)", "Already stored"],
];

function SourceMapping() {
  return (
    <details className="group">
      <summary className="cursor-pointer select-none text-xs font-medium text-[var(--color-accent)]">How each source applies these filters</summary>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[820px] text-xs">
          <thead><tr className="bg-slate-50"><th className="th">Filter</th>{SOURCES.map((s) => <th key={s.id} className="th">{s.label}</th>)}</tr></thead>
          <tbody>{MAP.map(([k, ...v]) => (
            <tr key={k} className="border-t border-slate-100">
              <td className="td text-xs font-medium">{k}</td>
              {v.map((x, i) => <td key={i} className={`td text-xs ${/Not available/.test(x) ? "text-slate-300" : /credit/.test(x) ? "text-amber-700" : ""}`}>{x}</td>)}
            </tr>))}</tbody>
        </table>
        <p className="mt-2 text-xs text-slate-500">Whatever a source can&apos;t filter in its search is checked on every record afterwards, so nothing outside your ICP reaches the export.</p>
      </div>
    </details>
  );
}

/* ───────────── preview table ───────────── */

type SortKey = keyof Row;
const COLS: { k: SortKey; label: string; w?: string }[] = [
  { k: "name", label: "Name" }, { k: "title", label: "Title" }, { k: "company", label: "Company" }, { k: "domain", label: "Website" },
  { k: "state", label: "Location" }, { k: "industry", label: "Industry" }, { k: "headcount", label: "Employees" }, { k: "email", label: "Email" }, { k: "origin", label: "Source" },
];

function toCsv(rows: Row[]) {
  const keys = Object.keys(rows[0] ?? {}) as SortKey[];
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return "﻿" + [keys.join(","), ...rows.map((r) => keys.map((k) => esc(String(r[k] ?? ""))).join(","))].join("\r\n");
}

function PreviewTable({ p, loading }: { p: Preview | null; loading: boolean }) {
  const [text, setText] = useState(""), [state, setState] = useState(""), [industry, setIndustry] = useState("");
  const [needEmail, setNeedEmail] = useState(false), [needLi, setNeedLi] = useState(false);
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 } | null>(null);
  useEffect(() => { setText(""); setState(""); setIndustry(""); setNeedEmail(false); setNeedLi(false); setSort(null); }, [p?.source]);
  const rows = useMemo(() => p?.rows ?? [], [p]);
  const opts = (k: SortKey) => [...new Set(rows.map((r) => r[k]).filter(Boolean))].sort();
  const shown = useMemo(() => {
    const t = text.trim().toLowerCase();
    let out = rows.filter((r) =>
      (!t || [r.name, r.title, r.company, r.domain].some((x) => x.toLowerCase().includes(t))) &&
      (!state || r.state === state) && (!industry || r.industry === industry) && (!needEmail || r.email) && (!needLi || r.linkedin));
    if (sort) out = [...out].sort((a, b) => a[sort.k].localeCompare(b[sort.k], undefined, { numeric: true }) * sort.dir);
    return out;
  }, [rows, text, state, industry, needEmail, needLi, sort]);

  if (loading) return <div className="space-y-2 p-4">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-8 animate-pulse rounded bg-slate-100" />)}</div>;
  if (!p) return <div className="p-10 text-center text-sm text-slate-400">Choose a source above to load its first 100 records.</div>;
  if (p.error) return (
    <div className={`m-4 rounded-lg border p-4 text-sm ${p.blocked ? "border-amber-200 bg-amber-50 text-amber-900" : "border-red-200 bg-red-50 text-red-800"}`}>
      <div className="font-semibold">{p.blocked ? "This source can't be searched right now" : "The search failed"}</div>
      <p className="mt-1">{p.error}</p>
      {p.blocked && <p className="mt-2 text-xs">The other sources still work, so switch tabs to see their records. <Link className="underline" href="/integrations">Source Integrations</Link></p>}
    </div>
  );
  if (!rows.length) return <div className="p-10 text-center text-sm text-slate-500">No records match these filters in this source. Loosen a required filter in ICP Studio{p.source === "smartprospect" ? ", or use “Which filter removes everything?” below" : ""}.</div>;

  const head = (c: (typeof COLS)[number]) => (
    <th key={c.k} className="th sticky top-0 z-10 cursor-pointer select-none whitespace-nowrap bg-slate-50 hover:text-slate-800" onClick={() => setSort((s) => (s?.k === c.k ? (s.dir === 1 ? { k: c.k, dir: -1 } : null) : { k: c.k, dir: 1 }))}>
      {c.label}{sort?.k === c.k ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
    </th>
  );
  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(shown)], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `preview-${p.source}.csv` }); a.click(); URL.revokeObjectURL(url);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
        <input className="field w-64" placeholder="Search name, title, company…" value={text} onChange={(e) => setText(e.target.value)} />
        <select className="field w-44" value={state} onChange={(e) => setState(e.target.value)}><option value="">All locations</option>{opts("state").map((x) => <option key={x}>{x}</option>)}</select>
        <select className="field w-52" value={industry} onChange={(e) => setIndustry(e.target.value)}><option value="">All industries</option>{opts("industry").map((x) => <option key={x}>{x}</option>)}</select>
        <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={needLi} onChange={(e) => setNeedLi(e.target.checked)} /> Has LinkedIn</label>
        {p.source === "database" && <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={needEmail} onChange={(e) => setNeedEmail(e.target.checked)} /> Has email</label>}
        <span className="ml-auto text-xs text-slate-500">Showing <b className="text-slate-700">{shown.length}</b> of {rows.length} loaded</span>
        <button className="btn-ghost py-1 text-xs" onClick={download}>Download CSV</button>
      </div>
      <div className="max-h-[620px] overflow-auto">
        <table className="w-full min-w-[1100px] text-sm">
          <thead><tr><th className="th sticky top-0 z-10 w-10 bg-slate-50">#</th>{COLS.map(head)}</tr></thead>
          <tbody>{shown.map((r, i) => (
            <tr key={i} className="border-t border-slate-100 hover:bg-slate-50/70">
              <td className="td tabular text-xs text-slate-400">{i + 1}</td>
              <td className="td whitespace-nowrap font-medium text-slate-900">{r.linkedin ? <a className="hover:underline" href={r.linkedin.startsWith("http") ? r.linkedin : `https://${r.linkedin}`} target="_blank" rel="noreferrer">{r.name || "—"} <span className="text-[10px] text-sky-600">in</span></a> : r.name || "—"}{r.seniority && <div className="text-[11px] font-normal text-slate-400">{r.seniority}</div>}</td>
              <td className="td max-w-[220px]">{r.title || "—"}</td>
              <td className="td max-w-[200px]">{r.company || "—"}</td>
              <td className="td text-xs">{r.domain ? <a className="text-[var(--color-accent)] hover:underline" href={`https://${r.domain}`} target="_blank" rel="noreferrer">{r.domain}</a> : "—"}</td>
              <td className="td whitespace-nowrap text-xs">{[r.city, r.state, r.country].filter(Boolean).join(", ") || "—"}</td>
              <td className="td max-w-[180px] text-xs">{r.industry || "—"}</td>
              <td className="td tabular whitespace-nowrap text-xs">{r.headcount || "—"}</td>
              <td className="td text-xs">{r.email ? <><div>{r.email}</div><div className="text-[11px] text-slate-400">{r.email_status}</div></> : <span className="text-slate-400">{r.email_status || "—"}</span>}</td>
              <td className="td whitespace-nowrap text-xs text-slate-500">{r.origin}</td>
            </tr>))}</tbody>
        </table>
      </div>
    </>
  );
}


/* ───────────── A/B comparison across sources ───────────── */

function SourceComparison({ sources, onLoadAll, onPick }: { sources: { id: Src; label: string; p?: Preview; busy: boolean; ready?: boolean }[]; onLoadAll: () => void; onPick: (s: Src) => void }) {
  const pct = (rows: Row[], fn: (r: Row) => boolean) => (rows.length ? `${Math.round((100 * rows.filter(fn).length) / rows.length)}%` : "—");
  const metrics: [string, (p: Preview) => string][] = [
    ["Matching records", (p) => (p.total == null ? "—" : p.total.toLocaleString())],
    ["Loaded (first 100)", (p) => String(p.rows.length)],
    ["Unique companies", (p) => String(new Set(p.rows.map((r) => (r.domain || r.company).toLowerCase()).filter(Boolean)).size)],
    ["Have LinkedIn", (p) => pct(p.rows, (r) => !!r.linkedin)],
    ["Have website", (p) => pct(p.rows, (r) => !!r.domain)],
    ["Have email now", (p) => pct(p.rows, (r) => !!r.email)],
  ];
  return (
    <details className="border-b border-slate-100 px-5 py-3">
      <summary className="cursor-pointer select-none text-xs font-medium text-[var(--color-accent)]">Compare sources side by side (A/B)</summary>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[720px] text-xs">
          <thead><tr className="bg-slate-50"><th className="th">Metric</th>{sources.map((s) => <th key={s.id} className="th cursor-pointer hover:text-slate-800" onClick={() => onPick(s.id)}>{s.label}</th>)}</tr></thead>
          <tbody>{metrics.map(([label, fn]) => (
            <tr key={label} className="border-t border-slate-100">
              <td className="td text-xs font-medium">{label}</td>
              {sources.map((s) => <td key={s.id} className="td tabular text-xs">{s.busy ? "…" : !s.ready ? <span className="text-slate-300">not set up</span> : s.p?.error ? <span className="text-amber-700">unavailable</span> : s.p ? fn(s.p) : <span className="text-slate-300">not loaded</span>}</td>)}
            </tr>))}</tbody>
        </table>
        <button className="btn-ghost mt-3 py-1 text-xs" onClick={onLoadAll}>Load all sources</button>
        <span className="ml-2 text-xs text-slate-400">Same ICP, same moment. Click a source name to open its records.</span>
      </div>
    </details>
  );
}

/* ───────────── page ───────────── */

export default function SearchBuilder({ profiles, initialId, ready, origins }: { profiles: Profile[]; initialId?: string; ready: Ready; origins: string[] }) {
  const router = useRouter();
  const [pid, setPid] = useState(initialId ?? profiles[0]?.id ?? "");
  const [source, setSource] = useState<"apollo" | "smartprospect">(ready.smartprospect?.ready || !ready.apollo?.ready ? "smartprospect" : "apollo");
  const srcLabel = source === "smartprospect" ? "SmartProspect" : "Apollo";
  const [o, setO] = useState<JobOptions>(DEFAULT_OPTIONS);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);

  // preview state, cached per profile+source
  const [tab, setTab] = useState<Src>(ready.smartprospect?.ready ? "smartprospect" : "database");
  const [cache, setCache] = useState<Record<string, Preview>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [dbOrigins, setDbOrigins] = useState<string[]>([]);
  const keyOf = useCallback((s: Src) => `${pid}|${s}|${s === "database" ? dbOrigins.join(",") : ""}`, [pid, dbOrigins]);
  const load = useCallback(async (s: Src, force = false) => {
    const k = keyOf(s);
    if (!pid || (!force && cache[k]) || loading[k]) return;
    setLoading((l) => ({ ...l, [k]: true }));
    try { const r = await api<Preview>("/api/search/preview", { icp_profile_id: pid, source: s, origins: s === "database" ? dbOrigins : undefined }); setCache((c) => ({ ...c, [k]: r })); }
    catch (e) { setCache((c) => ({ ...c, [k]: { source: s, total: null, rows: [], error: (e as Error).message } })); }
    setLoading((l) => ({ ...l, [k]: false }));
  }, [pid, cache, loading, keyOf, dbOrigins]);
  useEffect(() => { load(tab); }, [tab, pid, dbOrigins]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = cache[keyOf(tab)] ?? null;

  type Diag = { request: Record<string, unknown>; notes?: string[]; results: { label: string; total: number | null; error?: string; sample?: Record<string, string>[] }[] };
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

  const tabReady: Record<Src, { ready: boolean; reason?: string }> = { smartprospect: ready.smartprospect, apollo: ready.apollo, instantly: ready.instantly ?? { ready: false }, database: { ready: true } };

  return (
    <div className="space-y-5">
      {/* 1. ICP + filters + run settings */}
      <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
        <div className="card p-5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">ICP profile</div>
            <select className="field w-auto min-w-72 flex-1" value={pid} onChange={(e) => { setPid(e.target.value); setDiag(null); }}>{profiles.map((p) => <option key={p.id} value={p.id}>{p.name} (v{p.version})</option>)}</select>
            <Link className="btn-ghost shrink-0" href={`/icp?id=${pid}`}>Edit filters</Link>
          </div>
          {profile?.raw_text && <p className="mt-3 rounded-md bg-slate-50 px-3 py-2 text-xs italic text-slate-500">“{profile.raw_text.slice(0, 280)}{profile.raw_text.length > 280 ? "…" : ""}”</p>}
          <div className="mt-4 flex items-center gap-3 text-[11px] text-slate-500">
            <span className="flex items-center gap-1"><Chip v="required" tone="req" /></span><span><Chip v="preferred" tone="pref" /></span><span><Chip v="excluded" tone="ex" /></span>
          </div>
          {f && <div className="mt-4"><FilterOverview f={f} /></div>}
          <div className="mt-5 border-t border-slate-100 pt-4"><SourceMapping /></div>
          {badFields.length > 0 && (
            <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <div className="font-semibold">Heads up: this ICP will reject almost every contact</div>
              <ul className="mt-1 list-disc pl-5">{badFields.map((x) => <li key={x}><b>{x}</b> is required, but {UNSUPPORTED_REQUIRED[source][x].replace(/^\w+ /, (w) => w.toLowerCase())}.</li>)}</ul>
              <button className="btn-primary mt-3" disabled={fixing} onClick={fixRequired}>{fixing ? "Fixing…" : `Fix it: stop requiring ${badFields.join(" & ")}`}</button>
            </div>
          )}
        </div>

        <div className="card space-y-3 p-5 text-sm">
          <h3 className="font-semibold">Run an extraction job</h3>
          <div>
            <div className="mb-1 text-xs text-slate-500">Data source for the job</div>
            <div className="grid grid-cols-2 gap-2">
              {(["smartprospect", "apollo"] as const).map((s) => (
                <button key={s} type="button" onClick={() => setSource(s)}
                  className={`rounded-md border px-3 py-2 text-left text-xs transition ${source === s ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]" : "border-slate-200 hover:bg-slate-50"}`}>
                  <div className="font-semibold text-slate-800">{s === "smartprospect" ? "SmartProspect" : "Apollo"}</div>
                  <div className={ready[s]?.ready ? "text-emerald-700" : "text-amber-700"}>{ready[s]?.ready ? "Ready" : "Not available"}</div>
                </button>
              ))}
            </div>
            {!ready[source]?.ready && <p className="mt-1.5 text-xs text-amber-800">{ready[source]?.reason}</p>}
          </div>
          <label className="block text-xs text-slate-500">Job name<input className="field mt-1" value={name} placeholder={profile?.name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="grid grid-cols-2 gap-3 text-xs text-slate-500">
            <label className="block">Max companies<input className="field mt-1" type="number" min={1} value={o.max_companies} onChange={num("max_companies")} /></label>
            <label className="block">Contacts / company<input className="field mt-1" type="number" min={1} value={o.max_contacts_per_company} onChange={num("max_contacts_per_company")} /></label>
            <label className="block">{source === "smartprospect" ? "Email-lookup cap" : "Credit cap"}<input className="field mt-1" type="number" min={0} value={o.max_enrichment_credits} onChange={num("max_enrichment_credits")} /></label>
            <label className="block">Re-verify after (days)<input className="field mt-1" type="number" min={1} value={o.verification_ttl_days} onChange={num("verification_ttl_days")} /></label>
          </div>
          <label className="block text-xs text-slate-500">Export “Tier” label<input className="field mt-1" value={o.tier_label} placeholder="e.g. Owner Level" onChange={(e) => setO({ ...o, tier_label: e.target.value })} /></label>
          {source === "apollo" && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={o.enrich_companies} onChange={(e) => setO({ ...o, enrich_companies: e.target.checked })} /> Fill missing company facts via Apollo (credits)</label>}
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={o.search_review_companies} onChange={(e) => setO({ ...o, search_review_companies: e.target.checked })} /> Also search people at “unknown” companies</label>
          <div className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">{source === "smartprospect"
            ? <>Up to <b>~{Math.ceil(estCredits)}</b> email lookups. A SmartProspect credit is charged only when a verified valid email is found.</>
            : <>Apollo credit ceiling for this run: <b>~{Math.ceil(estCredits)}</b>.</>}</div>
          {issues.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-800">{issues.map((i) => <li key={i}>{i}</li>)}</ul>}
          {err && <p className="text-xs text-red-700">{err}</p>}
          <button className="btn-primary w-full justify-center py-2" disabled={busy || issues.length > 0 || !ready[source]?.ready} onClick={launch}>{busy ? "Starting…" : `Start job with ${srcLabel}`}</button>
          <div className="border-t border-slate-100 pt-3 text-xs">
            <div className="mb-1 font-medium text-slate-500">Other connectors</div>
            {(["millionverifier", "emailawesome", "smartlead"] as const).map((p) => (
              <div key={p} className="flex justify-between py-0.5"><span>{p === "millionverifier" ? "MillionVerifier" : p === "emailawesome" ? "Email Awesome" : "Smartlead handoff"}</span><span className={ready[p]?.ready ? "text-emerald-700" : "text-amber-700"}>{ready[p]?.ready ? "ready" : <Link className="underline" href="/integrations">{ready[p]?.reason}</Link>}</span></div>
            ))}
          </div>
        </div>
      </div>

      {/* 2. Live preview — first 100 records per source */}
      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-5 pt-4">
          <div className="pb-3">
            <h2 className="font-semibold">Live preview: first 100 records</h2>
            <p className="text-xs text-slate-500">What each source returns for this ICP right now. Loading a preview spends no email credits.</p>
          </div>
          <div className="flex gap-1">
            {SOURCES.map((s) => {
              const p = cache[keyOf(s.id)], isOn = tab === s.id, r = tabReady[s.id];
              return (
                <button key={s.id} onClick={() => setTab(s.id)}
                  className={`-mb-px rounded-t-md border px-4 py-2 text-left text-sm transition ${isOn ? "border-slate-200 border-b-white bg-white" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
                  <div className="flex items-center gap-2 font-medium">
                    <span className={`h-2 w-2 rounded-full ${!r?.ready || p?.blocked ? "bg-amber-400" : p?.error ? "bg-red-500" : p ? "bg-emerald-500" : "bg-slate-300"}`} />
                    {s.label}
                    {p && p.total != null && <span className="rounded bg-slate-100 px-1.5 text-[11px] tabular text-slate-600">{p.total.toLocaleString()}</span>}
                  </div>
                  <div className="text-[11px] text-slate-400">{s.sub}</div>
                </button>
              );
            })}
            <div className="-mb-px rounded-t-md border border-transparent px-4 py-2 text-left text-sm text-slate-300" title="Only an authorized LinkedIn partner integration may be connected. No scraping.">
              <div className="flex items-center gap-2 font-medium"><span className="h-2 w-2 rounded-full bg-slate-200" />Sales Navigator</div>
              <div className="text-[11px]">Off: no authorized integration</div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 bg-slate-50/60 px-5 py-2 text-xs text-slate-500">
          {current?.total != null && <span><b className="text-slate-700">{current.total.toLocaleString()}</b> matching records in {SOURCES.find((s) => s.id === tab)?.label}; first {current.rows.length} loaded.</span>}
          {current?.note && <span>{current.note}</span>}
          {tab === "database" && origins.length > 0 && (
            <span className="flex flex-wrap items-center gap-1">
              Origin:
              {origins.map((x) => {
                const on = dbOrigins.includes(x);
                return <button key={x} onClick={() => setDbOrigins(on ? dbOrigins.filter((y) => y !== x) : [...dbOrigins, x])} className={`rounded-full px-2 py-0.5 ring-1 ring-inset ${on ? "bg-[var(--color-accent)] text-white ring-[var(--color-accent)]" : "bg-white ring-slate-200 hover:bg-slate-100"}`}>{x}</button>;
              })}
              {dbOrigins.length > 0 && <button className="underline" onClick={() => setDbOrigins([])}>all</button>}
            </span>
          )}
          <button className="btn-ghost ml-auto py-0.5 text-xs" disabled={!!loading[keyOf(tab)]} onClick={() => load(tab, true)}>{loading[keyOf(tab)] ? "Loading…" : "Refresh"}</button>
        </div>

        <SourceComparison sources={SOURCES.map((s) => ({ ...s, p: cache[keyOf(s.id)], busy: !!loading[keyOf(s.id)], ready: tabReady[s.id]?.ready }))}
          onLoadAll={() => SOURCES.forEach((s) => load(s.id))} onPick={setTab} />
        <PreviewTable p={current} loading={!!loading[keyOf(tab)] && !current} />

        {tab === "smartprospect" && ready.smartprospect?.ready && (
          <div className="border-t border-slate-100 px-5 py-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <div><div className="font-medium">Which filter removes everything?</div><div className="text-xs text-slate-500">Counts matches with each filter removed, one at a time. Free.</div></div>
              <button className="btn-ghost shrink-0" disabled={diagBusy} onClick={checkCount}>{diagBusy ? "Checking…" : "Check filters"}</button>
            </div>
            {diag?.notes && diag.notes.length > 0 && <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-slate-600">{diag.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            {diag && (
              <table className="mt-3 w-full">
                <thead><tr className="bg-slate-50"><th className="th">Search</th><th className="th text-right">Matches</th><th className="th">Example results</th></tr></thead>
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

        {f && tab !== "database" && (
          <details className="border-t border-slate-100 px-5 py-3 text-sm">
            <summary className="cursor-pointer text-xs font-medium text-slate-500">Exact request sent to {SOURCES.find((s) => s.id === tab)?.label}</summary>
            <pre className="mt-2 max-h-80 overflow-auto rounded bg-slate-50 p-3 text-xs">{JSON.stringify(tab === "instantly"
              ? { search_filters: instantlySearchFilters(f) }
              : tab === "smartprospect"
              ? { preview: spSearchBody(f, 100), job_search: "same filters, paged with scroll_id" }
              : { preview: apolloPeoplePreviewParams(f, 100), job_company_search: companySearchParams(f, 1), job_people_search: peopleSearchPasses(f).map((pf) => peopleSearchParams(pf, ["<qualified company ids>"], 1)) }, null, 2)}</pre>
          </details>
        )}
      </div>
    </div>
  );
}
