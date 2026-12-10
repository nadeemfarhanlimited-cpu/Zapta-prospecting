import { handler } from "@/lib/route";
import { q1 } from "@/lib/db";
import { coerceFilters } from "@/lib/icp/schema";
import { previewSource, type PreviewSource } from "@/lib/preview";

export const maxDuration = 120;

/** First 100 records a source returns for an ICP (or for unsaved filters), mapped to one row shape. No email credits are spent. */
export const POST = handler("operator", async (req) => {
  const b = (await req.json()) as { icp_profile_id?: string; filters?: unknown; source: PreviewSource; origins?: string[] };
  if (!["smartprospect", "apollo", "instantly", "database"].includes(b.source)) throw new Error("Unknown source");
  let raw = b.filters;
  if (!raw) {
    const p = await q1<{ filters: unknown }>("select filters from icp_profiles where id=$1", [b.icp_profile_id]);
    if (!p) throw new Error("ICP profile not found");
    raw = p.filters;
  }
  return previewSource(b.source, coerceFilters(raw), { limit: 100, origins: Array.isArray(b.origins) ? b.origins.map(String).slice(0, 20) : [] });
});
