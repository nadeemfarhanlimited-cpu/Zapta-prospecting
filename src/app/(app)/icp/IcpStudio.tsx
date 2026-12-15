"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import FilterEditor from "@/components/FilterEditor";
import { api } from "@/lib/api-client";
import { blankFilters, coerceFilters, validateForRun, type IcpFilters } from "@/lib/icp/schema";
import type { FilterChange } from "@/lib/icp/diff";

type Profile = { id: string; name: string; raw_text: string; filters: IcpFilters; version: number };
const EXAMPLE = "Find property management companies in Austin, Texas, USA with 11–200 employees. Find property managers, regional property managers, directors and other decision makers. Prioritize companies with relevant active hiring signals.";

const DRAFT_KEY = (id: string | null) => `icp-draft:${id ?? "new"}`;
const LAST_KEY = "icp-last-id";
type Draft = { id: string | null; name: string; text: string; filters: IcpFilters };
const readDraft = (id: string | null): Draft | null => {
  try { const v = localStorage.getItem(DRAFT_KEY(id)); return v ? (JSON.parse(v) as Draft) : null; } catch { return null; }
};

export default function IcpStudio({ profiles, initialId }: { profiles: Profile[]; initialId?: string }) {
  const router = useRouter();
  const [list, setList] = useState<Profile[]>(profiles);
  useEffect(() => setList((cur) => {
    // keep anything saved in this tab that the server list doesn't have yet
    const ids = new Set(profiles.map((p) => p.id));
    return [...cur.filter((p) => !ids.has(p.id) && p.id), ...profiles];
  }), [profiles]);
  const init = profiles.find((p) => p.id === initialId);
  const [id, setId] = useState<string | null>(init?.id ?? null);
  const [name, setName] = useState(init?.name ?? "");
  const [text, setText] = useState(init?.raw_text ?? "");
  const [filters, setFilters] = useState<IcpFilters>(init ? coerceFilters(init.filters) : blankFilters());
  const [dirty, setDirty] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [pending, setPending] = useState<{ filters: IcpFilters; changes: FilterChange[]; instruction: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null), [err, setErr] = useState<string | null>(null), [saved, setSaved] = useState<string | null>(null);
  const issues = useMemo(() => validateForRun(filters), [filters]);
  const [lastInstruction, setLastInstruction] = useState<string | null>(null);
  const restored = useRef(false);

  // Opening ICP Studio without ?id brings back what you were working on: the unsaved draft, or the last ICP you opened.
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    let startId = init?.id ?? null;
    if (!init) {
      let last: string | null = null;
      try { last = localStorage.getItem(LAST_KEY); } catch { /* storage off */ }
      const lastP = last ? profiles.find((p) => p.id === last) : undefined;
      const newDraft = readDraft(null);
      if (newDraft && (newDraft.text || newDraft.name)) startId = null;
      else if (lastP) { startId = lastP.id; setId(lastP.id); setName(lastP.name); setText(lastP.raw_text); setFilters(coerceFilters(lastP.filters)); router.replace(`/icp?id=${lastP.id}`, { scroll: false }); }
    }
    const d = readDraft(startId);
    if (d) { setName(d.name); setText(d.text); setFilters(coerceFilters(d.filters)); setDirty(true); }
  }, [init, profiles, router]);

  // every change is kept in this browser until it is saved, so leaving the page never loses it
  useEffect(() => {
    if (!restored.current || !dirty) return;
    try { localStorage.setItem(DRAFT_KEY(id), JSON.stringify({ id, name, text, filters })); } catch { /* storage off */ }
  }, [id, name, text, filters, dirty]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setDirty(true); setSaved(null); };

  async function run<T>(label: string, fn: () => Promise<T>) {
    setBusy(label); setErr(null); setSaved(null);
    try { return await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  }
  async function persist(next: { name: string; text: string; filters: IcpFilters; instruction?: string | null }) {
    const nm = next.name.trim() || next.text.split(/[.,]/)[0].slice(0, 60) || "Untitled ICP";
    const r = await api<{ id: string }>("/api/icp/profiles", { id, name: nm, raw_text: next.text, filters: next.filters, instruction: next.instruction ?? null });
    try { localStorage.removeItem(DRAFT_KEY(id)); localStorage.removeItem(DRAFT_KEY(r.id)); localStorage.setItem(LAST_KEY, r.id); } catch { /* storage off */ }
    setList((cur) => {
      const prev = cur.find((p) => p.id === r.id);
      const row = { id: r.id, name: nm, raw_text: next.text, filters: next.filters, version: prev ? prev.version + 1 : 1 };
      return [row, ...cur.filter((p) => p.id !== r.id)];
    });
    setId(r.id); setName(nm); setSaved(r.id); setDirty(false); setLastInstruction(null);
    if (r.id !== id) router.replace(`/icp?id=${r.id}`, { scroll: false });
    router.refresh();
  }
  // Interpreting saves right away, so the result is never lost.
  const interpret = () => run("interpret", async () => {
    const r = await api<{ filters: IcpFilters }>("/api/icp/interpret", { text });
    setFilters(r.filters);
    await persist({ name, text, filters: r.filters, instruction: "Interpreted from the description" });
  });
  const revise = () => run("revise", async () => {
    const r = await api<{ filters: IcpFilters; changes: FilterChange[] }>("/api/icp/revise", { filters, instruction });
    setPending({ ...r, instruction });
  });
  const applyPending = () => run("save", async () => {
    if (!pending) return;
    setFilters(pending.filters); setPending(null); setInstruction("");
    await persist({ name, text, filters: pending.filters, instruction: pending.instruction });
  });
  const save = () => run("save", () => persist({ name, text, filters, instruction: lastInstruction }));
  const load = (pid: string) => {
    if (dirty && !confirm("You have unsaved changes on this ICP. They stay saved in this browser as a draft. Switch anyway?")) return;
    setPending(null); setSaved(null); setErr(null);
    const p = list.find((x) => x.id === pid);
    const d = readDraft(p?.id ?? null);
    if (!p) { setId(null); setName(d?.name ?? ""); setText(d?.text ?? ""); setFilters(d ? coerceFilters(d.filters) : blankFilters()); setDirty(!!d); router.replace("/icp", { scroll: false }); return; }
    setId(p.id); setName(d?.name ?? p.name); setText(d?.text ?? p.raw_text); setFilters(coerceFilters(d?.filters ?? p.filters)); setDirty(!!d);
    try { localStorage.setItem(LAST_KEY, p.id); } catch { /* storage off */ }
    router.replace(`/icp?id=${p.id}`, { scroll: false });
  };
  const discard = () => {
    try { localStorage.removeItem(DRAFT_KEY(id)); } catch { /* storage off */ }
    const p = list.find((x) => x.id === id);
    setName(p?.name ?? ""); setText(p?.raw_text ?? ""); setFilters(p ? coerceFilters(p.filters) : blankFilters()); setDirty(false);
  };

  return (
    <div className="grid gap-6 xl:grid-cols-[420px_1fr]">
      <div className="space-y-4">
        <div className="card space-y-3 p-4">
          <div className="flex items-center gap-2">
            <select className="field" value={id ?? ""} onChange={(e) => load(e.target.value)}>
              <option value="">New ICP profile</option>
              {list.map((p) => <option key={p.id} value={p.id}>{p.name} (v{p.version})</option>)}
            </select>
          </div>
          <label className="block text-sm font-medium">Describe your ideal customer
            <textarea className="field mt-1 h-40 font-normal" value={text} onChange={(e) => edit(setText)(e.target.value)} placeholder={EXAMPLE} />
          </label>
          <div className="flex items-center justify-between">
            <button type="button" className="text-xs text-slate-500 underline" onClick={() => edit(setText)(EXAMPLE)}>Use example</button>
            <button className="btn-primary" disabled={!!busy || text.trim().length < 10} onClick={interpret}>{busy === "interpret" ? "Interpreting and saving…" : "Interpret with AI"}</button>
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
                <button className="btn-primary py-1" disabled={!!busy} onClick={applyPending}>Apply and save</button>
                <button className="btn-ghost py-1" onClick={() => setPending(null)}>Discard</button>
              </div>
            </div>
          )}
        </div>

        <div className="card space-y-3 p-4">
          <label className="block text-sm font-medium">Profile name<input className="field mt-1 font-normal" value={name} onChange={(e) => edit(setName)(e.target.value)} /></label>
          {issues.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-800">{issues.map((i) => <li key={i}>{i}</li>)}</ul>}
          {err && <p className="text-sm text-red-700">{err}</p>}
          <div className="flex items-center justify-between">
            {saved ? <Link className="text-sm font-medium text-[var(--color-accent)] underline" href={`/search?profile=${saved}`}>Saved. Open in Search Builder →</Link>
              : dirty ? <span className="text-xs text-amber-700">Unsaved changes (kept as a draft in this browser) · <button className="underline" onClick={discard}>discard</button></span>
              : id ? <Link className="text-sm text-slate-500 underline" href={`/search?profile=${id}`}>Use in Search Builder →</Link> : <span />}
            <button className="btn-primary" disabled={!!busy || (!name.trim() && !text.trim())} onClick={save}>{busy === "save" ? "Saving…" : id ? "Save changes" : "Save profile"}</button>
          </div>
        </div>
        <p className="text-xs text-slate-500">Required = must match · Preferred = improves ranking · Excluded = never matches · Unknown (shown during processing) = provider gave insufficient evidence, so the record goes to review instead of passing.</p>
      </div>
      <FilterEditor value={filters} onChange={edit(setFilters)} />
    </div>
  );
}
