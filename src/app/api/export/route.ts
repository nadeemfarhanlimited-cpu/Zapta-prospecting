import { handler } from "@/lib/route";
import { buildCsv } from "@/lib/csv/export";
import { fetchExportRecords } from "@/lib/exportQuery";
import { exportFiltersFromSearch } from "@/lib/exportParams";
import { q } from "@/lib/db";
import { audit } from "@/lib/audit";
export const maxDuration = 120;
export const GET = handler("operator", async (req, user) => {
  const sp = new URL(req.url).searchParams;
  const f = exportFiltersFromSearch(sp);
  const recs = await fetchExportRecords({ ...f, limit: 200_000 });
  const { csv, rows, duplicatesRemoved } = buildCsv(recs, { tier: sp.get("tier") ?? "", bom: sp.get("bom") !== "0" });
  await q("insert into exports(filters, row_count, created_by) values ($1,$2,$3)", [JSON.stringify({ ...f, tier: sp.get("tier") }), rows, user.id]);
  await audit(user.id, "export.csv", "export", undefined, { rows, duplicatesRemoved });
  const name = (sp.get("filename") || `zapta-export-${new Date().toISOString().slice(0, 10)}`).replace(/[^\w .-]/g, "") + ".csv";
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "X-Row-Count": String(rows) } });
});
