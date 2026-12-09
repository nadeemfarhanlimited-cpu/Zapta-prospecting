import { after } from "next/server";
import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
import { coerceFilters } from "@/lib/icp/schema";
import { createJob, runTick } from "@/lib/pipeline/worker";
import { audit } from "@/lib/audit";

export const maxDuration = 300;

export const GET = handler("viewer", async () => q("select id, name, status, current_stage, created_at, finished_at, error from search_jobs order by created_at desc limit 100"));

export const POST = handler("operator", async (req, user) => {
  const b = await req.json();
  const profile = b.icp_profile_id ? await q1<{ filters: unknown; name: string }>("select filters, name from icp_profiles where id=$1", [b.icp_profile_id]) : null;
  const filters = coerceFilters(b.filters ?? profile?.filters);
  const id = await createJob({ name: b.name || profile?.name || "Search", icpProfileId: b.icp_profile_id ?? null, filters, options: b.options ?? {}, userId: user.id, source: b.source === "smartprospect" ? "smartprospect" : "apollo" });
  await audit(user.id, "job.create", "search_job", id, { options: b.options, source: b.source ?? "apollo" });
  // Kick processing right away; the cron/worker keeps it going after this request ends.
  after(async () => { try { await runTick(240_000, id); } catch (e) { console.error("initial tick failed", e); } });
  return { id };
});
