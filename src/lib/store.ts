import type { PoolClient } from "pg";
import type { CompanyInput, ContactInput } from "./mappers";
import { nameDomainKey, normCompanyName, phoneKey } from "./normalize";

/**
 * Persistence with deduplication and field-level provenance.
 * Merge policy: a field is only written when (a) it is empty today, or (b) the incoming source ranks
 * strictly higher than the source that set the current value. Empty incoming values never overwrite.
 * Emails are never replaced once set — a conflicting email becomes a duplicate review instead.
 */
export const SOURCE_RANK: Record<string, number> = { manual: 100, apollo: 80, smartprospect: 75, growme: 60, import: 50 };
const rank = (s: string | undefined) => SOURCE_RANK[s ?? ""] ?? 40;

type Prov = Record<string, { source: string; at: string }>;

export function mergeFields<T extends Record<string, unknown>>(
  existing: Record<string, unknown>, incoming: T, prov: Prov, source: string, lockedFields: string[] = [],
): { updates: Partial<T>; prov: Prov } {
  const updates: Partial<T> = {};
  const next: Prov = { ...prov };
  const now = new Date().toISOString();
  for (const [k, v] of Object.entries(incoming)) {
    const empty = v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) continue;
    const cur = existing[k];
    const curEmpty = cur === null || cur === undefined || cur === "" || (Array.isArray(cur) && cur.length === 0);
    if (curEmpty) { (updates as Record<string, unknown>)[k] = v; next[k] = { source, at: now }; continue; }
    if (lockedFields.includes(k)) continue;
    if (JSON.stringify(cur) === JSON.stringify(v)) continue;
    if (rank(source) > rank(prov[k]?.source)) { (updates as Record<string, unknown>)[k] = v; next[k] = { source, at: now }; }
  }
  return { updates, prov: next };
}

function initialProv(obj: Record<string, unknown>, source: string): Prov {
  const now = new Date().toISOString();
  const p: Prov = {};
  for (const [k, v] of Object.entries(obj)) if (v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length)) p[k] = { source, at: now };
  return p;
}

const COMPANY_COLS = ["name", "normalized_name", "domain", "website", "phone", "linkedin_url", "industry", "subindustry", "keywords", "description", "employee_count", "employee_min", "employee_max", "hq_city", "hq_state", "hq_country", "apollo_id"] as const;

export async function upsertCompany(c: PoolClient, input: CompanyInput, source: string, ref: { providerRecordId: string; raw: unknown; jobId: string | null }): Promise<{ id: string; created: boolean }> {
  // identity: apollo id → domain → exact normalized name (only when neither side has a domain)
  let row = null as null | Record<string, unknown>;
  if (input.apollo_id) row = (await c.query("select * from companies where apollo_id = $1 for update", [input.apollo_id])).rows[0] ?? null;
  if (!row && input.domain) row = (await c.query("select * from companies where domain = $1 for update", [input.domain])).rows[0] ?? null;
  if (!row && !input.domain && input.normalized_name)
    row = (await c.query("select * from companies where normalized_name = $1 and domain is null order by created_at limit 1 for update", [input.normalized_name])).rows[0] ?? null;

  let id: string, created = false;
  if (row) {
    id = row.id as string;
    const { updates, prov } = mergeFields(row, input as unknown as Record<string, unknown>, row.field_provenance as Prov, source, ["domain", "apollo_id"]);
    // never null-out identity; update normalized_name with name
    if (updates.name) (updates as Record<string, unknown>).normalized_name = normCompanyName(updates.name as string) ?? (updates.name as string).toLowerCase();
    const keys = Object.keys(updates);
    if (keys.length) {
      const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(", ");
      await c.query(`update companies set ${sets}, field_provenance = $${keys.length + 2}, updated_at = now() where id = $1`,
        [id, ...keys.map((k) => (updates as Record<string, unknown>)[k]), JSON.stringify(prov)]);
    }
  } else {
    const vals = COMPANY_COLS.map((k) => (input as unknown as Record<string, unknown>)[k] ?? null);
    const r = await c.query(
      `insert into companies(${COMPANY_COLS.join(",")}, field_provenance) values (${COMPANY_COLS.map((_, i) => `$${i + 1}`).join(",")}, $${COMPANY_COLS.length + 1}) returning id`,
      [...vals, JSON.stringify(initialProv(input as unknown as Record<string, unknown>, source))],
    );
    id = r.rows[0].id;
    created = true;
  }
  await c.query(
    `insert into company_sources(company_id, provider, provider_record_id, job_id, raw) values ($1,$2,$3,$4,$5)
     on conflict (provider, provider_record_id) do update set raw = excluded.raw, fetched_at = now(), company_id = excluded.company_id`,
    [id, source, ref.providerRecordId, ref.jobId, JSON.stringify(ref.raw ?? {})],
  );
  return { id, created };
}

const CONTACT_COLS = ["first_name", "last_name", "title", "seniority", "job_level", "department", "headline", "summary", "email", "phone", "linkedin_url", "city", "state", "country", "apollo_id", "tier"] as const;

export type StoreOutcome = { outcome: "new" | "merged" | "duplicate_review"; contactId: string | null; matchKey?: string };

export async function upsertContact(
  c: PoolClient, input: ContactInput, companyId: string | null, companyDomain: string | null, source: string,
  ref: { providerRecordId: string; raw: unknown; jobId: string | null; usageStatus?: "Used" | "Unused" },
): Promise<StoreOutcome> {
  const email = input.email?.toLowerCase() ?? null;
  const li = input.linkedin_url;
  const ndk = nameDomainKey(input.first_name, input.last_name, companyDomain);

  const find = async (sql: string, v: unknown) => ((await c.query(sql + " for update", [v])).rows[0] ?? null) as Record<string, unknown> | null;
  let row: Record<string, unknown> | null = null, matchKey = "";
  if (email) { row = await find("select * from contacts where email_normalized = $1", email); matchKey = "email"; }
  if (!row && li) { row = await find("select * from contacts where linkedin_normalized = $1", li); matchKey = "linkedin"; }
  if (!row && input.apollo_id) { row = await find("select * from contacts where apollo_id = $1", input.apollo_id); matchKey = "apollo_id"; }
  if (!row && ndk) { row = await find("select * from contacts where name_domain_key = $1 order by created_at limit 1", ndk); matchKey = "name_domain"; }

  if (row) {
    // Same person by a weaker key but a different email → humans decide; keep existing untouched.
    if (row.email_normalized && email && row.email_normalized !== email) {
      await c.query(
        `insert into duplicate_reviews(entity_type, existing_id, candidate, match_key, match_value, job_id)
         select 'contact', $1, $2, $3, $4, $5
         where not exists (select 1 from duplicate_reviews where existing_id = $1 and candidate->>'email' = $6 and status = 'open')`,
        [row.id, JSON.stringify({ ...input, company_id: companyId, source, provider_record_id: ref.providerRecordId }), matchKey, matchKey === "name_domain" ? ndk : li ?? input.apollo_id, ref.jobId, email],
      );
      return { outcome: "duplicate_review", contactId: row.id as string, matchKey };
    }
    const { updates, prov } = mergeFields(row, input as unknown as Record<string, unknown>, row.field_provenance as Prov, source, ["email", "apollo_id"]);
    const u = updates as Record<string, unknown>;
    if (u.email) u.email_normalized = email;
    if (u.linkedin_url) {
      const taken = await c.query("select 1 from contacts where linkedin_normalized = $1 and id <> $2", [li, row.id]);
      if (taken.rowCount) delete u.linkedin_url; else u.linkedin_normalized = li;
    }
    if (!row.company_id && companyId) u.company_id = companyId;
    if (!row.name_domain_key && ndk) u.name_domain_key = ndk;
    if (u.email && row.email_status === "no_email") u.email_status = "unverified";
    if (ref.usageStatus === "Used" && row.usage_status !== "Used") u.usage_status = "Used";
    const keys = Object.keys(u);
    if (keys.length) {
      await c.query(`update contacts set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, field_provenance = $${keys.length + 2}, updated_at = now() where id = $1`,
        [row.id, ...keys.map((k) => u[k]), JSON.stringify(prov)]);
    }
    await linkSource(c, row.id as string, source, ref);
    return { outcome: "merged", contactId: row.id as string, matchKey };
  }

  const vals = CONTACT_COLS.map((k) => (input as unknown as Record<string, unknown>)[k] ?? null);
  const r = await c.query(
    `insert into contacts(${CONTACT_COLS.join(",")}, company_id, email_normalized, linkedin_normalized, name_domain_key, data_source, email_status, usage_status, field_provenance)
     values (${CONTACT_COLS.map((_, i) => `$${i + 1}`).join(",")}, ${[...Array(8)].map((_, i) => `$${CONTACT_COLS.length + i + 1}`).join(", ")}) returning id`,
    [...vals, companyId, email, li, ndk, source, email ? "unverified" : "no_email", ref.usageStatus ?? "Unused",
      JSON.stringify(initialProv(input as unknown as Record<string, unknown>, source))],
  );
  await linkSource(c, r.rows[0].id, source, ref);
  return { outcome: "new", contactId: r.rows[0].id };
}

async function linkSource(c: PoolClient, contactId: string, source: string, ref: { providerRecordId: string; raw: unknown; jobId: string | null }) {
  await c.query(
    `insert into contact_sources(contact_id, provider, provider_record_id, job_id, raw) values ($1,$2,$3,$4,$5)
     on conflict (provider, provider_record_id) do update set raw = excluded.raw, fetched_at = now(), contact_id = excluded.contact_id, job_id = coalesce(excluded.job_id, contact_sources.job_id)`,
    [contactId, source, ref.providerRecordId, ref.jobId, JSON.stringify(ref.raw ?? {})],
  );
}

/** Returns a suppression reason, or null. */
export async function suppressionReason(c: { query: PoolClient["query"] } | import("pg").Pool, s: { email: string | null; domain: string | null; companyName: string | null; linkedin: string | null; phones?: (string | null | undefined)[] }): Promise<string | null> {
  const pairs: [string, string][] = [];
  for (const ph of s.phones ?? []) { const k = phoneKey(ph); if (k) pairs.push(["phone", k]); }
  if (s.email) pairs.push(["email", s.email.toLowerCase()]);
  const emailDomain = s.email?.split("@")[1];
  if (emailDomain) pairs.push(["domain", emailDomain]);
  if (s.domain) pairs.push(["domain", s.domain]);
  if (s.companyName) pairs.push(["company", normCompanyName(s.companyName) ?? s.companyName.toLowerCase()]);
  if (s.linkedin) pairs.push(["linkedin", s.linkedin]);
  if (!pairs.length) return null;
  const r = await c.query(
    `select type, value, reason from suppression_list where (type, value) in (${pairs.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(",")}) limit 1`,
    pairs.flat(),
  );
  const hit = r.rows[0];
  return hit ? `${hit.type === "phone" ? "do-not-contact" : "suppressed"} ${hit.type} ${hit.value}${hit.reason ? ` (${hit.reason})` : ""}` : null;
}
