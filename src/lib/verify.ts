import { q, q1 } from "./db";
import { providerReady } from "./integrations";
import { verifyEmail } from "./providers/millionverifier";
import { builtinCheck } from "./providers/emailcheck";
import { EA_MAP, eaGet, eaSubmit } from "./providers/emailawesome";
import { recordUsage } from "./providers/http";

/**
 * Verification waterfall, cheapest first. Each email stops at the first step that gives a clear answer:
 *   1. built-in check (free): bad format, a domain that can't receive mail, throwaway domains → invalid / disposable
 *   2. MillionVerifier: valid / invalid / disposable are final; catch_all / unknown go on
 *   3. Email Awesome (async, good at catch-all): result arrives by webhook or polling, then updates the contact
 * Every answer is cached (default 90 days), so the same email is never paid for twice.
 */
export type VerificationOutcome = { status: string; cached: boolean; provider: string | null; pending?: boolean };

const FINAL = ["valid", "invalid", "disposable"];

/** After an Email Awesome error (out of credits, outage) it is skipped for 5 minutes instead of failing every email. */
let eaPausedUntil = 0;
export let lastEaError: string | null = null;

export async function verifiersReady() {
  const [mv, ea] = await Promise.all([providerReady("millionverifier"), providerReady("emailawesome")]);
  return { millionverifier: mv.ready, emailawesome: ea.ready, any: mv.ready || ea.ready };
}

async function save(email: string, provider: string, result: string, providerResult: string | null, raw: unknown, code: number | null = null) {
  await q(`insert into email_verifications(email_normalized, provider, result, provider_result, provider_code, raw) values ($1,$2,$3,$4,$5,$6)`,
    [email, provider, result, providerResult, code, JSON.stringify(raw ?? {})]);
}

export async function verifyWithCache(emailNormalized: string, ttlDays = 90): Promise<VerificationOutcome> {
  const ready = await verifiersReady();
  const fresh = await q<{ result: string; provider: string }>(
    `select result, provider from email_verifications where email_normalized = $1 and result <> 'error'
       and verified_at > now() - make_interval(days => $2) order by verified_at desc`, [emailNormalized, ttlDays]);
  const final = fresh.find((r) => FINAL.includes(r.result));
  if (final) return { status: final.result, cached: true, provider: final.provider };
  const eaTried = fresh.find((r) => r.provider === "emailawesome");
  if (eaTried) return { status: eaTried.result, cached: true, provider: "emailawesome" }; // catch_all / unknown after the last step
  const mvSoft = fresh.find((r) => r.provider === "millionverifier");

  // 1. free built-in check (only once per email)
  if (!mvSoft && !fresh.some((r) => r.provider === "builtin")) {
    const b = await builtinCheck(emailNormalized);
    if (b.status !== "pass") { await save(emailNormalized, "builtin", b.status, b.reason, b); return { status: b.status, cached: false, provider: "builtin" }; }
  }

  // 2. MillionVerifier
  let soft: string | null = mvSoft?.result ?? null;
  if (!mvSoft && ready.millionverifier) {
    const r = await verifyEmail(emailNormalized);
    await save(emailNormalized, "millionverifier", r.result, r.providerResult, r.raw, r.providerCode);
    if (FINAL.includes(r.result) || r.result === "error") return { status: r.result, cached: false, provider: "millionverifier" };
    soft = r.result; // catch_all / unknown
  }

  // 3. Email Awesome (asynchronous)
  if (ready.emailawesome) {
    const pending = await q1<{ id: string }>(
      "select id from email_verification_jobs where provider='emailawesome' and email_normalized=$1 and status='pending' and created_at > now() - interval '2 days' limit 1", [emailNormalized]);
    if (!pending && Date.now() < eaPausedUntil) return soft ? { status: soft, cached: false, provider: "millionverifier" } : { status: "unverified", cached: false, provider: null };
    if (!pending) {
      let sub: Awaited<ReturnType<typeof eaSubmit>>;
      try { sub = await eaSubmit(emailNormalized); }
      catch (e) {
        eaPausedUntil = Date.now() + 5 * 60_000; lastEaError = (e as Error).message;
        return soft ? { status: soft, cached: false, provider: "millionverifier" } : { status: "unverified", cached: false, provider: null };
      }
      await q(`insert into email_verification_jobs(provider, provider_job_id, email_normalized, status, result, completed_at)
               values ('emailawesome',$1,$2,$3,$4,$5) on conflict (provider, provider_job_id) do nothing`,
        [sub.id, emailNormalized, sub.result ? "complete" : "pending", sub.result, sub.result ? new Date().toISOString() : null]);
      if (sub.result) { await finishEa(emailNormalized, sub.result, { id: sub.id }); return { status: sub.result, cached: false, provider: "emailawesome" }; }
    }
    return { status: soft ?? "unverified", cached: false, provider: "emailawesome", pending: true };
  }

  if (soft) return { status: soft, cached: false, provider: "millionverifier" };
  return { status: "unverified", cached: false, provider: null }; // only the free check ran: it can rule out, never confirm
}

/** Stores an Email Awesome result and updates every contact that has this email and isn't settled yet. */
async function finishEa(email: string, result: string, raw: unknown) {
  await save(email, "emailawesome", result, result.toUpperCase(), raw);
  await recordUsage("emailawesome", { credits: result === "unknown" ? 0 : 1 });
  await q(`update contacts set email_status=$2, email_verified_at=now(), updated_at=now()
           where email_normalized=$1 and email_status in ('unverified','catch_all','unknown','error')`, [email, result]);
}

/** Handles one Email Awesome result (from the webhook or a poll). Returns true when the job was settled now. */
export async function applyEaResult(v: { id?: string; status?: string; email_address?: string; email_address_status?: string }) {
  if (!v.id) return false;
  const job = await q1<{ id: string; email_normalized: string; status: string }>(
    "select id, email_normalized, status from email_verification_jobs where provider='emailawesome' and provider_job_id=$1", [v.id]);
  if (!job || job.status !== "pending") return false;
  if (v.status === "FAILED") {
    await q("update email_verification_jobs set status='failed', checked_at=now(), completed_at=now() where id=$1", [job.id]);
    return true;
  }
  if (v.status !== "COMPLETE" || !v.email_address_status) {
    await q("update email_verification_jobs set checked_at=now() where id=$1", [job.id]);
    return false;
  }
  const result = EA_MAP[v.email_address_status] ?? "unknown";
  const upd = await q("update email_verification_jobs set status='complete', result=$2, checked_at=now(), completed_at=now() where id=$1 and status='pending' returning id", [job.id, result]);
  if (!upd.length) return false; // webhook and poll raced: the other one already stored it
  await finishEa(job.email_normalized, result, v);
  return true;
}

/** Polls Email Awesome for results the webhook hasn't delivered (older than 1 minute). Pending > 2 days are given up. */
export async function pollEmailAwesome(budgetEnd: number, limit = 40) {
  await q("update email_verification_jobs set status='expired', completed_at=now() where status='pending' and created_at < now() - interval '2 days'");
  if (!(await providerReady("emailawesome")).ready) return { checked: 0, settled: 0 };
  const rows = await q<{ provider_job_id: string }>(
    `select provider_job_id from email_verification_jobs where provider='emailawesome' and status='pending' and created_at < now() - interval '1 minute'
       and (checked_at is null or checked_at < now() - interval '1 minute') order by checked_at nulls first, created_at limit $1`, [limit]);
  let checked = 0, settled = 0;
  for (const r of rows) {
    if (Date.now() > budgetEnd) break;
    checked++;
    try { if (await applyEaResult({ ...(await eaGet(r.provider_job_id)), id: r.provider_job_id })) settled++; }
    catch { await q("update email_verification_jobs set checked_at=now() where provider='emailawesome' and provider_job_id=$1", [r.provider_job_id]); }
  }
  return { checked, settled };
}

export async function applyVerification(contactId: string, status: string) {
  await q(
    `update contacts set email_status = $2, email_verified_at = case when $2 = 'unverified' then email_verified_at else now() end, updated_at = now() where id = $1`,
    [contactId, status],
  );
}
