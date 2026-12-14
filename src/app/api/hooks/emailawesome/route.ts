import { eaCheckToken } from "@/lib/providers/emailawesome";
import { applyEaResult } from "@/lib/verify";

/** Public callback for Email Awesome results (secret token in ?token= or the x-zapta-token header). */
export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? req.headers.get("x-zapta-token");
  if (!(await eaCheckToken(token))) return Response.json({ error: "invalid token" }, { status: 401 });
  let body: unknown;
  try { body = await req.json(); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const list = (Array.isArray(body) ? body : [body]) as Record<string, string>[];
  let settled = 0;
  for (const v of list.slice(0, 1000)) if (v && typeof v === "object" && (await applyEaResult(v))) settled++;
  return Response.json({ ok: true, settled });
}
