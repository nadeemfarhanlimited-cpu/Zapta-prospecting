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
