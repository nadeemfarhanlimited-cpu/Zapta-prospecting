import { handler } from "@/lib/route";
import { buildCsv } from "@/lib/csv/export";
import { EXPORT_SETS, fetchExportRecords } from "@/lib/exportQuery";
import { q, q1 } from "@/lib/db";
import { audit } from "@/lib/audit";
type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 120;

/** ?set=all|valid|deliverable|with_email|with_phone|complete (older links: ?complete=1, ?valid=1). */
export const GET = handler<Ctx>("operator", async (req, user, { params }) => {
  const { id } = await params;
  const sp = new URL(req.url).searchParams;
  const run = await q1<{ name: string }>("select name from extraction_runs where id=$1", [id]);
  if (!run) return Response.json({ error: "Not found" }, { status: 404 });
  const key = sp.get("set") ?? (sp.get("complete") === "1" ? "complete" : sp.get("valid") === "1" ? "valid" : "all");
  const set = EXPORT_SETS[key] ?? EXPORT_SETS.all;
  const recs = await fetchExportRecords({ run_id: id, ...set.filters, limit: 200_000 });
  const { csv, rows, duplicatesRemoved } = buildCsv(recs, { tier: sp.get("tier") ?? "", bom: true, verification: true });
  await q("insert into exports(filters, row_count, created_by) values ($1,$2,$3)", [JSON.stringify({ run_id: id, set: key }), rows, user.id]);
  await audit(user.id, "export.csv", "extraction_run", id, { rows, duplicatesRemoved, set: key });
  const base = run.name.replace(/[^\w .-]/g, "").replace(/\s+/g, " ").trim().slice(0, 90);
  const name = `${key === "all" ? "" : `${set.label} - `}${base} (${rows}).csv`.replace(/[()]/g, "");
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "X-Row-Count": String(rows) } });
});
