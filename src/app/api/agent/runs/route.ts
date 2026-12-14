import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
import { coerceFilters } from "@/lib/icp/schema";
import { createRun, type RunMode, type RunSource } from "@/lib/agent/run";
import { audit } from "@/lib/audit";

export const GET = handler("viewer", async () => {
  return q(`select r.id, r.name, r.source, r.mode, r.verify, r.growme_fill, r.max_new, r.status, r.duplicates, r.skip_used, r.updated_at, r.stats - 'log' as stats, r.error, r.created_at, r.finished_at, p.name as icp_name
              from extraction_runs r left join icp_profiles p on p.id = r.icp_profile_id order by r.created_at desc limit 50`);
});

export const POST = handler("operator", async (req, user) => {
  const b = (await req.json()) as { icp_profile_id: string; source: RunSource; mode: RunMode; verify?: boolean; growme_fill?: boolean; max_new?: number | null; duplicates?: "skip" | "keep"; skip_used?: boolean };
  if (b.duplicates && !["skip", "keep"].includes(b.duplicates)) throw new Error("duplicates must be skip or keep");
  if (!["smartprospect", "apollo", "instantly", "database"].includes(b.source)) throw new Error("Unknown source");
  if (!["free", "credits"].includes(b.mode)) throw new Error("Mode must be free or credits");
  const p = await q1<{ id: string; name: string; filters: unknown }>("select id, name, filters from icp_profiles where id=$1", [b.icp_profile_id]);
  if (!p) throw new Error("ICP profile not found");
  const max = b.max_new == null || !Number(b.max_new) ? null : Math.max(1, Math.round(Number(b.max_new)));
  const id = await createRun({
    name: `${p.name} · ${b.source} · ${new Date().toISOString().slice(0, 16).replace("T", " ")}`, icpProfileId: p.id, filters: coerceFilters(p.filters),
    source: b.source, mode: b.mode, verify: !!b.verify, growmeFill: !!b.growme_fill, maxNew: max, userId: user.id,
    duplicates: b.duplicates ?? "skip", skipUsed: b.skip_used ?? true,
  });
  await audit(user.id, "agent.run.create", "extraction_run", id, { source: b.source, mode: b.mode, max_new: max, duplicates: b.duplicates ?? "skip" });
  return { id };
});
