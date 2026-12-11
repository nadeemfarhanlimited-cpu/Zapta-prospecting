import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
import { coerceFilters } from "@/lib/icp/schema";
import { recommendSources } from "@/lib/agent/recommend";

export const maxDuration = 120;

/** Samples every connected source for an ICP (free calls only), scores them, and saves the recommendation on the profile. */
export const POST = handler("operator", async (req) => {
  const b = (await req.json()) as { icp_profile_id: string };
  const p = await q1<{ filters: unknown }>("select filters from icp_profiles where id=$1", [b.icp_profile_id]);
  if (!p) throw new Error("ICP profile not found");
  const r = await recommendSources(coerceFilters(p.filters));
  await q("update icp_profiles set recommended_source=$2, source_scores=$3, scored_at=now() where id=$1", [b.icp_profile_id, r.recommended, JSON.stringify(r.scores)]);
  return r;
});
