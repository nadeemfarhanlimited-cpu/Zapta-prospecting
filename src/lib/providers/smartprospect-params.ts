// Pure ICP → SmartProspect search mapping (safe for client components).
// SmartProspect contact search is FREE, so the search is kept broad and the strict ICP rules are applied afterwards.
import type { IcpFilters } from "../icp/schema";
import { normCountry, normState } from "../normalize";

/** SmartProspect has no documented seniority enum, so seniorities become title keywords (local qualification stays strict). */
const SENIORITY_TITLES: Record<string, string[]> = {
  owner: ["Owner"], founder: ["Founder", "Co-Founder"], c_suite: ["CEO", "Chief Executive Officer", "COO", "CFO", "President"],
  partner: ["Partner"], vp: ["Vice President", "VP"], head: ["Head of"], director: ["Director"], manager: ["Manager"],
  senior: ["Senior"], entry: [], intern: [],
};

export function spSearchBody(f: IcpFilters, limit = 100, scrollId?: string | null) {
  const titles = [...new Set([...f.titles.required, ...f.seniorities.required.flatMap((s) => SENIORITY_TITLES[s] ?? [])])];
  const body: Record<string, unknown> = { limit };
  if (titles.length) body.title = titles;
  if (f.titles.excluded.length) body.excludeTitle = f.titles.excluded;
  if (f.industries.required.length) body.companyIndustry = f.industries.required;
  else if (f.company_keywords.required.length) body.companyKeyword = f.company_keywords.required;
  if (f.countries.required.length) body.country = f.countries.required.map((c) => normCountry(c) ?? c);
  if (f.states.required.length) body.state = f.states.required.map((s) => normState(s) ?? s);
  if (f.cities.required.length) body.city = f.cities.required;
  if (scrollId) body.scroll_id = scrollId;
  return body;
}

/** "25 - 100" → {min:25,max:100}; "1K - 10K" → {1000,10000}; "10K+" / "> 10K" → {10000,null}. */
export function parseHeadcount(v: unknown): { min: number | null; max: number | null } {
  const s = String(v ?? "").replace(/,/g, "").trim();
  if (!s) return { min: null, max: null };
  const num = (x: string) => { const m = x.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM]?)$/); if (!m) return null; const n = Number(m[1]); return Math.round(m[2].toLowerCase() === "k" ? n * 1e3 : m[2].toLowerCase() === "m" ? n * 1e6 : n); };
  const range = s.match(/^([\d.]+\s*[kKmM]?)\s*[-–]\s*([\d.]+\s*[kKmM]?)$/);
  if (range) return { min: num(range[1]), max: num(range[2]) };
  const plus = s.match(/^(?:>\s*)?([\d.]+\s*[kKmM]?)\s*\+?$/);
  if (plus) { const n = num(plus[1]); return s.includes(">") || s.includes("+") ? { min: n, max: null } : { min: n, max: n }; }
  return { min: null, max: null };
}

/** Most specific required location level, used to check the CONTACT's location (SmartProspect filters by person location). */
export function requiredContactLocations(f: IcpFilters): string[] {
  if (f.cities.required.length) return f.cities.required;
  if (f.states.required.length) return f.states.required.map((s) => normState(s) ?? s);
  return f.countries.required.map((c) => normCountry(c) ?? c);
}
