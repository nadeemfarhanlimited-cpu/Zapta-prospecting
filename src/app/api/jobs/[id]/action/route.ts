import { after } from "next/server";
import { handler } from "@/lib/route";
import { runTick, setJobStatus } from "@/lib/pipeline/worker";
import { audit } from "@/lib/audit";
export const maxDuration = 300;
type Ctx = { params: Promise<{ id: string }> };
export const POST = handler<Ctx>("operator", async (req, user, { params }) => {
  const { id } = await params;
  const { action } = await req.json();
  if (!["pause", "resume", "cancel", "retry", "process"].includes(action)) throw new Error("Unknown action");
  if (action !== "process") await setJobStatus(id, action);
  await audit(user.id, `job.${action}`, "search_job", id);
  if (["resume", "retry", "process"].includes(action)) after(async () => { try { await runTick(240_000, id); } catch (e) { console.error(e); } });
  return { ok: true };
});
