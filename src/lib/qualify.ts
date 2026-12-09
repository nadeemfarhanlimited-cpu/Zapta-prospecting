import type { IcpFilters, Tri } from "./icp/schema";
import { normCountry, normState, seniorityFromTitle } from "./normalize";

export type Outcome = "pass" | "fail" | "unknown" | "excluded" | "preferred_match" | "preferred_miss";
export type CriterionResult = { criterion: string; outcome: Outcome; detail?: string };
export type Decision = { decision: "pass" | "review" | "reject"; score: number; criteria: CriterionResult[]; reasons: string[] };

// ── text matching ──
const stem = (w: string) => (w.length >= 5 ? w.slice(0, 5) : w);
const words = (s: string) => s.toLowerCase().replace(/&/g, " and ").split(/[^a-z0-9]+/).filter((w) => w && !["and", "of", "the", "a", "for", "in"].includes(w));

/** All (stemmed) words of `term` appear in `text`. "recruitment agency" matches "Recruiting Agencies". */
export function termMatches(term: string, text: string): boolean {
  const t = words(term).map(stem);
  if (!t.length) return false;
  const hay = new Set(words(text).map(stem));
  return t.every((w) => hay.has(w));
}
const anyMatch = (terms: string[], text: string) => terms.find((t) => termMatches(t, text));

export function titleMatches(filterTitle: string, title: string, similar: boolean): boolean {
  if (!similar) return title.toLowerCase().includes(filterTitle.toLowerCase());
  return termMatches(filterTitle, title);
}

/** Evaluate a list criterion against a value; null value → unknown. */
function evalTri(name: string, tri: Tri, value: string | null, match: (term: string, v: string) => boolean, out: CriterionResult[]): number {
  let score = 0;
  if (tri.excluded.length && value) {
    const hit = tri.excluded.find((t) => match(t, value));
    if (hit) out.push({ criterion: name, outcome: "excluded", detail: `matches excluded "${hit}"` });
  }
  if (tri.required.length) {
    if (!value) out.push({ criterion: name, outcome: "unknown", detail: "no data from provider" });
    else {
      const hit = tri.required.find((t) => match(t, value));
      out.push(hit ? { criterion: name, outcome: "pass", detail: hit } : { criterion: name, outcome: "fail", detail: `"${value}" not in required list` });
    }
  }
  if (tri.preferred.length && value) {
    const hit = tri.preferred.find((t) => match(t, value));
    out.push({ criterion: `${name} (preferred)`, outcome: hit ? "preferred_match" : "preferred_miss", detail: hit });
    if (hit) score += 1;
  }
  return score;
}

const eqi = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
// "United States of America" = "USA" = "United States"; "TX" = "Texas"
const sameCountry = (a: string, b: string) => eqi(normCountry(a) ?? a, normCountry(b) ?? b);
const sameState = (a: string, b: string) => eqi(normState(a) ?? a, normState(b) ?? b);

function decide(criteria: CriterionResult[], score: number): Decision {
  const reasons = criteria.filter((c) => c.outcome === "fail" || c.outcome === "excluded").map((c) => `${c.criterion}: ${c.detail ?? c.outcome}`);
  const unknown = criteria.filter((c) => c.outcome === "unknown").map((c) => `${c.criterion}: unknown (${c.detail ?? "insufficient evidence"})`);
  if (reasons.length) return { decision: "reject", score, criteria, reasons };
  if (unknown.length) return { decision: "review", score, criteria, reasons: unknown };
  return { decision: "pass", score, criteria, reasons: [] };
}

export type CompanyFacts = {
  name: string | null; industry: string | null; subindustry: string | null; keywords: string[]; description: string | null;
  employee_count: number | null; hq_city: string | null; hq_state: string | null; hq_country: string | null;
  employee_min?: number | null; employee_max?: number | null;
  hiring?: { title: string | null; posted_at: string | null; is_active: boolean | null }[] | null; // null = not researched
};

export function qualifyCompany(c: CompanyFacts, f: IcpFilters, opts: { hqLocationFromContact?: boolean } = {}): Decision {
  const out: CriterionResult[] = [];
  let score = 0;
  const profile = [c.industry, c.subindustry, c.keywords.join(" | "), c.description, c.name].filter(Boolean).join(" | ") || null;

  // Industry / subindustry / keywords: required buckets are OR-ed together ("company scope").
  const scopeTerms = [...f.industries.required, ...f.subindustries.required, ...f.company_keywords.required];
  if (scopeTerms.length) {
    if (!profile || (!c.industry && !c.keywords.length && !c.description)) out.push({ criterion: "industry/keywords", outcome: "unknown", detail: "provider returned no industry, keywords or description" });
    else {
      const hit = anyMatch(scopeTerms, profile);
      out.push(hit ? { criterion: "industry/keywords", outcome: "pass", detail: hit } : { criterion: "industry/keywords", outcome: "fail", detail: "no required industry/keyword found in company profile" });
    }
  }
  for (const [name, tri] of [["industry", f.industries], ["subindustry", f.subindustries], ["company keyword", f.company_keywords]] as const) {
    score += evalTri(name, { required: [], preferred: tri.preferred, excluded: tri.excluded }, profile, termMatches, out);
  }
  if (f.excluded_company_types.length && profile) {
    const hit = anyMatch(f.excluded_company_types, profile);
    if (hit) out.push({ criterion: "company type", outcome: "excluded", detail: `looks like "${hit}"` });
  }

  if (opts.hqLocationFromContact) {
    // Provider only knows the person's location; location is checked on each contact instead (never assumed here).
    if (f.countries.required.length + f.states.required.length + f.cities.required.length)
      out.push({ criterion: "location", outcome: "pass", detail: "checked per contact (provider filters by person location)" });
  } else {
    score += evalTri("HQ country", f.countries, c.hq_country, sameCountry, out);
    score += evalTri("HQ state", f.states, c.hq_state, sameState, out);
    score += evalTri("HQ city", f.cities, c.hq_city, eqi, out);
  }

  const { min, max, state } = f.employee_range;
  if (state !== "off" && (min != null || max != null)) {
    const label = `${min ?? "any"}–${max ?? "any"}`;
    // exact count, or a provider range [lo, hi]: fully inside → pass, fully outside → fail, straddling → unknown
    const lo = c.employee_count ?? c.employee_min ?? null, hi = c.employee_count ?? c.employee_max ?? null;
    let res: "pass" | "fail" | "unknown" = "unknown";
    if (lo != null || hi != null) {
      const inside = lo != null && (min == null || lo >= min) && (hi != null ? (max == null || hi <= max) : max == null);
      const outside = (max != null && lo != null && lo > max) || (min != null && hi != null && hi < min);
      res = inside ? "pass" : outside ? "fail" : "unknown";
    }
    const shown = c.employee_count != null ? String(c.employee_count) : lo != null || hi != null ? `${lo ?? "?"}–${hi ?? "+"}` : "not provided";
    if (state === "required") out.push({ criterion: "employees", outcome: res, detail: res === "unknown" && shown !== "not provided" ? `range ${shown} overlaps ${label}` : `${shown} vs ${label}` });
    else if (res !== "unknown") { out.push({ criterion: "employees (preferred)", outcome: res === "pass" ? "preferred_match" : "preferred_miss", detail: shown }); if (res === "pass") score += 1; }
  }

  const hs = f.hiring_signals;
  if (hs.state !== "off") {
    const cutoff = hs.posted_within_days ? Date.now() - hs.posted_within_days * 86_400_000 : null;
    const evidence = c.hiring?.filter((j) => j.title && hs.job_titles.some((t) => titleMatches(t, j.title!, true)) && j.is_active !== false && (!cutoff || !j.posted_at || Date.parse(j.posted_at) >= cutoff));
    if (hs.state === "required") {
      if (c.hiring == null) out.push({ criterion: "hiring signal", outcome: "unknown", detail: "job postings not available" });
      else out.push(evidence!.length ? { criterion: "hiring signal", outcome: "pass", detail: evidence![0].title! } : { criterion: "hiring signal", outcome: "fail", detail: "no matching active postings" });
    } else if (c.hiring != null) {
      out.push({ criterion: "hiring signal (preferred)", outcome: evidence!.length ? "preferred_match" : "preferred_miss", detail: evidence![0]?.title ?? undefined });
      if (evidence!.length) score += 2;
    }
  }
  return decide(out, score);
}

export type ContactFacts = {
  title: string | null; seniority: string | null; department: string | null;
  city: string | null; state: string | null; country: string | null;
  fields: Record<string, string | null>; // values used for required_fields check
  email_status: string;
  suppressed: string | null; // reason if on suppression list
  company_decision: "pass" | "review" | "reject";
};

export function qualifyContact(p: ContactFacts, f: IcpFilters): Decision {
  const out: CriterionResult[] = [];
  let score = 0;
  if (p.suppressed) out.push({ criterion: "suppression", outcome: "excluded", detail: p.suppressed });
  if (p.company_decision === "reject") out.push({ criterion: "company", outcome: "fail", detail: "company did not qualify" });
  if (p.company_decision === "review") out.push({ criterion: "company", outcome: "unknown", detail: "company needs review" });

  const seniority = p.seniority ?? seniorityFromTitle(p.title);
  const sim = f.include_similar_titles;
  // Role: required titles OR required seniorities.
  if (f.titles.required.length || f.seniorities.required.length) {
    const tHit = p.title ? f.titles.required.find((t) => titleMatches(t, p.title!, sim)) : undefined;
    const sHit = seniority ? f.seniorities.required.find((s) => eqi(s, seniority)) : undefined;
    if (tHit || sHit) out.push({ criterion: "role", outcome: "pass", detail: tHit ?? `seniority ${sHit}` });
    else if (!p.title && !seniority) out.push({ criterion: "role", outcome: "unknown", detail: "no title" });
    else out.push({ criterion: "role", outcome: "fail", detail: `"${p.title ?? seniority}" does not match required titles/seniorities` });
  }
  if (p.title) {
    const ex = f.titles.excluded.find((t) => titleMatches(t, p.title!, true));
    if (ex) out.push({ criterion: "title", outcome: "excluded", detail: `matches excluded "${ex}"` });
    const pref = f.titles.preferred.find((t) => titleMatches(t, p.title!, sim));
    if (f.titles.preferred.length) { out.push({ criterion: "title (preferred)", outcome: pref ? "preferred_match" : "preferred_miss", detail: pref }); if (pref) score += 1; }
  }
  score += evalTri("seniority", { required: [], preferred: f.seniorities.preferred, excluded: f.seniorities.excluded }, seniority, eqi, out);
  score += evalTri("department", f.departments, p.department, termMatches, out);
  // Contact location — only when the ICP explicitly constrains it.
  const loc = [p.city, p.state, p.country].filter(Boolean).join(", ") || null;
  score += evalTri("contact location", f.contact_locations, loc, termMatches, out);

  for (const field of f.required_fields) {
    if (!p.fields[field]) out.push({ criterion: `required field ${field}`, outcome: "fail", detail: "missing" });
  }
  for (const field of f.preferred_fields) if (p.fields[field]) score += 0.5;

  // Email verification gate
  if (p.fields.email) {
    const allowed = f.email_policy.allowed_statuses as string[];
    if (p.email_status === "unverified") out.push({ criterion: "email verification", outcome: "unknown", detail: "not verified (no verification provider configured or pending)" });
    else if (!allowed.includes(p.email_status)) out.push({ criterion: "email verification", outcome: "fail", detail: `status ${p.email_status}` });
    else out.push({ criterion: "email verification", outcome: "pass", detail: p.email_status });
  }
  return decide(out, score);
}
