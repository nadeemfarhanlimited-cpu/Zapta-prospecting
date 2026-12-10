import type { IcpFilters } from "../icp/schema";
import { getSecret, providerReady } from "../integrations";
import { providerFetch, ProviderError } from "./http";
import { instantlySearchFilters } from "./instantly-params";

// Instantly API v2 — SuperSearch (lead database).
// https://developer.instantly.ai/api-reference/supersearchenrichment/preview-leads-from-supersearch
// Preview and count do not enrich leads; enrichment (emails) is a separate, credit-using step.
const BASE = "https://api.instantly.ai/api/v2/supersearch-enrichment";

export type InstantlyLead = { firstName?: string; lastName?: string; fullName?: string; jobTitle?: string; location?: string; linkedIn?: string; companyName?: string; companyId?: string } & Record<string, unknown>;

async function post(path: string, body: unknown) {
  const r = await providerReady("instantly");
  if (!r.ready) throw new ProviderError("instantly", 0, r.reason ?? "not configured", false);
  const key = (await getSecret("instantly"))!;
  return (await providerFetch(`${BASE}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body),
  }, { provider: "instantly", perMinute: Number(r.config.per_minute ?? 20), retries: 2, redact: [key] })) as Record<string, unknown>;
}

export async function instantlyPreview(f: IcpFilters) {
  const search_filters = instantlySearchFilters(f);
  const res = await post("/preview-leads-from-supersearch", { search_filters });
  return { leads: ((res.leads as InstantlyLead[]) ?? []), total: res.number_of_leads == null ? null : Number(res.number_of_leads), redacted: Number(res.number_of_redacted_results ?? 0), request: { search_filters } };
}

export async function instantlyCount(f: IcpFilters) {
  const res = await post("/count-leads-from-supersearch", { search_filters: instantlySearchFilters(f) });
  return Number(res.number_of_leads ?? 0);
}

export async function testInstantly() {
  try {
    const res = await post("/count-leads-from-supersearch", { search_filters: { title: { include: ["Owner"] }, locations: { include: [{ country: "United States" }] } } });
    return `Connected. SuperSearch works (${Number(res.number_of_leads ?? 0).toLocaleString()} US leads with "Owner" in the title).`;
  } catch (e) {
    const m = (e as Error).message;
    if (/HTTP 401/.test(m)) throw new Error("Instantly rejected this API key. Use an API v2 key from Instantly → Settings → Integrations → API keys.");
    if (/HTTP 403/.test(m)) throw new Error("The key works but has no SuperSearch access. Create a key with the supersearch_enrichments:read (or all:read) scope.");
    if (/HTTP 402/.test(m)) throw new Error("Instantly says this workspace's plan doesn't include SuperSearch through the API (HTTP 402).");
    throw e;
  }
}
