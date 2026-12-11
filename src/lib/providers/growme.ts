import { getSecret, providerReady } from "../integrations";
import { providerFetch, ProviderError } from "./http";

// Growme Organic API (from the account's API / Webhooks page): POST JSON with api_key to myapiconnect.com.
// Response formats are not publicly documented — the Test button shows the live response so mappings are confirmed, not guessed.
const BASE = "https://myapiconnect.com/api-product/incoming-webhook";
export const GROWME_ENDPOINTS = {
  "enrich-company": { field: "domain", label: "Enrich a company from its domain" },
  "convert-company-names": { field: "company_name", label: "Convert a company name to its domain" },
  "extract-emails-from-urls": { field: "url", label: "Extract emails, phones & socials from a website" },
} as const;
export type GrowmeEndpoint = keyof typeof GROWME_ENDPOINTS;

export async function callGrowme(endpoint: GrowmeEndpoint, value: string) {
  const r = await providerReady("growme");
  if (!r.ready) throw new ProviderError("growme", 0, r.reason ?? "not configured", false);
  const key = (await getSecret("growme"))!;
  return providerFetch(`${BASE}/${endpoint}`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ api_key: key, [GROWME_ENDPOINTS[endpoint].field]: value }),
  }, { provider: "growme", perMinute: Number(r.config.per_minute ?? 30), retries: 1, timeoutMs: 60_000, redact: [key] });
}

export async function testGrowme() {
  const res = (await callGrowme("enrich-company", "hubspot.com")) as Record<string, unknown>;
  const text = JSON.stringify(res);
  // Growme answers HTTP 200 even on failure; {"state": false, "event": "..."} means the request was rejected.
  if (res && res.state === false) throw new Error(`Growme rejected the request: ${String(res.event ?? text).slice(0, 300)}`);
  return `Connected. Live response from enrich-company (hubspot.com): ${text.slice(0, 600)}${text.length > 600 ? "…" : ""}`;
}

/* ── Gap filling. Growme's response format isn't published, so values are found by key name anywhere in the JSON
 *    (domain/website, phone, industry, employees, linkedin). Nothing is guessed: a value is used only when a key names it. */
function walk(v: unknown, out: Map<string, unknown>, depth = 0) {
  if (depth > 5 || v == null) return;
  if (Array.isArray(v)) { for (const x of v.slice(0, 5)) walk(x, out, depth + 1); return; }
  if (typeof v !== "object") return;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (x != null && typeof x !== "object" && String(x).trim() && !out.has(k.toLowerCase())) out.set(k.toLowerCase(), x);
    else walk(x, out, depth + 1);
  }
}
function pick(m: Map<string, unknown>, re: RegExp): string | null {
  for (const [k, v] of m) if (re.test(k)) { const s = String(v).trim(); if (s && s.toLowerCase() !== "null" && s !== "-") return s; }
  return null;
}
export type GrowmeFacts = { domain: string | null; phone: string | null; industry: string | null; employees: string | null; linkedin: string | null; emails: string[] };
export function growmeFacts(res: unknown): GrowmeFacts {
  const m = new Map<string, unknown>();
  walk(res, m);
  const emails = [...JSON.stringify(res ?? "").matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/g)].map((x) => x[0].toLowerCase());
  return {
    domain: pick(m, /^(domain|company_domain|website|company_website|url)$/),
    phone: pick(m, /^(phone|company_phone|phone_number|telephone|phones?)$/),
    industry: pick(m, /^(industry|company_industry|category)$/),
    employees: pick(m, /^(employees|employee_count|company_size|size|headcount|staff_count)$/),
    linkedin: pick(m, /linkedin/),
    emails: [...new Set(emails)].slice(0, 10),
  };
}
export const growmeOk = (res: unknown) => !(res && typeof res === "object" && (res as Record<string, unknown>).state === false);
