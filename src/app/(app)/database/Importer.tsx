"use client";
import { useState } from "react";
import Papa from "papaparse";
import { api } from "@/lib/api-client";
import { headerMap } from "@/lib/mappers-headers";

const CHUNK = 500;
type Stats = { new: number; merged: number; duplicate_review: number; skipped: number; errors: number };

export default function Importer() {
  const [file, setFile] = useState<File | null>(null), [source, setSource] = useState("import");
  const [headers, setHeaders] = useState<string[]>([]), [rows, setRows] = useState<Record<string, string>[]>([]);
  const [progress, setProgress] = useState(0), [stats, setStats] = useState<Stats | null>(null), [errs, setErrs] = useState<string[]>([]), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const map = headers.length ? headerMap(headers) : {};

  const pick = (f: File | null) => {
    setFile(f); setStats(null); setProgress(0); setErr(null); setErrs([]);
    if (!f) return;
    Papa.parse<Record<string, string>>(f, { header: true, skipEmptyLines: true, complete: (r) => {
      setHeaders(r.meta.fields ?? []); setRows(r.data);
      if ((r.meta.fields ?? []).some((h) => /data ?source/i.test(h))) setSource("import");
    }, error: (e) => setErr(e.message) });
  };
  async function start() {
    setBusy(true); setErr(null);
    const total: Stats = { new: 0, merged: 0, duplicate_review: 0, skipped: 0, errors: 0 };
    const errors: string[] = [];
    for (let i = 0; i < rows.length; i += CHUNK) {
      let attempt = 0;
      for (;;) {
        try {
          const r = await api<Stats & { error_samples: string[] }>("/api/import", { rows: rows.slice(i, i + CHUNK), headers, source, file: file?.name });
          (Object.keys(total) as (keyof Stats)[]).forEach((k) => (total[k] += Number(r[k] ?? 0)));
          errors.push(...(r.error_samples ?? []));
          break;
        } catch (e) {
          if (++attempt >= 3) { setErr(`Stopped at row ${i}: ${(e as Error).message}. Re-running the import is safe — rows already imported are merged, not duplicated.`); setBusy(false); setStats({ ...total }); return; }
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
      setProgress(Math.min(rows.length, i + CHUNK)); setStats({ ...total }); setErrs(errors.slice(0, 10));
    }
    setBusy(false);
  }
  return (
    <div className="space-y-3 p-4 text-sm">
      <p className="text-slate-600">Load historical lists (e.g. your verified/unused files) or Growme Organic exports into the central database so future jobs deduplicate against them. Files in the 23-column template format are recognised automatically.</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="btn-ghost cursor-pointer">
          {file ? `📄 ${file.name}` : "Choose CSV file…"}
          <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
        </label>
        <select className="field w-56" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="import">Historical list (keeps file’s Data source)</option><option value="growme">Growme Organic export</option>
        </select>
      </div>
      {headers.length > 0 && (
        <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs">
          <div className="mb-1 font-medium">{rows.length.toLocaleString()} rows · column mapping</div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-0.5 md:grid-cols-3">{Object.entries(map).map(([k, v]) => <div key={k}><span className="text-slate-500">{k}</span> ← {v}</div>)}</div>
          {!map.email && !map.linkedin && <div className="mt-2 text-red-700">No Email or LinkedIn column found — cannot import.</div>}
        </div>
      )}
      <button className="btn-primary" disabled={busy || !rows.length || (!map.email && !map.linkedin)} onClick={start}>{busy ? `Importing… ${progress.toLocaleString()}/${rows.length.toLocaleString()}` : rows.length ? `Import ${rows.length.toLocaleString()} rows` : "Import (choose a file first)"}</button>
      {rows.length > 0 && <div className="h-1.5 rounded bg-slate-100"><div className="h-1.5 rounded bg-[var(--color-accent)]" style={{ width: `${(progress / rows.length) * 100}%` }} /></div>}
      {stats && <p className="text-slate-700">New {stats.new.toLocaleString()} · merged {stats.merged.toLocaleString()} · to duplicate review {stats.duplicate_review.toLocaleString()} · skipped (no email/LinkedIn) {stats.skipped.toLocaleString()} · errors {stats.errors}</p>}
      {errs.length > 0 && <ul className="text-xs text-red-700">{errs.map((e) => <li key={e}>{e}</li>)}</ul>}
      {err && <p className="text-red-700">{err}</p>}
    </div>
  );
}
