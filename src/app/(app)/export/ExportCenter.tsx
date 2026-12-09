"use client";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api-client";

type Preview = { total: number; headers: string[]; rows: Record<string, string>[]; hidden?: { all: number; byFilter: { filter: string; label: string; count: number }[] } | null };
type Job = { id: string; name: string };

const KNOWN_SOURCES: [string, string][] = [["apollo", "Apollo"], ["smartprospect", "SmartProspect"], ["growme", "Growme Organic"], ["import", "Import"]];

export default function ExportCenter({ jobs, initial, sources = [] }: { jobs: Job[]; initial: Record<string, string>; sources?: string[] }) {
  const sourceOptions: [string, string][] = [["", "Any"], ...KNOWN_SOURCES, ...sources.filter((x) => !KNOWN_SOURCES.some(([k]) => k === x)).map((x) => [x, x] as [string, string])];
  const [f, setF] = useState({
    job_id: initial.job_id ?? "", qualified_only: initial.qualified_only ?? "0", review_status: initial.review_status ?? "", email_status: initial.email_status ?? "",
    usage_status: initial.usage_status ?? "Unused", data_source: initial.data_source ?? "", state: initial.state ?? "", search: initial.search ?? "",
    tier: initial.tier ?? "", filename: "", bom: "1",
  });
  const [p, setP] = useState<Preview | null>(null), [err, setErr] = useState<string | null>(null), [loading, setLoading] = useState(false);
  const qs = useMemo(() => new URLSearchParams(Object.entries(f).filter(([, v]) => v !== "")).toString(), [f]);
  useEffect(() => {
    const t = setTimeout(async () => { setLoading(true); try { setP(await api<Preview>(`/api/export/preview?${qs}`)); setErr(null); } catch (e) { setErr((e as Error).message); } setLoading(false); }, 300);
    return () => clearTimeout(t);
  }, [qs]);
  const sel = (k: keyof typeof f, opts: [string, string][], label: string) => (
    <label className="text-xs text-slate-500">{label}<select className="field mt-0.5 py-1" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
  );
  return (
    <div className="space-y-4">
      <div className="card grid grid-cols-2 gap-3 p-4 md:grid-cols-4 xl:grid-cols-6">
        {sel("job_id", [["", "All jobs / whole database"], ...jobs.map((j) => [j.id, j.name] as [string, string])], "Job")}
        {sel("qualified_only", [["0", "All saved contacts"], ["1", "Only ICP-qualified"]], "Qualification")}
        {sel("review_status", [["", "Any"], ["approved", "Approved"], ["pending", "Pending"], ["approved,pending", "Approved or pending"]], "Review status")}
        {sel("email_status", [["", "Any"], ["valid", "Valid"], ["valid,catch_all", "Valid + catch-all"], ["unverified", "Unverified"]], "Email status")}
        {sel("usage_status", [["", "Any"], ["Unused", "Unused"], ["Used", "Used"]], "Status")}
        {sel("data_source", sourceOptions, "Data source")}
        <label className="text-xs text-slate-500">State<input className="field mt-0.5 py-1" value={f.state} placeholder="e.g. Texas" onChange={(e) => setF({ ...f, state: e.target.value })} /></label>
        <label className="text-xs text-slate-500">Search<input className="field mt-0.5 py-1" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value })} /></label>
        <label className="text-xs text-slate-500">“Tier” column value<input className="field mt-0.5 py-1" value={f.tier} placeholder="blank" onChange={(e) => setF({ ...f, tier: e.target.value })} /></label>
        <label className="text-xs text-slate-500">File name<input className="field mt-0.5 py-1" value={f.filename} placeholder="zapta-export-date" onChange={(e) => setF({ ...f, filename: e.target.value })} /></label>
        {sel("bom", [["1", "UTF-8 with BOM (Excel)"], ["0", "UTF-8 without BOM"]], "Encoding")}
      </div>
      <div className="flex items-center justify-between">
        <div className="text-sm text-slate-600">{loading ? "Counting…" : p ? <><span className="tabular font-semibold">{p.total.toLocaleString()}</span> rows match · showing first {p.rows.length} · duplicates by email are removed on export · suppressed contacts never export</> : null}</div>
        <a className={`btn-primary ${!p?.total ? "pointer-events-none opacity-50" : ""}`} href={`/api/export?${qs}`}>Download CSV</a>
      </div>
      {err && <p className="text-sm text-red-700">{err}</p>}
      {p?.hidden && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <div className="font-semibold">{p.hidden.all.toLocaleString()} contact{p.hidden.all === 1 ? " is" : "s are"} saved{f.job_id ? " for this job" : ""}, but your filters hide all of them.</div>
          <ul className="mt-1 space-y-1">
            {p.hidden.byFilter.map((h) => (
              <li key={h.filter}>{h.count.toLocaleString()} hidden because they&apos;re {h.label}.{" "}
                <button className="underline" onClick={() => setF({ ...f, [h.filter]: h.filter === "qualified_only" ? "0" : "" })}>Show them</button></li>
            ))}
          </ul>
          <button className="btn-primary mt-3" onClick={() => setF({ ...f, qualified_only: "0", email_status: "", usage_status: "", review_status: "", data_source: "", state: "" })}>Show all {p.hidden.all.toLocaleString()}</button>
        </div>
      )}
      {p && (
        <div className="card overflow-auto">
          <table className="min-w-max">
            <thead className="bg-slate-50"><tr>{p.headers.map((h, i) => <th key={h} className="th whitespace-nowrap normal-case"><span className="text-slate-400">{i + 1}.</span> {h}</th>)}</tr></thead>
            <tbody>{p.rows.map((r, i) => <tr key={i} className="border-t border-slate-100">{p.headers.map((h) => <td key={h} className="td max-w-[220px] truncate whitespace-nowrap text-xs" title={r[h]}>{r[h]}</td>)}</tr>)}</tbody>
          </table>
          {!p.rows.length && <p className="p-6 text-center text-sm text-slate-500">No rows match these filters.</p>}
        </div>
      )}
    </div>
  );
}
