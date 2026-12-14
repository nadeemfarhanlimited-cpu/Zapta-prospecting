import { handler } from "@/lib/route";
import { q } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { PROVIDERS, listIntegrations, type ProviderId } from "@/lib/integrations";
import { audit } from "@/lib/audit";

export const GET = handler("viewer", async () => {
  const rows = new Map((await listIntegrations()).map((r) => [r.provider, r]));
  const usage = await q<{ provider: string; calls: number; errors: number; credits: number }>(
    "select provider, sum(calls)::int calls, sum(errors)::int errors, sum(credits)::float credits from api_usage where day > current_date - 7 group by provider");
  const u = new Map(usage.map((x) => [x.provider, x]));
  return (Object.keys(PROVIDERS) as ProviderId[]).map((p) => {
    const r = rows.get(p);
    const envKey = PROVIDERS[p].envKey;
    const hasEnv = p === "smartprospect" ? !!(rows.get("smartlead")?.secret_ciphertext || process.env.SMARTLEAD_API_KEY) : !!(envKey && process.env[envKey]);
    const caps = ((r?.config ?? {}) as { capabilities?: { people_search?: boolean } }).capabilities;
    const planBlockedErr = /Free plan|API_INACCESSIBLE/i.test(r?.last_error ?? "");
    const limited = p === "apollo" && ((caps?.people_search === false && r?.status === "ok") || (r?.status === "error" && planBlockedErr));
    return {
      limited, limit_note: limited ? "Key works, but the Free plan blocks search through the API. Apollo is skipped as a data source until you upgrade to a paid plan and use a master API key." : null,
      provider: p, ...PROVIDERS[p], enabled: p === "salesnav" ? false : r ? r.enabled : hasEnv,
      has_secret: !!r?.secret_ciphertext || hasEnv,
      secret_source: p === "smartprospect" ? (r?.secret_ciphertext ? "database" : hasEnv ? "Smartlead key" : null) : r?.secret_ciphertext ? "database" : hasEnv ? "environment" : null,
      status: p === "salesnav" ? "disabled" : limited ? "limited" : r?.status ?? (hasEnv ? "configured" : "not_configured"), last_tested_at: r?.last_tested_at ?? null, last_error: limited ? null : r?.last_error ?? null,
      config: r?.config ?? {}, usage7d: u.get(p) ?? { calls: 0, errors: 0, credits: 0 },
    };
  });
});

export const POST = handler("admin", async (req, user) => {
  const { provider, secret, enabled, config, clear_secret } = await req.json();
  if (!(provider in PROVIDERS)) throw new Error("Unknown provider");
  if (provider === "salesnav" && enabled) throw new Error("Sales Navigator stays disabled until an authorized integration method is confirmed.");
  const cipher = secret ? encryptSecret(String(secret).trim()) : null;
  await q(
    `insert into integrations(provider, enabled, config, secret_ciphertext, status, updated_by, updated_at) values ($1, coalesce($2::boolean, true), coalesce($3::jsonb, '{}'::jsonb), $4, $5, $6, now())
     on conflict (provider) do update set enabled = coalesce($2::boolean, case when $4::text is not null then true else integrations.enabled end), config = case when $4::text is not null then coalesce($3::jsonb, integrations.config) - 'capabilities' else coalesce($3::jsonb, integrations.config) end,
       secret_ciphertext = case when $7::boolean then null when $4::text is not null then $4::text else integrations.secret_ciphertext end,
       status = case when $7::boolean then 'not_configured' when $4::text is not null then 'configured' when $2::boolean = false then 'disabled' else integrations.status end,
       last_error = case when $4::text is not null or $2::boolean is not null then null else integrations.last_error end,
       updated_by = $6, updated_at = now()`,
    [provider, enabled ?? null, config ? JSON.stringify(config) : null, cipher, cipher ? "configured" : "not_configured", user.id, !!clear_secret],
  );
  await audit(user.id, "integration.update", "integration", provider, { enabled, secret_changed: !!secret || !!clear_secret, config });
  return { ok: true };
});
