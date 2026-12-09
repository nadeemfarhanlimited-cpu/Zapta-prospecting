export const dynamic = "force-dynamic";

export default function Setup() {
  const need = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "DATABASE_URL", "APP_ENCRYPTION_KEY", "CRON_SECRET"];
  return (
    <main className="mx-auto max-w-xl p-10">
      <h1 className="text-xl font-semibold">Configuration required</h1>
      <p className="mt-2 text-sm text-slate-600">This deployment is missing required environment variables. Set them in Vercel → Project → Settings → Environment Variables, then redeploy. See README “Deploy”.</p>
      <ul className="mt-4 space-y-1 font-mono text-sm">
        {need.map((k) => <li key={k}>{process.env[k] || (k.startsWith("NEXT_PUBLIC") && process.env[k]) ? "✓" : "✗"} {k}</li>)}
      </ul>
    </main>
  );
}
