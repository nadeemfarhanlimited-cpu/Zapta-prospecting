import { handler } from "@/lib/route";
import { enrichTick, startEnrichment, stopEnrichment } from "@/lib/enrich";
import type { EnricherId } from "@/lib/providers/enrichers";
import { audit } from "@/lib/audit";
type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 300;

/** { action: "start", providers, email, phone, verify, limit } → starts and works ~4 min; { action: "continue" } → keeps going; { action: "stop" }. */
export const POST = handler<Ctx>("operator", async (req, user, { params }) => {
  const { id } = await params;
  const b = (await req.json()) as { action: "start" | "continue" | "stop"; providers?: EnricherId[]; email?: boolean; phone?: boolean; verify?: boolean; limit?: number | null };
  if (b.action === "stop") return { state: await stopEnrichment(id) };
  if (b.action === "start") {
    await startEnrichment(id, { providers: b.providers ?? [], email: !!b.email, phone: !!b.phone, verify: !!b.verify, limit: b.limit ?? null });
    await audit(user.id, "run.enrich", "extraction_run", id, { providers: b.providers, email: b.email, phone: b.phone, limit: b.limit });
  }
  return { state: await enrichTick(id, Number(process.env.AGENT_TICK_MS ?? 240_000)) };
});
