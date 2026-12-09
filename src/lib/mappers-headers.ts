/**
 * CSV import (Growme Organic exports, or files already in the 23-column template).
 * Header matching is case/space-insensitive and accepts common Growme/LinkedIn export names.
 */
const ALIASES: Record<string, string[]> = {
  first_name: ["first name", "firstname", "first"],
  last_name: ["last name", "lastname", "last"],
  full_name: ["full name", "name", "fullname"],
  title: ["title", "job title", "position", "designation"],
  job_level: ["joblevel", "job level", "seniority"],
  email: ["email", "email address", "work email", "business email"],
  website: ["website", "company website", "domain", "company domain"],
  company: ["company", "company name", "organization", "account name"],
  phone: ["contact", "phone", "phone number", "mobile", "direct phone"],
  company_phone: ["company contact", "company phone", "company phone number"],
  linkedin: ["linked in", "linkedin", "linkedin url", "linkedin profile", "person linkedin url", "profile url"],
  location: ["location", "person location"],
  industry: ["industry"],
  subindustry: ["real estate subindustry", "subindustry", "sub industry"],
  summary: ["summary", "about"],
  headline: ["headline"],
  department: ["department"],
  company_description: ["companydescription", "company description"],
  country: ["country"],
  state: ["state", "region"],
  city: ["city"],
  tier: ["tier", "segment"],
  employees: ["emp head-count", "employees", "employee count", "company size", "headcount", "# employees"],
};

export function headerMap(headers: string[]): Record<string, string> {
  const norm = (h: string) => h.toLowerCase().replace(/[\s_]+/g, " ").trim();
  const out: Record<string, string> = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const h = headers.find((x) => names.includes(norm(x)) || names.includes(norm(x).replace(/ /g, "")));
    if (h) out[field] = h;
  }
  return out;
}

