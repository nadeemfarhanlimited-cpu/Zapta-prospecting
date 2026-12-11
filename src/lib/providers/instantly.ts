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

/* ── Full extraction (uses Instantly credits) ──
 * 1. enrich-leads-from-supersearch imports matching leads into a new Instantly list (skip_owned_leads avoids paying twice).
 * 2. GET /supersearch-enrichment/{list_id} reports progress (in_progress, done, total).
 * 3. POST /leads/list pages through the list with starting_after. */
const V2 = "https://api.instantly.ai/api/v2";

async function call(path: string, method: "GET" | "POST", body?: unknown) {
  const r = await providerReady("instantly");
  if (!r.ready) throw new ProviderError("instantly", 0, r.reason ?? "not configured", false);
  const key = (await getSecret("instantly"))!;
  return (await providerFetch(`${V2}${path}`, {
    method, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" }, body: body ? JSON.stringify(body) : undefined,
  }, { provider: "instantly", perMinute: Number(r.config.per_minute ?? 20), retries: 2, redact: [key] })) as Record<string, unknown>;
}

export async function instantlyStartImport(f: IcpFilters, limit: number, listName: string) {
  const search_filters = { ...instantlySearchFilters(f), skip_owned_leads: true };
  const res = await call("/supersearch-enrichment/enrich-leads-from-supersearch", "POST", {
    search_filters, limit: Math.max(1, Math.min(limit, 1_000_000)), list_name: listName.slice(0, 120), search_name: listName.slice(0, 120),
    work_email_enrichment: true, skip_rows_without_email: true,
  });
  return { listId: String(res.resource_id ?? ""), enrichmentId: String(res.id ?? "") };
}

export async function instantlyImportProgress(listId: string) {
  const res = await call(`/supersearch-enrichment/${encodeURIComponent(listId)}`, "GET");
  return { inProgress: !!res.in_progress, done: res.done == null ? null : Number(res.done), total: res.total == null ? null : Number(res.total) };
}

export type InstantlyListLead = Record<string, unknown> & { id: string; email?: string };
export async function instantlyListLeads(listId: string, startingAfter: string | null, limit = 100) {
  const res = await call("/leads/list", "POST", { list_id: listId, limit, ...(startingAfter ? { starting_after: startingAfter } : {}) });
  return { items: ((res.items as InstantlyListLead[]) ?? []), next: (res.next_starting_after as string) ?? null };
}

/** Instantly caps one import at 500,000 leads (it fetches up to 2× internally, max 1,000,000). */
export const INSTANTLY_MAX_IMPORT = 500_000;
