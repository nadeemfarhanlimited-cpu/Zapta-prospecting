"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";

type Src = "smartprospect" | "apollo" | "instantly" | "database";
type Stats = {
  available?: number | null; pages?: number; fetched?: number; new?: number; merged?: number; skipped_existing?: number; skipped_icp?: number; no_domain?: number;
  emails_found?: number; emails_missing?: number; credits?: number; verified?: Record<string, number>; growme_filled?: number; owned?: number; log?: string[];
  suppressed?: number; kept_duplicates?: number; credits_avoided?: number; icp_reasons?: Record<string, number>;
};
type Run = {
  id: string; name: string; source: Src; mode: "free" | "credits"; verify: boolean; growme_fill: boolean; max_new: number | null; status: string; stats: Stats;
  error: string | null; created_at: string; updated_at?: string; icp_name?: string | null; icp_profile_id?: string | null; filters?: unknown; duplicates?: "skip" | "keep"; skip_used?: boolean; cursor?: Record<string, unknown>;
} & { stats: { enrich?: EnrichState } };
type Counts = {
  total: number; with_email: number; valid: number; invalid: number; catch_all: number; unknown: number; disposable: number; unverified: number; complete: number;
  new_records: number; kept: number; verifying: number; with_phone: number; with_company_phone: number; with_website: number; with_title: number;
  with_linkedin: number; with_name: number; with_company: number; with_location: number; with_industry: number; with_headcount: number;
  with_any_phone: number; with_email_and_phone: number; deliverable: number; valid_with_phone: number; missing_email: number; missing_phone: number;
};
type Enricher = { id: string; label: string; email: boolean; phone: boolean; note: string; ready: boolean; reason: string | null };
type EnrichState = {
  status: "running" | "done" | "stopped" | "failed"; providers: string[]; email: boolean; phone: boolean; verify: boolean; limit: number | null;
  step: number; processed: number; emails_found: number; phones_found: number; by_provider: Record<string, { tried: number; emails: number; phones: number }>;
  error?: string | null; started_at: string; finished_at?: string | null;
};
type Event = { id: number; at: string; outcome: string; name: string | null; title: string | null; company: string | null; email: string | null; email_status: string | null; reason: string | null };
type Detail = { run: Run; counts: Counts; sample: Record<string, string | number | boolean | null>[]; events: Event[]; eventCounts: Record<string, number>; suppressionSize: number; enrichers?: Enricher[] };

const LABEL: Record<Src, string> = { smartprospect: "SmartProspect", apollo: "Apollo", instantly: "Instantly SuperSearch", database: "Central Database" };
const fmt = (n: number | null | undefined) => (n == null ? "—" : Number(n).toLocaleString("en-US"));
const ago = (iso?: string) => {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(iso).toLocaleDateString();
};

const OUTCOME: Record<string, { label: string; cls: string }> = {
  saved: { label: "Saved", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  duplicate_kept: { label: "Duplicate kept", cls: "bg-sky-50 text-sky-700 ring-sky-200" },
  duplicate_skipped: { label: "Duplicate skipped", cls: "bg-slate-100 text-slate-600 ring-slate-200" },
  merged: { label: "Merged", cls: "bg-sky-50 text-sky-700 ring-sky-200" },
  outside_icp: { label: "Outside ICP", cls: "bg-amber-50 text-amber-800 ring-amber-200" },
  suppressed: { label: "Suppressed / DNC", cls: "bg-red-50 text-red-700 ring-red-200" },
};
const STATUS: Record<string, { label: string; dot: string }> = {
  running: { label: "Running", dot: "bg-sky-500 animate-pulse" }, paused: { label: "Paused", dot: "bg-amber-500" }, completed: { label: "Completed", dot: "bg-emerald-500" },
  failed: { label: "Failed", dot: "bg-red-500" }, cancelled: { label: "Stopped", dot: "bg-slate-400" },
};

/* ───────────── pipeline stage card ───────────── */
function Stage({ n, title, value, sub, active, done, tone = "default", children }: {
  n: number; title: string; value: React.ReactNode; sub?: React.ReactNode; active?: boolean; done?: boolean; tone?: "default" | "good"; children?: React.ReactNode;
}) {
  return (
    <div className={`relative flex min-w-0 flex-1 flex-col rounded-lg border bg-white p-3 ${active ? "border-sky-400 ring-2 ring-sky-100" : "border-slate-200"}`}>
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        <span className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] ${done ? "bg-emerald-500 text-white" : active ? "bg-sky-500 text-white" : "bg-slate-200 text-slate-500"}`}>{done ? "✓" : n}</span>
        {title}
        {active && <span className="ml-auto h-1.5 w-1.5 animate-ping rounded-full bg-sky-500" />}
      </div>
      <div className={`tabular mt-1.5 font-semibold ${typeof value === "string" && !/^[\d,—]+$/.test(value) ? "text-lg" : "text-2xl"} ${tone === "good" ? "text-emerald-700" : ""}`}>{value}</div>
      {sub && <div className="text-xs text-slate-500">{sub}</div>}
      {children && <div className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs">{children}</div>}
    </div>
  );
}
function Line({ k, v, cls = "" }: { k: React.ReactNode; v: React.ReactNode; cls?: string }) {
  return <div className="flex justify-between gap-2"><span className="text-slate-500">{k}</span><span className={`tabular font-medium ${cls}`}>{v}</span></div>;
}
function Drop({ n, label }: { n?: number; label: string }) {
  return (
    <div className="flex shrink-0 flex-col items-center justify-center px-0.5 text-slate-300">
      <span className="text-lg leading-none">→</span>
      {!!n && <span className="mt-1 whitespace-nowrap rounded bg-slate-100 px-1 text-[10px] text-slate-500" title={label}>−{fmt(n)}</span>}
    </div>
  );
}

/* ───────────── the run's ICP ───────────── */
function IcpActions({ run, onError }: { run: Run; onError: (m: string) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // Runs started from raw filters have no saved ICP: save their filters as one so they can be edited and re-run.
  async function ensureProfile(): Promise<string | null> {
    if (run.icp_profile_id) return run.icp_profile_id;
    setBusy(true);
    try {
      const r = await api<{ id: string }>("/api/icp/profiles", { name: run.name, raw_text: "", filters: run.filters ?? {}, instruction: `Saved from extraction run "${run.name}"` });
      return r.id;
    } catch (e) { onError((e as Error).message); return null; } finally { setBusy(false); }
  }
  const go = async (to: "icp" | "search") => { const id = await ensureProfile(); if (id) router.push(to === "icp" ? `/icp?id=${id}` : `/search?profile=${id}`); };
  return (
    <>
      <button className="btn-ghost" disabled={busy} onClick={() => go("icp")} title="Open this run's ICP in ICP Studio to change it">Edit ICP</button>
      <button className="btn-ghost" disabled={busy} onClick={() => go("search")} title="Start a new extraction with this ICP">Run again</button>
    </>
  );
}

/* ───────────── downloads ───────────── */
function DownloadMenu({ runId, c, verify }: { runId: string; c?: Counts; verify: boolean }) {
  const opts: { set: string; label: string; n?: number; hint: string }[] = [
    { set: "all", label: "All extracted records", n: c?.total, hint: "Everything this run saved" },
    { set: "valid", label: "Verified emails only", n: c?.valid, hint: verify ? "Email status = Valid" : "Turn on verification, or verify from Contacts" },
    { set: "deliverable", label: "Valid + catch-all", n: c?.deliverable, hint: "Adds catch-all emails (riskier)" },
    { set: "with_email", label: "Records with an email", n: c?.with_email, hint: "Any status, not checked or checked" },
    { set: "with_phone", label: "Records with a personal phone", n: c?.with_phone, hint: "For calling lists" },
    { set: "complete", label: "Complete records", n: c?.complete, hint: "Name, title, usable email, company, website" },
  ];
  return (
    <details className="relative">
      <summary className="btn-primary cursor-pointer list-none">Download CSV ▾</summary>
      <div className="absolute right-0 z-20 mt-1 w-80 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
        {opts.map((o) => (
          <a key={o.set} href={`/api/agent/runs/${runId}/export?set=${o.set}`} className={`flex items-center justify-between gap-3 border-b border-slate-100 px-3 py-2 last:border-0 hover:bg-slate-50 ${o.n === 0 ? "pointer-events-none opacity-50" : ""}`}>
            <span className="min-w-0"><span className="block text-sm font-medium">{o.label}</span><span className="block text-[11px] text-slate-500">{o.hint}</span></span>
            <span className="tabular shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold">{fmt(o.n)}</span>
          </a>
        ))}
        <p className="bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500">Every file has the 23 standard columns plus Email Status and Verified At.</p>
      </div>
    </details>
  );
}

/* ───────────── data coverage ───────────── */
function Coverage({ c }: { c: Counts }) {
  const rows: [string, number, string?][] = [
    ["First + last name", c.with_name], ["Job title", c.with_title], ["Email (any)", c.with_email, "emerald"], ["Verified email", c.valid, "emerald"],
    ["Valid + catch-all", c.deliverable], ["Personal phone", c.with_phone, "sky"], ["Company phone", c.with_company_phone, "sky"], ["Any phone", c.with_any_phone, "sky"],
    ["Email + personal phone", c.with_email_and_phone], ["Website", c.with_website], ["Company name", c.with_company], ["LinkedIn URL", c.with_linkedin],
    ["Location", c.with_location], ["Industry", c.with_industry], ["Headcount", c.with_headcount],
  ];
  const bar: Record<string, string> = { emerald: "bg-emerald-500", sky: "bg-sky-500" };
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <h3 className="text-sm font-semibold">Data coverage</h3>
        <span className="text-xs text-slate-400">How many of the {fmt(c.total)} records have each field</span>
      </div>
      <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(([k, n, tone]) => {
          const pct = c.total ? Math.round((n / c.total) * 100) : 0;
          return (
            <div key={k}>
              <div className="flex justify-between text-xs"><span className="text-slate-600">{k}</span><span className="tabular font-medium">{fmt(n)} <span className="text-slate-400">({pct}%)</span></span></div>
              <div className="mt-1 h-1.5 rounded bg-slate-100"><div className={`h-1.5 rounded ${bar[tone ?? ""] ?? "bg-[var(--color-accent)]"}`} style={{ width: `${pct}%` }} /></div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ───────────── enrichment ───────────── */
function EnrichPanel({ run, c, enrichers, onChange }: { run: Run; c?: Counts; enrichers: Enricher[]; onChange: () => void }) {
  const st = run.stats.enrich;
  const [order, setOrder] = useState<string[]>([]);
  const [email, setEmail] = useState(true), [phone, setPhone] = useState(false), [verify, setVerify] = useState(true);
  const [limit, setLimit] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const driving = useRef(false);
  const ready = enrichers.filter((e) => e.ready);
  const label = (id: string) => enrichers.find((e) => e.id === id)?.label ?? id;

  const drive = useCallback(async () => {
    if (driving.current) return;
    driving.current = true;
    try {
      for (;;) {
        const r = await api<{ state: EnrichState | null }>(`/api/agent/runs/${run.id}/enrich`, { action: "continue" });
        onChange();
        if (r.state?.status !== "running") break;
        await new Promise((res) => setTimeout(res, 1500));
      }
    } catch (e) { setErr((e as Error).message); }
    finally { driving.current = false; }
  }, [run.id, onChange]);
  useEffect(() => { if (st?.status === "running") drive(); }, [st?.status, drive]);

  async function start() {
    setBusy(true); setErr(null);
    try {
      await api(`/api/agent/runs/${run.id}/enrich`, { action: "start", providers: order, email, phone, verify, limit: limit ? Number(limit) : null });
      onChange(); drive();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  async function stop() { try { await api(`/api/agent/runs/${run.id}/enrich`, { action: "stop" }); onChange(); } catch (e) { setErr((e as Error).message); } }
  const toggle = (id: string) => setOrder((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));
  const move = (id: string, d: -1 | 1) => setOrder((o) => { const i = o.indexOf(id), j = i + d; if (j < 0 || j >= o.length) return o; const n = [...o]; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const running = st?.status === "running";

  return (
    <section className="card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Enrich this run</h3>
        <span className="text-xs text-slate-400">Fills missing emails and phones. Each provider only gets the records still missing data, so nothing is paid for twice.</span>
      </div>
      {err && <p className="mb-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{err}</p>}

      {st && (
        <div className={`mb-3 rounded-md border px-3 py-2 text-xs ${running ? "border-sky-200 bg-sky-50" : st.status === "failed" ? "border-red-200 bg-red-50" : "border-slate-200 bg-slate-50"}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {running ? `Enriching with ${label(st.providers[Math.min(st.step, st.providers.length - 1)])} (step ${Math.min(st.step + 1, st.providers.length)} of ${st.providers.length})…` : st.status === "done" ? "Last enrichment finished" : st.status === "failed" ? "Enrichment stopped with an error" : "Enrichment stopped"}
            </span>
            {running && <button className="btn-ghost !py-0.5 text-xs" onClick={stop}>Stop</button>}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-slate-600">
            <span>Lookups: <b className="tabular">{fmt(st.processed)}</b>{st.limit ? ` / ${fmt(st.limit)}` : ""}</span>
            {st.email && <span>Emails found: <b className="tabular text-emerald-700">{fmt(st.emails_found)}</b></span>}
            {st.phone && <span>Phones found: <b className="tabular text-sky-700">{fmt(st.phones_found)}</b></span>}
            {st.providers.map((p) => { const t = st.by_provider[p]; return t ? <span key={p}>{label(p)}: {fmt(t.tried)} checked · {fmt(t.emails)} emails{st.phone ? ` · ${fmt(t.phones)} phones` : ""}</span> : null; })}
          </div>
          {st.error && <p className="mt-1 text-red-700">{st.error}</p>}
        </div>
      )}

      {!running && (
        <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Providers, in the order they are tried</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {enrichers.map((e) => {
                const i = order.indexOf(e.id);
                return (
                  <div key={e.id} className={`flex items-start gap-2 rounded-md border px-3 py-2 ${i >= 0 ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]" : "border-slate-200"} ${e.ready ? "" : "opacity-60"}`}>
                    <input type="checkbox" className="mt-1" disabled={!e.ready} checked={i >= 0} onChange={() => toggle(e.id)} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-sm font-medium">
                        {i >= 0 && <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-accent)] text-[10px] text-white">{i + 1}</span>}
                        {e.label}
                        <span className="text-[10px] font-normal text-slate-500">{[e.email && "email", e.phone && "phone"].filter(Boolean).join(" + ")}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">{e.ready ? e.note : <>Not connected. <Link className="underline" href="/integrations">Add the key</Link></>}</div>
                    </div>
                    {i >= 0 && order.length > 1 && (
                      <div className="flex flex-col text-[10px] leading-none text-slate-500">
                        <button onClick={() => move(e.id, -1)} title="Try earlier">▲</button><button onClick={() => move(e.id, 1)} title="Try later">▼</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {!ready.length && <p className="mt-2 text-xs text-amber-700">No enrichment provider is connected yet. Add Prospeo, ContactOut, Snov.io or Apollo keys in <Link className="underline" href="/integrations">Source Integrations</Link>.</p>}
          </div>
          <div className="space-y-2 text-sm">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Find</div>
            <label className="flex items-center gap-2"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> Missing emails <span className="tabular text-xs text-slate-500">({fmt(c?.missing_email)})</span></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={phone} onChange={(e) => setPhone(e.target.checked)} /> Missing personal phones <span className="tabular text-xs text-slate-500">({fmt(c?.missing_phone)})</span></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={verify} disabled={!email} onChange={(e) => setVerify(e.target.checked)} /> Verify the emails found</label>
            <label className="block text-xs text-slate-600">Max lookups (optional, to cap credits)
              <input className="field mt-1 w-full" inputMode="numeric" placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value.replace(/\D/g, ""))} />
            </label>
            <button className="btn-primary w-full justify-center" disabled={busy || !order.length || (!email && !phone) || run.status === "running"} onClick={start}>
              {busy ? "Starting…" : run.status === "running" ? "Wait until extraction finishes" : `Enrich with ${order.length ? order.map(label).join(" → ") : "…"}`}
            </button>
            {phone && <p className="text-[11px] text-slate-500">Phones come from Prospeo (10 credits each) and ContactOut. Snov.io and Apollo only find emails here.</p>}
          </div>
        </div>
      )}
    </section>
  );
}

/* ───────────── main ───────────── */
export default function ExtractionCenter({ initialRun }: { initialRun?: string }) {
  const router = useRouter();
  const [runs, setRuns] = useState<Run[]>([]);
  const [active, setActive] = useState<string | null>(initialRun ?? null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [filter, setFilter] = useState<string>("");
  const [tab, setTab] = useState<"feed" | "records" | "log">("feed");
  const [err, setErr] = useState<string | null>(null);
  const ticking = useRef<string | null>(null);

  const loadRuns = useCallback(async () => {
    try {
      const rs = await api<Run[]>("/api/agent/runs");
      setRuns(rs);
      setActive((a) => a ?? rs.find((r) => r.status === "running")?.id ?? rs[0]?.id ?? null);
    } catch (e) { setErr((e as Error).message); }
  }, []);
  const loadDetail = useCallback(async (id: string, f = filter) => {
    try { setDetail(await api<Detail>(`/api/agent/runs/${id}${f ? `?outcome=${f}` : ""}`)); } catch (e) { setErr((e as Error).message); }
  }, [filter]);

  // Keeps an open, running run moving: each tick works ~4 minutes on the server, then the next one starts.
  const drive = useCallback(async (id: string) => {
    if (ticking.current === id) return;
    ticking.current = id;
    try {
      for (;;) {
        const r = await api<{ status: string }>(`/api/agent/runs/${id}/tick`, {});
        if (r.status !== "running" || ticking.current !== id) break;
        await new Promise((res) => setTimeout(res, 1500));
      }
    } catch (e) { setErr((e as Error).message); }
    finally { if (ticking.current === id) ticking.current = null; loadRuns(); }
  }, [loadRuns]);

  useEffect(() => { loadRuns(); const t = setInterval(loadRuns, 15000); return () => clearInterval(t); }, [loadRuns]);
  useEffect(() => {
    if (!active) return;
    loadDetail(active);
    const t = setInterval(() => loadDetail(active), 3000);
    return () => clearInterval(t);
  }, [active, loadDetail]);
  // a running run that is open here keeps going
  useEffect(() => { if (detail?.run.status === "running" && detail.run.id === active) drive(detail.run.id); }, [detail?.run.status, detail?.run.id, active, drive]);

  function open(id: string) { setActive(id); setDetail(null); setFilter(""); router.replace(`/extraction?run=${id}`, { scroll: false }); }
  async function act(id: string, action: "pause" | "resume" | "cancel") {
    if (action === "cancel" && !confirm("Stop this run? Records saved so far stay in the database.")) return;
    if (action !== "resume") ticking.current = null;
    try { await api(`/api/agent/runs/${id}`, { action }); } catch (e) { setErr((e as Error).message); }
    await loadDetail(id); loadRuns();
  }

  const run = detail?.run, st = run?.stats ?? {}, c = detail?.counts;
  const phase = run?.cursor?.phase === "after" ? "after" : "extract";
  const running = run?.status === "running";
  const saved = (st.new ?? 0) + (st.owned ?? 0);
  const target = run?.max_new ?? null;
  const pct = target ? Math.min(100, Math.round((saved / target) * 100)) : null;
  const credits = run?.mode === "credits" && run.source !== "database";
  const stalled = running && run?.updated_at && Date.now() - new Date(run.updated_at).getTime() > 6 * 60_000;

  return (
    <div className="grid gap-4 xl:grid-cols-[300px_1fr]">
      {/* ── run list ── */}
      <aside className="space-y-2">
        <Link href="/search" className="btn-primary w-full justify-center">+ New extraction</Link>
        <div className="card max-h-[calc(100vh-180px)] overflow-y-auto">
          {!runs.length && <p className="p-4 text-sm text-slate-400">No runs yet. Start one from Search Builder.</p>}
          {runs.map((r) => {
            const s = STATUS[r.status] ?? STATUS.cancelled;
            const n = (r.stats.new ?? 0) + (r.stats.owned ?? 0);
            return (
              <button key={r.id} onClick={() => open(r.id)} className={`block w-full border-b border-slate-100 px-3 py-2.5 text-left last:border-0 hover:bg-slate-50 ${active === r.id ? "bg-[var(--color-accent-soft)]" : ""}`}>
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${s.dot}`} />
                  <span className="truncate text-sm font-medium">{r.icp_name ?? r.name}</span>
                </div>
                <div className="mt-0.5 flex justify-between pl-4 text-[11px] text-slate-500">
                  <span>{LABEL[r.source]} · {r.mode === "free" ? "no credits" : "credits"}</span>
                  <span className="tabular">{fmt(n)}{r.max_new ? ` / ${fmt(r.max_new)}` : ""}</span>
                </div>
                {r.max_new ? <div className="ml-4 mt-1 h-1 rounded bg-slate-100"><div className="h-1 rounded bg-[var(--color-accent)]" style={{ width: `${Math.min(100, (n / r.max_new) * 100)}%` }} /></div> : null}
                <div className="pl-4 text-[10px] text-slate-400">{new Date(r.created_at).toLocaleString()}</div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* ── selected run ── */}
      <main className="min-w-0 space-y-4">
        {err && <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{err} <button className="ml-2 underline" onClick={() => setErr(null)}>dismiss</button></p>}
        {!run ? (
          <div className="card p-8 text-center text-sm text-slate-400">{active ? "Loading…" : "Pick a run on the left, or start a new extraction."}</div>
        ) : (
          <>
            {/* header */}
            <section className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className={`h-2.5 w-2.5 rounded-full ${(STATUS[run.status] ?? STATUS.cancelled).dot}`} />
                    <h2 className="truncate text-lg font-semibold">{run.icp_name ?? run.name}</h2>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium">{(STATUS[run.status] ?? STATUS.cancelled).label}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-xs">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">Source: <b>{LABEL[run.source]}</b></span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">{run.mode === "free" ? "Without credits" : "With credits"}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">Duplicates: <b>{run.duplicates === "keep" ? `kept${run.skip_used ? " (except used in campaigns)" : ""}` : "skipped"}</b></span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">Suppressed / DNC: <b>always skipped</b> ({fmt(detail.suppressionSize)} on list)</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">Verification: <b>{run.verify ? "on" : "off"}</b></span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">Growme fill: <b>{run.growme_fill ? "on" : "off"}</b></span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">Started {new Date(run.created_at).toLocaleString()} · last activity {ago(run.updated_at)}</div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <IcpActions run={run} onError={setErr} />
                  {running && <button className="btn-ghost" onClick={() => act(run.id, "pause")}>Pause</button>}
                  {(run.status === "paused" || run.status === "failed") && <button className="btn-ghost" onClick={() => act(run.id, "resume").then(() => drive(run.id))}>Resume</button>}
                  {["running", "paused", "failed"].includes(run.status) && <button className="btn-danger" onClick={() => act(run.id, "cancel")}>Stop</button>}
                  <DownloadMenu runId={run.id} c={c} verify={run.verify} />
                </div>
              </div>
              {target && (
                <div className="mt-3">
                  <div className="flex justify-between text-xs text-slate-500"><span>New records toward target</span><span className="tabular">{fmt(saved)} / {fmt(target)} ({pct}%)</span></div>
                  <div className="mt-1 h-2 rounded bg-slate-100"><div className="h-2 rounded bg-[var(--color-accent)] transition-all" style={{ width: `${pct}%` }} /></div>
                </div>
              )}
              {running && <p className="mt-2 text-xs text-sky-700">{phase === "extract" ? "Pulling records from the source…" : "Finishing: verifying emails and filling gaps…"} Keep this page open for the fastest run. If you close it, nothing is lost: it continues when you open it again (and on the daily schedule).</p>}
              {stalled && <p className="mt-2 text-xs text-amber-700">No activity for a few minutes. It resumes while this page is open.</p>}
              {run.error && run.status !== "completed" && <p className="mt-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{run.error}</p>}
            </section>

            {/* pipeline */}
            <section className="card p-4">
              <div className="mb-3 flex items-baseline justify-between">
                <h3 className="text-sm font-semibold">How the data flows</h3>
                <span className="text-xs text-slate-400">Every check runs before any paid lookup, so nothing left out ever costs a credit.</span>
              </div>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Pull and filter</div>
              <div className="flex items-stretch gap-1">
                <Stage n={1} title="Source" value={LABEL[run.source]} sub={`${fmt(st.available)} matches available`} active={running && phase === "extract" && !st.fetched} done={!!st.fetched}>
                  <Line k="Pages read" v={fmt(st.pages)} />
                </Stage>
                <Drop label="" />
                <Stage n={2} title="Pulled" value={fmt(st.fetched)} sub="records looked at" active={running && phase === "extract"} done={phase === "after" || run.status === "completed"}>
                  {!!st.no_domain && <Line k="No company website" v={fmt(st.no_domain)} />}
                </Stage>
                <Drop n={st.skipped_icp} label="left out: outside the ICP" />
                <Stage n={3} title="ICP check" value={fmt((st.fetched ?? 0) - (st.skipped_icp ?? 0))} sub="match your ICP" done={!!st.fetched}>
                  <Line k="Outside ICP" v={fmt(st.skipped_icp)} cls="text-amber-700" />
                  {Object.entries(st.icp_reasons ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => (
                    <div key={k} className="truncate text-[11px] text-slate-400" title={k}>{fmt(v)}× {k}</div>
                  ))}
                </Stage>
                <Drop n={st.suppressed} label="left out: suppression / DNC list" />
                <Stage n={4} title="Suppression / DNC" value={fmt(st.suppressed ?? 0)} sub="blocked, never saved or paid for" done={!!st.fetched}>
                  <Line k="On your list" v={fmt(detail.suppressionSize)} />
                  <Link className="text-[11px] text-[var(--color-accent)] underline" href="/quality">Manage suppression / DNC list</Link>
                </Stage>
                <Drop n={st.skipped_existing} label="left out: already in the database" />
                <Stage n={5} title="Duplicate check" value={fmt((st.skipped_existing ?? 0) + (st.kept_duplicates ?? 0) + (st.merged ?? 0))} sub="already in your database" done={!!st.fetched}>
                  <Line k="Skipped" v={fmt(st.skipped_existing)} />
                  {run.duplicates === "keep" && <Line k="Kept in this run" v={fmt(st.kept_duplicates)} cls="text-sky-700" />}
                  {!!st.merged && <Line k="Merged (filled gaps)" v={fmt(st.merged)} />}
                </Stage>
              </div>
              <div className="mb-1 mt-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Save and enrich</div>
              <div className="flex items-stretch gap-1">
                <Stage n={6} title="Saved" value={fmt(saved)} sub={run.source === "database" ? "records pulled from your database" : "new records in the database"} tone="good" done={phase === "after" || run.status === "completed"} active={running && phase === "extract" && !!st.fetched}>
                  {run.duplicates === "keep" && <Line k="+ kept duplicates" v={fmt(c?.kept)} />}
                  <Line k="In this run" v={fmt(c?.total)} />
                </Stage>
                <Drop label="" />
                <Stage n={7} title="Emails" value={fmt(c?.with_email)} sub={`of ${fmt(c?.total)} have an email`}>
                  {credits && <Line k="Found with credits" v={fmt(st.emails_found)} cls="text-emerald-700" />}
                  {credits && <Line k="Not found" v={fmt(st.emails_missing)} />}
                  <Line k="Personal phone" v={fmt(c?.with_phone)} />
                  <Line k="Website" v={fmt(c?.with_website)} />
                </Stage>
                <Drop label="" />
                <Stage n={8} title="Verification" value={run.verify ? fmt(c?.valid) : "off"} sub={run.verify ? "valid emails" : "turned off for this run"} active={running && phase === "after" && run.verify} done={run.status === "completed" && run.verify}>
                  <Line k="Valid" v={fmt(c?.valid)} cls="text-emerald-700" />
                  <Line k="Catch-all" v={fmt(c?.catch_all)} cls="text-amber-700" />
                  <Line k="Invalid / throwaway" v={fmt((c?.invalid ?? 0) + (c?.disposable ?? 0))} cls="text-red-700" />
                  <Line k="Unknown" v={fmt(c?.unknown)} />
                  {!!c?.verifying && <Line k="Waiting (Email Awesome)" v={fmt(c.verifying)} cls="text-sky-700" />}
                  {!!c?.unverified && <Line k="Not checked" v={fmt(c.unverified)} />}
                </Stage>
                <Drop label="" />
                <Stage n={9} title="Ready to export" value={fmt(c?.total)} sub="records you can download" tone="good" done={run.status === "completed"}>
                  <Line k="Verified emails" v={fmt(c?.valid)} cls="text-emerald-700" />
                  <Line k="Valid + catch-all" v={fmt(c?.deliverable)} />
                  <Line k="Complete" v={fmt(c?.complete)} />
                  <div className="text-[11px] text-slate-400">Complete = name, title, usable email, company, website.</div>
                  {run.growme_fill && <Line k="Growme filled" v={fmt(st.growme_filled)} />}
                </Stage>
              </div>

              {/* credits */}
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <div className="rounded-md border border-slate-200 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-slate-400">Credits spent</div><div className="tabular text-lg font-semibold">{credits ? fmt(st.credits ?? 0) : "0"}</div><div className="text-[11px] text-slate-500">{credits ? (run.source === "instantly" ? "Instantly charges at import (about 2 per lead)" : `${LABEL[run.source]} credits for email lookups`) : "This run uses no credits"}</div></div>
                <div className="rounded-md border border-emerald-200 bg-emerald-50/50 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-emerald-700">Credits protected</div><div className="tabular text-lg font-semibold text-emerald-800">{credits ? fmt(st.credits_avoided ?? 0) : "—"}</div><div className="text-[11px] text-emerald-800/70">records left out before a paid lookup (outside ICP, DNC, duplicates)</div></div>
                <div className="rounded-md border border-slate-200 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-slate-400">Cost per complete record</div><div className="tabular text-lg font-semibold">{credits && c?.complete ? ((st.credits ?? 0) / c.complete).toFixed(1) : "—"}</div><div className="text-[11px] text-slate-500">credits spent ÷ complete records</div></div>
              </div>
            </section>

            {c && <Coverage c={c} />}
            <EnrichPanel run={run} c={c} enrichers={detail.enrichers ?? []} onChange={() => loadDetail(run.id)} />

            {/* feed / records / log */}
            <section className="card overflow-hidden">
              <div className="flex flex-wrap items-center gap-1 border-b border-slate-100 px-3 pt-2">
                {([["feed", "Live record feed"], ["records", "Saved records"], ["log", "Activity log"]] as const).map(([k, l]) => (
                  <button key={k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-[var(--color-accent)] font-medium text-[var(--color-accent)]" : "border-transparent text-slate-500"}`}>{l}</button>
                ))}
              </div>
              {tab === "feed" && (
                <>
                  <div className="flex flex-wrap gap-1.5 px-3 py-2">
                    <button onClick={() => { setFilter(""); loadDetail(run.id, ""); }} className={`rounded-full px-2.5 py-0.5 text-xs ring-1 ring-inset ${!filter ? "bg-[var(--color-accent)] text-white ring-[var(--color-accent)]" : "ring-slate-200"}`}>All ({fmt(Object.values(detail.eventCounts).reduce((a, b) => a + b, 0))})</button>
                    {Object.entries(OUTCOME).filter(([k]) => detail.eventCounts[k]).map(([k, o]) => (
                      <button key={k} onClick={() => { setFilter(k); loadDetail(run.id, k); }} className={`rounded-full px-2.5 py-0.5 text-xs ring-1 ring-inset ${filter === k ? "bg-[var(--color-accent)] text-white ring-[var(--color-accent)]" : o.cls}`}>{o.label} ({fmt(detail.eventCounts[k])})</button>
                    ))}
                  </div>
                  {!detail.events.length ? <p className="px-4 pb-4 text-sm text-slate-400">{st.fetched ? "This run started before the record feed existed. The numbers above and the Saved records tab still show what happened." : "No records yet."}</p> : (
                    <div className="max-h-[420px] overflow-auto">
                      <table className="w-full text-xs">
                        <thead className="sticky top-0 bg-slate-50"><tr>{["Time", "What happened", "Name", "Title", "Company", "Email", "Why"].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
                        <tbody>{detail.events.map((e) => (
                          <tr key={e.id} className="border-t border-slate-100">
                            <td className="td whitespace-nowrap text-xs text-slate-400">{new Date(e.at).toLocaleTimeString()}</td>
                            <td className="td"><span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${(OUTCOME[e.outcome] ?? OUTCOME.duplicate_skipped).cls}`}>{(OUTCOME[e.outcome] ?? { label: e.outcome }).label}</span></td>
                            <td className="td text-xs">{e.name ?? "—"}</td><td className="td text-xs">{e.title}</td><td className="td text-xs">{e.company}</td>
                            <td className="td text-xs">{e.email ?? ""}{e.email_status && e.email ? <span className="ml-1 text-[10px] text-slate-400">({e.email_status.replace("_", "-")})</span> : null}</td>
                            <td className="td max-w-[260px] truncate text-xs text-slate-500" title={e.reason ?? ""}>{e.reason}</td>
                          </tr>))}</tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
              {tab === "records" && (
                <div className="max-h-[460px] overflow-auto">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-slate-50"><tr>{["", "Name", "Title", "Company", "Website", "Email", "Status", "Phone", "How"].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
                    <tbody>{detail.sample.map((r, i) => (
                      <tr key={i} className="border-t border-slate-100">
                        <td className="td text-xs" title={r.complete ? "complete record" : "missing a required field"}>{r.complete ? "✓" : "·"}</td>
                        <td className="td text-xs">{[r.first_name, r.last_name].filter(Boolean).join(" ")}</td><td className="td text-xs">{r.title}</td>
                        <td className="td text-xs">{r.company}</td><td className="td text-xs">{r.domain ?? ""}</td><td className="td text-xs">{r.email ?? ""}</td>
                        <td className="td text-xs">{r.email ? String(r.email_status).replace("_", "-") : ""}</td>
                        <td className="td text-xs">{r.phone ?? (r.company_phone ? <span className="text-slate-400" title="company switchboard, doesn't count">{String(r.company_phone)} (co.)</span> : "")}</td>
                        <td className="td text-xs text-slate-400">{r.outcome === "duplicate_kept" ? "kept duplicate" : r.outcome === "owned" ? "from database" : "new"}</td>
                      </tr>))}</tbody>
                  </table>
                  <p className="px-3 py-2 text-[11px] text-slate-400">Showing up to 50 (complete records first). Download the CSV for all of them.</p>
                </div>
              )}
              {tab === "log" && (
                <div className="max-h-[460px] overflow-y-auto bg-slate-50 p-3 font-mono text-[11px] text-slate-600">
                  {[...(st.log ?? [])].reverse().map((l, i) => <div key={i}>{l}</div>)}
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
