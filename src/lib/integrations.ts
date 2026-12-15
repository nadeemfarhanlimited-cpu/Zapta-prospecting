import { q, q1 } from "./db";
import { decryptSecret } from "./crypto";

export type ProviderId = "apollo" | "smartprospect" | "instantly" | "growme" | "salesnav" | "smartlead" | "millionverifier" | "emailawesome" | "anthropic" | "openai" | "gemini" | "prospeo" | "contactout" | "snov";

export const PROVIDERS: Record<ProviderId, { label: string; kind: string; envKey?: string; description: string; docs: string }> = {
  anthropic: { label: "Claude (Anthropic)", kind: "AI", envKey: "ANTHROPIC_API_KEY", description: "Interprets natural-language ICPs into structured filters. Used first when it works; otherwise ICP Studio falls back to GPT or Gemini.", docs: "https://platform.claude.com/settings/keys" },
  openai: { label: "ChatGPT (OpenAI)", kind: "AI", envKey: "OPENAI_API_KEY", description: "Alternative ICP interpreter. Paste an OpenAI API key (platform.openai.com → API keys). Model is optional (default gpt-4.1-mini).", docs: "https://platform.openai.com/api-keys" },
  gemini: { label: "Gemini (Google)", kind: "AI", envKey: "GEMINI_API_KEY", description: "Alternative ICP interpreter with a free tier. Create a key at Google AI Studio (aistudio.google.com → Get API key). Model is optional (default gemini-2.5-flash).", docs: "https://aistudio.google.com/app/apikey" },
  apollo: { label: "Apollo", kind: "Data source", envKey: "APOLLO_API_KEY", description: "Company search, people search, job postings and contact enrichment. People API Search needs a master API key.", docs: "https://docs.apollo.io" },
  smartprospect: { label: "SmartProspect (Smartlead)", kind: "Data source", description: "Smartlead's lead database. Paste a key here to use a separate account for searching and email finding (handy when you switch accounts as credits run out); campaign sending keeps using the Smartlead key. Leave it empty to use the Smartlead key. Contact search is free; finding a verified email costs 1 SmartProspect credit (only when a valid email is found).", docs: "https://api.smartlead.ai/api-reference/smart-prospect" },
  instantly: { label: "Instantly SuperSearch", kind: "Data source", envKey: "INSTANTLY_API_KEY", description: "Instantly's lead database (SuperSearch). Used in Search Builder to preview and compare leads against other sources. Use an API v2 key from Instantly → Settings → Integrations → API keys with SuperSearch scope (supersearch_enrichments:read or all:read).", docs: "https://developer.instantly.ai/api-reference/supersearchenrichment/preview-leads-from-supersearch" },
  growme: { label: "Growme Organic", kind: "Enrichment", envKey: "GROWME_API_KEY", description: "Growme API (myapiconnect.com): company enrichment by domain, company name → domain, and email/phone extraction from websites. Paste the api_key from Growme → API / Webhooks. Use Test to see the live response. CSV import of Growme exports also works.", docs: "https://www.growmeorganic.com" },
  prospeo: { label: "Prospeo", kind: "Enrichment", envKey: "PROSPEO_API_KEY", description: "Finds verified work emails and mobile numbers for records you already have (name + company website, or LinkedIn URL). 1 credit per email found, 10 per mobile. Nothing is charged when no match is found. Paste the key from app.prospeo.io → API.", docs: "https://prospeo.io/api-docs/enrich-person" },
  contactout: { label: "ContactOut", kind: "Enrichment", envKey: "CONTACTOUT_API_KEY", description: "Finds work emails and phone numbers from a LinkedIn URL, or from name + company. 1 email credit per email found, 1 phone credit per phone found. Paste the API token ContactOut gave you.", docs: "https://api.contactout.com" },
  snov: { label: "Snov.io", kind: "Enrichment", envKey: "SNOV_API_KEY", description: "Finds emails from name + company domain (no phones). 1 credit per email found. Paste as client_id:client_secret (both from app.snov.io/account/api).", docs: "https://snov.io/api" },
  salesnav: { label: "LinkedIn Sales Navigator", kind: "Data source", description: "Disabled. Only an authorized LinkedIn partner integration may be connected — no scraping, cookies or browser automation.", docs: "https://learn.microsoft.com/linkedin/sales/" },
  millionverifier: { label: "MillionVerifier", kind: "Email verification", envKey: "MILLIONVERIFIER_API_KEY", description: "Step 2 of verification (after the free built-in check). Clear answers (valid / invalid) are final; catch-all and unknown go on to Email Awesome when it is connected. Results are cached to avoid re-spending credits.", docs: "https://developer.millionverifier.com" },
  emailawesome: { label: "Email Awesome", kind: "Email verification", envKey: "EMAILAWESOME_API_KEY", description: "Step 3 of verification: checks the catch-all and unknown emails MillionVerifier can't settle (or every email that passes the free check, when MillionVerifier isn't connected). Unknown results cost no credits. Results arrive by webhook within minutes. Create a key in Email Awesome → API keys.", docs: "https://developers.emailawesome.com/docs/validation-api" },
  smartlead: { label: "Smartlead", kind: "Campaign handoff", envKey: "SMARTLEAD_API_KEY", description: "Lists campaigns and pushes approved leads in batches.", docs: "https://api.smartlead.ai" },
};

export type IntegrationRow = {
  provider: ProviderId;
  enabled: boolean;
  config: Record<string, unknown>;
  secret_ciphertext: string | null;
  status: string;
  last_tested_at: string | null;
  last_error: string | null;
};

export async function listIntegrations(): Promise<IntegrationRow[]> {
  return q<IntegrationRow>("select provider, enabled, config, secret_ciphertext, status, last_tested_at, last_error from integrations");
}

/** Returns the secret for a provider (DB first, then env fallback), or null. Server-only. */
export async function getSecret(p: ProviderId): Promise<string | null> {
  const row = await q1<IntegrationRow>("select secret_ciphertext from integrations where provider = $1", [p]);
  if (row?.secret_ciphertext) return decryptSecret(row.secret_ciphertext);
  const envKey = PROVIDERS[p].envKey;
  return envKey ? process.env[envKey] ?? null : null;
}

/** SmartProspect's own key when one is saved (e.g. a separate account for data), otherwise the Smartlead key. */
export async function smartProspectKey(): Promise<string | null> {
  return (await getSecret("smartprospect")) ?? (await getSecret("smartlead"));
}

/** A provider is usable when it has a secret and is not explicitly disabled. */
export async function providerReady(p: ProviderId): Promise<{ ready: boolean; reason?: string; config: Record<string, unknown> }> {
  if (p === "salesnav") return { ready: false, reason: "No authorized integration method configured", config: {} };
  if (p === "smartprospect") {
    const own = await q1<IntegrationRow>("select enabled, config from integrations where provider = 'smartprospect'");
    if (own && !own.enabled) return { ready: false, reason: "Disabled in Settings > Integrations", config: own.config };
    const key = await smartProspectKey();
    return key ? { ready: true, config: own?.config ?? {} } : { ready: false, reason: "Add a SmartProspect key here, or your Smartlead API key", config: own?.config ?? {} };
  }
  const row = await q1<IntegrationRow>("select enabled, config, secret_ciphertext from integrations where provider = $1", [p]);
  if (row && !row.enabled && row.secret_ciphertext) return { ready: false, reason: "Disabled in Settings > Integrations", config: row.config };
  const secret = await getSecret(p);
  if (!secret) return { ready: false, reason: "API key not configured", config: row?.config ?? {} };
  if (row && !row.enabled) return { ready: false, reason: "Disabled in Settings > Integrations", config: row.config };
  return { ready: true, config: row?.config ?? {} };
}

export async function setIntegrationStatus(p: ProviderId, status: string, error: string | null) {
  await q(
    `insert into integrations(provider, enabled, status, last_error, last_tested_at) values ($1,true,$2,$3,now())
     on conflict (provider) do update set status = excluded.status, last_error = excluded.last_error, last_tested_at = now()`,
    [p, status, error],
  );
}

/** Shallow-merge keys into an integration's config (creates the row if missing). */
export async function mergeIntegrationConfig(p: ProviderId, patch: Record<string, unknown>) {
  await q(
    `insert into integrations(provider, enabled, config) values ($1, true, $2::jsonb)
     on conflict (provider) do update set config = integrations.config || excluded.config`,
    [p, JSON.stringify(patch)],
  );
}

/** Whether a provider can be used to SEARCH (Apollo's Free plan blocks API search even with a valid key). */
export async function searchReady(p: ProviderId): Promise<{ ready: boolean; reason?: string }> {
  const r = await providerReady(p);
  if (!r.ready) return { ready: false, reason: r.reason };
  const caps = (r.config.capabilities ?? {}) as { people_search?: boolean };
  const row = p === "apollo" ? await q1<{ status: string; last_error: string | null }>("select status, last_error from integrations where provider = 'apollo'") : null;
  const blockedByError = row?.status === "error" && /Free plan|API_INACCESSIBLE/i.test(row.last_error ?? "");
  if (p === "apollo" && (caps.people_search === false || blockedByError)) return { ready: false, reason: "Free plan: Apollo blocks API search. Needs a paid plan + master key" };
  return { ready: true };
}
