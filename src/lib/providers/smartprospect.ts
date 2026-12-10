import { smartleadPlanError } from "./smartlead";
import type { IcpFilters } from "../icp/schema";
import { getSecret, providerReady } from "../integrations";
import { providerFetch, recordUsage, ProviderError } from "./http";
import { spSearchBody } from "./smartprospect-params";

// SmartProspect (Smartlead's lead database) — https://api.smartlead.ai/api-reference/smart-prospect
// Uses the Smartlead API key. Contact search is free; find-emails charges 1 credit per Found+Valid email.
const BASE = "https://prospect-api.smartlead.ai/api/v1/search-email-leads";

export type SpContact = Record<string, unknown> & { id: string };

async function ctx() {
  const r = await providerReady("smartprospect");
  if (!r.ready) throw new ProviderError("smartprospect", 0, r.reason ?? "not configured", false);
  return { key: (await getSecret("smartlead"))!, perMinute: Number(r.config.per_minute ?? 30) };
}

async function post(path: string, body: unknown) {
  const { key, perMinute } = await ctx();
  return (await providerFetch(`${BASE}${path}?${new URLSearchParams({ api_key: key })}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, { provider: "smartprospect", perMinute, redact: [key] })) as Record<string, unknown>;
}

export async function spSearchRaw(body: Record<string, unknown>) {
  const res = await post("/search-contacts", body);
  if (res.success === false) throw new ProviderError("smartprospect", 200, String(res.message ?? "search failed"), false);
  const data = (res.data ?? {}) as { list?: SpContact[]; total_count?: number };
  return { contacts: data.list ?? [], total: Number(data.total_count ?? 0) };
}

export async function spSearch(f: IcpFilters, scrollId: string | null, limit = 100) {
  const res = await post("/search-contacts", spSearchBody(f, limit, scrollId));
  if (res.success === false) throw new ProviderError("smartprospect", 200, String(res.message ?? "search failed"), false);
  const data = (res.data ?? {}) as { list?: SpContact[]; scroll_id?: string; total_count?: number };
  return { contacts: (data.list ?? []).filter((c) => c?.id), scrollId: data.scroll_id ?? null, total: Number(data.total_count ?? 0) };
}

export type SpEmailResult = { firstName: string; lastName: string; companyDomain: string; email_id: string; status: string; verification_status: string; source: string };

/** Max 10 contacts per call. Charged only for Found + Valid emails. */
export async function spFindEmails(contacts: { firstName: string; lastName: string; companyDomain: string }[]) {
  if (contacts.length > 10) throw new Error("find-emails accepts at most 10 contacts per call");
  const res = await post("/search-contacts/find-emails", { contacts });
  if (res.success === false) throw new ProviderError("smartprospect", 200, String(res.message ?? "find-emails failed"), false);
  const results = (res.data as SpEmailResult[]) ?? [];
  await recordUsage("smartprospect", { credits: Number(res.credits_used ?? results.filter((r) => r.status === "Found" && r.verification_status === "Valid").length) });
  return { results, creditsRemaining: res.credits_remaining == null ? null : Number(res.credits_remaining) };
}

export async function testSmartProspect() {
  const res = await post("/search-contacts", { limit: 1 }).catch((e) => { throw smartleadPlanError(e); });
  if (res.success === false) throw new Error(String(res.message ?? "search failed"));
  const total = Number(((res.data ?? {}) as { total_count?: number }).total_count ?? 0);
  return `Connected. SmartProspect search works (database reports ${total.toLocaleString()} contacts). Email finding uses your SmartProspect credits.`;
}
