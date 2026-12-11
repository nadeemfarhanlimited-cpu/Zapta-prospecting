// Reads every useful field from a provider record, whatever the provider calls it and however deep it sits
// (top level, `payload`, `company`, `enrichment`…). Providers spell the same field many ways
// (companyDomain / company_domain / website …), and a missed spelling silently loses data.

export type Picked = {
  first_name: string | null; last_name: string | null; full_name: string | null; title: string | null; email: string | null;
  phone: string | null;          // the PERSON's phone (mobile / direct / personal)
  company_phone: string | null;  // company switchboard
  company: string | null; domain: string | null; linkedin: string | null; company_linkedin: string | null;
  location: string | null; city: string | null; state: string | null; country: string | null;
  industry: string | null; headcount: string | null; seniority: string | null; department: string | null; headline: string | null;
};

const KEYS: Record<keyof Picked, string[]> = {
  first_name: ["firstname", "first_name", "fname", "givenname"],
  last_name: ["lastname", "last_name", "lname", "surname", "familyname"],
  full_name: ["fullname", "full_name", "name", "contactname", "personname"],
  title: ["jobtitle", "job_title", "title", "position", "role", "designation"],
  email: ["email", "workemail", "work_email", "businessemail", "email_id", "emailaddress", "verifiedemail", "professionalemail"],
  phone: ["phone", "phonenumber", "phone_number", "mobile", "mobilephone", "mobile_phone", "mobilenumber", "personalphone", "personal_phone", "directphone", "direct_phone", "directdial", "cellphone", "cell", "contactphone"],
  company_phone: ["companyphone", "company_phone", "organizationphone", "hqphone", "officephone", "mainphone"],
  company: ["companyname", "company_name", "organizationname", "organization_name", "company", "employer", "accountname"],
  domain: ["companydomain", "company_domain", "domain", "website", "companywebsite", "company_website", "websiteurl", "website_url", "primarydomain", "primary_domain", "url"],
  linkedin: ["linkedin", "linkedinurl", "linkedin_url", "linkedinprofile", "personlinkedin", "profileurl"],
  company_linkedin: ["companylinkedin", "company_linkedin", "companylinkedinurl"],
  location: ["location", "personlocation", "contactlocation", "address"],
  city: ["city", "personcity", "contactcity"],
  state: ["state", "region", "personstate", "contactstate", "province"],
  country: ["country", "personcountry", "contactcountry", "countryname"],
  industry: ["industry", "companyindustry", "company_industry", "subindustry"],
  headcount: ["companyheadcount", "employees", "employeecount", "employee_count", "companysize", "company_size", "headcount", "numberofemployees"],
  seniority: ["level", "seniority", "joblevel", "job_level"],
  department: ["department", "departments", "function"],
  headline: ["headline", "summary"],
};
const norm = (k: string) => k.toLowerCase().replace(/[^a-z_]/g, "");
const LOOKUP = new Map<string, keyof Picked>();
for (const [field, keys] of Object.entries(KEYS) as [keyof Picked, string[]][]) for (const k of keys) LOOKUP.set(norm(k), field);
// nested objects whose keys describe the COMPANY, not the person
const COMPANY_OBJ = /^(company|organization|org|account|employer)$/i;
const COMPANY_MAP: Partial<Record<keyof Picked, keyof Picked>> = { full_name: "company", phone: "company_phone", linkedin: "company_linkedin", location: "location" };

function val(v: unknown): string | null {
  if (v == null) return null;
  if (Array.isArray(v)) { const x = v.map(val).filter(Boolean); return x.length ? x.join(", ") : null; }
  if (typeof v === "object") { const o = v as Record<string, unknown>; return val(o.sanitized_number ?? o.number ?? o.value ?? o.url ?? o.name ?? null); }
  const s = String(v).trim();
  return s && !/^(null|undefined|n\/a|-|none)$/i.test(s) ? s : null;
}

export function pickFields(rec: unknown): Picked {
  const out = Object.fromEntries(Object.keys(KEYS).map((k) => [k, null])) as Picked;
  const walk = (o: unknown, inCompany: boolean, depth: number) => {
    if (!o || typeof o !== "object" || depth > 4) return;
    if (Array.isArray(o)) { if (o.length && typeof o[0] === "object") walk(o[0], inCompany, depth + 1); return; }
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (v && typeof v === "object" && !Array.isArray(v) && !("sanitized_number" in (v as object)) && !("number" in (v as object))) {
        walk(v, inCompany || COMPANY_OBJ.test(k), depth + 1);
        continue;
      }
      let f = LOOKUP.get(norm(k));
      if (!f) continue;
      if (inCompany) f = COMPANY_MAP[f] ?? (f === "company" || f === "domain" || f === "industry" || f === "headcount" || f === "company_phone" || f === "company_linkedin" ? f : undefined);
      if (!f) continue;
      const x = val(v);
      if (x && !out[f]) out[f] = x; // top-level / first seen wins
    }
  };
  walk(rec, false, 0);
  if (out.domain && /linkedin\.com|facebook\.com/i.test(out.domain)) out.domain = null; // a social URL isn't the company website
  if (out.email && !/@/.test(out.email)) out.email = null;
  if (!out.first_name && !out.last_name && out.full_name) {
    const [a, ...b] = out.full_name.split(/\s+/);
    out.first_name = a ?? null; out.last_name = b.join(" ") || null;
  }
  if (out.location && !(out.city || out.state || out.country)) {
    const parts = out.location.split(",").map((x) => x.trim()).filter(Boolean);
    if (parts.length >= 3) { out.city = parts[0]; out.state = parts[parts.length - 2]; out.country = parts[parts.length - 1]; }
    else if (parts.length === 2) { out.city = parts[0]; out.state = parts[1]; }
    else if (parts.length === 1) out.country = parts[0];
  }
  return out;
}
