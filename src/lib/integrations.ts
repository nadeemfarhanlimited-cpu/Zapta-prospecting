import { q, q1 } from "./db";
import { decryptSecret } from "./crypto";

export type ProviderId = "apollo" | "growme" | "salesnav" | "smartlead" | "millionverifier" | "anthropic";

export const PROVIDERS: Record<ProviderId, { label: string; kind: string; envKey?: string; description: string; docs: string }> = {
  anthropic: { label: "Claude (Anthropic)", kind: "AI", envKey: "ANTHROPIC_API_KEY", description: "Interprets natural-language ICPs into structured filters.", docs: "https://docs.claude.com" },
  apollo: { label: "Apollo", kind: "Data source", envKey: "APOLLO_API_KEY", description: "Company search, people search, job postings and contact enrichment. People API Search needs a master API key.", docs: "https://docs.apollo.io" },
  growme: { label: "Growme Organic", kind: "Data source", envKey: "GROWME_API_KEY", description: "No public API documentation was found. Supported today through CSV import of Growme exports; API slot stays 'requires configuration' until Growme provides endpoint docs for your account.", docs: "https://www.growmeorganic.com" },
  salesnav: { label: "LinkedIn Sales Navigator", kind: "Data source", description: "Disabled. Only an authorized LinkedIn partner integration may be connected — no scraping, cookies or browser automation.", docs: "https://learn.microsoft.com/linkedin/sales/" },
  millionverifier: { label: "MillionVerifier", kind: "Email verification", envKey: "MILLIONVERIFIER_API_KEY", description: "Single-email verification API v3. Results are cached to avoid re-spending credits.", docs: "https://developer.millionverifier.com" },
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

/** A provider is usable when it has a secret and is not explicitly disabled. */
export async function providerReady(p: ProviderId): Promise<{ ready: boolean; reason?: string; config: Record<string, unknown> }> {
  if (p === "salesnav") return { ready: false, reason: "No authorized integration method configured", config: {} };
  const row = await q1<IntegrationRow>("select enabled, config, secret_ciphertext from integrations where provider = $1", [p]);
  if (row && !row.enabled && row.secret_ciphertext) return { ready: false, reason: "Disabled in Settings > Integrations", config: row.config };
  const secret = await getSecret(p);
  if (!secret) return { ready: false, reason: "API key not configured", config: row?.config ?? {} };
  if (row && !row.enabled) return { ready: false, reason: "Disabled in Settings > Integrations", config: row.config };
  return { ready: true, config: row?.config ?? {} };
}

export async function setIntegrationStatus(p: ProviderId, status: string, error: string | null) {
  await q(
    `insert into integrations(provider, status, last_error, last_tested_at) values ($1,$2,$3,now())
     on conflict (provider) do update set status = excluded.status, last_error = excluded.last_error, last_tested_at = now()`,
    [p, status, error],
  );
}
