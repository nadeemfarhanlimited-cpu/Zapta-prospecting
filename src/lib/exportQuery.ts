import { q, q1 } from "./db";
import type { ExportRecord } from "./csv/export";

export type ExportFilters = {
  job_id?: string | null;
  run_id?: string | null;            // extraction agent run
  complete_only?: boolean;           // must have first + last name, title, a usable email, company and website
  has_email?: boolean;               // only records with an email
  has_phone?: boolean;               // only records with the person's own phone
  qualified_only?: boolean;          // only contacts that passed ICP qualification (in the job, or in any job)
  review_status?: ("pending" | "approved" | "rejected")[];
  email_status?: string[];
  usage_status?: ("Unused" | "Used")[];
  data_source?: string[];
  state?: string | null;
  search?: string | null;
  limit?: number;
  offset?: number;
};

/** A record is "complete" when it has first name, last name, title, a usable email (not invalid / throwaway),
 *  company name and website. Phone, location and LinkedIn are optional (most sources don't return personal phones).
 *  Expects contacts as c and companies as co. */
export const COMPLETE_SQL = `(nullif(c.first_name,'') is not null and nullif(c.last_name,'') is not null and nullif(c.title,'') is not null
  and nullif(c.email_normalized,'') is not null and c.email_status not in ('invalid','disposable','no_email')
  and nullif(co.name,'') is not null and nullif(co.domain,'') is not null)`;

/** Which of a run's records go in the file. Every file has the 23 standard columns plus "Email Status" and "Verified At". */
export const EXPORT_SETS: Record<string, { label: string; filters: Partial<ExportFilters> }> = {
  all: { label: "All", filters: {} },
  valid: { label: "Verified", filters: { email_status: ["valid"] } },
  deliverable: { label: "Valid + catch-all", filters: { email_status: ["valid", "catch_all"] } },
  with_email: { label: "With email", filters: { has_email: true } },
  with_phone: { label: "With phone", filters: { has_phone: true } },
  complete: { label: "Complete", filters: { complete_only: true } },
};

export function exportWhere(f: ExportFilters): { where: string; params: unknown[] } {
  const w: string[] = [];
  const p: unknown[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); w.push(sql.replace("?", `$${p.length}`)); };
  if (f.job_id) add("exists (select 1 from job_people jp where jp.contact_id = c.id and jp.job_id = ?" + (f.qualified_only ? " and jp.state = 'qualified')" : ")"), f.job_id);
  else if (f.qualified_only) w.push("exists (select 1 from job_people jp where jp.contact_id = c.id and jp.state = 'qualified')");
  if (f.run_id) add("exists (select 1 from extraction_run_contacts x where x.contact_id = c.id and x.run_id = ?)", f.run_id);
  if (f.complete_only) w.push(COMPLETE_SQL);
  if (f.has_email) w.push("nullif(c.email_normalized,'') is not null");
  if (f.has_phone) w.push("nullif(c.phone,'') is not null");
  if (f.review_status?.length) add("c.review_status = any(?)", f.review_status);
  if (f.email_status?.length) add("c.email_status = any(?)", f.email_status);
  if (f.usage_status?.length) add("c.usage_status = any(?)", f.usage_status);
  if (f.data_source?.length) add("c.data_source = any(?)", f.data_source);
  if (f.state) add("c.state = ?", f.state);
  if (f.search) add("(c.email_normalized ilike ? or co.name ilike $" + (p.length + 1) + " or (c.first_name || ' ' || coalesce(c.last_name,'')) ilike $" + (p.length + 1) + ")", `%${f.search}%`);
  // suppressed contacts never export
  w.push(`not exists (select 1 from suppression_list s where (s.type='email' and s.value = c.email_normalized)
          or (s.type='domain' and (s.value = split_part(c.email_normalized,'@',2) or s.value = co.domain))
          or (s.type='linkedin' and s.value = c.linkedin_normalized) or (s.type='company' and s.value = co.normalized_name))`);
  return { where: w.length ? `where ${w.join(" and ")}` : "", params: p };
}

export async function fetchExportRecords(f: ExportFilters): Promise<ExportRecord[]> {
  const { where, params } = exportWhere(f);
  const limit = Math.min(f.limit ?? 50_000, 200_000);
  return q<ExportRecord>(
    `select c.id as contact_id, c.first_name, c.last_name, c.title, c.job_level, c.email, c.email_normalized, c.phone, c.linkedin_url,
            c.city, c.state, c.country, c.headline, c.summary, c.department, c.usage_status, c.data_source, c.tier, c.email_status, c.email_verified_at,
            co.name as company_name, co.domain as company_domain, co.phone as company_phone, co.industry as company_industry,
            co.subindustry as company_subindustry, co.description as company_description, co.employee_count as company_employee_count, co.employee_min as company_employee_min, co.employee_max as company_employee_max
     from contacts c left join companies co on co.id = c.company_id
     ${where}
     order by c.created_at, c.id
     limit ${limit} offset ${Math.max(0, f.offset ?? 0)}`,
    params,
  );
}

export async function countExport(f: ExportFilters): Promise<number> {
  const { where, params } = exportWhere(f);
  const r = await q<{ n: number }>(`select count(*)::int n from contacts c left join companies co on co.id = c.company_id ${where}`, params);
  return r[0].n;
}

/** Per-run totals: verification results and how many records have each field (Extraction Center metrics). */
export async function runCounts(id: string) {
  return q1<Record<string, number>>(`select count(*)::int total, count(c.email_normalized)::int with_email,
      count(*) filter (where c.email_status='valid')::int valid, count(*) filter (where c.email_status='invalid')::int invalid,
      count(*) filter (where c.email_status='catch_all')::int catch_all, count(*) filter (where c.email_status='unknown')::int unknown,
      count(*) filter (where c.email_status='disposable')::int disposable,
      count(*) filter (where c.email_status='unverified' and c.email_normalized is not null)::int unverified,
      count(*) filter (where ${COMPLETE_SQL})::int complete,
      count(*) filter (where x.outcome in ('new','owned'))::int new_records, count(*) filter (where x.outcome='duplicate_kept')::int kept,
      count(*) filter (where exists (select 1 from email_verification_jobs j where j.email_normalized=c.email_normalized and j.status='pending'))::int verifying,
      count(nullif(c.phone,''))::int with_phone, count(nullif(co.phone,''))::int with_company_phone, count(nullif(co.domain,''))::int with_website, count(nullif(c.title,''))::int with_title,
      count(nullif(c.linkedin_url,''))::int with_linkedin, count(*) filter (where nullif(c.first_name,'') is not null and nullif(c.last_name,'') is not null)::int with_name,
      count(nullif(co.name,''))::int with_company, count(*) filter (where coalesce(nullif(c.city,''), nullif(c.state,''), nullif(c.country,'')) is not null)::int with_location,
      count(nullif(co.industry,''))::int with_industry, count(*) filter (where co.employee_count is not null or co.employee_min is not null)::int with_headcount,
      count(*) filter (where nullif(c.phone,'') is not null or nullif(co.phone,'') is not null)::int with_any_phone,
      count(*) filter (where c.email_normalized is not null and nullif(c.phone,'') is not null)::int with_email_and_phone,
      count(*) filter (where c.email_status in ('valid','catch_all'))::int deliverable,
      count(*) filter (where c.email_status='valid' and nullif(c.phone,'') is not null)::int valid_with_phone,
      count(*) filter (where c.email_normalized is null)::int missing_email,
      count(*) filter (where nullif(c.phone,'') is null)::int missing_phone
      from extraction_run_contacts x join contacts c on c.id=x.contact_id left join companies co on co.id=c.company_id where x.run_id=$1`, [id]);
}
