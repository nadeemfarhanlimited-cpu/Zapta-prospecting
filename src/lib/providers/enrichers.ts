// Email / phone enrichment for records already in the database. Each provider takes what we know about a person
// (name, company domain, LinkedIn URL, Apollo id) and returns an email and/or a phone when it finds one.
// Providers are tried one after another (a waterfall); a provider is never asked twice about the same person.
import { getSecret, providerReady, type ProviderId } from "../integrations";
import { providerFetch, recordUsage, ProviderError, sleep } from "./http";
import { normEmail, normPhone } from "../normalize";

export type EnrichInput = { first_name: string | null; last_name: string | null; domain: string | null; company: string | null; linkedin_url: string | null; apollo_id: string | null; title: string | null };
export type EnrichOutput = { email: string | null; email_status: "valid" | null; phone: string | null };
export type EnricherId = Extract<ProviderId, "apollo" | "prospeo" | "contactout" | "snov">;

export const ENRICHERS: Record<EnricherId, { label: string; email: boolean; phone: boolean; batch: number; note: string }> = {
  prospeo: { label: "Prospeo", email: true, phone: true, batch: 1, note: "1 credit per email · 10 per mobile" },
  contactout: { label: "ContactOut", email: true, phone: true, batch: 1, note: "1 credit per email · 1 per phone" },
  snov: { label: "Snov.io", email: true, phone: false, batch: 10, note: "1 credit per email · emails only" },
  apollo: { label: "Apollo", email: true, phone: false, batch: 1, note: "Apollo credits per email · emails only" },
};

const none: EnrichOutput = { email: null, email_status: null, phone: null };
const canMatch = (p: EnrichInput) => !!(p.linkedin_url || (p.first_name && p.last_name && (p.domain || p.company)));

async function key(p: ProviderId) {
  const r = await providerReady(p);
  if (!r.ready) throw new ProviderError(p, 0, r.reason ?? "not configured", false);
  return { key: (await getSecret(p))!, perMinute: Number(r.config.per_minute ?? 60) };
}

/* ───────── Prospeo — https://prospeo.io/api-docs/enrich-person ───────── */
async function prospeoCall(path: string, body: unknown) {
  const { key: k, perMinute } = await key("prospeo");
  return providerFetch(`https://api.prospeo.io${path}`, {
    method: "POST", headers: { "X-KEY": k, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, { provider: "prospeo", perMinute, redact: [k], retries: 2 }).catch((e) => {
    // "no match" comes back as HTTP 400 with error_code NO_MATCH: not an error for us
    if (e instanceof ProviderError && /NO_MATCH|NOT_FOUND|no result/i.test(e.message)) return { error: true, error_code: "NO_MATCH" };
    throw e;
  }) as Promise<Record<string, unknown>>;
}
export async function prospeoEnrich(p: EnrichInput, wantPhone: boolean): Promise<EnrichOutput> {
  if (!canMatch(p)) return none;
  const data: Record<string, string> = {};
  if (p.linkedin_url) data.linkedin_url = p.linkedin_url;
  if (p.first_name) data.first_name = p.first_name;
  if (p.last_name) data.last_name = p.last_name;
  if (p.domain) data.company_website = p.domain;
  else if (p.company) data.company_name = p.company;
  const res = await prospeoCall("/enrich-person", { only_verified_email: !wantPhone, enrich_mobile: wantPhone, data });
  if (res.error) return none;
  const person = (res.person ?? {}) as Record<string, unknown>;
  const em = (person.email ?? {}) as Record<string, unknown>;
  const mob = (person.mobile ?? {}) as Record<string, unknown>;
  const email = normEmail(typeof em === "string" ? em : em.email);
  const verified = typeof em === "object" && /verified|valid/i.test(String(em.status ?? ""));
  const phone = normPhone(typeof mob === "string" ? mob : mob.mobile ?? mob.mobile_international ?? mob.number);
  if (!res.free_enrichment) await recordUsage("prospeo", { credits: phone ? 10 : email ? 1 : 0 });
  return { email, email_status: email && verified ? "valid" : null, phone };
}
export async function testProspeo() {
  const res = await prospeoCall("/account-information", {});
  if (res.error) throw new Error(`Prospeo rejected the key: ${JSON.stringify(res).slice(0, 200)}`);
  const r = (res.response ?? {}) as Record<string, unknown>;
  return `Connected. Credits remaining: ${r.remaining_credits ?? "?"}${r.current_plan ? ` (plan: ${r.current_plan})` : ""}.`;
}

/* ───────── ContactOut — https://api.contactout.com ───────── */
async function contactoutCall(path: string, init: { method: "GET" | "POST"; body?: unknown }) {
  const { key: k, perMinute } = await key("contactout");
  return providerFetch(`https://api.contactout.com${path}`, {
    method: init.method, headers: { token: k, authorization: "basic", "Content-Type": "application/json", Accept: "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  }, { provider: "contactout", perMinute, redact: [k], retries: 2 }).catch((e) => {
    if (e instanceof ProviderError && e.status === 404) return { status_code: 404 };
    throw e;
  }) as Promise<Record<string, unknown>>;
}
const first = (v: unknown) => (Array.isArray(v) ? v.find((x) => typeof x === "string" && x) : typeof v === "string" ? v : null) as string | null;
export async function contactoutEnrich(p: EnrichInput, wantPhone: boolean): Promise<EnrichOutput> {
  if (!canMatch(p)) return none;
  const include = ["work_email", ...(wantPhone ? ["phone"] : [])];
  const body: Record<string, unknown> = { include };
  if (p.linkedin_url) body.linkedin_url = p.linkedin_url;
  else {
    body.first_name = p.first_name; body.last_name = p.last_name;
    if (p.domain) body.company_domain = [p.domain];
    if (p.company) body.company = [p.company];
    if (p.title) body.job_title = p.title;
  }
  const res = await contactoutCall("/v1/people/enrich", { method: "POST", body });
  const prof = res.profile as Record<string, unknown> | unknown[] | undefined;
  if (!prof || Array.isArray(prof)) return none;
  const email = normEmail(first(prof.work_email) ?? first(prof.workEmail) ?? first(prof.email));
  const statusMap = (prof.work_email_status ?? {}) as Record<string, string>;
  const verified = !!email && /verified|valid/i.test(String(statusMap[email] ?? Object.values(statusMap)[0] ?? ""));
  const phone = wantPhone ? normPhone(first(prof.phone)) : null;
  await recordUsage("contactout", { credits: (email ? 1 : 0) + (phone ? 1 : 0) });
  return { email, email_status: verified ? "valid" : null, phone };
}
export async function testContactOut() {
  // Asking without "include" returns no contact details, so this costs no credits.
  const res = await contactoutCall("/v1/people/enrich", { method: "POST", body: { linkedin_url: "https://www.linkedin.com/in/williamhgates", include: [] } });
  if (res.status_code && Number(res.status_code) >= 400 && Number(res.status_code) !== 404) throw new Error(`ContactOut answered ${JSON.stringify(res).slice(0, 200)}`);
  return "Connected. The token works (test lookup used no credits).";
}

/* ───────── Snov.io — https://snov.io/api ───────── */
let snovToken: { token: string; until: number; key: string } | null = null;
async function snovAuth() {
  const { key: k, perMinute } = await key("snov");
  const [id, secret] = k.includes(":") ? k.split(":", 2) : [k, ""];
  if (!secret) throw new ProviderError("snov", 0, "Paste the Snov.io key as client_id:client_secret", false);
  if (snovToken && snovToken.key === k && snovToken.until > Date.now() + 60_000) return { token: snovToken.token, perMinute, k };
  const res = (await providerFetch("https://api.snov.io/v1/oauth/access_token", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
  }, { provider: "snov", perMinute, redact: [id, secret], retries: 1 })) as Record<string, unknown>;
  if (!res.access_token) throw new ProviderError("snov", 401, "Snov.io rejected the client_id / client_secret", false);
  snovToken = { token: String(res.access_token), until: Date.now() + Number(res.expires_in ?? 3600) * 1000, key: k };
  return { token: snovToken.token, perMinute, k };
}
async function snovCall(path: string, method: "GET" | "POST", body?: unknown) {
  const { token, perMinute, k } = await snovAuth();
  return providerFetch(`https://api.snov.io${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  }, { provider: "snov", perMinute, redact: [k, token], retries: 2 }) as Promise<Record<string, unknown>>;
}
/** Up to 10 people per call (name + domain). Snov works asynchronously: start a task, then poll for its result. */
export async function snovEnrichBatch(ps: EnrichInput[]): Promise<EnrichOutput[]> {
  const rows = ps.map((p) => (p.first_name && p.last_name && p.domain ? { first_name: p.first_name, last_name: p.last_name, domain: p.domain } : null));
  const send = rows.filter((r): r is NonNullable<typeof r> => !!r);
  if (!send.length) return ps.map(() => none);
  const start = await snovCall("/v2/emails-by-domain-by-name/start", "POST", { rows: send });
  const hash = ((start.data ?? {}) as Record<string, unknown>).task_hash ?? (start.meta as Record<string, unknown> | undefined)?.task_hash;
  if (!hash) throw new ProviderError("snov", 200, `Snov.io did not start the search: ${JSON.stringify(start).slice(0, 200)}`, false);
  let res: Record<string, unknown> = {};
  for (let i = 0; i < 20; i++) {
    await sleep(i < 3 ? 2000 : 4000);
    res = await snovCall(`/v2/emails-by-domain-by-name/result?task_hash=${encodeURIComponent(String(hash))}`, "GET");
    if (res.status === "not_enough_credits") throw new ProviderError("snov", 402, "Snov.io: not enough credits", false);
    if (res.status !== "in_progress") break;
  }
  const data = (res.data ?? []) as { people?: string; result?: { email?: string; smtp_status?: string }[] }[];
  let credits = 0;
  const out = ps.map((p) => {
    if (!p.first_name || !p.last_name || !p.domain) return none;
    const full = `${p.first_name} ${p.last_name}`.toLowerCase();
    const hit = data.find((d) => String(d.people ?? "").toLowerCase() === full) ?? (send.length === 1 ? data[0] : undefined);
    const best = (hit?.result ?? []).find((r) => r.smtp_status === "valid") ?? (hit?.result ?? []).find((r) => r.email && r.smtp_status !== "not_valid");
    const email = normEmail(best?.email);
    if (email) credits++;
    return { email, email_status: email && best?.smtp_status === "valid" ? "valid" as const : null, phone: null };
  });
  await recordUsage("snov", { credits });
  return out;
}
export async function testSnov() {
  const res = await snovCall("/v1/get-balance", "GET");
  const d = (res.data ?? res) as Record<string, unknown>;
  return `Connected. Credits remaining: ${d.balance ?? "?"}.`;
}

/* ───────── Apollo People Enrichment — https://docs.apollo.io/reference/people-enrichment ───────── */
export async function apolloEnrich(p: EnrichInput): Promise<EnrichOutput> {
  if (!p.apollo_id && !canMatch(p)) return none;
  const { key: k, perMinute } = await key("apollo");
  const params = new URLSearchParams({ reveal_personal_emails: "false", reveal_phone_number: "false" });
  if (p.apollo_id) params.set("id", p.apollo_id);
  if (p.linkedin_url) params.set("linkedin_url", p.linkedin_url);
  if (p.first_name) params.set("first_name", p.first_name);
  if (p.last_name) params.set("last_name", p.last_name);
  if (p.domain) params.set("domain", p.domain);
  else if (p.company) params.set("organization_name", p.company);
  const res = (await providerFetch(`https://api.apollo.io/api/v1/people/match?${params}`, {
    method: "POST", headers: { "x-api-key": k, "Content-Type": "application/json", "Cache-Control": "no-cache", Accept: "application/json" },
  }, { provider: "apollo", perMinute: Math.min(perMinute, 40), redact: [k], retries: 2 })) as Record<string, unknown>;
  const person = (res.person ?? {}) as Record<string, unknown>;
  const email = normEmail(person.email);
  const real = email && !/email_not_unlocked|domain\.com$/i.test(email) ? email : null;
  await recordUsage("apollo", { credits: Number(res.credits_consumed ?? (real ? 1 : 0)) });
  return { email: real, email_status: real && person.email_status === "verified" ? "valid" : null, phone: null };
}

/** One person through one provider. */
export async function enrichOne(provider: EnricherId, p: EnrichInput, wantPhone: boolean): Promise<EnrichOutput> {
  if (provider === "prospeo") return prospeoEnrich(p, wantPhone);
  if (provider === "contactout") return contactoutEnrich(p, wantPhone);
  if (provider === "apollo") return apolloEnrich(p);
  return (await snovEnrichBatch([p]))[0];
}
