import { getSecret, providerReady } from "../integrations";
import { providerFetch, recordUsage, ProviderError } from "./http";

// https://developer.millionverifier.com — single API v3
const BASE = "https://api.millionverifier.com/api/v3";
export type VerifyResult = "valid" | "invalid" | "catch_all" | "unknown" | "disposable" | "error";

const MAP: Record<string, VerifyResult> = { ok: "valid", catch_all: "catch_all", unknown: "unknown", disposable: "disposable", invalid: "invalid", error: "error" };

async function ctx() {
  const r = await providerReady("millionverifier");
  if (!r.ready) throw new ProviderError("millionverifier", 0, r.reason ?? "not configured", false);
  return { key: (await getSecret("millionverifier"))!, perMinute: Number(r.config.per_minute ?? 120) };
}

export async function verifyEmail(email: string) {
  const { key, perMinute } = await ctx();
  const url = `${BASE}/?${new URLSearchParams({ api: key, email, timeout: "20" })}`;
  const res = (await providerFetch(url, { method: "GET" }, { provider: "millionverifier", perMinute, timeoutMs: 40_000, redact: [key] })) as Record<string, unknown>;
  if (res.error) throw new ProviderError("millionverifier", 200, String(res.error), false);
  const providerResult = String(res.result ?? "error");
  await recordUsage("millionverifier", { credits: providerResult === "unknown" ? 0 : 1 });
  return { result: MAP[providerResult] ?? "error", providerResult, providerCode: Number(res.resultcode ?? 0) || null, raw: res };
}

export async function testMillionVerifier() {
  const { key, perMinute } = await ctx();
  const res = (await providerFetch(`${BASE}/credits?${new URLSearchParams({ api: key })}`, { method: "GET" }, { provider: "millionverifier", perMinute, redact: [key] })) as Record<string, unknown>;
  if (res.error) throw new Error(String(res.error));
  return `Connected. Credits remaining: ${res.credits ?? "?"}`;
}
