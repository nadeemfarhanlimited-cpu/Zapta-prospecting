import { handler } from "@/lib/route";
import { hookToken } from "@/lib/growme-hook";

/** The webhook URL to paste into Growme / Zapier / Make. POST rotates the secret. */
const url = (req: Request, t: string) => `${new URL(req.url).origin}/api/hooks/growme?token=${t}`;
export const GET = handler("operator", async (req) => ({ url: url(req, await hookToken()) }));
export const POST = handler("admin", async (req) => ({ url: url(req, await hookToken(true)) }));
