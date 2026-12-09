"use client";
import { supabaseBrowser } from "@/lib/supabase-browser";
export default function SignOut() {
  return <button className="text-xs text-slate-400 underline hover:text-white" onClick={async () => { await supabaseBrowser().auth.signOut(); location.href = "/login"; }}>Sign out</button>;
}
