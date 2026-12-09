import { handler } from "@/lib/route";
import { listCampaigns } from "@/lib/providers/smartlead";
export const GET = handler("operator", async () => ({ campaigns: await listCampaigns() }));
