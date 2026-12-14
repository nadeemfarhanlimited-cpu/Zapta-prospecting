import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
import { applyVerification, pollEmailAwesome, verifiersReady, verifyWithCache } from "@/lib/verify";
export const maxDuration = 300;

/**
 * Verifies emails through the waterfall (free check → MillionVerifier → Email Awesome).
 * Body: { ids: [...] } for selected contacts, or { all_unverified: true } to work through every unchecked email
 * (about 4 minutes per call; the response says how many are left, so the caller repeats until 0).
 */
export const POST = handler("operator", async (req) => {
  const b = (await req.json()) as { ids?: string[]; all_unverified?: boolean };
  if (!(await verifiersReady()).any) throw new Error("No email verifier is connected. Add a MillionVerifier or Email Awesome API key in Source Integrations.");
  const end = Date.now() + 240_000;
  const pendingFilter = "and not exists (select 1 from email_verification_jobs j where j.email_normalized=c.email_normalized and j.status='pending')";
  let rows: { id: string; email_normalized: string | null }[];
  if (b.all_unverified) {
    rows = await q(`select c.id, c.email_normalized from contacts c where c.email_normalized is not null and c.email_status='unverified' ${pendingFilter} order by c.created_at desc limit 1500`);
  } else {
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 200) throw new Error("Send 1–200 contact ids");
    rows = await q("select id, email_normalized from contacts where id = any($1)", [b.ids]);
  }
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (Date.now() > end) break;
    if (!r.email_normalized) { out.no_email = (out.no_email ?? 0) + 1; continue; }
    const v = await verifyWithCache(r.email_normalized);
    if (v.pending) { out["sent to Email Awesome"] = (out["sent to Email Awesome"] ?? 0) + 1; if (v.status !== "unverified") await applyVerification(r.id, v.status); continue; }
    if (v.status === "unverified") { out.unverified = (out.unverified ?? 0) + 1; continue; }
    await applyVerification(r.id, v.status);
    out[v.status] = (out[v.status] ?? 0) + 1;
  }
  const polled = await pollEmailAwesome(Math.max(Date.now() + 10_000, end));
  if (polled.settled) out["Email Awesome results received"] = polled.settled;
  const left = b.all_unverified
    ? (await q1<{ n: number }>(`select count(*)::int n from contacts c where c.email_normalized is not null and c.email_status='unverified' ${pendingFilter}`))?.n ?? 0
    : 0;
  const waiting = (await q1<{ n: number }>("select count(*)::int n from email_verification_jobs where status='pending'"))?.n ?? 0;
  return { ...out, remaining: left, waiting_for_email_awesome: waiting };
});
