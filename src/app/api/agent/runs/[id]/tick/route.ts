import { handler } from "@/lib/route";
import { tickRun } from "@/lib/agent/run";
type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 300;

/** Advances a run for up to ~4 minutes. The page calls this repeatedly while a run is open; the run resumes from its cursor. */
export const POST = handler<Ctx>("operator", async (_req, _u, { params }) => {
  const { id } = await params;
  const run = await tickRun(id, Number(process.env.AGENT_TICK_MS ?? 240_000));
  return { status: run?.status, stats: run?.stats, error: run?.error };
});
