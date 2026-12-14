"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";

type Src = "smartprospect" | "apollo" | "instantly" | "database";
type Field = { pct: number; how: "in" | "credits" | "growme" | "unknown" | "none"; note: string };
type Score = {
  source: Src; label: string; total: number | null; sample: number; blocked: boolean; error?: string; note?: string;
  fields?: Record<(typeof FIELDS)[number], Field>; readiness?: number; expectedComplete?: number;
  history?: { runs: number; records: number; completePct: number } | null;
  score: number; reasons: string[]; cost: string; freeMode: string;
};
const FIELDS = ["name", "title", "email", "phone", "company", "website"] as const;
const HOW: Record<Field["how"], { label: string; cls: string }> = {
  in: { label: "in data", cls: "bg-emerald-50 text-emerald-700" }, credits: { label: "with credits", cls: "bg-sky-50 text-sky-700" },
  growme: { label: "via Growme", cls: "bg-violet-50 text-violet-700" }, unknown: { label: "unknown yet", cls: "bg-amber-50 text-amber-800" },
  none: { label: "not available", cls: "bg-red-50 text-red-700" },
};
/** Scores saved before the complete-records update have no field breakdown: ask for a fresh check. */
const usable = (x: Score[] | null | undefined) => (x && x.every((s) => (s.fields && "name" in s.fields) || s.blocked) ? x : null);
type Profile = { id: string; name: string; raw_text: string; recommended_source: Src | null; source_scores: Score[] | null; scored_at: string | null };
type Ready = Record<string, { ready: boolean; reason?: string }>;
type Stats = { available?: number | null; pages?: number; fetched?: number; new?: number; merged?: number; skipped_existing?: number; skipped_icp?: number; no_domain?: number; emails_found?: number; credits?: number; verified?: Record<string, number>; growme_filled?: number; owned?: number; log?: string[] };
type RunRow = { id: string; name: string; source: Src; mode: "free" | "credits"; verify: boolean; growme_fill: boolean; max_new: number | null; status: string; stats: Stats; error: string | null; created_at: string; icp_name: string | null };

const LABEL: Record<Src, string> = { smartprospect: "SmartProspect", apollo: "Apollo", instantly: "Instantly SuperSearch", database: "Central Database (Growme + imports)" };
const CREDIT_NOTE: Record<Src, string> = {
  smartprospect: "Finds an email for every new contact: 1 SmartProspect credit per valid email found.",
  apollo: "Reveals emails with Apollo credits (needs a paid Apollo plan).",
  instantly: "Imports and enriches every match through Instantly (Instantly credits). Instantly skips leads you already own.",
  database: "No credits needed: these are records you already own.",
};
/** Rough credit cost shown before a run starts. */
function costNote(source: Src, mode: "free" | "credits", n: number | null): string {
  const count = n == null ? "every match" : `${n.toLocaleString()} records`;
  if (mode === "free" || source === "database") return `Uses no credits. The run stops after ${count}.`;
  if (source === "instantly") return `About ${n == null ? "2 per lead" : (n * 2).toLocaleString()} Instantly credits (Instantly charges about 2 credits per enriched lead). The run stops after ${count}.`;
  if (source === "smartprospect") return `Up to ${n == null ? "1 per lead" : n.toLocaleString()} SmartProspect credits (1 credit per valid email found). The run stops after ${count}.`;
  return `Apollo credits per email reveal. The run stops after ${count}.`;
}

const fmt = (n: number | null | undefined) => (n == null ? "—" : Number(n).toLocaleString("en-US"));

function FieldRow({ name, f }: { name: string; f: Field }) {
  return (
    <div className="flex items-center gap-2 text-[11px] text-slate-500" title={f.note}>
      <span className="w-14 shrink-0 capitalize">{name}</span>
      <span className="h-1.5 flex-1 rounded bg-slate-100"><span className="block h-1.5 rounded bg-[var(--color-accent)]" style={{ width: `${f.pct}%` }} /></span>
      <span className={`w-[74px] shrink-0 rounded px-1 text-center text-[10px] ${HOW[f.how].cls}`}>{f.how === "in" ? `${f.pct}% in data` : HOW[f.how].label}</span>
    </div>
  );
}

function Toggle({ on, set, disabled, children }: { on: boolean; set: (v: boolean) => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <label className={`flex items-start gap-2 text-sm ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-accent)]" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

export default function ExtractionAgent({ profiles, ready, initialId }: { profiles: Profile[]; ready: Ready; initialId?: string }) {
  const [pid, setPid] = useState(initialId && profiles.some((p) => p.id === initialId) ? initialId : profiles[0]?.id ?? "");
  const profile = profiles.find((p) => p.id === pid);
  const [scores, setScores] = useState<Score[] | null>(usable(profile?.source_scores));
  const [source, setSource] = useState<Src | null>(usable(profile?.source_scores) ? profile?.recommended_source ?? null : null);
  const [recommended, setRecommended] = useState<Src | null>(usable(profile?.source_scores) ? profile?.recommended_source ?? null : null);
  const [checking, setChecking] = useState(false);
  const [mode, setMode] = useState<"free" | "credits">("free");
  const [verify, setVerify] = useState(false);
  const [growme, setGrowme] = useState(!!ready.growme?.ready); // phones and missing websites mostly come from Growme
  const [all, setAll] = useState(false); // default: a set number, so a run never asks for more than you meant to spend
  const [cap, setCap] = useState(100);
  const [err, setErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [dups, setDups] = useState<"skip" | "keep">("skip");
  const [skipUsed, setSkipUsed] = useState(true);
  const router = useRouter();
  const [runs, setRuns] = useState<RunRow[]>([]);

  useEffect(() => {
    const p = profiles.find((x) => x.id === pid);
    const sc = usable(p?.source_scores);
    setScores(sc); setRecommended(sc ? p?.recommended_source ?? null : null); setSource(sc ? p?.recommended_source ?? null : null);
  }, [pid, profiles]);

  const loadRuns = useCallback(async () => { try { setRuns(await api<RunRow[]>("/api/agent/runs")); } catch { /* list is optional */ } }, []);
  useEffect(() => { loadRuns(); }, [loadRuns]);

  async function check() {
    setChecking(true); setErr(null);
    try {
      const r = await api<{ scores: Score[]; recommended: Src | null }>("/api/agent/recommend", { icp_profile_id: pid });
      setScores(r.scores); setRecommended(r.recommended); setSource(r.recommended);
    } catch (e) { setErr((e as Error).message); } finally { setChecking(false); }
  }

  async function start() {
    if (!source || starting) return;
    setErr(null); setStarting(true);
    try {
      const { id } = await api<{ id: string }>("/api/agent/runs", { icp_profile_id: pid, source, mode, verify, growme_fill: growme, max_new: all ? null : cap, duplicates: dups, skip_used: skipUsed });
      router.push(`/extraction?run=${id}`);
    } catch (e) { setErr((e as Error).message); } finally { setStarting(false); }
  }

  const sel = scores?.find((s) => s.source === source);

  if (!profiles.length) return <div className="card p-6 text-sm">No ICP yet. <Link className="underline" href="/icp">Create one in ICP Studio</Link>, then come back here.</div>;

  return (
    <div className="space-y-5">
      {/* 1 · ICP */}
      <section className="card p-4">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">1 · ICP protocol</div>
        <div className="flex flex-wrap items-center gap-3">
          <select className="field max-w-md" value={pid} onChange={(e) => setPid(e.target.value)}>
            {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Link href={`/icp?id=${pid}`} className="text-sm text-slate-500 underline">Edit in ICP Studio</Link>
          <Link href={`/search/advanced?profile=${pid}`} className="text-sm text-slate-500 underline">Advanced filters &amp; previews</Link>
        </div>
        {profile?.raw_text && <p className="mt-2 line-clamp-2 text-sm text-slate-500">{profile.raw_text}</p>}
      </section>

      {/* 2 · Source */}
      <section className="card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">2 · Best source for this ICP</div>
            <p className="text-sm text-slate-500">Checks every connected source with free calls. The recommendation goes to the source that gives the most complete records: first + last name, title, email, personal phone, company and website (location and LinkedIn are optional).</p>
          </div>
          <button className="btn-primary" onClick={check} disabled={checking || !pid}>{checking ? "Checking sources…" : scores ? "Check again" : "Find best source"}</button>
        </div>
        {scores && (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {scores.map((s) => (
              <button key={s.source} type="button" disabled={s.blocked}
                onClick={() => setSource(s.source)}
                className={`rounded-lg border p-3 text-left transition ${source === s.source ? "border-[var(--color-accent)] ring-2 ring-[var(--color-accent-soft)]" : "border-slate-200 hover:border-slate-300"} ${s.blocked ? "cursor-not-allowed bg-slate-50" : "bg-white"}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{s.label}</span>
                  {recommended === s.source && <span className="rounded bg-[var(--color-accent)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">Recommended</span>}
                </div>
                {s.blocked ? <p className="mt-2 text-xs text-red-600">{s.error}</p> : (
                  <>
                    <div className="mt-1 flex items-baseline gap-2"><span className="tabular text-2xl font-semibold">{fmt(s.expectedComplete)}</span><span className="text-xs text-slate-400">≈ complete records · of {fmt(s.total)} matches</span></div>
                    <div className="mt-2 space-y-1">{s.fields && FIELDS.map((k) => <FieldRow key={k} name={k} f={s.fields![k]} />)}</div>
                    <p className="mt-2 text-[11px] text-slate-500">{s.reasons.join(" · ")}</p>
                  </>
                )}
              </button>
            ))}
          </div>
        )}
        {!scores && <p className="text-sm text-slate-400">Not checked yet for this ICP.</p>}
        {scores && <p className="mt-2 text-[11px] text-slate-400">&quot;With credits&quot; and &quot;via Growme&quot; are estimates (counted at half weight); &quot;unknown yet&quot; is left out of the estimate. After a run with credits, the real complete rate from that source replaces the estimate.</p>}
        <p className="mt-3 text-xs text-slate-400">Sales Navigator stays off (no authorized API). Growme has no search API, so Growme data comes in through the Central Database (CSV import or the webhook below).</p>
      </section>

      {/* 3 · Run */}
      <section className="card p-4">
        <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">3 · Extract</div>
        {!source ? <p className="text-sm text-slate-400">Pick a source above first.</p> : (
          <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
            <div className="space-y-3">
              <div className="inline-flex rounded-md border border-slate-300 p-0.5 text-sm">
                {(["free", "credits"] as const).map((m) => (
                  <button key={m} onClick={() => setMode(m)} className={`rounded px-3 py-1 ${mode === m ? "bg-[var(--color-accent)] text-white" : "text-slate-600"}`}>{m === "free" ? "Without credits" : "With credits"}</button>
                ))}
              </div>
              <p className="text-sm text-slate-600">{mode === "free" ? (sel?.freeMode ?? "Free search data only, no emails.") : CREDIT_NOTE[source]}</p>
              <div className="space-y-2">
                <Toggle on={verify} set={setVerify} disabled={!ready.verify?.ready}>
                  Verify new emails {!ready.verify?.ready && <Link href="/integrations" className="text-xs underline">(add a MillionVerifier or Email Awesome key)</Link>}
                  <span className="block text-xs text-slate-400">Free built-in check first{ready.millionverifier?.ready ? " → MillionVerifier" : ""}{ready.emailawesome?.ready ? ` → Email Awesome${ready.millionverifier?.ready ? " for catch-all / unknown" : ""}` : ""}. Each email stops at the first clear answer, and results are cached for 90 days, so the same email is never paid for twice.</span>
                </Toggle>
                <Toggle on={growme} set={setGrowme} disabled={!ready.growme?.ready}>
                  Fill missing website / company phone / industry with the Growme API
                  <span className="block text-xs text-slate-400">Fills the company website and the Company Contact (switchboard) column. It can&apos;t find a person&apos;s own phone.</span>
                </Toggle>
              </div>
            </div>
            <div className="space-y-3">
              <div>
                <div className="text-sm font-medium">How many records to extract</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {[25, 100, 250, 500, 1000].map((n) => (
                    <button key={n} type="button" onClick={() => { setAll(false); setCap(n); }}
                      className={`rounded border px-2.5 py-1 text-sm ${!all && cap === n ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white" : "border-slate-300 text-slate-700"}`}>{n.toLocaleString()}</button>
                  ))}
                  <input type="number" min={1} step={1} aria-label="Custom number of records" placeholder="Custom"
                    className={`field w-28 ${!all && ![25, 100, 250, 500, 1000].includes(cap) ? "border-[var(--color-accent)]" : ""}`}
                    value={all ? "" : cap} onChange={(e) => { setAll(false); setCap(Math.max(1, Math.round(Number(e.target.value) || 1))); }} />
                  <button type="button" onClick={() => setAll(true)}
                    className={`rounded border px-2.5 py-1 text-sm ${all ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white" : "border-slate-300 text-slate-700"}`}>All{sel?.total != null ? ` (${fmt(sel.total)})` : ""}</button>
                </div>
                <p className="mt-1.5 text-xs text-slate-500">{costNote(source, mode, all ? sel?.total ?? null : cap)}</p>
              </div>
              <div>
                <div className="text-sm font-medium">Records already in your database</div>
                <div className="mt-1.5 inline-flex rounded-md border border-slate-300 p-0.5 text-sm">
                  {([["skip", "Skip them"], ["keep", "Keep them in this run"]] as const).map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setDups(k)} className={`rounded px-3 py-1 ${dups === k ? "bg-[var(--color-accent)] text-white" : "text-slate-600"}`}>{l}</button>
                  ))}
                </div>
                <p className="mt-1 text-xs text-slate-500">{dups === "skip" ? "Anyone you already have is left out of this run." : "Anyone you already have is added to this run's results and download, without paying for them again. They don't count toward the number above."}</p>
                {dups === "keep" && <label className="mt-1 flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" className="accent-[var(--color-accent)]" checked={skipUsed} onChange={(e) => setSkipUsed(e.target.checked)} /> Still leave out records already used in a campaign</label>}
                <p className="mt-1 text-xs text-slate-500">Records on the suppression / do-not-contact list are always left out. Every check runs before any paid lookup, so duplicates and DNC records never cost credits. <Link className="underline" href="/quality">Manage the list</Link></p>
              </div>
              <p className="text-xs text-slate-500">The count is new records only: the agent skips anyone already in the database (email, LinkedIn or name + domain) and re-checks every record against the ICP. The main download holds only complete records (first + last name, title, email, personal phone, company, website) in the 23-column format.</p>
              <button className="btn-primary" disabled={starting} onClick={start}>{starting ? "Starting…" : `Start extraction from ${LABEL[source]}`}</button>
            </div>
          </div>
        )}
        {err && <p className="mt-3 rounded bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
      </section>

      {/* Recent runs: watched and controlled in the Extraction Center */}
      <section className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Recent runs</span>
          <Link className="text-xs text-[var(--color-accent)] underline" href="/extraction">Open Extraction Center</Link>
        </div>
        {!runs.length ? <p className="p-4 text-sm text-slate-400">No runs yet.</p> : (
          <table className="w-full">
            <thead className="bg-slate-50"><tr>{["Run", "Source", "Mode", "New", "Status"].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{runs.slice(0, 8).map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="td"><Link className="underline" href={`/extraction?run=${r.id}`}>{r.icp_name ?? r.name}</Link><div className="text-[11px] text-slate-400">{new Date(r.created_at).toLocaleString()}</div></td>
                <td className="td text-xs">{LABEL[r.source]}</td><td className="td text-xs">{r.mode === "free" ? "No credits" : "Credits"}</td>
                <td className="td tabular text-xs">{fmt((r.stats.new ?? 0) + (r.stats.owned ?? 0))}</td><td className="td text-xs capitalize">{r.status}</td>
              </tr>))}</tbody>
          </table>
        )}
      </section>

      <GrowmeHook ready={!!ready.growme?.ready} />
    </div>
  );
}

function GrowmeHook({ ready }: { ready: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <section className="card p-4">
      <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Growme Organic auto-import</div>
      <p className="mt-1 text-sm text-slate-600">Growme&apos;s API can&apos;t search its database, so connect it the other way round: paste this webhook URL into Growme&apos;s webhook settings (or a Zapier / Make step after a Growme export). Every lead it sends lands in the Central Database, deduplicated, ready for the agent. CSV import in Database still works too.</p>
      {url ? <div className="mt-2 flex gap-2"><input readOnly className="field font-mono text-xs" value={url} onFocus={(e) => e.target.select()} /><button className="btn-ghost" onClick={() => navigator.clipboard.writeText(url)}>Copy</button></div>
        : <button className="btn-ghost mt-2" disabled={!ready} onClick={() => api<{ url: string }>("/api/growme/hook-url").then((r) => setUrl(r.url)).catch((e) => setErr((e as Error).message))}>{ready ? "Show webhook URL" : "Add the Growme API key first"}</button>}
      {err && <p className="mt-2 text-xs text-red-600">{err}</p>}
    </section>
  );
}
