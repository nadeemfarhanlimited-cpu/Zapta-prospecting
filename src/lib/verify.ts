import { q, q1 } from "./db";
import { providerReady } from "./integrations";
import { verifyEmail } from "./providers/millionverifier";

/**
 * Provider-independent verification with a result cache.
 * A fresh cached result (default 90 days) is reused instead of spending credits again.
 */
export type VerificationOutcome = { status: string; cached: boolean; provider: string | null };

export async function verifyWithCache(emailNormalized: string, ttlDays = 90): Promise<VerificationOutcome> {
  const cached = await q1<{ result: string; provider: string }>(
    `select result, provider from email_verifications where email_normalized = $1 and result <> 'error'
       and verified_at > now() - make_interval(days => $2) order by verified_at desc limit 1`,
    [emailNormalized, ttlDays],
  );
  if (cached) return { status: cached.result, cached: true, provider: cached.provider };
  const ready = await providerReady("millionverifier");
  if (!ready.ready) return { status: "unverified", cached: false, provider: null };
  const r = await verifyEmail(emailNormalized);
  await q(
    `insert into email_verifications(email_normalized, provider, result, provider_result, provider_code, raw) values ($1,'millionverifier',$2,$3,$4,$5)`,
    [emailNormalized, r.result, r.providerResult, r.providerCode, JSON.stringify(r.raw)],
  );
  return { status: r.result, cached: false, provider: "millionverifier" };
}

export async function applyVerification(contactId: string, status: string) {
  await q(
    `update contacts set email_status = $2, email_verified_at = case when $2 = 'unverified' then email_verified_at else now() end, updated_at = now() where id = $1`,
    [contactId, status],
  );
}
