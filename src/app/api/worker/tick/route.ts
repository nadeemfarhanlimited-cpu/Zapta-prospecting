import { runTick } from "@/lib/pipeline/worker";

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
  return Response.json({ ok: true, results });
}
