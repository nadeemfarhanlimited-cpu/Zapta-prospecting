"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";

/** Runs every unchecked email through the verification waterfall, batch after batch, until none are left. */
export default function VerifyAll({ count }: { count: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<string | null>(null);
  const tally: Record<string, number> = {};
  async function run() {
    if (!confirm(`Verify ${count.toLocaleString()} unchecked emails? Free check first, then MillionVerifier / Email Awesome credits for the ones that pass.`)) return;
    setBusy(true); setMsg("Working…");
    try {
      for (let i = 0; i < 20; i++) {
        const r = await api<Record<string, number>>("/api/contacts/verify", { all_unverified: true });
        for (const [k, v] of Object.entries(r)) if (k !== "remaining" && k !== "waiting_for_email_awesome") tally[k] = (tally[k] ?? 0) + v;
        const sum = Object.entries(tally).map(([k, v]) => `${v.toLocaleString()} ${k}`).join(", ");
        setMsg(`${sum || "nothing checked"} · ${r.remaining.toLocaleString()} left${r.waiting_for_email_awesome ? ` · ${r.waiting_for_email_awesome.toLocaleString()} waiting for Email Awesome (they update on their own)` : ""}`);
        if (!r.remaining || (tally.unverified && Object.keys(tally).length === 1)) break;
      }
    } catch (e) { setMsg((e as Error).message); }
    setBusy(false); router.refresh();
  }
  return (
    <span className="inline-flex flex-col items-end">
      <button className="btn-ghost" disabled={busy || !count} onClick={run}>{busy ? "Verifying…" : `Verify ${count.toLocaleString()} unchecked emails`}</button>
      {msg && <span className="mt-1 max-w-md text-right text-xs text-slate-500">{msg}</span>}
    </span>
  );
}
