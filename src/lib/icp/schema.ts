import { z } from "zod";

/**
 * ICP filter model.
 * Every list-type criterion carries three configured buckets:
 *   required  – a record must match at least one value (if the bucket is non-empty)
 *   preferred – improves ranking, never gates
 *   excluded  – a record matching any value is rejected
 * The fourth state, "unknown", is an evaluation outcome: the provider gave
 * insufficient evidence to decide. Unknown on a required criterion sends the
 * record to human review — it is never silently treated as a match.
 */
export const Tri = z.object({
  required: z.array(z.string()).default([]),
  preferred: z.array(z.string()).default([]),
  excluded: z.array(z.string()).default([]),
});
export type Tri = z.infer<typeof Tri>;

export const emptyTri = (): Tri => ({ required: [], preferred: [], excluded: [] });

export const GateState = z.enum(["required", "preferred", "off"]);

export const IcpFilters = z.object({
  industries: Tri,
  subindustries: Tri,
  company_keywords: Tri,
  countries: Tri,
  states: Tri,
  cities: Tri,
  hq_location_only: z.boolean().default(true),
  employee_range: z.object({
    min: z.number().int().nullable().default(null),
    max: z.number().int().nullable().default(null),
    state: GateState.default("required"),
  }),
  titles: Tri,
  include_similar_titles: z.boolean().default(true),
  seniorities: Tri,
  departments: Tri,
  contact_locations: Tri, // only used when the ICP explicitly constrains where the person sits
  hiring_signals: z.object({
    job_titles: z.array(z.string()).default([]),
    state: GateState.default("off"),
    posted_within_days: z.number().int().nullable().default(null),
  }),
  excluded_company_types: z.array(z.string()).default([]),
  required_fields: z.array(z.string()).default(["email"]),
  preferred_fields: z.array(z.string()).default([]),
  email_policy: z.object({
    allowed_statuses: z.array(z.enum(["valid", "catch_all", "unknown"])).default(["valid"]),
  }),
  notes: z.string().default(""),
});
export type IcpFilters = z.infer<typeof IcpFilters>;

/** Fields a contact can be required to have before it qualifies. */
export const CONTACT_FIELDS = ["email", "first_name", "last_name", "title", "linkedin_url", "phone", "company", "website", "state", "country"] as const;

/** Apollo seniority vocabulary (person_seniorities[]). */
export const SENIORITIES = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "entry", "intern"] as const;

export function blankFilters(): IcpFilters {
  return IcpFilters.parse({
    industries: {}, subindustries: {}, company_keywords: {}, countries: {}, states: {}, cities: {},
    employee_range: {}, titles: {}, seniorities: {}, departments: {}, contact_locations: {},
    hiring_signals: {}, email_policy: {},
  });
}

/** Parse anything (Claude output, DB jsonb) into a complete, valid filter object. */
export function coerceFilters(input: unknown): IcpFilters {
  const base = blankFilters() as Record<string, unknown>;
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...base };
  for (const k of Object.keys(base)) {
    const b = base[k], s = src[k];
    if (s === undefined || s === null) continue;
    merged[k] = b && typeof b === "object" && !Array.isArray(b) && typeof s === "object" && !Array.isArray(s) ? { ...(b as object), ...(s as object) } : s;
  }
  const parsed = IcpFilters.parse(merged);
  // tidy: trim + dedupe every list, and never let a value be both required and excluded
  const tidy = (xs: string[]) => [...new Map(xs.map((x) => x.trim()).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()];
  for (const k of Object.keys(parsed) as (keyof IcpFilters)[]) {
    const v = parsed[k] as unknown;
    if (v && typeof v === "object" && "required" in (v as object) && "excluded" in (v as object)) {
      const t = v as Tri;
      t.required = tidy(t.required);
      t.preferred = tidy(t.preferred);
      t.excluded = tidy(t.excluded);
    }
  }
  parsed.excluded_company_types = tidy(parsed.excluded_company_types);
  parsed.hiring_signals.job_titles = tidy(parsed.hiring_signals.job_titles);
  return parsed;
}

/** Problems that must be fixed before a job can run. */
export function validateForRun(f: IcpFilters): string[] {
  const issues: string[] = [];
  const hasCompanyScope = f.industries.required.length + f.company_keywords.required.length + f.subindustries.required.length > 0;
  if (!hasCompanyScope) issues.push("Add at least one required industry, subindustry or company keyword.");
  if (f.titles.required.length + f.seniorities.required.length === 0) issues.push("Add at least one required job title or seniority.");
  const { min, max } = f.employee_range;
  if (min != null && max != null && min > max) issues.push("Employee range minimum is greater than maximum.");
  for (const k of ["industries", "titles", "countries", "states", "cities", "company_keywords", "seniorities", "departments"] as const) {
    const t = f[k];
    const ex = new Set(t.excluded.map((x) => x.toLowerCase()));
    const clash = t.required.filter((x) => ex.has(x.toLowerCase()));
    if (clash.length) issues.push(`${k}: "${clash.join(", ")}" is both required and excluded.`);
  }
  if (f.hiring_signals.state !== "off" && f.hiring_signals.job_titles.length === 0)
    issues.push("Hiring signals are enabled but no job titles to look for were given.");
  return issues;
}
