import type { IcpFilters } from "../icp/schema";
import { companySearchParams, peopleSearchParams } from "./apollo-params";
export { apolloLocations, companySearchParams, peopleSearchParams, peopleSearchPasses } from "./apollo-params";
import { getSecret, providerReady } from "../integrations";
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

export async function testApollo(): Promise<string> {
  const res = await call("/auth/health", "GET", {});
  if (res.is_logged_in === false) throw new Error("API key rejected");
  // People API Search needs a master key; probe it with a 1-row search so missing permission surfaces now.
  try {
    await call("/mixed_people/api_search", "POST", { per_page: 1, page: 1, person_titles: ["owner"] });
  } catch (e) {
    throw new Error(`Key accepted, but searching is blocked: ${(e as Error).message}. Searching needs a paid Apollo plan and a master API key.`);
  }
  return "Connected. Company search, people search and enrichment available.";
}
