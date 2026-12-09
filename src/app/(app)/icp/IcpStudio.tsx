"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import FilterEditor from "@/components/FilterEditor";
import { api } from "@/lib/api-client";
import { blankFilters, coerceFilters, validateForRun, type IcpFilters } from "@/lib/icp/schema";
import type { FilterChange } from "@/lib/icp/diff";

type Profile = { id: string; name: string; raw_text: string; filters: IcpFilters; version: number };
const EXAMPLE = "Find property management companies in Austin, Texas, USA with 11–200 employees. Find property managers, regional property managers, directors and other decision makers. Prioritize companies with relevant active hiring signals.";

export default function IcpStudio({ profiles, initialId }: { profiles: Profile[]; initialId?: string }) {
  const init = profiles.find((p) => p.id === initialId);
  const [id, setId] = useState<string | null>(init?.id ?? null);
  const [name, setName] = useState(init?.name ?? "");
  const [text, setText] = useState(init?.raw_text ?? "");
  const [filters, setFilters] = useState<IcpFilters>(init ? coerceFilters(init.filters) : blankFilters());
  const [instruction, setInstruction] = useState("");
  const [pending, setPending] = useState<{ filters: IcpFilters; changes: FilterChange[]; instruction: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null), [err, setErr] = useState<string | null>(null), [saved, setSaved] = useState<string | null>(null);
  const issues = useMemo(() => validateForRun(filters), [filters]);
  const [lastInstruction, setLastInstruction] = useState<string | null>(null);

  async function run<T>(label: string, fn: () => Promise<T>) {
    setBusy(label); setErr(null); setSaved(null);
    try { return await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  }
  const interpret = () => run("interpret", async () => {
    const r = await api<{ filters: IcpFilters }>("/api/icp/interpret", { text });
    setFilters(r.filters);
    if (!name) setName(text.split(/[.,]/)[0].slice(0, 60));
  });
  const revise = () => run("revise", async () => {
    const r = await api<{ filters: IcpFilters; changes: FilterChange[] }>("/api/icp/revise", { filters, instruction });
    setPending({ ...r, instruction });
  });
  const save = () => run("save", async () => {
    const r = await api<{ id: string }>("/api/icp/profiles", { id, name, raw_text: text, filters, instruction: lastInstruction });
    setId(r.id); setSaved(r.id); setLastInstruction(null);
  });
  const load = (pid: string) => {
    const p = profiles.find((x) => x.id === pid);
    if (!p) { setId(null); setName(""); setText(""); setFilters(blankFilters()); return; }
    setId(p.id); setName(p.name); setText(p.raw_text); setFilters(coerceFilters(p.filters)); setPending(null);
  };

  return (
    <div className="grid gap-6 xl:grid-cols-[420px_1fr]">
      <div className="space-y-4">
        <div className="card space-y-3 p-4">
          <div className="flex items-center gap-2">
            <select className="field" value={id ?? ""} onChange={(e) => load(e.target.value)}>
              <option value="">New ICP profile</option>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name} (v{p.version})</option>)}
            </select>
          </div>
          <label className="block text-sm font-medium">Describe your ideal customer
            <textarea className="field mt-1 h-40 font-normal" value={text} onChange={(e) => setText(e.target.value)} placeholder={EXAMPLE} />
          </label>
          <div className="flex items-center justify-between">
            <button type="button" className="text-xs text-slate-500 underline" onClick={() => setText(EXAMPLE)}>Use example</button>
            <button className="btn-primary" disabled={!!busy || text.trim().length < 10} onClick={interpret}>{busy === "interpret" ? "Interpreting…" : "Interpret with Claude"}</button>
          </div>
        </div>

        <div className="card space-y-3 p-4">
          <label className="block text-sm font-medium">Change filters in plain English
            <textarea className="field mt-1 h-20 font-normal" value={instruction} onChange={(e) => setInstruction(e.target.value)}
              placeholder="Exclude recruitment agencies, include commercial property management, change company size to 50–500 and prioritize companies hiring property managers." />
          </label>
          <div className="flex justify-end"><button className="btn-ghost" disabled={!!busy || !instruction.trim()} onClick={revise}>{busy === "revise" ? "Working…" : "Preview changes"}</button></div>
          {pending && (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm">
              <div className="mb-2 font-medium">{pending.changes.length} proposed change{pending.changes.length === 1 ? "" : "s"}</div>
              <ul className="max-h-60 space-y-1 overflow-auto text-xs">
                {pending.changes.map((c, i) => (
                  <li key={i}><span className={c.kind === "removed" ? "text-red-700" : c.kind === "added" ? "text-emerald-700" : "text-sky-800"}>{c.kind}</span>{" "}
                    <code>{c.path}</code>{c.kind === "changed" ? <>: {JSON.stringify(c.before)} → {JSON.stringify(c.after)}</> : <>: {JSON.stringify(c.kind === "added" ? c.after : c.before)}</>}</li>
                ))}
                {!pending.changes.length && <li>No changes detected.</li>}
              </ul>
              <div className="mt-3 flex gap-2">
                <button className="btn-primary py-1" onClick={() => { setFilters(pending.filters); setLastInstruction(pending.instruction); setPending(null); setInstruction(""); }}>Apply changes</button>
                <button className="btn-ghost py-1" onClick={() => setPending(null)}>Discard</button>
              </div>
            </div>
          )}
        </div>

        <div className="card space-y-3 p-4">
          <label className="block text-sm font-medium">Profile name<input className="field mt-1 font-normal" value={name} onChange={(e) => setName(e.target.value)} /></label>
          {issues.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-800">{issues.map((i) => <li key={i}>{i}</li>)}</ul>}
          {err && <p className="text-sm text-red-700">{err}</p>}
          <div className="flex items-center justify-between">
            {saved ? <Link className="text-sm font-medium text-[var(--color-accent)] underline" href={`/search?profile=${saved}`}>Saved — open in Search Builder →</Link> : <span />}
            <button className="btn-primary" disabled={!!busy || !name.trim()} onClick={save}>{busy === "save" ? "Saving…" : id ? "Save new version" : "Save profile"}</button>
          </div>
        </div>
        <p className="text-xs text-slate-500">Required = must match · Preferred = improves ranking · Excluded = never matches · Unknown (shown during processing) = provider gave insufficient evidence, so the record goes to review instead of passing.</p>
      </div>
      <FilterEditor value={filters} onChange={setFilters} />
    </div>
  );
}
