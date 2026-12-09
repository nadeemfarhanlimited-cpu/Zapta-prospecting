import { q, q1 } from "../db";

export class ProviderError extends Error {
  constructor(public provider: string, public status: number, message: string, public retryable: boolean) {
    super(`${provider}: ${message}`);
  }
}

export async function recordUsage(provider: string, d: { calls?: number; errors?: number; credits?: number }) {
  try {
    await q(
      `insert into api_usage(provider, day, calls, errors, credits) values ($1, current_date, $2, $3, $4)
       on conflict (provider, day) do update set calls = api_usage.calls + excluded.calls,
         errors = api_usage.errors + excluded.errors, credits = api_usage.credits + excluded.credits`,
      [provider, d.calls ?? 0, d.errors ?? 0, d.credits ?? 0],
    );
  } catch (e) {
    console.warn("usage tracking failed", e);
  }
}

/**
 * Cross-worker rate limiter: one-minute windows stored in Postgres.
 * Waits (sleeping) until a slot is free rather than exceeding the provider limit.
 */
export async function takeRateSlot(provider: string, perMinute: number, maxWaitMs = 65_000) {
  const start = Date.now();
  for (;;) {
    const row = await q1<{ count: number }>(
      `insert into rate_windows(provider, window_start, count) values ($1, date_trunc('minute', now()), 1)
       on conflict (provider, window_start) do update set count = rate_windows.count + 1
       where rate_windows.count < $2
       returning count`,
      [provider, perMinute],
    );
    if (row) return;
    if (Date.now() - start > maxWaitMs) throw new ProviderError(provider, 429, "local rate limit wait exceeded", true);
    const msToNextMinute = 60_000 - (Date.now() % 60_000) + 50;
    await sleep(Math.min(msToNextMinute, 5_000));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type FetchOpts = {
  provider: string;
  perMinute: number;
  retries?: number;
  timeoutMs?: number;
  /** Strings to redact from error messages/logs (API keys). */
  redact?: string[];
};

/** fetch + rate limiting + exponential backoff with jitter on 429/5xx/network errors. */
export async function providerFetch(url: string, init: RequestInit, o: FetchOpts): Promise<unknown> {
  const retries = o.retries ?? 4;
  const clean = (s: string) => (o.redact ?? []).reduce((acc, r) => (r ? acc.split(r).join("***") : acc), s);
  let attempt = 0;
  for (;;) {
    await takeRateSlot(o.provider, o.perMinute);
    let status = 0;
    let body = "";
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(o.timeoutMs ?? 30_000) });
      status = res.status;
      body = await res.text();
      await recordUsage(o.provider, { calls: 1, errors: res.ok ? 0 : 1 });
      if (res.ok) return body ? JSON.parse(body) : {};
      const retryable = status === 429 || status >= 500;
      if (!retryable || attempt >= retries) {
        throw new ProviderError(o.provider, status, clean(`HTTP ${status}: ${body.slice(0, 300)}`), retryable);
      }
      const ra = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : backoff(attempt));
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      await recordUsage(o.provider, { calls: 1, errors: 1 });
      if (attempt >= retries) throw new ProviderError(o.provider, status, clean(`network error: ${(e as Error).message}`), true);
      await sleep(backoff(attempt));
    }
    attempt++;
  }
}

export function backoff(attempt: number) {
  return Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 400);
}
