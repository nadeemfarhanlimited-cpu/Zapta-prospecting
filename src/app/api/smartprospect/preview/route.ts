import { handler } from "@/lib/route";
import { q1 } from "@/lib/db";
import { coerceFilters } from "@/lib/icp/schema";
import { spSearchRaw, spResolveBody } from "@/lib/providers/smartprospect";
import { spSearchBody } from "@/lib/providers/smartprospect-params";

export const maxDuration = 120;

/**
 * Free diagnostic: how many SmartProspect contacts match the ICP, and how many match when each filter is removed.
 * Shows which filter is cutting results to zero (search is free; no credits are used).
 */
export const POST = handler("operator", async (req) => {
  const { icp_profile_id } = await req.json();
  const p = await q1<{ filters: unknown }>("select filters from icp_profiles where id=$1", [icp_profile_id]);
  if (!p) throw new Error("ICP profile not found");
  const { body: full, notes } = await spResolveBody(spSearchBody(coerceFilters(p.filters), 3));
  const keys = Object.keys(full).filter((k) => k !== "limit");
  const variants: { label: string; body: Record<string, unknown> }[] = [{ label: "All filters", body: full }];
  for (const k of keys) { const b = { ...full }; delete b[k]; variants.push({ label: `Without ${k}`, body: b }); }
  // Run the variants side by side (each search is free) so the check finishes well within the time limit.
  const results = await Promise.all(variants.map(async (v) => {
    try {
      const r = await spSearchRaw(v.body);
      return { label: v.label, total: r.total, sample: r.contacts.slice(0, 3).map((c) => ({ name: String(c.fullName ?? ""), title: String(c.title ?? ""), company: String((c.company as { name?: string })?.name ?? ""), city: String(c.city ?? ""), state: String(c.state ?? ""), country: String(c.country ?? ""), industry: String(c.industry ?? ""), headcount: String(c.companyHeadCount ?? "") })) };
    } catch (e) {
      return { label: v.label, total: null, error: (e as Error).message };
    }
  }));
  return { request: full, results, notes };
});
