// Live "first 100 records" preview for Search Builder. Server-only.
// Each source is asked for up to 100 records that match the ICP, mapped into one common row shape,
// so the user can see exactly what a job would pull before spending any credits.
import type { IcpFilters } from "./icp/schema";
import { q } from "./db";
import { normState, normCountry } from "./normalize";
import { searchReady } from "./integrations";
import { spResolveBody, spSearchWiden } from "./providers/smartprospect";
import { spSearchBody } from "./providers/smartprospect-params";
import { apolloPeoplePreviewParams, apolloPeoplePreview } from "./providers/apollo";
import { instantlyPreview } from "./providers/instantly";
import { instantlySearchFilters } from "./providers/instantly-params";
import { pickFields } from "./agent/fields";

export type PreviewSource = "smartprospect" | "apollo" | "instantly" | "database";

export type PreviewRow = {
  name: string; title: string; seniority: string; company: string; domain: string;
  city: string; state: string; country: string; industry: string; headcount: string;
  linkedin: string; email: string; email_status: string; origin: string; phone?: string;
};

export type PreviewResult = {
  source: PreviewSource; total: number | null; rows: PreviewRow[];
  request?: unknown; error?: string; blocked?: boolean; note?: string;
};

const s = (v: unknown) => (v == null ? "" : String(v).trim());
const blank: PreviewRow = { name: "", title: "", seniority: "", company: "", domain: "", city: "", state: "", country: "", industry: "", headcount: "", linkedin: "", email: "", email_status: "", origin: "" };

export function shortError(e: unknown): { text: string; blocked: boolean } {
  const m = (e as Error)?.message ?? String(e);
  if (/API_INACCESSIBLE|not included in your Free plan|ACCESS_DENIED/i.test(m))
    return { text: "Your Apollo plan doesn't allow search through the API (Free plan). Upgrade to any paid Apollo plan and use a master API key.", blocked: true };
  if (/plan expired/i.test(m)) return { text: "The provider says your plan has expired (Smartlead: renew under Settings → Billing). The key itself is fine.", blocked: true };
  if (/HTTP 401|invalid api key|unauthor/i.test(m)) return { text: "The API key was rejected. Re-enter it in Source Integrations.", blocked: true };
  if (/HTTP 429|rate limit/i.test(m)) return { text: "The provider is rate-limiting requests. Wait a minute and try again.", blocked: false };
  return { text: m.replace(/^\w+: /, "").slice(0, 240), blocked: false };
}

async function smartprospect(f: IcpFilters, limit: number): Promise<PreviewResult> {
  const r = await searchReady("smartprospect");
  if (!r.ready) return { source: "smartprospect", total: null, rows: [], error: r.reason, blocked: true };
  let body: Record<string, unknown> = spSearchBody(f, limit);
  try {
    const resolved = await spResolveBody(body);
    const { contacts, total, body: used, widened } = await spSearchWiden(resolved.body);
    body = used;
    const notes = [...resolved.notes, ...widened.map((w) => `Nothing matched exactly, so the search was widened: ${w}`)];
    const rows = contacts.map((c) => {
      const co = (c.company ?? {}) as Record<string, unknown>;
      return {
        ...blank,
        name: s(c.fullName) || [s(c.firstName), s(c.lastName)].filter(Boolean).join(" "),
        title: s(c.title), seniority: s(c.level), company: s(co.name), domain: s(co.website).replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, ""),
        city: s(c.city), state: s(c.state), country: s(c.country), industry: s(c.subIndustry) || s(c.industry), headcount: s(c.companyHeadCount),
        linkedin: s(c.linkedin), email: "", email_status: "found on job run (1 credit if valid)", origin: "SmartProspect",
      };
    });
    return { source: "smartprospect", total, rows, request: body, note: ["Search is free. Emails are looked up only when you run a job.", ...notes].join(" · ") };
  } catch (e) {
    const { text, blocked } = shortError(e);
    return { source: "smartprospect", total: null, rows: [], request: body, error: text, blocked };
  }
}

async function apollo(f: IcpFilters, limit: number): Promise<PreviewResult> {
  const r = await searchReady("apollo");
  if (!r.ready) return { source: "apollo", total: null, rows: [], error: r.reason, blocked: true };
  const params = apolloPeoplePreviewParams(f, limit);
  try {
    const { people, total } = await apolloPeoplePreview(params);
    const rows = people.map((p) => {
      const o = (p.organization ?? {}) as Record<string, unknown>;
      return {
        ...blank,
        name: s(p.name) || [s(p.first_name), s(p.last_name) || s(p.last_name_obfuscated)].filter(Boolean).join(" "),
        title: s(p.title), seniority: s(p.seniority), company: s(o.name), domain: s(o.primary_domain) || s(o.website_url).replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, ""),
        city: s(p.city), state: s(p.state), country: s(p.country), industry: s(o.industry), headcount: s(o.estimated_num_employees),
        linkedin: s(p.linkedin_url), email: "", email_status: p.has_email ? "available (enrich to reveal)" : "", origin: "Apollo",
        phone: s((o.primary_phone as Record<string, unknown> | undefined)?.sanitized_number) || s(o.phone),
      };
    });
    return { source: "apollo", total, rows, request: params, note: "People search uses no Apollo credits. Revealing emails does, and only happens on a job run." };
  } catch (e) {
    const { text, blocked } = shortError(e);
    return { source: "apollo", total: null, rows: [], request: params, error: text, blocked };
  }
}

async function instantly(f: IcpFilters, limit: number): Promise<PreviewResult> {
  const r = await searchReady("instantly");
  if (!r.ready) return { source: "instantly", total: null, rows: [], error: r.reason === "API key not configured" ? "Add your Instantly API key in Source Integrations to compare its leads." : r.reason, blocked: true };
  try {
    const { leads, total, redacted, request } = await instantlyPreview(f);
    const rows = leads.slice(0, limit).map((l) => {
      const p = pickFields(l);
      return {
        ...blank,
        name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" "), title: p.title ?? "", company: p.company ?? "",
        domain: (p.domain ?? "").replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, ""), phone: p.phone ?? "", email: p.email ?? "",
        city: p.city ?? "", state: p.state ?? "", country: p.country ?? "", industry: p.industry ?? "", headcount: p.headcount ?? "",
        linkedin: p.linkedin ?? "", email_status: "found on enrichment (Instantly credits)", origin: "Instantly",
      };
    });
    return { source: "instantly", total, rows, request, note: `Preview is free (Instantly returns up to 50 here). Emails and phones come only with an Instantly enrichment run (credits).${redacted ? ` ${redacted} results hidden by Instantly (plan limit).` : ""}` };
  } catch (e) {
    const { text, blocked } = shortError(e);
    return { source: "instantly", total: null, rows: [], request: { search_filters: instantlySearchFilters(f) }, error: /HTTP 40[23]/.test(text) ? "Instantly refused the SuperSearch request: the key needs SuperSearch access (supersearch_enrichments:read) and a plan that includes it." : text, blocked: blocked || /HTTP 40[23]/.test(text) };
  }
}

/**
 * SQL filter for records you already own (CSV imports, Growme Organic exports, earlier jobs).
 * A field the record doesn't have (no state, no headcount, no country) counts as "unknown" and the record stays in;
 * only a value that contradicts the ICP removes it. Growme exports often lack state/headcount, so this keeps them visible.
 */
export function databaseWhere(f: IcpFilters, origins: string[], opts: { excludeExtracted?: boolean; skipUsed?: boolean } = {}) {
  const where: string[] = [], args: unknown[] = [];
  const $ = (v: unknown) => { args.push(v); return `$${args.length}`; };
  const like = (xs: string[]) => xs.map((x) => `%${x.toLowerCase()}%`);
  const lower = (xs: string[]) => [...new Set(xs.map((x) => x.toLowerCase()))];

  const titleReq = [...f.titles.required, ...f.seniorities.required.map((x) => (x === "c_suite" ? "chief" : x.replace(/_/g, " ")))];
  if (titleReq.length) where.push(`(lower(coalesce(c.title,'')) like any(${$(like(titleReq))}) or lower(coalesce(c.seniority,'')) = any(${$(f.seniorities.required)}))`);
  if (f.titles.excluded.length) where.push(`not (lower(coalesce(c.title,'')) like any(${$(like(f.titles.excluded))}))`);

  const ind = [...f.industries.required, ...f.subindustries.required, ...f.company_keywords.required];
  if (ind.length) where.push(`(lower(coalesce(co.industry,'')||' '||coalesce(co.subindustry,'')||' '||coalesce(co.name,'')||' '||coalesce(array_to_string(co.keywords,' '),'')) like any(${$(like(ind))}))`);
  const indEx = [...f.industries.excluded, ...f.company_keywords.excluded, ...f.excluded_company_types];
  if (indEx.length) where.push(`not (lower(coalesce(co.industry,'')||' '||coalesce(co.subindustry,'')) like any(${$(like(indEx))}))`);

  // location: pass when it matches, or when the record has no value for that field at all (unknown)
  const loc = (vals: string[], person: string, hq: string) => {
    if (!vals.length) return;
    const p = $(lower(vals));
    where.push(`(lower(coalesce(c.${person},'')) = any(${p}) or lower(coalesce(co.${hq},'')) = any(${p}) or (nullif(c.${person},'') is null and nullif(co.${hq},'') is null))`);
  };
  loc(f.states.required.flatMap((x) => [x, normState(x) ?? x]), "state", "hq_state");
  const isUS = (x: string) => /^(us|usa|u\.s\.a?\.?|united states( of america)?)$/i.test(x.trim());
  loc(f.countries.required.flatMap((x) => (isUS(x) ? [x, "USA", "US", "United States", "United States of America"] : [x, normCountry(x) ?? x])), "country", "hq_country");
  loc(f.cities.required, "city", "hq_city");

  const { min, max, state } = f.employee_range;
  if (state === "required" && min != null) where.push(`coalesce(co.employee_count, co.employee_max, co.employee_min, 2147483647) >= ${$(min)}`);
  if (state === "required" && max != null) where.push(`coalesce(co.employee_count, co.employee_min, 0) <= ${$(max)}`);
  if (origins.length) where.push(`c.data_source = any(${$(origins)})`);
  where.push(`c.email_status <> all(${$(["invalid", "disposable"])})`);
  if (opts.excludeExtracted) {
    where.push("not exists (select 1 from extraction_run_contacts x where x.contact_id = c.id)");
    // never hand out anything on the suppression / do-not-contact list
    where.push(`not exists (select 1 from suppression_list s where (s.type='email' and s.value=c.email_normalized)
      or (s.type='domain' and (s.value=co.domain or s.value=split_part(c.email_normalized,'@',2))) or (s.type='linkedin' and s.value=c.linkedin_normalized)
      or (s.type='company' and s.value=co.normalized_name)
      or (s.type='phone' and s.value in (right(regexp_replace(coalesce(c.phone,''),'\\D','','g'),10), right(regexp_replace(coalesce(co.phone,''),'\\D','','g'),10))))`);
  }
  if (opts.skipUsed) where.push("c.usage_status <> 'Used'");
  return { where: where.length ? `where ${where.join(" and ")}` : "", args };
}

async function database(f: IcpFilters, limit: number, origins: string[]): Promise<PreviewResult> {
  const { where: w, args } = databaseWhere(f, origins);
  try {
    const total = Number((await q<{ n: number }>(`select count(*)::int n from contacts c left join companies co on co.id = c.company_id ${w}`, args))[0]?.n ?? 0);
    const rs = await q<Record<string, unknown>>(
      `select c.first_name, c.last_name, c.title, c.seniority, c.job_level, c.email, c.email_status, c.linkedin_url, c.city, c.state, c.country, c.data_source,
              nullif(c.phone,'') phone, co.name company, co.domain, co.industry, co.subindustry, co.employee_count, co.employee_min, co.employee_max, co.hq_state, co.hq_country
         from contacts c left join companies co on co.id = c.company_id ${w}
        order by (c.email_normalized is not null and c.phone is not null and c.title is not null and co.domain is not null) desc,
                 (c.email_status = 'valid') desc, c.usage_status = 'Used', c.updated_at desc limit ${Math.min(limit, 500)}`, args);
    const rows = rs.map((r) => ({
      ...blank,
      name: [s(r.first_name), s(r.last_name)].filter(Boolean).join(" "), title: s(r.title), seniority: s(r.job_level) || s(r.seniority),
      company: s(r.company), domain: s(r.domain), city: s(r.city), state: s(r.state) || s(r.hq_state), country: s(r.country) || s(r.hq_country),
      industry: s(r.subindustry) || s(r.industry),
      headcount: r.employee_count != null ? s(r.employee_count) : r.employee_min != null ? `${s(r.employee_min)}–${s(r.employee_max) || "+"}` : "",
      linkedin: s(r.linkedin_url), email: s(r.email), email_status: s(r.email_status), origin: s(r.data_source), phone: s(r.phone),
    }));
    return { source: "database", total, rows, note: "Records you already own: CSV imports, Growme Organic exports/webhook and earlier runs. Rows missing state, country or headcount are kept as \"unknown\". No credits used." };
  } catch (e) {
    return { source: "database", total: null, rows: [], error: shortError(e).text };
  }
}

export async function previewSource(source: PreviewSource, f: IcpFilters, opts: { limit?: number; origins?: string[] } = {}): Promise<PreviewResult> {
  const limit = Math.max(1, Math.min(100, opts.limit ?? 100));
  if (source === "smartprospect") return smartprospect(f, limit);
  if (source === "apollo") return apollo(f, limit);
  if (source === "instantly") return instantly(f, limit);
  return database(f, limit, opts.origins ?? []);
}
