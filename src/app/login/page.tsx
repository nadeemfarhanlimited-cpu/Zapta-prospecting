"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";

export default function Login() {
  const router = useRouter();
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [mode, setMode] = useState<"in" | "up">("in");
  const [msg, setMsg] = useState<string | null>(null), [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    const sb = supabaseBrowser();
    const { error, data } = mode === "in" ? await sb.auth.signInWithPassword({ email, password }) : await sb.auth.signUp({ email, password });
    setBusy(false);
    if (error) return setMsg(error.message);
    if (mode === "up" && !data.session) return setMsg("Check your inbox to confirm your email, then sign in.");
    router.replace("/"); router.refresh();
  }
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <div>
          <div className="text-xs font-semibold uppercase tracking-widest text-[var(--color-accent)]">Zapta Technologies</div>
          <h1 className="mt-1 text-xl font-semibold">Prospector {mode === "in" ? "sign in" : "create account"}</h1>
          {mode === "up" && <p className="mt-1 text-xs text-slate-500">The first account created becomes the administrator.</p>}
        </div>
        <label className="block text-sm">Email<input className="field mt-1" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="block text-sm">Password<input className="field mt-1" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {msg && <p className="text-sm text-red-700">{msg}</p>}
        <button className="btn-primary w-full justify-center" disabled={busy}>{busy ? "…" : mode === "in" ? "Sign in" : "Create account"}</button>
        <button type="button" className="w-full text-center text-xs text-slate-500 underline" onClick={() => setMode(mode === "in" ? "up" : "in")}>
          {mode === "in" ? "Need an account? Create one" : "Have an account? Sign in"}
        </button>
      </form>
    </main>
  );
}
