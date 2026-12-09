"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api-client";
import { STAGES } from "@/lib/pipeline/stages";
import { Badge } from "@/components/ui";

type Step = { stage: string; status: string; processed: number; passed: number; rejected: number; errors: number; reasons: Record<string, number>; note: string | null; updated_at: string };
type Data = { job: { id: string; name: string; status: string; error: string | null; current_stage: string | null; locked_until: string | null; options: Record<string, unknown> }; steps: Step[]; logs: { id: number; stage: string | null; level: string; message: string; created_at: string }[]; people: { total: number; qualified: number; review: number; rejected: number } };

export default function JobView({ id, canOperate }: { id: string; canOperate: boolean }) {
  const [d, setD] = useState<Data | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setD(await api<Data>(`/api/jobs/${id}`)); } catch (e) { setErr((e as Error).message); } }, [id]);
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [load]);
  const act = async (action: string) => { setBusy(true); try { await api(`/api/jobs/${id}/action`, { action }); await load(); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  if (!d) return <p className="text-sm text-slate-500">{err ?? "Loading…"}</p>;
  const { job } = d;
  const stalled = job.status === "running" && (!job.locked_until || new Date(job.locked_until) < new Date());
  const label = (k: string) => STAGES.find((s) => s.key === k)?.label ?? k;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{job.name}</h1>
          <div className="mt-1 flex items-center gap-2 text-sm"><Badge>{job.status}</Badge>{job.current_stage && <span className="text-slate-500">{label(job.current_stage)}</span>}</div>
        </div>
        {canOperate && (
          <div className="flex gap-2">
            {["queued", "running"].includes(job.status) && <button className="btn-ghost" disabled={busy} onClick={() => act("pause")}>Pause</button>}
            {job.status === "paused" && <button className="btn-primary" disabled={busy} onClick={() => act("resume")}>Resume</button>}
            {["failed", "cancelled", "completed"].includes(job.status) && <button className="btn-ghost" disabled={busy} onClick={() => act("retry")} title="Resume from the last checkpoint; on a completed job, re-runs people stages to pick up companies approved in review">Retry</button>}
            {(stalled || job.status === "queued") && <button className="btn-ghost" disabled={busy} onClick={() => act("process")} title="Ask the server to process this job now (the scheduled worker also picks it up)">Process now</button>}
            {!["completed", "cancelled"].includes(job.status) && <button className="btn-danger" disabled={busy} onClick={() => confirm("Cancel this job? Stored records are kept.") && act("cancel")}>Cancel</button>}
          </div>
        )}
      </div>
      {job.error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{job.error}</div>}
      <div className="grid grid-cols-4 gap-3 text-sm">
        {(["total", "qualified", "review", "rejected"] as const).map((k) => <div key={k} className="card p-3"><div className="text-xs uppercase text-slate-500">{k === "total" ? "people found" : k}</div><div className="tabular text-xl font-semibold">{d.people[k].toLocaleString()}</div></div>)}
      </div>
      <div className="card overflow-hidden">
        <table className="w-full">
          <thead className="bg-slate-50"><tr><th className="th">#</th><th className="th">Stage</th><th className="th">Status</th><th className="th text-right">Processed</th><th className="th text-right">Passed</th><th className="th text-right">Rejected</th><th className="th text-right">Errors</th><th className="th">Reasons / notes</th></tr></thead>
          <tbody>
            {d.steps.map((s, i) => (
              <tr key={s.stage} className="border-t border-slate-100">
                <td className="td text-slate-400">{i + 1}</td>
                <td className="td font-medium">{label(s.stage)}</td>
                <td className="td"><Badge>{s.status}</Badge></td>
                <td className="td tabular text-right">{s.processed.toLocaleString()}</td>
                <td className="td tabular text-right text-emerald-700">{s.passed.toLocaleString()}</td>
                <td className="td tabular text-right text-red-700">{s.rejected.toLocaleString()}</td>
                <td className="td tabular text-right">{s.errors || ""}</td>
                <td className="td text-xs text-slate-500">
                  {s.note && <div className="text-slate-700">{s.note}</div>}
                  {Object.entries(s.reasons).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([r, n]) => <div key={r}>{n.toLocaleString()} × {r}</div>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex gap-3 text-sm">
        <Link className="btn-ghost" href={`/contacts?job=${id}`}>Review contacts</Link>
        <Link className="btn-ghost" href={`/companies?job=${id}`}>Companies</Link>
        <Link className="btn-ghost" href={`/export?job_id=${id}&tier=${encodeURIComponent(String(job.options?.tier_label ?? ""))}`}>Export CSV</Link>
      </div>
      <div className="card">
        <div className="border-b border-slate-100 px-4 py-2 text-sm font-semibold">Log</div>
        <ul className="max-h-72 divide-y divide-slate-50 overflow-auto font-mono text-xs">
          {d.logs.map((l) => <li key={l.id} className={`px-4 py-1.5 ${l.level === "error" ? "text-red-700" : l.level === "warn" ? "text-amber-700" : "text-slate-600"}`}>{new Date(l.created_at).toLocaleTimeString()} {l.stage ? `[${l.stage}] ` : ""}{l.message}</li>)}
          {!d.logs.length && <li className="px-4 py-3 text-slate-400">Waiting for the worker…</li>}
        </ul>
      </div>
    </div>
  );
}
