"use client";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api-client";

type Row = { provider: string; label: string; kind: string; description: string; docs: string; enabled: boolean; has_secret: boolean; secret_source: string | null; status: string; limited?: boolean; limit_note?: string | null; last_tested_at: string | null; last_error: string | null; config: Record<string, unknown>; usage7d: { calls: number; errors: number; credits: number } };

const STATUS: Record<string, { label: string; dot: string; pill: string }> = {
  ok: { label: "Connected", dot: "bg-emerald-500", pill: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  configured: { label: "Key saved, not tested", dot: "bg-sky-500", pill: "bg-sky-50 text-sky-700 ring-sky-200" },
  limited: { label: "Limited by plan", dot: "bg-amber-400", pill: "bg-amber-50 text-amber-800 ring-amber-200" },
  error: { label: "Error", dot: "bg-red-500", pill: "bg-red-50 text-red-700 ring-red-200" },
  not_configured: { label: "Not set up", dot: "bg-slate-300", pill: "bg-slate-100 text-slate-600 ring-slate-200" },
  disabled: { label: "Off", dot: "bg-slate-300", pill: "bg-slate-100 text-slate-500 ring-slate-200" },
};
const GROUPS: { title: string; kinds: string[] }[] = [
  { title: "Data sources", kinds: ["Data source", "Enrichment"] },
  { title: "AI for ICP interpretation (any one is enough)", kinds: ["AI"] },
  { title: "Verification and sending", kinds: ["Email verification", "Campaign handoff"] },
];

/** Turn raw provider errors (HTTP + JSON) into one readable sentence; keep the raw text for the details toggle. */
function readable(msg: string): string {
  if (/API_INACCESSIBLE|Free plan/i.test(msg)) return "Your Apollo plan (Free) doesn't include search through the API. Upgrade to a paid plan and use a master API key.";
  if (/plan expired/i.test(msg)) return "The provider says your plan has expired. Renew the subscription; the key itself is fine.";
  // Messages written by the app itself are already readable; show them whole.
  if (/^(Claude|ChatGPT|Gemini|Connected|Key works|Your |Smartlead |Instantly |The key|Couldn't interpret)/.test(msg)) return msg;
  if (/model.*(no longer available|not found|does not exist)/i.test(msg)) return "That AI model has been retired. Clear the Model box (or enter a current model) and test again; the app also picks a current model automatically.";
  if (/HTTP 401|rejected|invalid.*key/i.test(msg)) return "The API key was rejected. Copy it again from the provider and save it.";
  if (/HTTP 429/.test(msg)) return "The provider is rate-limiting requests or the account is out of quota. Try again in a minute.";
  if (/network error|timeout|ENOTFOUND/i.test(msg)) return "Couldn't reach the provider. Check the service status and try again.";
  const m = msg.match(/"(?:error|message)":"([^"]{5,300})"/);
  return (m ? m[1] : msg).replace(/^\w+: /, "");
}

function Card({ r, isAdmin, reload }: { r: Row; isAdmin: boolean; reload: () => void }) {
  const [secret, setSecret] = useState(""), [perMin, setPerMin] = useState(String(r.config.per_minute ?? ""));
  const isAi = r.kind === "AI" && r.provider !== "anthropic";
  const [model, setModel] = useState(String(r.config.model ?? ""));
  const cfgChanged = perMin !== String(r.config.per_minute ?? "") || (isAi && model !== String(r.config.model ?? ""));
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "err"; text: string; raw?: string } | null>(null), [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const locked = r.provider === "salesnav";
  const isSp = r.provider === "smartprospect";
  const st = STATUS[r.status] ?? STATUS.not_configured;

  const save = async (extra: Record<string, unknown> = {}, label = "save") => {
    setBusy(label); setMsg(null);
    try {
      await api("/api/integrations", { provider: r.provider, secret: secret || undefined, config: cfgChanged ? { ...r.config, per_minute: perMin ? Number(perMin) : undefined, ...(isAi ? { model: model.trim() || undefined } : {}) } : undefined, ...extra });
      const hadSecret = !!secret; setSecret(""); reload();
      setMsg({ tone: "ok", text: hadSecret ? "Key saved. Press Test connection to check it." : "Saved." });
    } catch (e) { setMsg({ tone: "err", text: readable((e as Error).message) }); }
    setBusy(null);
  };
  const test = async () => {
    setBusy("test"); setMsg(null);
    try {
      const t = await api<{ ok: boolean; limited?: boolean; message: string }>("/api/integrations/test", { provider: r.provider });
      setMsg({ tone: t.ok ? "ok" : t.limited ? "warn" : "err", text: t.ok || t.limited ? t.message : readable(t.message), raw: t.ok || t.limited ? undefined : t.message });
      reload();
    } catch (e) { setMsg({ tone: "err", text: readable((e as Error).message), raw: (e as Error).message }); }
    setBusy(null);
  };

  // A fresh test result replaces the stored one, so the same error is never shown twice.
  const stored = !msg && (r.limited ? { tone: "warn" as const, text: r.limit_note ?? "" } : r.last_error ? { tone: "err" as const, text: readable(r.last_error), raw: r.last_error } : null);
  const shown = msg ?? stored;
  const toneCls = { ok: "border-emerald-200 bg-emerald-50 text-emerald-800", warn: "border-amber-200 bg-amber-50 text-amber-900", err: "border-red-200 bg-red-50 text-red-800" };

  return (
    <div className={`card flex flex-col p-5 ${r.status === "disabled" ? "opacity-80" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} />
            <h3 className="font-semibold">{r.label}</h3>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-500">{r.kind}</span>
          </div>
          <p className="mt-1.5 text-sm text-slate-600">{r.description}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${st.pill}`}>{st.label}</span>
      </div>

      {shown && shown.text && (
        <div className={`mt-3 rounded-md border px-3 py-2 text-sm ${toneCls[shown.tone]}`}>
          {shown.text}
          {"raw" in shown && shown.raw && shown.raw !== shown.text && (
            <button className="ml-2 text-xs underline opacity-70" onClick={() => setOpen(!open)}>{open ? "hide details" : "details"}</button>
          )}
          {open && "raw" in shown && shown.raw && <pre className="mt-2 whitespace-pre-wrap break-all text-[11px] opacity-80">{shown.raw}</pre>}
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
        <span>{r.has_secret ? `Key: ${isSp ? (r.secret_source === "database" ? "own SmartProspect key" : "Smartlead key") : r.secret_source}` : "No key"}</span>
        <span>7 days: {r.usage7d.calls} calls · {r.usage7d.credits} credits · <span className={r.usage7d.errors ? "text-red-500" : ""}>{r.usage7d.errors} errors</span></span>
        {r.last_tested_at && <span>Tested {new Date(r.last_tested_at).toLocaleString()}</span>}
        <a className="text-[var(--color-accent)] underline" href={r.docs} target="_blank" rel="noreferrer">Docs</a>
      </div>

      {isAdmin && !locked && (
        <div className="mt-4 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-56 flex-1 text-xs text-slate-500">API key
              <input className="field mt-1" type="password" autoComplete="off" placeholder={isSp ? (r.secret_source === "database" ? "•••••• own key saved. Paste a new one to switch accounts" : "Optional: a separate SmartProspect account key") : r.has_secret ? "•••••• saved. Paste a new key to replace it" : "Paste your API key"} value={secret} onChange={(e) => setSecret(e.target.value)} />
            </label>
            {isAi && <label className="w-44 text-xs text-slate-500">Model (optional)
              <input className="field mt-1" placeholder={r.provider === "gemini" ? "gemini-2.5-flash" : "gpt-4.1-mini"} value={model} onChange={(e) => setModel(e.target.value)} />
            </label>}
            <label className="w-28 text-xs text-slate-500">Requests/min
              <input className="field mt-1" type="number" placeholder="default" value={perMin} onChange={(e) => setPerMin(e.target.value)} />
            </label>
            <button className="btn-primary" disabled={!!busy || (!secret && !cfgChanged)} onClick={() => save()}>{busy === "save" ? "Saving…" : "Save"}</button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn-ghost" disabled={!!busy || !r.has_secret} title={r.has_secret ? "" : "Save a key first"} onClick={test}>{busy === "test" ? "Testing…" : "Test connection"}</button>
            {r.has_secret && <button className="btn-ghost" disabled={!!busy} onClick={() => save({ enabled: !r.enabled }, "toggle")}>{r.enabled ? "Turn off" : "Turn on"}</button>}
            {r.secret_source === "database" && <button className="btn-danger ml-auto" disabled={!!busy} onClick={() => confirm(isSp ? "Remove the separate SmartProspect key? Searches go back to using the Smartlead key." : `Remove the stored ${r.label} key?`) && save({ clear_secret: true }, "remove")}>{isSp ? "Use Smartlead key instead" : "Remove key"}</button>}
          </div>
          {isSp && <p className="mt-2 text-xs text-slate-400">Switching accounts: paste the new account&apos;s API key, press Save, then Test connection. Runs pick it up straight away; Smartlead campaign sending is not affected.</p>}
          {!r.has_secret && !isSp && <p className="mt-2 text-xs text-slate-400">Paste a key and press Save; then Test connection becomes available.</p>}
        </div>
      )}
      {isAdmin && locked && (
        <div className="mt-4 flex gap-2 border-t border-slate-100 pt-4">
          <button className="btn-ghost" disabled={!!busy} onClick={test}>{busy === "test" ? "Checking…" : r.provider === "smartprospect" ? "Test connection" : "Check status"}</button>
          {r.provider === "smartprospect" && <button className="btn-ghost" disabled={!!busy} onClick={() => save({ enabled: !r.enabled }, "toggle")}>{r.enabled ? "Turn off" : "Turn on"}</button>}
        </div>
      )}
    </div>
  );
}

export default function Integrations({ isAdmin }: { isAdmin: boolean }) {
  const [rows, setRows] = useState<Row[] | null>(null), [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<Row[]>("/api/integrations").then(setRows).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  if (!rows) return <p className="text-sm text-slate-500">{err ?? "Loading…"}</p>;
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        {(["ok", "limited", "error", "configured", "not_configured"] as const).filter((s) => count(s)).map((s) => (
          <span key={s} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ${STATUS[s].pill}`}><span className={`h-2 w-2 rounded-full ${STATUS[s].dot}`} />{count(s)} {STATUS[s].label.toLowerCase()}</span>
        ))}
      </div>
      {!isAdmin && <p className="text-sm text-amber-700">Only administrators can change credentials.</p>}
      {GROUPS.map((g) => (
        <section key={g.title}>
          <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{g.title}</h2>
          <div className="grid gap-4 lg:grid-cols-2">{rows.filter((r) => g.kinds.includes(r.kind)).map((r) => <Card key={r.provider} r={r} isAdmin={isAdmin} reload={load} />)}</div>
        </section>
      ))}
      <p className="text-xs text-slate-500">Keys are encrypted (AES-256-GCM) before storage, never sent to the browser, and removed from logs. Environment variables (e.g. APOLLO_API_KEY) are used when no key is stored.</p>
    </div>
  );
}
