"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";

/** Serializable (server → client): selected ids are sent as payload[idsKey]. */
export type Action = { label: string; endpoint: string; payload?: Record<string, unknown>; idsKey?: string; confirm?: string; tone?: "primary" | "ghost" | "danger" };

/** Table with row selection + bulk actions; rows are rendered server-side and passed in as cells. */
export default function BulkTable({ head, rows, actions }: { head: string[]; rows: { id: string; cells: React.ReactNode[] }[]; actions: Action[] }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set()), [msg, setMsg] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const all = rows.length > 0 && sel.size === rows.length;
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  async function run(a: Action) {
    if (a.confirm && !confirm(a.confirm)) return;
    setBusy(true); setMsg(null);
    try { const r = await api(a.endpoint, { ...(a.payload ?? {}), [a.idsKey ?? "ids"]: [...sel] }); setMsg(`${a.label}: ${JSON.stringify(r)}`); setSel(new Set()); router.refresh(); }
    catch (e) { setMsg((e as Error).message); }
    setBusy(false);
  }
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-2">
        <span className="text-xs text-slate-500">{sel.size} selected</span>
        {actions.map((a) => <button key={a.label} disabled={busy || !sel.size} className={a.tone === "danger" ? "btn-danger py-1" : a.tone === "primary" ? "btn-primary py-1" : "btn-ghost py-1"} onClick={() => run(a)}>{a.label}</button>)}
        {msg && <span className="ml-2 truncate text-xs text-slate-600">{msg}</span>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-slate-50"><tr><th className="th w-8"><input type="checkbox" checked={all} onChange={() => setSel(all ? new Set() : new Set(rows.map((r) => r.id)))} /></th>{head.map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id} className={`border-t border-slate-100 ${sel.has(r.id) ? "bg-[var(--color-accent-soft)]/40" : ""}`}>
              <td className="td"><input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>
              {r.cells.map((c, i) => <td key={i} className="td">{c}</td>)}
            </tr>))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
