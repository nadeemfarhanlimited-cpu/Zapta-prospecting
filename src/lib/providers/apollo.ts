import type { IcpFilters } from "../icp/schema";
import { companySearchParams, peopleSearchParams } from "./apollo-params";
export { apolloLocations, companySearchParams, peopleSearchParams, peopleSearchPasses, apolloPeoplePreviewParams } from "./apollo-params";
import { getSecret, providerReady, mergeIntegrationConfig } from "../integrations";
import { providerFetch, recordUsage, ProviderError } from "./http";

// Official Apollo REST API — https://docs.apollo.io
const BASE = "https://api.apollo.io/api/v1";

export type ApolloOrg = Record<string, unknown> & { id: string; name?: string };
export type ApolloPerson = Record<string, unknown> & { id: string };

async function ctx() {
  const r = await providerReady("apollo");
  if (!r.ready) throw new ProviderError("apollo", 0, r.reason ?? "not configured", false);
  const key = (await getSecret("apollo"))!;
  const perMinute = Number(r.config.per_minute ?? 40);
  return { key, perMinute };
}

function qs(params: Record<string, string | number | boolean | (string | number)[] | undefined | null>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) { for (const x of v) u.append(`${k}[]`, String(x)); }
    else u.append(k, String(v));
  }
  return u.toString();
}

async function call(path: string, method: "GET" | "POST", params: Record<string, unknown>, body?: unknown) {
  const { key, perMinute } = await ctx();
  const url = `${BASE}${path}${Object.keys(params).length ? `?${qs(params as never)}` : ""}`;
  return providerFetch(url, {
    method,
    headers: { "x-api-key": key, "Content-Type": "application/json", "Cache-Control": "no-cache", Accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }, { provider: "apollo", perMinute, redact: [key] }) as Promise<Record<string, unknown>>;
}

export async function searchCompanies(f: IcpFilters, page: number) {
  const res = await call("/mixed_companies/search", "POST", companySearchParams(f, page));
  await recordUsage("apollo", { credits: 1 }); // 1 credit per page (Apollo docs)
  const orgs = ([...((res.organizations as ApolloOrg[]) ?? []), ...((res.accounts as ApolloOrg[]) ?? [])]).filter((o) => o?.id || o?.organization_id);
  const pg = (res.pagination ?? {}) as { total_pages?: number; total_entries?: number };
  return { orgs, totalPages: pg.total_pages ?? 0, totalEntries: pg.total_entries ?? 0 };
}

export async function enrichOrganizations(domains: string[]) {
  if (!domains.length) return [];
  const res = await call("/organizations/bulk_enrich", "POST", { domains });
  const orgs = ((res.organizations as ApolloOrg[]) ?? []).filter(Boolean);
  await recordUsage("apollo", { credits: orgs.length });
  return orgs;
}

export async function jobPostings(orgId: string) {
  const res = await call(`/organizations/${encodeURIComponent(orgId)}/job_postings`, "GET", { page: 1, per_page: 100 });
  await recordUsage("apollo", { credits: 1 });
  return (res.organization_job_postings as Record<string, unknown>[]) ?? [];
}

export async function searchPeople(f: IcpFilters, orgIds: string[], page: number) {
  const res = await call("/mixed_people/api_search", "POST", peopleSearchParams(f, orgIds, page)); // 0 credits
  return { people: ((res.people as ApolloPerson[]) ?? []), total: Number(res.total_entries ?? 0) };
}

/** Bulk people enrichment — max 10 per call; consumes credits (email reveal). */
export async function enrichPeople(ids: string[]) {
  if (ids.length > 10) throw new Error("Apollo bulk_match accepts at most 10 people per call");
  const res = await call("/people/bulk_match", "POST", {}, { details: ids.map((id) => ({ id })), reveal_personal_emails: false });
  await recordUsage("apollo", { credits: Number(res.credits_consumed ?? 0) });
  return ((res.matches as (ApolloPerson | null)[]) ?? []).filter((m): m is ApolloPerson => !!m && !!m.id);
}

/** Search Builder preview: one page of people across all companies. People API Search costs 0 credits. */
export async function apolloPeoplePreview(params: Record<string, unknown>) {
  const res = await call("/mixed_people/api_search", "POST", params);
  return { people: ((res.people as ApolloPerson[]) ?? []), total: Number(res.total_entries ?? (res.pagination as { total_entries?: number })?.total_entries ?? 0) };
}

/** True when Apollo refused the endpoint because of the account's plan (not a bad key or a network problem). */
export const isPlanBlocked = (e: unknown) => /API_INACCESSIBLE|not included in your Free plan|ENDPOINT_ACCESS_DENIED|HTTP 403/i.test((e as Error)?.message ?? "");

/** Checks the key, then which features the plan allows. Throws a short, readable message on failure. */
export async function testApollo(): Promise<string> {
  try {
    const res = await call("/auth/health", "GET", {});
    if (res.is_logged_in === false) throw new Error("rejected");
  } catch (e) {
    if (/rejected|HTTP 401|HTTP 403/i.test((e as Error).message)) throw new Error("Apollo rejected this API key. Copy it again from Apollo → Settings → Integrations → API.");
    throw new Error(`Couldn't reach Apollo: ${(e as Error).message.replace(/^apollo: /, "").slice(0, 160)}`);
  }
  let peopleSearch = true;
  try { await call("/mixed_people/api_search", "POST", { per_page: 1, page: 1, person_titles: ["owner"] }); }
  catch (e) { if (isPlanBlocked(e)) peopleSearch = false; else throw new Error(`Key works, but the people-search check failed: ${(e as Error).message.replace(/^apollo: /, "").slice(0, 160)}`); }
  await mergeIntegrationConfig("apollo", { capabilities: { people_search: peopleSearch, checked_at: new Date().toISOString() } });
  if (!peopleSearch) throw new PlanLimitedError("Key works, but your Apollo plan (Free) doesn't include search through the API. Apollo is skipped as a data source until you upgrade to any paid plan and use a master API key. Other sources still work.");
  return "Connected. People search, company search and enrichment are available.";
}

/** A test outcome that is not a failure of the key: the account's plan limits what the API may do. */
export class PlanLimitedError extends Error {}
