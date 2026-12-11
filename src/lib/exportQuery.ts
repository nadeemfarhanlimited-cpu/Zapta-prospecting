import { q } from "./db";
import type { ExportRecord } from "./csv/export";

export type ExportFilters = {
  job_id?: string | null;
  run_id?: string | null;            // extraction agent run
  complete_only?: boolean;           // must have email, phone, title, company and website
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

/** A record is "complete" when it has every field ZAPTA requires: first name, last name, title, email (not invalid),
 *  the person's own phone (a company switchboard doesn't count), company name and website. Location and LinkedIn are optional.
 *  Expects contacts as c and companies as co. */
export const COMPLETE_SQL = `(nullif(c.first_name,'') is not null and nullif(c.last_name,'') is not null and nullif(c.title,'') is not null
  and nullif(c.email_normalized,'') is not null and c.email_status not in ('invalid','disposable','no_email')
  and nullif(c.phone,'') is not null and nullif(co.name,'') is not null and nullif(co.domain,'') is not null)`;

export function exportWhere(f: ExportFilters): { where: string; params: unknown[] } {
  const w: string[] = [];
  const p: unknown[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); w.push(sql.replace("?", `$${p.length}`)); };
  if (f.job_id) add("exists (select 1 from job_people jp where jp.contact_id = c.id and jp.job_id = ?" + (f.qualified_only ? " and jp.state = 'qualified')" : ")"), f.job_id);
  else if (f.qualified_only) w.push("exists (select 1 from job_people jp where jp.contact_id = c.id and jp.state = 'qualified')");
  if (f.run_id) add("exists (select 1 from extraction_run_contacts x where x.contact_id = c.id and x.run_id = ?)", f.run_id);
  if (f.complete_only) w.push(COMPLETE_SQL);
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
            c.city, c.state, c.country, c.headline, c.summary, c.department, c.usage_status, c.data_source, c.tier,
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
