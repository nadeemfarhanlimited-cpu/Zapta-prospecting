"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";

export function DuplicateActions({ id }: { id: string }) {
  const router = useRouter(); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const act = async (action: string) => { setBusy(true); try { await api(`/api/duplicates/${id}`, { action }); router.refresh(); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  return (
    <div className="flex flex-wrap gap-1">
      <button className="btn-ghost py-0.5 text-xs" disabled={busy} onClick={() => act("keep_existing")} title="Discard the candidate">Keep existing</button>
      <button className="btn-ghost py-0.5 text-xs" disabled={busy} onClick={() => act("fill_blanks")} title="Copy candidate values only into empty fields of the existing record">Fill blanks</button>
      <button className="btn-ghost py-0.5 text-xs" disabled={busy} onClick={() => act("keep_both")} title="Different people — store the candidate separately">Keep both</button>
      {err && <span className="text-xs text-red-700">{err}</span>}
    </div>
  );
}

export function SuppressionForm() {
  const router = useRouter();
  const [type, setType] = useState("email"), [values, setValues] = useState(""), [reason, setReason] = useState(""), [msg, setMsg] = useState<string | null>(null);
  const submit = async () => { try { const r = await api<{ added: number; ignored: number }>("/api/suppression", { type, values, reason }); setMsg(`Added ${r.added}${r.ignored ? `, ${r.ignored} already present` : ""}.`); setValues(""); router.refresh(); } catch (e) { setMsg((e as Error).message); } };
  return (
    <div className="space-y-2 p-4">
      <div className="flex gap-2">
        <select className="field w-32" value={type} onChange={(e) => setType(e.target.value)}><option value="email">Email</option><option value="domain">Domain</option><option value="company">Company</option><option value="linkedin">LinkedIn</option><option value="phone">Phone (DNC)</option></select>
        <input className="field" placeholder="Reason (e.g. DNC request, customer)" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <textarea className="field h-20" placeholder="One per line or comma-separated" value={values} onChange={(e) => setValues(e.target.value)} />
      <div className="flex items-center gap-2"><button className="btn-primary" disabled={!values.trim()} onClick={submit}>Add to suppression list</button>{msg && <span className="text-xs text-slate-600">{msg}</span>}</div>
    </div>
  );
}

export function RemoveSuppression({ id }: { id: string }) {
  const router = useRouter();
  return <button className="text-xs text-red-700 underline" onClick={async () => { if (!confirm("Remove from suppression list?")) return; try { await api("/api/suppression", { id }, "DELETE"); router.refresh(); } catch (e) { alert((e as Error).message); } }}>remove</button>;
}
