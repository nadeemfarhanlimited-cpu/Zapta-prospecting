import { exportCountry, headcountBucket, locationString } from "../normalize";

/** The authoritative 23 headers, exact spelling and order, from the supplied sample CSV. */
export const EXPORT_HEADERS = [
  "First Name", "Last Name", "Title", "jobLevel", "Email", "Website", "Company", "Contact", "Company Contact", "lInked in",
  "Location", "Industry", "Real Estate Subindustry", "summary", "headline", "department", "companyDescription", "Country",
  "Tier", "Emp_Head-Count", "Status", "Data source", "State",
] as const;
export type ExportHeader = (typeof EXPORT_HEADERS)[number];

/** Joined contact + company record as read from the database. */
export type ExportRecord = {
  contact_id: string;
  first_name: string | null; last_name: string | null; title: string | null; job_level: string | null;
  email: string | null; email_normalized: string | null; phone: string | null; linkedin_url: string | null;
  city: string | null; state: string | null; country: string | null;
  headline: string | null; summary: string | null; department: string | null;
  usage_status: string; data_source: string; tier?: string | null;
  email_status?: string | null; email_verified_at?: string | Date | null;
  company_name: string | null; company_domain: string | null; company_phone: string | null; company_industry: string | null;
  company_subindustry: string | null; company_description: string | null; company_employee_count: number | null;
  company_employee_min?: number | null; company_employee_max?: number | null;
};

export type ExportOptions = {
  tier?: string;           // segment label written to "Tier" (blank when not set)
  bom?: boolean;           // UTF-8 BOM so Excel detects encoding (default true)
  verification?: boolean;  // append "Email Status" + "Verified At" after the 23 standard columns
};

/** Extra columns written after the 23 standard ones when ExportOptions.verification is on. */
export const VERIFICATION_HEADERS = ["Email Status", "Verified At"] as const;
const STATUS_LABEL: Record<string, string> = { valid: "Valid", invalid: "Invalid", catch_all: "Catch-all", unknown: "Unknown", disposable: "Disposable", error: "Error", unverified: "Not verified", no_email: "" };
export function verificationCells(r: ExportRecord): string[] {
  if (!r.email) return ["", ""];
  const at = r.email_verified_at ? new Date(r.email_verified_at) : null;
  return [STATUS_LABEL[r.email_status ?? "unverified"] ?? String(r.email_status ?? ""), at && !isNaN(at.getTime()) && r.email_status !== "unverified" ? at.toISOString().slice(0, 10) : ""];
}

const SOURCE_LABEL: Record<string, string> = { apollo: "Apollo", smartprospect: "SmartProspect", growme: "Growme Organic", salesnav: "Sales Navigator", manual: "Manual", import: "Import" };
export const sourceLabel = (s: string) => SOURCE_LABEL[s] ?? s;

/**
 * Column semantics (documented in README "CSV mapping"):
 *  Contact          = the person's own phone number from the provider (blank if none)
 *  Company Contact  = the company's main phone number
 *  Location         = person's "City, State, Country"; State = person's state
 *  Status           = "Unused" until pushed to a Smartlead campaign, then "Used"
 * Unknown values are always blank — never "NA" / "No data found" / guessed.
 */
export function toRow(r: ExportRecord, o: ExportOptions = {}): Record<ExportHeader, string> {
  const s = (v: string | null | undefined) => v ?? "";
  return {
    "First Name": s(r.first_name),
    "Last Name": s(r.last_name),
    Title: s(r.title),
    jobLevel: s(r.job_level),
    Email: s(r.email),
    Website: s(r.company_domain),
    Company: s(r.company_name),
    Contact: s(r.phone),
    "Company Contact": s(r.company_phone),
    "lInked in": s(r.linkedin_url),
    Location: locationString(r.city, r.state, r.country),
    Industry: s(r.company_industry),
    "Real Estate Subindustry": s(r.company_subindustry),
    summary: s(r.summary),
    headline: s(r.headline),
    department: s(r.department),
    companyDescription: s(r.company_description),
    Country: exportCountry(r.country),
    Tier: o.tier ? o.tier : s(r.tier), // export-level label wins; otherwise the record's imported tier
    "Emp_Head-Count": r.company_employee_count != null ? headcountBucket(r.company_employee_count)
      : r.company_employee_min != null ? `${r.company_employee_min}-${r.company_employee_max ?? "+"}-Emp`.replace("-+-", "+-") : "",
    Status: s(r.usage_status),
    "Data source": sourceLabel(r.data_source),
    State: s(r.state),
  };
}

function cell(v: string): string {
  let x = v.replace(/\r?\n|\r/g, " ");
  // Neutralize spreadsheet formula injection (=, +, -, @ at start) — but keep phone numbers like +1… intact.
  if (/^[=@]/.test(x) || (/^[+-]/.test(x) && !/^[+-][\d\s().-]+$/.test(x))) x = `'${x}`;
  return /[",]/.test(x) || /^\s|\s$/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
}

/** Build CSV text. Rows are de-duplicated by normalized email (or contact id when there is no email). */
export function buildCsv(records: ExportRecord[], o: ExportOptions = {}): { csv: string; rows: number; duplicatesRemoved: number } {
  const seen = new Set<string>();
  const lines = [[...EXPORT_HEADERS, ...(o.verification ? VERIFICATION_HEADERS : [])].join(",")];
  let dupes = 0;
  for (const r of records) {
    const key = r.email_normalized ?? `id:${r.contact_id}`;
    if (seen.has(key)) { dupes++; continue; }
    seen.add(key);
    const row = toRow(r, o);
    const cells = EXPORT_HEADERS.map((h) => cell(row[h]));
    if (o.verification) cells.push(...verificationCells(r).map(cell));
    lines.push(cells.join(","));
  }
  const body = lines.join("\r\n") + "\r\n";
  return { csv: (o.bom === false ? "" : "﻿") + body, rows: lines.length - 1, duplicatesRemoved: dupes };
}
