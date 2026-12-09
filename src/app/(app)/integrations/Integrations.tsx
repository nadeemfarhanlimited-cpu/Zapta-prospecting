"use client";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { Badge } from "@/components/ui";

type Row = { provider: string; label: string; kind: string; description: string; docs: string; enabled: boolean; has_secret: boolean; secret_source: string | null; status: string; last_tested_at: string | null; last_error: string | null; config: Record<string, unknown>; usage7d: { calls: number; errors: number; credits: number } };

function Card({ r, isAdmin, reload }: { r: Row; isAdmin: boolean; reload: () => void }) {
  const [secret, setSecret] = useState(""), [perMin, setPerMin] = useState(String(r.config.per_minute ?? ""));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  const locked = r.provider === "salesnav" || r.provider === "smartprospect";
  const save = async (extra: Record<string, unknown> = {}) => {
    setBusy(true); setMsg(null);
    try { await api("/api/integrations", { provider: r.provider, secret: secret || undefined, config: perMin ? { ...r.config, per_minute: Number(perMin) } : undefined, ...extra }); setSecret(""); reload(); setMsg({ ok: true, text: "Saved." }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  const test = async () => {
    setBusy(true); setMsg(null);
    try { const t = await api<{ ok: boolean; message: string }>("/api/integrations/test", { provider: r.provider }); setMsg({ ok: t.ok, text: t.message }); reload(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  return (
    <div className="card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2"><h3 className="font-semibold">{r.label}</h3><span className="text-xs text-slate-400">{r.kind}</span></div>
          <p className="mt-1 max-w-xl text-sm text-slate-600">{r.description}</p>
          <a className="text-xs text-[var(--color-accent)] underline" href={r.docs} target="_blank" rel="noreferrer">Documentation</a>
        </div>
        <div className="text-right"><Badge>{r.status}</Badge><div className="mt-1 text-xs text-slate-400">{r.has_secret ? `key from ${r.secret_source}` : "no key"}</div></div>
      </div>
      {r.last_error && <p className="mt-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{r.last_error}</p>}
      <div className="mt-2 text-xs text-slate-400">Last 7 days: {r.usage7d.calls} calls · {r.usage7d.credits} credits · {r.usage7d.errors} errors{r.last_tested_at ? ` · tested ${new Date(r.last_tested_at).toLocaleString()}` : ""}</div>
      {isAdmin && !locked && (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
          <label className="text-xs">API key<input className="field mt-1 w-72" type="password" autoComplete="off" placeholder={r.has_secret ? "•••••• (stored, enter to replace)" : "Paste key"} value={secret} onChange={(e) => setSecret(e.target.value)} /></label>
          <label className="text-xs">Requests / min<input className="field mt-1 w-24" type="number" placeholder="default" value={perMin} onChange={(e) => setPerMin(e.target.value)} /></label>
          <button className="btn-primary" disabled={busy} onClick={() => save()}>Save</button>
          <button className="btn-ghost" disabled={busy || !r.has_secret} onClick={test}>Test connection</button>
          <button className="btn-ghost" disabled={busy} onClick={() => save({ enabled: !r.enabled })}>{r.enabled ? "Disable" : "Enable"}</button>
          {r.secret_source === "database" && <button className="btn-danger" disabled={busy} onClick={() => confirm("Remove the stored key?") && save({ clear_secret: true })}>Remove key</button>}
        </div>
      )}
      {isAdmin && locked && <div className="mt-3 flex gap-2 border-t border-slate-100 pt-3"><button className="btn-ghost" disabled={busy} onClick={test}>{r.provider === "smartprospect" ? "Test connection" : "Check status"}</button>{r.provider === "smartprospect" && <button className="btn-ghost" disabled={busy} onClick={() => save({ enabled: !r.enabled })}>{r.enabled ? "Disable" : "Enable"}</button>}</div>}
      {msg && <p className={`mt-2 break-all text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}
    </div>
  );
}

export default function Integrations({ isAdmin }: { isAdmin: boolean }) {
  const [rows, setRows] = useState<Row[] | null>(null), [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<Row[]>("/api/integrations").then(setRows).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  if (!rows) return <p className="text-sm text-slate-500">{err ?? "Loading…"}</p>;
  return (
    <div className="space-y-3">
      {!isAdmin && <p className="text-sm text-amber-700">Only administrators can change credentials.</p>}
      {rows.map((r) => <Card key={r.provider} r={r} isAdmin={isAdmin} reload={load} />)}
      <p className="text-xs text-slate-500">Keys are encrypted (AES-256-GCM) before storage, never sent to the browser, and redacted from logs. Environment variables (e.g. APOLLO_API_KEY) are used when no key is stored.</p>
    </div>
  );
}
