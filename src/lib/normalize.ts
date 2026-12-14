// Field normalization. Pure functions — no I/O — so they are unit-tested directly.

const PLACEHOLDERS = new Set(["", "na", "n/a", "null", "none", "undefined", "--", "-", "no data found", "<br>", "nan"]);

/** Trim, collapse whitespace, and turn placeholder junk ("NA", "No data found", "--") into null. */
export function clean(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return PLACEHOLDERS.has(s.toLowerCase()) ? null : s;
}

export function normEmail(v: unknown): string | null {
  const s = clean(v)?.toLowerCase().replace(/^mailto:/, "");
  if (!s) return null;
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(s) ? s : null;
}

export function normDomain(v: unknown): string | null {
  let s = clean(v)?.toLowerCase();
  if (!s) return null;
  if (s.includes("@")) s = s.split("@").pop()!;
  s = s.replace(/^[a-z]+:\/\//, "").replace(/^www\d?\./, "");
  s = s.split(/[/?#:]/)[0];
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return null;
  // social / link hubs are not company domains
  if (/(^|\.)(linkedin\.com|facebook\.com|instagram\.com|beacons\.ai|linktr\.ee|twitter\.com|x\.com)$/.test(s)) return null;
  return s;
}

const FREE_MAIL = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "aol.com", "icloud.com", "me.com", "live.com", "msn.com", "comcast.net", "att.net", "sbcglobal.net", "verizon.net", "ymail.com", "protonmail.com", "mac.com", "bellsouth.net", "cox.net"]);
export const isFreeMail = (email: string | null) => !!email && FREE_MAIL.has(email.split("@")[1] ?? "");

/** Canonical LinkedIn profile/company URL: https://www.linkedin.com/in/<slug> (lower-cased slug, no query/trailing slash). */
export function normLinkedIn(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  const m = s.match(/linkedin\.com\/(in|company|pub|sales\/lead|sales\/people)\/([^/?#\s,]+)/i);
  if (!m) return null;
  const kind = m[1].toLowerCase().startsWith("sales") ? "in" : m[1].toLowerCase();
  let slug = decodeURIComponent(m[2]);
  // LinkedIn member URNs (ACwAA…) are case-sensitive; vanity slugs are not.
  if (!/^ACw/.test(slug)) slug = slug.toLowerCase();
  return `https://www.linkedin.com/${kind}/${slug}`;
}

/** US/CA numbers → (XXX) XXX-XXXX; others keep +digits. Returns null for junk. */
/** Phone key for suppression / DNC matching: digits only, US numbers without the leading 1. */
export function phoneKey(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  const d = s.replace(/(?:ext\.?|x)\s*\d{1,6}$/i, "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return d.slice(1);
  return d.length >= 8 && d.length <= 15 ? d : null;
}

export function normPhone(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  if (/e\+\d+$/i.test(s)) return null; // Excel scientific-notation corruption, digits are lost
  const ext = s.match(/(?:ext\.?|x)\s*(\d{1,6})$/i)?.[1];
  const digits = s.replace(/(?:ext\.?|x)\s*\d{1,6}$/i, "").replace(/\D/g, "");
  let out: string | null = null;
  if (digits.length === 10) out = `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  else if (digits.length === 11 && digits.startsWith("1")) out = `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  else if (digits.length >= 8 && digits.length <= 15) out = `+${digits}`;
  if (!out) return null;
  return ext ? `${out} x${ext}` : out;
}

const COMPANY_SUFFIX = /\b(incorporated|inc|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|plc|lp|llp|pllc|pc|group|holdings)\b\.?/g;
export function normCompanyName(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  return s.toLowerCase().replace(/&/g, " and ").replace(/[.,'’"()]/g, " ").replace(COMPANY_SUFFIX, " ").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim() || null;
}

/** Title-case names that arrive ALL CAPS or all lower; leave mixed-case (McDonald, DeAngelo) alone. */
export function normPersonName(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  if (s !== s.toUpperCase() && s !== s.toLowerCase()) return s;
  return s.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (_, p, c) => p + c.toUpperCase());
}

const TITLE_ABBR: Record<string, string> = { vp: "VP", svp: "SVP", evp: "EVP", avp: "AVP", ceo: "CEO", cfo: "CFO", coo: "COO", cto: "CTO", cio: "CIO", cmo: "CMO", cro: "CRO", hr: "HR", it: "IT", pm: "PM" };
export function normTitle(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  if (s !== s.toUpperCase() && s !== s.toLowerCase()) return s;
  return s.toLowerCase().split(" ").map((w) => TITLE_ABBR[w.replace(/[^a-z]/g, "")] ?? (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
}

export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
export const CA_PROVINCES: Record<string, string> = { AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick", NL: "Newfoundland and Labrador", NS: "Nova Scotia", NT: "Northwest Territories", NU: "Nunavut", ON: "Ontario", PE: "Prince Edward Island", QC: "Quebec", SK: "Saskatchewan", YT: "Yukon" };
const STATE_BY_NAME = new Map(Object.values({ ...US_STATES, ...CA_PROVINCES }).map((n) => [n.toLowerCase(), n]));

export function normState(v: unknown): string | null {
  const s = clean(v)?.replace(/[-.]+$/, "").trim();
  if (!s) return null;
  const up = s.toUpperCase();
  if (US_STATES[up]) return US_STATES[up];
  if (CA_PROVINCES[up]) return CA_PROVINCES[up];
  return STATE_BY_NAME.get(s.toLowerCase()) ?? s.replace(/\b\w/g, (c) => c.toUpperCase());
}

const COUNTRY_ALIASES: Record<string, string> = {
  "united states": "United States", "united states of america": "United States", "united states of america (usa)": "United States", "us of america": "United States", usa: "United States", us: "United States", "u.s.": "United States", "u.s.a.": "United States", america: "United States",
  canada: "Canada", ca: "Canada", "united kingdom": "United Kingdom", uk: "United Kingdom", "great britain": "United Kingdom", england: "United Kingdom", australia: "Australia", au: "Australia",
};
export function normCountry(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  return COUNTRY_ALIASES[s.toLowerCase()] ?? s;
}

/** Country label in the export template's vocabulary ("USA", "Canada", ...). */
export function exportCountry(c: string | null): string {
  if (!c) return "";
  return c === "United States" ? "USA" : c;
}

export function locationString(city: string | null, state: string | null, country: string | null): string {
  return [city, state, country].filter(Boolean).join(", ");
}

/** "master_operations" / "finance" → "Operations" / "Finance & Administration" (template vocabulary). */
const DEPT: Record<string, string> = {
  master_operations: "Operations", operations: "Operations", master_sales: "Sales", sales: "Sales", master_finance: "Finance & Administration", finance: "Finance & Administration",
  master_marketing: "Marketing", marketing: "Marketing", master_human_resources: "Human Resources", human_resources: "Human Resources", c_suite: "C-Suite",
  master_information_technology: "Information Technology", information_technology: "Information Technology", master_engineering_technical: "Engineering & Technical",
  master_legal: "Legal", legal: "Legal", consulting: "Consulting", education: "Education", medical_health: "Medical & Health", product_management: "Product Management",
};
export function normDepartment(v: unknown): string | null {
  const arr = Array.isArray(v) ? v : [v];
  for (const raw of arr) {
    const s = clean(raw);
    if (!s) continue;
    const k = s.toLowerCase();
    return DEPT[k] ?? s.replace(/^master_/, "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return null;
}

/** Apollo seniority → template "jobLevel" vocabulary. */
const JOB_LEVEL: Record<string, string> = {
  owner: "Owner", founder: "Owner", c_suite: "Chief X Officer (CxO)", partner: "Partner", vp: "Vice President (VP)", head: "Director", director: "Director",
  manager: "Manager", senior: "Senior", entry: "Entry level", intern: "Unpaid / Internship",
};
export const jobLevelFromSeniority = (s: string | null) => (s ? JOB_LEVEL[s.toLowerCase()] ?? null : null);

/** Infer Apollo-style seniority from a title when the provider gave none (used for qualification only). */
export function seniorityFromTitle(title: string | null): string | null {
  if (!title) return null;
  const t = title.toLowerCase();
  if (/\b(owner|proprietor)\b/.test(t)) return "owner";
  if (/\b(founder|co-founder|cofounder)\b/.test(t)) return "founder";
  if (/\b(ceo|cfo|coo|cto|cio|cmo|cro|chief)\b/.test(t)) return "c_suite";
  if (/\bpartner\b/.test(t)) return "partner";
  if (/\b(vp|svp|evp|avp|vice president)\b/.test(t)) return "vp";
  if (/\bhead of\b/.test(t)) return "head";
  if (/\bdirector\b/.test(t)) return "director";
  if (/\b(manager|supervisor)\b/.test(t)) return "manager";
  if (/\b(senior|sr\.?|lead|principal)\b/.test(t)) return "senior";
  if (/\bintern\b/.test(t)) return "intern";
  return null;
}

/** Map an employee count to the export bucket label ("11-50-Emp"). */
const BUCKETS: [number, number | null][] = [[1, 10], [11, 50], [51, 200], [201, 500], [501, 1000], [1001, 5000], [5001, 10000], [10001, null]];
export function headcountBucket(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "";
  const b = BUCKETS.find(([lo, hi]) => n >= lo && (hi == null || n <= hi))!;
  return b[1] == null ? `${b[0]}+-Emp` : `${b[0]}-${b[1]}-Emp`;
}

export function nameDomainKey(first: string | null, last: string | null, domain: string | null): string | null {
  if (!first || !last || !domain) return null;
  const f = first.toLowerCase().replace(/[^a-z]/g, ""), l = last.toLowerCase().replace(/[^a-z]/g, "");
  return f && l ? `${f}|${l}|${domain}` : null;
}
