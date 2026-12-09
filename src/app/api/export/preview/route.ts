import { handler } from "@/lib/route";
import { buildCsv, EXPORT_HEADERS, toRow } from "@/lib/csv/export";
import { countExport, fetchExportRecords } from "@/lib/exportQuery";
import { exportFiltersFromSearch } from "@/lib/exportParams";
export const GET = handler("viewer", async (req) => {
  const sp = new URL(req.url).searchParams;
  const f = exportFiltersFromSearch(sp);
  const [total, recs] = await Promise.all([countExport(f), fetchExportRecords({ ...f, limit: 25 })]);
  const { rows } = buildCsv(recs);
  return { total, headers: EXPORT_HEADERS, rows: recs.map((r) => toRow(r, { tier: sp.get("tier") ?? "" })), previewRows: rows };
});
