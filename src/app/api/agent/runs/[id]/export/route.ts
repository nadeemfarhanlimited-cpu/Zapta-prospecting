import { handler } from "@/lib/route";
import { buildCsv } from "@/lib/csv/export";
import { fetchExportRecords } from "@/lib/exportQuery";
import { q, q1 } from "@/lib/db";
import { audit } from "@/lib/audit";
type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 120;

/** The run's contacts in the standard 23-column CSV. ?valid=1 → only MillionVerifier-valid emails. */
export const GET = handler<Ctx>("operator", async (req, user, { params }) => {
  const { id } = await params;
  const sp = new URL(req.url).searchParams;
  const run = await q1<{ name: string }>("select name from extraction_runs where id=$1", [id]);
  if (!run) return Response.json({ error: "Not found" }, { status: 404 });
  const recs = await fetchExportRecords({ run_id: id, email_status: sp.get("valid") === "1" ? ["valid"] : undefined, limit: 200_000 });
  const { csv, rows, duplicatesRemoved } = buildCsv(recs, { tier: sp.get("tier") ?? "", bom: true });
  await q("insert into exports(filters, row_count, created_by) values ($1,$2,$3)", [JSON.stringify({ run_id: id }), rows, user.id]);
  await audit(user.id, "export.csv", "extraction_run", id, { rows, duplicatesRemoved });
  const name = run.name.replace(/[^\w .-]/g, "").replace(/\s+/g, " ").trim().slice(0, 90) + ".csv";
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "X-Row-Count": String(rows) } });
});
