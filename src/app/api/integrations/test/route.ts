import { handler } from "@/lib/route";
import { setIntegrationStatus, type ProviderId } from "@/lib/integrations";
import { testApollo, PlanLimitedError } from "@/lib/providers/apollo";
import { testMillionVerifier } from "@/lib/providers/millionverifier";
import { testSmartlead } from "@/lib/providers/smartlead";
import { interpretIcp } from "@/lib/icp/claude";
import { testSmartProspect } from "@/lib/providers/smartprospect";
import { testGrowme } from "@/lib/providers/growme";
import { audit } from "@/lib/audit";

const TESTS: Partial<Record<ProviderId, () => Promise<string>>> = {
  apollo: testApollo,
  millionverifier: testMillionVerifier,
  smartlead: testSmartlead,
  smartprospect: testSmartProspect,
  growme: testGrowme,
  anthropic: async () => { const f = await interpretIcp("Property management companies in Austin, Texas with 11-200 employees; property managers."); return `Connected. Parsed test ICP (${f.titles.required.length} titles).`; },
};

export const maxDuration = 60;
export const POST = handler("admin", async (req, user) => {
  const { provider } = (await req.json()) as { provider: ProviderId };
  const t = TESTS[provider];
  if (!t) {
    const msg = "Sales Navigator has no authorized integration configured.";
    await setIntegrationStatus(provider, "not_configured", msg);
    return { ok: false, message: msg };
  }
  try {
    const message = await t();
    await setIntegrationStatus(provider, "ok", null);
    await audit(user.id, "integration.test", "integration", provider, { ok: true });
    return { ok: true, message };
  } catch (e) {
    const message = (e as Error).message;
    if (e instanceof PlanLimitedError) {
      await setIntegrationStatus(provider, "ok", null); // shown as "limited" from config.capabilities
      await audit(user.id, "integration.test", "integration", provider, { ok: false, limited: true });
      return { ok: false, limited: true, message };
    }
    await setIntegrationStatus(provider, "error", message);
    await audit(user.id, "integration.test", "integration", provider, { ok: false });
    return { ok: false, message };
  }
});
