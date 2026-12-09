import { q } from "@/lib/db";
export async function GET() {
  try { await q("select 1"); return Response.json({ ok: true, db: "ok" }); }
  catch (e) { return Response.json({ ok: false, db: (e as Error).message }, { status: 500 }); }
}
