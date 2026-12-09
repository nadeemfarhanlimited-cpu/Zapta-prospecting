/**
 * Standalone durable worker — run on any always-on host (Railway, Fly.io, Render, a VM) for
 * high-volume extraction, independent of Vercel function time limits:
 *   DATABASE_URL=... APP_ENCRYPTION_KEY=... npx tsx scripts/worker.ts
 * Several workers can run in parallel: jobs are claimed with FOR UPDATE SKIP LOCKED leases and
 * provider rate limits are shared through Postgres.
 */
import { runTick } from "../src/lib/pipeline/worker";

const IDLE_MS = Number(process.env.WORKER_IDLE_MS ?? 5000);
let stopping = false;
process.on("SIGTERM", () => (stopping = true));
process.on("SIGINT", () => (stopping = true));

(async () => {
  console.log("[worker] started");
  while (!stopping) {
    try {
      const r = await runTick(Number(process.env.WORKER_TICK_MS ?? 55_000));
      if (r.jobId) console.log(`[worker] job ${r.jobId}: ${r.advanced} batches → ${r.status}`);
      else await new Promise((res) => setTimeout(res, IDLE_MS));
    } catch (e) {
      console.error("[worker] tick error", e);
      await new Promise((res) => setTimeout(res, IDLE_MS));
    }
  }
  console.log("[worker] stopped");
  process.exit(0);
})();
