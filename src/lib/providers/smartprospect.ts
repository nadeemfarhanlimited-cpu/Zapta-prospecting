import { smartleadPlanError } from "./smartlead";
import type { IcpFilters } from "../icp/schema";
import { providerReady, smartProspectKey } from "../integrations";
import { providerFetch, recordUsage, ProviderError } from "./http";
import { spSearchBody } from "./smartprospect-params";

// SmartProspect (Smartlead's lead database) — https://api.smartlead.ai/api-reference/smart-prospect
// Uses the Smartlead API key. Contact search is free; find-emails charges 1 credit per Found+Valid email.
const BASE = "https://prospect-api.smartlead.ai/api/v1/search-email-leads";

export type SpContact = Record<string, unknown> & { id: string };

async function ctx() {
  const r = await providerReady("smartprospect");
  if (!r.ready) throw new ProviderError("smartprospect", 0, r.reason ?? "not configured", false);
  return { key: (await smartProspectKey())!, perMinute: Number(r.config.per_minute ?? 30) };
}

type Opts = { retries?: number; timeoutMs?: number };

async function post(path: string, body: unknown, o: Opts = {}) {
  const { key, perMinute } = await ctx();
  return (await providerFetch(`${BASE}${path}?${new URLSearchParams({ api_key: key })}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, { provider: "smartprospect", perMinute, redact: [key], retries: o.retries ?? 2, timeoutMs: o.timeoutMs ?? 25_000 })) as Record<string, unknown>;
}

async function get(path: string, params: Record<string, string>) {
  const { key, perMinute } = await ctx();
  return (await providerFetch(`${BASE}${path}?${new URLSearchParams({ ...params, api_key: key })}`, { method: "GET" },
    { provider: "smartprospect", perMinute, redact: [key], retries: 1, timeoutMs: 15_000 })) as Record<string, unknown>;
}

/* ── Value matching: SmartProspect only matches its own exact values (e.g. its industry list). ── */

const LOOKUP: Record<string, string> = { country: "/countries", state: "/states", city: "/cities", companyIndustry: "/industries", companySubIndustry: "/sub-industries" };
const lookupCache = new Map<string, string[]>();

/** Names SmartProspect offers for a search string (lookup endpoints are free). */
export async function spLookup(field: keyof typeof LOOKUP | string, search: string): Promise<string[]> {
  const k = `${field}|${search.toLowerCase()}`;
  if (lookupCache.has(k)) return lookupCache.get(k)!;
  const res = await get(LOOKUP[field], { search: search.slice(0, 255), limit: "25" });
  const rows = (Array.isArray(res.data) ? res.data : []) as Record<string, unknown>[];
  const names = rows.map((r) => {
    const named = Object.entries(r).find(([key, v]) => /name$/i.test(key) && typeof v === "string");
    return String(named?.[1] ?? Object.values(r).find((v) => typeof v === "string") ?? "").trim();
  }).filter(Boolean);
  lookupCache.set(k, names);
  return names;
}

function bestMatch(value: string, options: string[]): string | null {
  const v = value.toLowerCase().trim();
  return options.find((o) => o.toLowerCase() === v)
    ?? options.find((o) => o.toLowerCase().startsWith(v) || v.startsWith(o.toLowerCase()))
    ?? options.find((o) => o.toLowerCase().includes(v) || v.includes(o.toLowerCase()))
    ?? null;
}

/**
 * Replaces each location/industry value with SmartProspect's own spelling. Values with no match are dropped
 * (industries fall back to keywords) and reported in `notes`, so the search never silently returns 0 because of a spelling.
 */
export async function spResolveBody(body: Record<string, unknown>): Promise<{ body: Record<string, unknown>; notes: string[] }> {
  const out: Record<string, unknown> = { ...body }, notes: string[] = [];
  for (const field of Object.keys(LOOKUP)) {
    const vals = out[field];
    if (!Array.isArray(vals) || !vals.length) continue;
    const resolved: string[] = [], missing: string[] = [];
    for (const v of vals as string[]) {
      let options: string[] = [];
      try { options = await spLookup(field, v); } catch { resolved.push(v); continue; } // lookup unavailable: keep as typed
      if (!options.length && /\s/.test(v)) { try { options = await spLookup(field, v.split(/\s+/)[0]); } catch { /* keep going */ } }
      const m = bestMatch(v, options);
      if (m) { resolved.push(m); if (m !== v) notes.push(`${field}: "${v}" → SmartProspect's "${m}"`); } else missing.push(v);
    }
    if (resolved.length) out[field] = [...new Set(resolved)]; else delete out[field];
    if (missing.length) {
      const asKeywords = field === "companyIndustry" && !resolved.length; // only when no industry matched; otherwise it would narrow the search
      notes.push(`${field}: SmartProspect has no value matching ${missing.map((x) => `"${x}"`).join(", ")}${asKeywords ? " (searched as keywords instead)" : " (left out of the search; your ICP still applies afterwards)"}`);
      if (asKeywords) out.companyKeyword = [...new Set([...((out.companyKeyword as string[]) ?? []), ...missing])];
    }
  }
  return { body: out, notes };
}

/** If a search finds nothing, widen it one step at a time. Strict ICP rules are still applied to every contact afterwards. */
const WIDEN: { label: string; apply: (b: Record<string, unknown>) => Record<string, unknown> | null }[] = [
  { label: "industry searched as keywords", apply: (b) => (b.companyIndustry ? { ...omit(b, "companyIndustry"), companyKeyword: [...new Set([...((b.companyKeyword as string[]) ?? []), ...(b.companyIndustry as string[])])] } : null) },
  { label: "industry/keyword filter removed from the search", apply: (b) => (b.companyKeyword || b.companyIndustry ? omit(omit(b, "companyKeyword"), "companyIndustry") : null) },
  { label: "state/city filter removed from the search (country kept)", apply: (b) => (b.state || b.city ? omit(omit(b, "state"), "city") : null) },
];
function omit(b: Record<string, unknown>, k: string) { const c = { ...b }; delete c[k]; return c; }

export async function spSearchWiden(body: Record<string, unknown>) {
  let cur = body, steps: string[] = [];
  let r = await spSearchRaw(cur);
  for (const w of WIDEN) {
    if (r.total > 0) break;
    const next = w.apply(cur);
    if (!next) continue;
    cur = next; steps = [...steps, w.label];
    r = await spSearchRaw(cur);
  }
  return { ...r, body: cur, widened: steps };
}

export async function spSearchRaw(body: Record<string, unknown>) {
  const res = await post("/search-contacts", body);
  if (res.success === false) throw new ProviderError("smartprospect", 200, String(res.message ?? "search failed"), false);
  const data = (res.data ?? {}) as { list?: SpContact[]; total_count?: number };
  return { contacts: data.list ?? [], total: Number(data.total_count ?? 0) };
}

export async function spSearch(f: IcpFilters, scrollId: string | null, limit = 100, fixedBody?: Record<string, unknown>) {
  const base = fixedBody ?? spSearchBody(f, limit);
  const res = await post("/search-contacts", { ...base, limit, ...(scrollId ? { scroll_id: scrollId } : {}) });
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
  // A filtered query: an unfiltered whole-database count can take longer than the request limit.
  const res = await post("/search-contacts", { limit: 1, country: ["United States"], title: ["Owner"] }, { retries: 1, timeoutMs: 20_000 }).catch((e) => { throw smartleadPlanError(e); });
  if (res.success === false) throw new Error(String(res.message ?? "search failed"));
  const total = Number(((res.data ?? {}) as { total_count?: number }).total_count ?? 0);
  return `Connected. SmartProspect search works (${total.toLocaleString()} US contacts with "Owner" in the title). Email finding uses your SmartProspect credits.`;
}
