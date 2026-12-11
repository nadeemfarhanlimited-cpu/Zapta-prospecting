import { checkHookToken, hookRows, ingestHookRows } from "@/lib/growme-hook";
import { audit } from "@/lib/audit";

export const maxDuration = 300;

/** Public webhook (secret token in ?token=). Growme / Zapier / Make post leads here; they're deduped into the Central Database. */
export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? req.headers.get("x-zapta-token");
  if (!(await checkHookToken(token))) return Response.json({ error: "invalid token" }, { status: 401 });
  let body: unknown;
  const text = await req.text();
  try { body = JSON.parse(text); } catch { return Response.json({ error: "Send JSON (one lead, an array, or {data: [...]})" }, { status: 400 }); }
  const rows = hookRows(body);
  if (!rows.length) return Response.json({ error: "No leads in the body" }, { status: 400 });
  const stats = await ingestHookRows(rows);
  await audit(null, "growme.webhook", "import", undefined, { ...stats, mapped: undefined });
  return Response.json(stats);
}
