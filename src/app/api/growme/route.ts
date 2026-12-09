import { handler } from "@/lib/route";
import { callGrowme, GROWME_ENDPOINTS, type GrowmeEndpoint } from "@/lib/providers/growme";
export const maxDuration = 90;
// Runs one Growme API call and returns the raw response (used to inspect real field names before mapping them).
export const POST = handler("operator", async (req) => {
  const { endpoint, value } = await req.json();
  if (!(endpoint in GROWME_ENDPOINTS)) throw new Error("Unknown Growme endpoint");
  if (!value || String(value).length > 300) throw new Error("Provide a value");
  return { endpoint, response: await callGrowme(endpoint as GrowmeEndpoint, String(value)) };
});
