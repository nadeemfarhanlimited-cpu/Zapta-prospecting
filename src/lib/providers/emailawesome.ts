import { randomBytes, timingSafeEqual } from "crypto";
import { q1 } from "../db";
import { getSecret, mergeIntegrationConfig, providerReady } from "../integrations";
import { providerFetch, ProviderError } from "./http";

// Email Awesome Validation API — https://developers.emailawesome.com/docs/validation-api
// Verification is asynchronous: POST creates a validation (PENDING); the result is POSTed to our callback when it is
// COMPLETE, and can also be read with GET /email_validation/{id}. UNKNOWN results are not charged.
const BASE = "https://api.emailawesome.com/api/validations/email_validation";

export type EaStatus = "PENDING" | "IN-PROGRESS" | "IN_PROGRESS" | "COMPLETE" | "FAILED";
export type EaValidation = { id: string; status: EaStatus; email_address: string; email_address_status: "VALID" | "INVALID" | "UNKNOWN" | "CATCH_ALL" };

export const EA_MAP: Record<string, "valid" | "invalid" | "unknown" | "catch_all"> = { VALID: "valid", INVALID: "invalid", UNKNOWN: "unknown", CATCH_ALL: "catch_all" };

async function call(path: string, init: RequestInit) {
  const r = await providerReady("emailawesome");
  if (!r.ready) throw new ProviderError("emailawesome", 0, r.reason ?? "not configured", false);
  const key = (await getSecret("emailawesome"))!;
  return (await providerFetch(`${BASE}${path}`, {
    ...init, headers: { "x-api-key": key, Accept: "application/json", "Content-Type": "application/json" },
  }, { provider: "emailawesome", perMinute: Number(r.config.per_minute ?? 60), retries: 2, timeoutMs: 20_000, redact: [key] })) as Record<string, unknown>;
}

/* ── Callback (webhook) secret, kept in the integration's config ── */
export async function eaHookToken(): Promise<string> {
  const row = await q1<{ config: Record<string, unknown> }>("select config from integrations where provider='emailawesome'");
  const cur = row?.config?.webhook_token as string | undefined;
  if (cur) return cur;
  const t = randomBytes(24).toString("base64url");
  await mergeIntegrationConfig("emailawesome", { webhook_token: t });
  return t;
}
export async function eaCheckToken(t: string | null) {
  if (!t) return false;
  const row = await q1<{ config: Record<string, unknown> }>("select config from integrations where provider='emailawesome'");
  const cur = row?.config?.webhook_token as string | undefined;
  if (!cur) return false;
  const a = Buffer.from(cur), b = Buffer.from(t);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Public address of this app, for the callback. Vercel sets VERCEL_PROJECT_PRODUCTION_URL; APP_URL overrides. */
export function appOrigin(): string | null {
  const u = process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : null);
  return u ? u.replace(/\/+$/, "") : null;
}

/** Starts a validation. Returns Email Awesome's id; the result arrives on the callback (or by polling eaGet). */
export async function eaSubmit(email: string): Promise<{ id: string; status: string; result: string | null }> {
  const origin = appOrigin();
  const token = await eaHookToken();
  const body: Record<string, unknown> = { email };
  if (origin) body.results_callback = { url: `${origin}/api/hooks/emailawesome?token=${token}`, method: "POST", headers: { "x-zapta-token": token } };
  const res = (await call("", { method: "POST", body: JSON.stringify(body) })) as Partial<EaValidation>;
  if (!res.id) throw new ProviderError("emailawesome", 200, `Email Awesome returned no validation id: ${JSON.stringify(res).slice(0, 200)}`, false);
  const done = res.status === "COMPLETE" && res.email_address_status ? EA_MAP[res.email_address_status] ?? null : null;
  return { id: String(res.id), status: String(res.status ?? "PENDING"), result: done };
}

export async function eaGet(id: string): Promise<Partial<EaValidation>> {
  return (await call(`/${encodeURIComponent(id)}`, { method: "GET" })) as Partial<EaValidation>;
}

/** Test: lists one past validation (free; no email is verified). */
export async function testEmailAwesome() {
  try {
    const res = await call(`?${new URLSearchParams({ page_number: "1", page_size: "1" })}`, { method: "GET" });
    const total = Number(res.total ?? 0);
    const origin = appOrigin();
    return `Connected. Email Awesome accepted the key (${total.toLocaleString()} validations on this account so far).${origin ? "" : " Note: the app's public address isn't known, so results will be collected by polling instead of the webhook."}`;
  } catch (e) {
    const m = (e as Error).message;
    if (/HTTP 40[13]/.test(m)) throw new Error("Email Awesome rejected this API key. Create one in Email Awesome → API keys and paste it again.");
    throw e;
  }
}
