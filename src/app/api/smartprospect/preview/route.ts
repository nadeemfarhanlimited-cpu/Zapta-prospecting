import { handler } from "@/lib/route";
import { q1 } from "@/lib/db";
import { coerceFilters } from "@/lib/icp/schema";
import { spSearchRaw } from "@/lib/providers/smartprospect";
import { spSearchBody } from "@/lib/providers/smartprospect-params";

export const maxDuration = 60;

/**
 * Free diagnostic: how many SmartProspect contacts match the ICP, and how many match when each filter is removed.
 * Shows which filter is cutting results to zero (search is free; no credits are used).
 */
export const POST = handler("operator", async (req) => {
  const { icp_profile_id } = await req.json();
  const p = await q1<{ filters: unknown }>("select filters from icp_profiles where id=$1", [icp_profile_id]);
  if (!p) throw new Error("ICP profile not found");
  const full = spSearchBody(coerceFilters(p.filters), 3);
  const keys = Object.keys(full).filter((k) => k !== "limit");
  const variants: { label: string; body: Record<string, unknown> }[] = [{ label: "All filters", body: full }];
  for (const k of keys) { const b = { ...full }; delete b[k]; variants.push({ label: `Without ${k}`, body: b }); }
  variants.push({ label: "No filters (whole database)", body: { limit: 1 } });
  const results = [];
  for (const v of variants) {
    try {
      const r = await spSearchRaw(v.body);
      results.push({ label: v.label, total: r.total, sample: r.contacts.slice(0, 3).map((c) => ({ name: c.fullName, title: c.title, company: (c.company as { name?: string })?.name, city: c.city, state: c.state, country: c.country, industry: c.industry, headcount: c.companyHeadCount })) });
    } catch (e) {
      results.push({ label: v.label, total: null, error: (e as Error).message });
    }
  }
  return { request: full, results };
});
