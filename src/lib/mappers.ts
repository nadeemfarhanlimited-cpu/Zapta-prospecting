import {
  clean, normCompanyName, normCountry, normDepartment, normDomain, normEmail, normLinkedIn, normPersonName, normPhone, normState, normTitle,
  jobLevelFromSeniority, seniorityFromTitle,
} from "./normalize";
import { classifySubindustry, SUBINDUSTRIES } from "./subindustry";
import { parseHeadcount } from "./providers/smartprospect-params";

const SUB_CANON = new Map<string, string>([...SUBINDUSTRIES.map((x) => [x.toLowerCase(), x] as [string, string])]);
const canonicalSubindustry = (v: string) => SUB_CANON.get(v.toLowerCase().trim()) ?? v.toLowerCase().replace(/(^|[\s/&-])([a-z])/g, (_, p, c) => p + c.toUpperCase()).trim();

export type CompanyInput = {
  name: string | null; normalized_name: string | null; domain: string | null; website: string | null; phone: string | null; linkedin_url: string | null;
  industry: string | null; subindustry: string | null; keywords: string[]; description: string | null; employee_count: number | null;
  hq_city: string | null; hq_state: string | null; hq_country: string | null; apollo_id: string | null;
  employee_min?: number | null; employee_max?: number | null;
};

export type ContactInput = {
  first_name: string | null; last_name: string | null; title: string | null; seniority: string | null; job_level: string | null;
  department: string | null; headline: string | null; summary: string | null; email: string | null; phone: string | null;
  linkedin_url: string | null; city: string | null; state: string | null; country: string | null; apollo_id: string | null;
  tier?: string | null;
};

const titleCase = (s: string | null) => (s ? s.replace(/\b([a-z])/g, (c) => c.toUpperCase()) : s);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : null; };

function phoneFrom(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return normPhone(o.sanitized_number ?? o.number ?? o.raw_number);
  }
  return normPhone(v);
}

export function companyFromApollo(o: Record<string, unknown>): CompanyInput | null {
  const name = clean(o.name);
  if (!name) return null;
  const keywords = Array.isArray(o.keywords) ? (o.keywords as unknown[]).map((k) => clean(k)).filter((k): k is string => !!k).slice(0, 60) : [];
  const industry = titleCase(clean(o.industry));
  const description = clean(o.short_description) ?? clean(o.seo_description);
  return {
    name,
    normalized_name: normCompanyName(name) ?? name.toLowerCase(),
    domain: normDomain(o.primary_domain) ?? normDomain(o.website_url),
    website: clean(o.website_url),
    phone: phoneFrom(o.primary_phone) ?? phoneFrom(o.sanitized_phone) ?? phoneFrom(o.phone),
    linkedin_url: normLinkedIn(o.linkedin_url),
    industry,
    subindustry: classifySubindustry([industry, keywords.join(" "), description, name]),
    keywords,
    description,
    employee_count: num(o.estimated_num_employees),
    hq_city: clean(o.city),
    hq_state: normState(o.state),
    hq_country: normCountry(o.country),
    apollo_id: clean(o.id) ?? clean(o.organization_id),
  };
}

export function contactFromApollo(p: Record<string, unknown>): ContactInput {
  const title = normTitle(p.title);
  const seniority = clean(p.seniority)?.toLowerCase() ?? null;
  const phones = Array.isArray(p.phone_numbers) ? (p.phone_numbers as Record<string, unknown>[]) : [];
  const personalPhone = phones.find((x) => ["mobile", "direct_dial", "work_direct", "personal"].includes(String(x.type ?? "")))
    ?? null;
  return {
    first_name: normPersonName(p.first_name),
    last_name: normPersonName(p.last_name),
    title,
    seniority,
    job_level: jobLevelFromSeniority(seniority), // provider-given seniority only — no guessing from the title
    department: normDepartment(p.departments),
    headline: clean(p.headline),
    summary: null, // Apollo does not return a profile summary
    email: normEmail(p.email),
    phone: personalPhone ? phoneFrom(personalPhone) : null,
    linkedin_url: normLinkedIn(p.linkedin_url),
    city: clean(p.city),
    state: normState(p.state),
    country: normCountry(p.country),
    apollo_id: clean(p.id),
  };
}

import { headerMap } from "./mappers-headers";
export { headerMap };

const KNOWN_COUNTRIES = new Set(["United States", "Canada", "United Kingdom", "Australia", "Mexico", "Ireland", "India", "Germany", "France", "New Zealand", "Pakistan", "United Arab Emirates"]);

function parseLocation(loc: string | null) {
  if (!loc) return { city: null, state: null, country: null };
  const parts = loc.split(",").map((s) => s.trim()).filter(Boolean);
  const known = (v: string) => { const c = normCountry(v); return c && KNOWN_COUNTRIES.has(c) ? c : null; };
  if (parts.length >= 3) return { city: parts[0], state: normState(parts[1]), country: known(parts[parts.length - 1]) };
  if (parts.length === 2) {
    const c = known(parts[1]);
    return c ? { city: null, state: normState(parts[0]), country: c } : { city: parts[0], state: null, country: null }; // "Dallas, Texas Metropolitan Area"
  }
  // single token: only a recognised country counts ("Greater Chicago Area", "USA/Canada" are not countries)
  const c = normCountry(parts[0]);
  return { city: null, state: null, country: c && KNOWN_COUNTRIES.has(c) ? c : null };
}

/** Employee counts only from real numbers or ranges ("11-50", "51-200 employees"); tier labels like "Tier 1" → null. */
export function employeesFromText(v: string | null): number | null {
  if (!v) return null;
  const m = v.match(/^\s*(\d[\d,]*)\s*(?:-|–|to)\s*(\d[\d,]*)/);
  if (m) return Math.round((Number(m[1].replace(/,/g, "")) + Number(m[2].replace(/,/g, ""))) / 2);
  const n = v.match(/^\s*(\d[\d,]*)\s*\+?\s*(emp|employees)?\s*$/i);
  return n ? Number(n[1].replace(/,/g, "")) : null;
}

export function fromImportRow(row: Record<string, string>, map: Record<string, string>): { contact: ContactInput; company: CompanyInput | null } {
  const g = (f: string) => (map[f] ? clean(row[map[f]]) : null);
  let first = g("first_name"), last = g("last_name");
  if (!first && !last && g("full_name")) { const parts = g("full_name")!.split(" "); first = parts[0]; last = parts.slice(1).join(" ") || null; }
  const loc = parseLocation(g("location"));
  const state = normState(g("state")) ?? loc.state;
  const country = normCountry(g("country")?.replace(/\/.*$/, "") ?? null) ?? loc.country;
  const title = normTitle(g("title"));
  const companyName = g("company");
  const industry = g("industry");
  // Template "Industry" was often used as a list label ("Real Estate_Owner Level_50-200 EMP..."); keep only clean values.
  const cleanIndustry = industry && !/_/.test(industry) ? titleCase(industry.replace(/-/g, " ").trim()) : null;
  const sub = g("subindustry");
  const description = g("company_description");
  const domain = normDomain(g("website"));
  const company: CompanyInput | null = companyName || domain ? {
    name: companyName,
    normalized_name: companyName ? normCompanyName(companyName) ?? companyName.toLowerCase() : null,
    domain,
    website: domain ? g("website") : null,
    phone: normPhone(g("company_phone")),
    linkedin_url: null,
    industry: cleanIndustry,
    // keep the file's own subindustry label (canonical casing); only classify when the file has none
    subindustry: sub ? canonicalSubindustry(sub) : classifySubindustry([cleanIndustry, description, companyName]),
    keywords: [],
    // historical files sometimes carry department labels in companyDescription; ignore 1–2 word values
    description: description && description.split(" ").length > 3 ? description : null,
    employee_count: employeesFromText(g("employees")),
    hq_city: null, hq_state: null, hq_country: null,
    apollo_id: null,
  } : null;
  const seniorityGuess = seniorityFromTitle(title); // used for ICP matching only, never exported
  const jl = g("job_level"); // export jobLevel only when the file itself has one
  return {
    company,
    contact: {
      first_name: normPersonName(first), last_name: normPersonName(last), title, seniority: seniorityGuess,
      job_level: jl,
      department: normDepartment(g("department")), headline: g("headline"), summary: g("summary"),
      email: normEmail(g("email")), phone: normPhone(g("phone")), linkedin_url: normLinkedIn(g("linkedin")),
      city: g("city") ?? loc.city, state, country, apollo_id: null, tier: g("tier"),
    },
  };
}

// ── SmartProspect ──

/** SmartProspect gives the PERSON's location only — company HQ fields stay empty rather than being guessed. */
export function companyFromSmartProspect(c: Record<string, unknown>): CompanyInput | null {
  const co = (c.company ?? {}) as Record<string, unknown>;
  const name = clean(co.name);
  const domain = normDomain(co.website);
  if (!name && !domain) return null;
  const industry = titleCase(clean(c.industry));
  const sub = clean(c.subIndustry);
  const hc = parseHeadcount(c.companyHeadCount);
  return {
    name, normalized_name: name ? normCompanyName(name) ?? name.toLowerCase() : null,
    domain, website: clean(co.website), phone: null, linkedin_url: null,
    industry, subindustry: classifySubindustry([sub, industry, name]) ?? null,
    keywords: sub ? [sub] : [], description: null,
    employee_count: hc.min != null && hc.min === hc.max ? hc.min : null,
    employee_min: hc.min, employee_max: hc.max,
    hq_city: null, hq_state: null, hq_country: null, apollo_id: null,
  };
}

const SP_LEVEL: Record<string, string> = { "c-level": "c_suite", "vp-level": "vp", "director-level": "director", "manager-level": "manager", owner: "owner", partner: "partner", "senior": "senior", staff: "entry" };

export function contactFromSmartProspect(c: Record<string, unknown>, found?: { email_id?: string } | null): ContactInput {
  const title = normTitle(c.title);
  const lvl = clean(c.level)?.toLowerCase() ?? null;
  const seniority = (lvl && SP_LEVEL[lvl]) ?? seniorityFromTitle(title);
  return {
    first_name: normPersonName(c.firstName), last_name: normPersonName(c.lastName), title, seniority,
    job_level: clean(c.level), // SmartProspect's own level label, exported as-is
    department: normDepartment(c.department), headline: null, summary: null,
    email: normEmail(found?.email_id), // only the email returned by find-emails; search-result emails are not trusted
    phone: null, linkedin_url: normLinkedIn(String(c.linkedin ?? "").replace(/^(?!https?:)/, "https://")),
    city: clean(c.city), state: normState(c.state), country: normCountry(c.country), apollo_id: null,
  };
}
