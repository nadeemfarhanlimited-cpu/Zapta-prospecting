import type { ExportFilters } from "./exportQuery";
const list = (v: string | null) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);
export function exportFiltersFromSearch(sp: URLSearchParams): ExportFilters {
  return {
    job_id: sp.get("job_id") || null,
    qualified_only: sp.get("qualified_only") !== "0",
    review_status: list(sp.get("review_status")) as ExportFilters["review_status"],
    email_status: list(sp.get("email_status")),
    usage_status: list(sp.get("usage_status")) as ExportFilters["usage_status"],
    data_source: list(sp.get("data_source")),
    state: sp.get("state") || null,
    search: sp.get("search") || null,
  };
}
