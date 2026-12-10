// Pure ICP → Apollo parameter mapping (safe to import in client components).
import type { IcpFilters } from "../icp/schema";
import { normState } from "../normalize";

/** Location strings Apollo accepts, built only from REQUIRED location filters. */
export function apolloLocations(f: IcpFilters): string[] {
  const c0 = f.countries.required.length === 1 ? f.countries.required[0] : null;
  const country = c0 && /^(usa|us|united states( of america)?)$/i.test(c0.trim()) ? "United States" : c0;
  const state = f.states.required.length === 1 ? normState(f.states.required[0]) : null;
  if (f.cities.required.length) return f.cities.required.map((c) => [c, state, country].filter(Boolean).join(", "));
  if (f.states.required.length) return f.states.required.map((s) => [normState(s) ?? s, country].filter(Boolean).join(", "));
  return f.countries.required;
}

/** Translate ICP filters into Apollo company-search params. Preferred criteria are NOT sent (they only rank). */
export function companySearchParams(f: IcpFilters, page: number, perPage = 100) {
  const p: Record<string, unknown> = { page, per_page: perPage };
  const tags = [...f.industries.required, ...f.subindustries.required, ...f.company_keywords.required];
  if (tags.length) p.q_organization_keyword_tags = tags;
  const notTags = [...f.industries.excluded, ...f.subindustries.excluded, ...f.company_keywords.excluded, ...f.excluded_company_types];
  if (notTags.length) p.q_not_organization_keyword_tags = notTags;
  const locs = apolloLocations(f);
  if (locs.length) p.organization_locations = locs;
  const notLocs = [...f.cities.excluded, ...f.states.excluded, ...f.countries.excluded];
  if (notLocs.length) p.organization_not_locations = notLocs;
  const { min, max, state } = f.employee_range;
  if (state === "required" && (min != null || max != null)) p.organization_num_employees_ranges = [`${min ?? 1},${max ?? 1000000}`];
  if (f.hiring_signals.state === "required" && f.hiring_signals.job_titles.length) {
    p.q_organization_job_titles = f.hiring_signals.job_titles;
    p["organization_num_jobs_range[min]"] = 1;
    if (f.hiring_signals.posted_within_days) {
      p["organization_job_posted_at_range[min]"] = new Date(Date.now() - f.hiring_signals.posted_within_days * 86_400_000).toISOString().slice(0, 10);
    }
  }
  return p;
}

export function peopleSearchParams(f: IcpFilters, orgIds: string[], page: number, perPage = 100) {
  const p: Record<string, unknown> = { page, per_page: perPage, organization_ids: orgIds };
  if (f.titles.required.length) p.person_titles = f.titles.required;
  p.include_similar_titles = f.include_similar_titles;
  if (f.seniorities.required.length) p.person_seniorities = f.seniorities.required;
  if (f.titles.excluded.length) p.person_not_titles = f.titles.excluded;
  if (f.contact_locations.required.length) p.person_locations = f.contact_locations.required;
  if (f.contact_locations.excluded.length) p.person_not_locations = f.contact_locations.excluded;
  return p;
}

/** Title OR seniority: Apollo ANDs title and seniority filters, so when both are required we run two passes. */
export function peopleSearchPasses(f: IcpFilters): IcpFilters[] {
  if (f.titles.required.length && f.seniorities.required.length) {
    return [
      { ...f, seniorities: { ...f.seniorities, required: [] } },
      { ...f, titles: { ...f.titles, required: [] } },
    ];
  }
  return [f];
}


/** People search across all companies (no company ids) for the Search Builder preview. Person + company filters in one request. */
export function apolloPeoplePreviewParams(f: IcpFilters, perPage = 100) {
  const p: Record<string, unknown> = { page: 1, per_page: perPage };
  if (f.titles.required.length) p.person_titles = f.titles.required;
  p.include_similar_titles = f.include_similar_titles;
  if (f.seniorities.required.length && !f.titles.required.length) p.person_seniorities = f.seniorities.required;
  if (f.titles.excluded.length) p.person_not_titles = f.titles.excluded;
  const locs = apolloLocations(f);
  if (locs.length) p.organization_locations = locs;
  if (f.contact_locations.required.length) p.person_locations = f.contact_locations.required;
  const { min, max, state } = f.employee_range;
  if (state === "required" && (min != null || max != null)) p.organization_num_employees_ranges = [`${min ?? 1},${max ?? 1000000}`];
  const kw = [...f.industries.required, ...f.subindustries.required, ...f.company_keywords.required];
  if (kw.length) p.q_keywords = kw.slice(0, 3).join(" OR ");
  return p;
}
