import { getSecret, providerReady } from "../integrations";
import { providerFetch, ProviderError } from "./http";

// https://api.smartlead.ai — key passed as api_key query param
const BASE = "https://server.smartlead.ai/api/v1";
export const SMARTLEAD_BATCH = 100; // docs allow more per request; small batches keep failures contained

async function ctx() {
  const r = await providerReady("smartlead");
  if (!r.ready) throw new ProviderError("smartlead", 0, r.reason ?? "not configured", false);
  return { key: (await getSecret("smartlead"))!, perMinute: Number(r.config.per_minute ?? 30) };
}

export type SmartleadCampaign = { id: number; name: string; status?: string; created_at?: string };

export async function listCampaigns(): Promise<SmartleadCampaign[]> {
  const { key, perMinute } = await ctx();
  const res = await providerFetch(`${BASE}/campaigns?${new URLSearchParams({ api_key: key })}`, { method: "GET" }, { provider: "smartlead", perMinute, redact: [key] });
  const arr = Array.isArray(res) ? res : ((res as Record<string, unknown>).data as unknown[]) ?? [];
  return (arr as SmartleadCampaign[]).map((c) => ({ id: c.id, name: c.name, status: c.status, created_at: c.created_at }));
}

export type SmartleadLead = {
  email: string; first_name?: string; last_name?: string; phone_number?: string; company_name?: string; website?: string;
  location?: string; linkedin_profile?: string; company_url?: string; custom_fields?: Record<string, string>;
};

export async function addLeads(campaignId: string, leads: SmartleadLead[]) {
  const { key, perMinute } = await ctx();
  return (await providerFetch(`${BASE}/campaigns/${encodeURIComponent(campaignId)}/leads?${new URLSearchParams({ api_key: key })}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lead_list: leads,
      // respect Smartlead's own block/unsubscribe/duplicate protections
      settings: { ignore_global_block_list: false, ignore_unsubscribe_list: false, ignore_duplicate_leads_in_other_campaign: false, ignore_community_bounce_list: false },
    }),
  }, { provider: "smartlead", perMinute, retries: 2, redact: [key] })) as Record<string, unknown>;
}

/** Smartlead answers 401 "Plan expired!" when the subscription lapses; that is not a bad key. */
export function smartleadPlanError(e: unknown): Error {
  const m = (e as Error)?.message ?? String(e);
  if (/plan expired/i.test(m)) return new Error("Your Smartlead plan has expired. Renew it in Smartlead (Settings → Billing). SmartProspect search and the Smartlead handoff both stop until then; the key itself is fine.");
  if (/HTTP 401/.test(m)) return new Error("Smartlead rejected this API key. Copy it again from Smartlead → Settings → API key.");
  return e as Error;
}

export async function testSmartlead() {
  const c = await listCampaigns().catch((e) => { throw smartleadPlanError(e); });
  return `Connected. ${c.length} campaign(s) visible.`;
}
