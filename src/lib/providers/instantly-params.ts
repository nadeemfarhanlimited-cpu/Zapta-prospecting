// Pure ICP → Instantly SuperSearch filter mapping (safe for client components).
import type { IcpFilters } from "../icp/schema";
import { normCountry, normState } from "../normalize";

/** Our seniority vocabulary → Instantly `level` enum values. */
const LEVEL: Record<string, string[]> = {
  owner: ["Owner"], founder: ["Owner"], c_suite: ["C-Level", "Chief X Officer (CxO)"], partner: ["Partner"],
  vp: ["VP-Level", "Vice President (VP)"], head: ["Director-Level"], director: ["Director-Level", "Director"],
  manager: ["Manager-Level", "Manager"], senior: ["Senior", "Mid-Senior level"], entry: ["Entry level", "Staff"], intern: ["Internship"],
};

export function instantlySearchFilters(f: IcpFilters): Record<string, unknown> {
  const sf: Record<string, unknown> = {};
  const country = f.countries.required.length === 1 ? normCountry(f.countries.required[0]) : null;
  const state = f.states.required.length === 1 ? normState(f.states.required[0]) : null;
  const inc = f.cities.required.length
    ? f.cities.required.map((city) => ({ city, ...(state ? { state } : {}), ...(country ? { country } : {}) }))
    : f.states.required.length
      ? f.states.required.map((s) => ({ state: normState(s) ?? s, ...(country ? { country } : {}) }))
      : f.countries.required.map((c) => ({ country: normCountry(c) ?? c }));
  const exc = [...f.cities.excluded.map((city) => ({ city })), ...f.states.excluded.map((s) => ({ state: normState(s) ?? s })), ...f.countries.excluded.map((c) => ({ country: normCountry(c) ?? c }))];
  if (inc.length || exc.length) sf.locations = { ...(inc.length ? { include: inc } : {}), ...(exc.length ? { exclude: exc } : {}) };
  sf.location_mode = f.hq_location_only ? "company" : "contact";

  if (f.titles.required.length || f.titles.excluded.length)
    sf.title = { ...(f.titles.required.length ? { include: f.titles.required } : {}), ...(f.titles.excluded.length ? { exclude: f.titles.excluded } : {}) };
  // Title OR seniority: when titles are given they lead, as in the other sources; seniority alone maps to `level`.
  if (!f.titles.required.length && f.seniorities.required.length) sf.level = [...new Set(f.seniorities.required.flatMap((s) => LEVEL[s] ?? []))];

  const { min, max, state: es } = f.employee_range;
  if (es === "required" && (min != null || max != null))
    sf.employeeCount = [min != null && max != null ? { op: "between", min, max } : min != null ? { op: "gte", min } : { op: "lte", max }];

  // Instantly's industry list is a fixed enum; free-text industries/keywords go through the keyword filter instead.
  const kw = [...f.industries.required, ...f.subindustries.required, ...f.company_keywords.required];
  const kwEx = [...f.industries.excluded, ...f.company_keywords.excluded, ...f.excluded_company_types];
  if (kw.length || kwEx.length)
    sf.keyword_filter = { ...(kw.length ? { include: kw.join(", "), include_mode: "ANY" } : {}), ...(kwEx.length ? { exclude: kwEx.join(", ") } : {}) };
  if (f.excluded_company_types.some((t) => /staff|recruit/i.test(t))) sf.businessType = { exclude: ["staffing_recruiting"] };
  return sf;
}
