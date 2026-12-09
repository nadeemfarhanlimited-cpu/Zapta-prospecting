import { handler } from "@/lib/route";
import { buildCsv, EXPORT_HEADERS, toRow } from "@/lib/csv/export";
import { countExport, fetchExportRecords } from "@/lib/exportQuery";
import { exportFiltersFromSearch } from "@/lib/exportParams";
export const GET = handler("viewer", async (req) => {
  const sp = new URL(req.url).searchParams;
  const f = exportFiltersFromSearch(sp);
  const [total, recs] = await Promise.all([countExport(f), fetchExportRecords({ ...f, limit: 25 })]);
  const { rows } = buildCsv(recs);
  // When filters hide everything, say how many records exist and which filter hides them.
  let hidden: { all: number; byFilter: { filter: string; label: string; count: number }[] } | null = null;
  if (total === 0) {
    const base = { job_id: f.job_id, search: f.search };
    const all = await countExport({ ...base, qualified_only: false });
    if (all > 0) {
      const checks: [string, string, Partial<typeof f>][] = [
        ["qualified_only", "not ICP-qualified (failed a rule)", { qualified_only: false }],
        ["email_status", "email status isn't the one selected", { email_status: undefined }],
        ["usage_status", "status (Used/Unused) doesn't match", { usage_status: undefined }],
        ["review_status", "review status doesn't match", { review_status: undefined }],
        ["data_source", "from a different data source", { data_source: undefined }],
        ["state", "in a different state", { state: null }],
      ];
      const byFilter = [];
      for (const [filter, label, relax] of checks) {
        const n = await countExport({ ...f, ...relax });
        if (n > 0) byFilter.push({ filter, label, count: n });
      }
      hidden = { all, byFilter };
    }
  }
  return { total, headers: EXPORT_HEADERS, rows: recs.map((r) => toRow(r, { tier: sp.get("tier") ?? "" })), previewRows: rows, hidden };
});
