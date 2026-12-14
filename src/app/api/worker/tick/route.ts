import { runTick } from "@/lib/pipeline/worker";
import { tickRun } from "@/lib/agent/run";
import { q } from "@/lib/db";
import { pollEmailAwesome } from "@/lib/verify";

// Called by Vercel Cron (Authorization: Bearer $CRON_SECRET) or an external scheduler.
export const maxDuration = 300;
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return Response.json({ error: "unauthorized" }, { status: 401 });
  const budget = Number(process.env.WORKER_TICK_MS ?? 240_000);
  const results = [];
  const deadline = Date.now() + budget;
  // work through runnable jobs one at a time until the budget is spent
  while (Date.now() < deadline - 5_000) {
    const r = await runTick(deadline - Date.now() - 5_000);
    if (!r.jobId) break;
    results.push(r);
  }
  // extraction-agent runs left running (e.g. the tab was closed) keep moving on the schedule too
  const runs = await q<{ id: string }>("select id from extraction_runs where status='running' order by updated_at limit 5");
  for (const r of runs) {
    if (Date.now() > deadline - 30_000) break;
    const done = await tickRun(r.id, Math.min(120_000, deadline - Date.now() - 20_000));
    results.push({ jobId: r.id, advanced: 0, status: done?.status });
  }
  // Email Awesome results the webhook didn't deliver
  const ea = await pollEmailAwesome(Math.max(Date.now() + 15_000, deadline - 5_000)).catch(() => null);
  return Response.json({ ok: true, results, emailawesome: ea });
}
