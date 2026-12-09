import { handler } from "@/lib/route";
import { q } from "@/lib/db";
import { applyVerification, verifyWithCache } from "@/lib/verify";
export const maxDuration = 300;
export const POST = handler("operator", async (req) => {
  const { ids } = await req.json();
  if (!Array.isArray(ids) || !ids.length || ids.length > 200) throw new Error("Send 1–200 contact ids");
  const rows = await q<{ id: string; email_normalized: string | null }>("select id, email_normalized from contacts where id = any($1)", [ids]);
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (!r.email_normalized) { out.no_email = (out.no_email ?? 0) + 1; continue; }
    const v = await verifyWithCache(r.email_normalized);
    if (v.status === "unverified") throw new Error("No email verification provider configured (Settings > Integrations > MillionVerifier).");
    await applyVerification(r.id, v.status);
    out[v.status] = (out[v.status] ?? 0) + 1;
  }
  return out;
});
