// Extraction Agent: pulls an ICP from one source page by page, skips anything already in the database,
// optionally spends credits on emails, verifies with MillionVerifier and fills gaps with Growme.
// Each tick does as much as fits in its time budget and saves a cursor, so a run can be resumed any time.
import { pool, q, q1, tx } from "../db";
import { coerceFilters, type IcpFilters } from "../icp/schema";
import { providerReady, searchReady } from "../integrations";
import { companyFromApollo, companyFromSmartProspect, contactFromApollo, contactFromSmartProspect, type CompanyInput, type ContactInput } from "../mappers";
import { CA_PROVINCES, US_STATES, clean, nameDomainKey, normCompanyName, normCountry, normDomain, normEmail, normLinkedIn, normPersonName, normPhone, normState, normTitle, seniorityFromTitle } from "../normalize";
import { qualifyCompany, qualifyContact } from "../qualify";
import { suppressionReason, upsertCompany, upsertContact } from "../store";
import { applyVerification, lastEaError, pollEmailAwesome, verifiersReady, verifyWithCache } from "../verify";
import { databaseWhere, shortError } from "../preview";
import * as sp from "../providers/smartprospect";
import { spSearchBody } from "../providers/smartprospect-params";
import * as apollo from "../providers/apollo";
import { apolloPeoplePreviewParams } from "../providers/apollo-params";
import { instantlyCount, instantlyImportProgress, instantlyListLeads, instantlyPreview, instantlyStartImport, INSTANTLY_MAX_IMPORT } from "../providers/instantly";
import { ProviderError } from "../providers/http";
import { callGrowme, growmeFacts, growmeOk } from "../providers/growme";
import { employeesFromText } from "../mappers";
import { pickFields } from "./fields";
import { parseHeadcount } from "../providers/smartprospect-params";

export type RunSource = "smartprospect" | "apollo" | "instantly" | "database";
export type RunMode = "free" | "credits";
export type Run = {
  id: string; name: string; icp_profile_id: string | null; filters: IcpFilters; source: RunSource; mode: RunMode; verify: boolean; growme_fill: boolean;
  max_new: number | null; status: string; cursor: Record<string, unknown>; stats: Stats; error: string | null; created_at: string; finished_at: string | null;
  duplicates: "skip" | "keep"; skip_used: boolean;
};
export type Stats = {
  available?: number | null; pages?: number; fetched?: number; new?: number; merged?: number; skipped_existing?: number; skipped_icp?: number;
  no_domain?: number; emails_found?: number; credits?: number; verified?: Record<string, number>; growme_filled?: number; owned?: number; log?: string[];
  suppressed?: number; kept_duplicates?: number; credits_avoided?: number; emails_missing?: number; icp_reasons?: Record<string, number>;
};

type Rec = { recordId: string; company: CompanyInput | null; contact: ContactInput; raw: unknown; apolloId?: string };

const STAT_KEYS = ["pages", "fetched", "new", "merged", "skipped_existing", "skipped_icp", "no_domain", "emails_found", "credits", "growme_filled", "owned",
  "suppressed", "kept_duplicates", "credits_avoided", "emails_missing"] as const;

/* ───────────── run lifecycle ───────────── */

export async function createRun(a: { name: string; icpProfileId: string | null; filters: IcpFilters; source: RunSource; mode: RunMode; verify: boolean; growmeFill: boolean; maxNew: number | null; userId: string | null; duplicates?: "skip" | "keep"; skipUsed?: boolean }) {
  if (a.source === "apollo" && !(await searchReady("apollo")).ready) throw new Error("Apollo search isn't available on your current Apollo plan. Pick another source.");
  if (a.source === "smartprospect" && !(await searchReady("smartprospect")).ready) throw new Error("SmartProspect isn't connected (it uses your Smartlead API key).");
  if (a.source === "instantly" && !(await searchReady("instantly")).ready) throw new Error("Instantly isn't connected. Add the API key in Source Integrations.");
  if (a.verify && !(await verifiersReady()).any) throw new Error("No email verifier is connected. Add a MillionVerifier or Email Awesome API key in Source Integrations, or turn verification off.");
  if (a.growmeFill && !(await providerReady("growme")).ready) throw new Error("Growme isn't configured. Add its API key in Source Integrations, or turn gap filling off.");
  // A double/triple click must not start the same run several times (each one would spend credits).
  // The lock makes simultaneous clicks wait for each other, so the second one finds the first run.
  return tx(async (c) => {
    if (a.userId) {
      await c.query("select pg_advisory_xact_lock(hashtext($1))", [`run:${a.userId}:${a.icpProfileId}:${a.source}`]);
      const twin = await c.query<{ id: string }>(
        `select id from extraction_runs where created_by = $1 and icp_profile_id is not distinct from $2 and source=$3 and mode=$4
           and max_new is not distinct from $5 and created_at > now() - interval '30 seconds' order by created_at limit 1`,
        [a.userId, a.icpProfileId, a.source, a.mode, a.maxNew]);
      if (twin.rows[0]) return twin.rows[0].id;
    }
    const r = await c.query<{ id: string }>(
      `insert into extraction_runs(name, icp_profile_id, filters, source, mode, verify, growme_fill, max_new, created_by, stats, duplicates, skip_used)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [a.name, a.icpProfileId, JSON.stringify(a.filters), a.source, a.mode, a.verify, a.growmeFill, a.maxNew, a.userId, JSON.stringify({ log: [] }), a.duplicates ?? "skip", a.skipUsed ?? true],
    );
    return r.rows[0].id;
  });
}

export async function getRun(id: string) {
  const r = await q1<Run>("select * from extraction_runs where id=$1", [id]);
  if (r) r.filters = coerceFilters(r.filters);
  return r;
}

export async function setRunStatus(id: string, action: "pause" | "resume" | "cancel") {
  if (action === "pause") return q("update extraction_runs set status='paused', updated_at=now() where id=$1 and status='running'", [id]);
  if (action === "resume") return q("update extraction_runs set status='running', error=null, locked_until=null, updated_at=now() where id=$1 and status in ('paused','failed')", [id]);
  return q("update extraction_runs set status='cancelled', finished_at=now(), updated_at=now() where id=$1 and status in ('running','paused','failed')", [id]);
}

export async function addStats(id: string, d: Partial<Record<(typeof STAT_KEYS)[number], number>> & { verified?: Record<string, number>; log?: string; available?: number | null; icp_reasons?: Record<string, number> }) {
  const run = await q1<{ stats: Stats }>("select stats from extraction_runs where id=$1", [id]);
  const s: Stats = { ...(run?.stats ?? {}) };
  for (const k of STAT_KEYS) if (d[k]) s[k] = (s[k] ?? 0) + d[k]!;
  if (d.verified) { s.verified = { ...(s.verified ?? {}) }; for (const [k, v] of Object.entries(d.verified)) s.verified[k] = (s.verified[k] ?? 0) + v; }
  if (d.available !== undefined) s.available = d.available;
  if (d.icp_reasons) { s.icp_reasons = { ...(s.icp_reasons ?? {}) }; for (const [k, v] of Object.entries(d.icp_reasons)) s.icp_reasons[k] = (s.icp_reasons[k] ?? 0) + v; }
  if (d.log) s.log = [...(s.log ?? []), `${new Date().toISOString().slice(11, 19)} ${d.log}`].slice(-40);
  await q("update extraction_runs set stats=$2, updated_at=now() where id=$1", [id, JSON.stringify(s)]);
  return s;
}
const saveCursor = (id: string, cursor: Record<string, unknown>) => q("update extraction_runs set cursor=$2, updated_at=now() where id=$1", [id, JSON.stringify(cursor)]);

/* ───────────── dedupe + ICP check ───────────── */

/** The existing contact when this person is already in the database (any source, any earlier run), else null. */
async function alreadyHave(r: Rec): Promise<{ id: string; usage_status: string } | null> {
  const email = r.contact.email?.toLowerCase() ?? null;
  const li = r.contact.linkedin_url;
  const ndk = nameDomainKey(r.contact.first_name, r.contact.last_name, r.company?.domain ?? null);
  return q1<{ id: string; usage_status: string }>(
    `select id, usage_status from contacts where ($1::text is not null and email_normalized=$1) or ($2::text is not null and linkedin_normalized=$2)
       or ($3::text is not null and name_domain_key=$3) or ($4::text is not null and apollo_id=$4) limit 1`,
    [email, li, ndk, r.contact.apollo_id ?? null],
  );
}

/** One line in the run's live feed. */
type Ev = { outcome: string; r: Rec; reason?: string | null; contactId?: string | null };
async function logEvents(runId: string, evs: Ev[]) {
  if (!evs.length) return;
  const cols = evs.map((e) => [e.outcome, [e.r.contact.first_name, e.r.contact.last_name].filter(Boolean).join(" ") || null, e.r.contact.title, e.r.company?.name ?? null, e.r.contact.email, e.reason?.slice(0, 160) ?? null, e.contactId ?? null]);
  await q(`insert into extraction_run_events(run_id, outcome, name, title, company, email, reason, contact_id)
           select $1, o, n, t, c, e, r, ci::uuid from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[]) as u(o, n, t, c, e, r, ci)`,
    [runId, ...[0, 1, 2, 3, 4, 5, 6].map((i) => cols.map((x) => x[i]))]).catch(() => undefined); // the feed is informational: never fail a run over it
}

const KNOWN_STATES = [...Object.values(US_STATES), ...Object.values(CA_PROVINCES)];
const word = (needle: string, hay: string) => new RegExp(`(^|[^a-z])${needle.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(hay.toLowerCase());

/** Providers write locations loosely ("Austin, Texas Metropolitan Area", "Greater Austin", "TX"). Pull out the real state/city. */
export function cleanLocation(city: string | null, state: string | null, f: IcpFilters) {
  const text = [state, city].filter(Boolean).join(" ");
  let st = normState(state);
  if (!st || !KNOWN_STATES.includes(st)) st = KNOWN_STATES.find((n) => word(n, text)) ?? st;
  const ct = f.cities.required.find((c) => city && word(c, city)) ?? city;
  return { city: ct, state: st };
}

/** Searches can be widened by the source; the ICP's hard rules are re-applied to every record. Unknown = kept. */
function fitsIcp(r: Rec, f: IcpFilters): { ok: boolean; reason?: string } {
  const loose: IcpFilters = { ...f, required_fields: [], hiring_signals: { ...f.hiring_signals, state: "off" } };
  const co = r.company;
  const loc = cleanLocation(r.contact.city, r.contact.state, f);
  r.contact.city = loc.city; r.contact.state = loc.state;
  const cd = qualifyCompany({
    name: co?.name ?? null, industry: co?.industry ?? null, subindustry: co?.subindustry ?? null, keywords: co?.keywords ?? [], description: co?.description ?? null,
    employee_count: co?.employee_count ?? null, employee_min: co?.employee_min ?? null, employee_max: co?.employee_max ?? null,
    hq_city: co?.hq_city ?? r.contact.city, hq_state: co?.hq_state ?? r.contact.state, hq_country: co?.hq_country ?? r.contact.country, hiring: null,
  }, loose); // when the source only knows where the person sits, that location stands in for the HQ
  if (cd.decision === "reject") return { ok: false, reason: cd.reasons[0] };
  const pd = qualifyContact({
    title: r.contact.title, seniority: r.contact.seniority, department: r.contact.department, city: r.contact.city, state: r.contact.state, country: r.contact.country,
    fields: {}, email_status: "valid", suppressed: null, company_decision: cd.decision,
  }, loose);
  if (pd.decision === "reject") return { ok: false, reason: pd.reasons[0] };
  return { ok: true };
}

async function suppressed(r: Rec) {
  return suppressionReason(pool(), { email: r.contact.email, domain: r.company?.domain ?? null, companyName: r.company?.normalized_name ?? null, linkedin: r.contact.linkedin_url, phones: [r.contact.phone, r.company?.phone] });
}

async function store(run: Run, r: Rec): Promise<{ contactId: string | null; outcome: string }> {
  return tx(async (c) => {
    let companyId: string | null = null;
    if (r.company) companyId = (await upsertCompany(c, r.company, run.source, { providerRecordId: `${run.source}:${r.company.domain ?? r.company.normalized_name ?? r.recordId}`, raw: {}, jobId: null })).id;
    const out = await upsertContact(c, r.contact, companyId, r.company?.domain ?? null, run.source, { providerRecordId: r.recordId, raw: r.raw, jobId: null });
    if (out.contactId && out.outcome !== "duplicate_review")
      await c.query("insert into extraction_run_contacts(run_id, contact_id, outcome) values ($1,$2,$3) on conflict do nothing", [run.id, out.contactId, out.outcome]);
    return { contactId: out.outcome === "duplicate_review" ? null : out.contactId, outcome: out.outcome };
  });
}

/**
 * Filters, dedupes and stores one page. Order matters for credits: ICP check → suppression / DNC → duplicate check
 * all happen BEFORE any paid email lookup, so nothing outside the ICP, on the DNC list or already owned is ever paid for.
 * Returns the contacts stored as new (for the email/verify steps).
 */
async function ingest(run: Run, recs: Rec[]) {
  const d = { fetched: recs.length, new: 0, merged: 0, skipped_existing: 0, skipped_icp: 0, suppressed: 0, kept_duplicates: 0, credits_avoided: 0 };
  const stored: { contactId: string; rec: Rec }[] = [];
  const reasons: Record<string, number> = {};
  const evs: Ev[] = [];
  // a record that would have gone to a paid email lookup (credits mode, no email yet) but was left out first
  const wouldPay = (r: Rec) => run.mode === "credits" && (run.source === "smartprospect" || run.source === "apollo") && !r.contact.email;
  for (const r0 of recs) {
    const r = fillFromRaw(r0, run.source);
    if (await capReached(run, d.new)) break;
    const fit = fitsIcp(r, run.filters);
    if (!fit.ok) {
      d.skipped_icp++; const k = (fit.reason ?? "outside ICP").slice(0, 90); reasons[k] = (reasons[k] ?? 0) + 1;
      if (wouldPay(r)) d.credits_avoided++;
      evs.push({ outcome: "outside_icp", r, reason: k }); continue;
    }
    const sup = await suppressed(r);
    if (sup) { d.suppressed++; if (wouldPay(r)) d.credits_avoided++; evs.push({ outcome: "suppressed", r, reason: sup }); continue; }
    const have = await alreadyHave(r);
    if (have) {
      if (wouldPay(r)) d.credits_avoided++;
      if (run.duplicates === "keep" && !(run.skip_used && have.usage_status === "Used")) {
        const ins = await q("insert into extraction_run_contacts(run_id, contact_id, outcome) values ($1,$2,'duplicate_kept') on conflict do nothing returning contact_id", [run.id, have.id]);
        if (ins.length) { d.kept_duplicates++; evs.push({ outcome: "duplicate_kept", r, reason: "already in the database; added to this run without paying again", contactId: have.id }); }
        else { d.skipped_existing++; evs.push({ outcome: "duplicate_skipped", r, reason: "already in this run" }); }
      } else {
        d.skipped_existing++;
        evs.push({ outcome: "duplicate_skipped", r, reason: have.usage_status === "Used" ? "already in the database and used in a campaign" : "already in the database" });
      }
      continue;
    }
    const out = await store(run, r);
    if (out.outcome === "new" && out.contactId) { d.new++; stored.push({ contactId: out.contactId, rec: r }); evs.push({ outcome: "saved", r, contactId: out.contactId }); }
    else if (out.outcome === "merged") { d.merged++; evs.push({ outcome: "merged", r, reason: "matched an existing record; missing fields filled in", contactId: out.contactId }); }
    else { d.skipped_existing++; evs.push({ outcome: "duplicate_skipped", r, reason: out.outcome === "duplicate_review" ? "possible duplicate sent to review" : "already in the database" }); }
  }
  await logEvents(run.id, evs);
  const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => `${v}× ${k}`).join("; ");
  const dupWord = run.duplicates === "keep" ? `${d.kept_duplicates} duplicates kept, ${d.skipped_existing} skipped` : `${d.skipped_existing} already in database`;
  await addStats(run.id, { ...d, icp_reasons: reasons, pages: 1, log: `Page: ${d.fetched} fetched → ${d.new} new, ${dupWord}, ${d.suppressed ? `${d.suppressed} suppressed/DNC, ` : ""}${d.skipped_icp} outside ICP${top ? ` (${top})` : ""}` });
  return stored;
}

async function capReached(run: Run, pending = 0) {
  if (run.max_new == null) return false;
  const n = await q1<{ n: number }>("select count(*)::int n from extraction_run_contacts where run_id=$1 and outcome in ('new','owned')", [run.id]);
  return (n?.n ?? 0) + pending >= run.max_new;
}

/* ───────────── sources ───────────── */

type PageResult = { done: boolean; cursor: Record<string, unknown> };

async function smartprospectPage(run: Run): Promise<PageResult> {
  const cur = run.cursor;
  let body = cur.body as Record<string, unknown> | undefined;
  if (!body) {
    const resolved = await sp.spResolveBody(spSearchBody(run.filters, 100));
    const probe = await sp.spSearchWiden({ ...resolved.body, limit: 1 });
    body = probe.body;
    await addStats(run.id, { available: probe.total, log: `SmartProspect: ${probe.total.toLocaleString()} matching contacts${probe.widened.length ? ` (search widened: ${probe.widened.join("; ")}; ICP still applied per record)` : ""}.` });
  }
  const { contacts, scrollId } = await sp.spSearch(run.filters, (cur.scroll as string) ?? null, 100, body);
  const recs: Rec[] = [];
  let noDomain = 0;
  for (const c of contacts) {
    const company = companyFromSmartProspect(c);
    if (!company?.domain) noDomain++;
    recs.push({ recordId: `smartprospect:${c.id}`, company, contact: contactFromSmartProspect(c), raw: c });
  }
  if (noDomain) await addStats(run.id, { no_domain: noDomain });
  const stored = await ingest(run, recs);
  if (run.mode === "credits") await spEmails(run, stored);
  return { done: !contacts.length || !scrollId, cursor: { body, scroll: scrollId } };
}

async function spEmails(run: Run, stored: { contactId: string; rec: Rec }[]) {
  const need = stored.filter((s) => s.rec.company?.domain && s.rec.contact.first_name && !s.rec.contact.email);
  let found = 0, credits = 0;
  for (let i = 0; i < need.length; i += 10) {
    const batch = need.slice(i, i + 10);
    const { results } = await sp.spFindEmails(batch.map((b) => ({ firstName: b.rec.contact.first_name!, lastName: b.rec.contact.last_name ?? "", companyDomain: b.rec.company!.domain! })));
    for (const res of results) {
      if (res.status !== "Found" || !res.email_id) continue;
      if (res.verification_status === "Valid") credits++;
      const m = batch.find((b) => b.rec.company!.domain!.toLowerCase() === String(res.companyDomain).toLowerCase() && (b.rec.contact.first_name ?? "").toLowerCase() === String(res.firstName).toLowerCase());
      if (!m) continue;
      // an email on the suppression / DNC list is not attached (the lookup already happened, but it is never used)
      if (await suppressionReason(pool(), { email: res.email_id, domain: null, companyName: null, linkedin: null })) continue;
      // SmartProspect's own "Valid" is kept unless verification is on for this run, which then has the final say
      if (await setEmail(m.contactId, res.email_id, res.verification_status === "Valid" && !run.verify ? "valid" : null, run.id)) found++;
    }
  }
  if (need.length) await addStats(run.id, { emails_found: found, credits, emails_missing: need.length - found, log: `SmartProspect emails: ${found} found for ${need.length} contacts (${credits} credits).` });
}

/** Sets an email on a stored contact unless another contact already owns it. */
export async function setEmail(contactId: string, email: string, status: string | null, runId?: string) {
  const e = normEmail(email);
  if (!e) return false;
  const taken = await q1("select 1 from contacts where email_normalized=$1 and id<>$2", [e, contactId]);
  if (taken) return false;
  await q(`update contacts set email=$2, email_normalized=$2, email_status=coalesce($3, case when email_status='no_email' then 'unverified' else email_status end), updated_at=now() where id=$1`, [contactId, e, status]);
  await q("update extraction_run_contacts set stage='email_found' where contact_id=$1", [contactId]);
  if (runId) await q("update extraction_run_events set email=$3 where run_id=$1 and contact_id=$2", [runId, contactId, e]).catch(() => undefined);
  return true;
}

async function apolloPage(run: Run): Promise<PageResult> {
  const page = Number(run.cursor.page ?? 1);
  const params = { ...apolloPeoplePreviewParams(run.filters, 100), page };
  const { people, total } = await apollo.apolloPeoplePreview(params);
  if (page === 1) await addStats(run.id, { available: total, log: `Apollo: ${total.toLocaleString()} matching people.` });
  const recs: Rec[] = people.map((p) => {
    const org = (p.organization ?? {}) as Record<string, unknown>;
    return { recordId: `apollo:${p.id}`, company: companyFromApollo(org), contact: contactFromApollo(p), raw: p, apolloId: p.id };
  });
  const stored = await ingest(run, recs);
  if (run.mode === "credits") {
    let found = 0;
    for (let i = 0; i < stored.length; i += 10) {
      const batch = stored.slice(i, i + 10).filter((s) => s.rec.apolloId);
      const matches = await apollo.enrichPeople(batch.map((b) => b.rec.apolloId!));
      for (const m of matches) {
        const s = batch.find((b) => b.rec.apolloId === m.id);
        const c = contactFromApollo(m);
        const ph = c.phone ?? normPhone(pickFields(m).phone);
        if (s && ph) await q("update contacts set phone=coalesce(phone,$2), updated_at=now() where id=$1", [s.contactId, ph]);
        if (s && c.email && (await setEmail(s.contactId, c.email, null, run.id))) found++;
      }
    }
    if (stored.length) await addStats(run.id, { emails_found: found, emails_missing: stored.length - found, log: `Apollo emails: ${found} revealed for ${stored.length} new people.` });
  }
  const pages = Math.ceil(total / 100);
  return { done: !people.length || page >= pages || page >= 500, cursor: { page: page + 1 } };
}

function recFromInstantly(l: Record<string, unknown>, prefix: string): Rec {
  return { recordId: `${prefix}:${String(l.id ?? l.email ?? JSON.stringify(l).slice(0, 80))}`, company: null, contact: emptyContact(), raw: l };
}

const emptyContact = (): ContactInput => ({ first_name: null, last_name: null, title: null, seniority: null, job_level: null, department: null, headline: null, summary: null, email: null, phone: null, linkedin_url: null, city: null, state: null, country: null, apollo_id: null });

/** Every source: fill any field the mapper left empty from whatever the provider actually sent (any spelling, any nesting). */
export function fillFromRaw(r: Rec, source?: string): Rec {
  const p = pickFields(r.raw);
  // SmartProspect / Apollo search results carry masked emails and phones; real ones only come from their paid lookups.
  if (source === "smartprospect" || source === "apollo") { p.email = null; p.phone = null; p.company_phone = source === "apollo" ? p.company_phone : null; }
  const c = r.contact;
  c.first_name ??= normPersonName(p.first_name); c.last_name ??= normPersonName(p.last_name);
  c.title ??= normTitle(p.title); c.seniority ??= seniorityFromTitle(c.title);
  c.email ??= normEmail(p.email); c.phone ??= normPhone(p.phone);
  c.linkedin_url ??= normLinkedIn(p.linkedin ? String(p.linkedin).replace(/^(?!https?:)/, "https://") : null);
  c.city ??= clean(p.city); c.state ??= normState(p.state); c.country ??= normCountry(p.country);
  c.department ??= clean(p.department); c.headline ??= clean(p.headline);
  const domain = normDomain(p.domain);
  if (!r.company && (p.company || domain)) {
    r.company = { name: clean(p.company), normalized_name: p.company ? normCompanyName(p.company) ?? p.company.toLowerCase() : null, domain, website: domain ? clean(p.domain) : null,
      phone: null, linkedin_url: null, industry: null, subindustry: null, keywords: [], description: null, employee_count: null, hq_city: null, hq_state: null, hq_country: null, apollo_id: null };
  }
  if (r.company) {
    const co = r.company;
    co.name ??= clean(p.company); if (co.name && !co.normalized_name) co.normalized_name = normCompanyName(co.name) ?? co.name.toLowerCase();
    co.domain ??= domain; co.website ??= domain ? clean(p.domain) : null;
    co.phone ??= normPhone(p.company_phone); co.linkedin_url ??= normLinkedIn(p.company_linkedin);
    co.industry ??= clean(p.industry);
    if (co.employee_count == null && co.employee_min == null && p.headcount) {
      const h = parseHeadcount(p.headcount); co.employee_min = h.min; co.employee_max = h.max;
      co.employee_count = h.min != null && h.min === h.max ? h.min : employeesFromText(p.headcount);
    }
  }
  return r;
}

async function instantlyPage(run: Run): Promise<PageResult> {
  if (run.mode === "free") {
    const { leads, total } = await instantlyPreview(run.filters);
    await addStats(run.id, { available: total, log: `Instantly: ${total?.toLocaleString() ?? "?"} matches; free mode can only take the ${leads.length} that Instantly's free preview returns (no paging there).` });
    await ingest(run, leads.map((l) => recFromInstantly(l, "instantly-preview")));
    return { done: true, cursor: {} };
  }
  // credits: import into an Instantly list once, wait for enrichment, then page the list.
  let listId = run.cursor.list_id as string | undefined;
  if (!listId) {
    // Size the import from the free count so credits are only spent on real matches (Instantly's max per import is 500,000).
    const available = await instantlyCount(run.filters);
    const limit = Math.min(available, run.max_new ?? Infinity, INSTANTLY_MAX_IMPORT);
    if (!limit) { await addStats(run.id, { available, log: "Instantly: no leads match this ICP." }); return { done: true, cursor: {} }; }
    const started = await instantlyStartImport(run.filters, limit, `Zapta ${run.name}`.slice(0, 100));
    listId = started.listId;
    await addStats(run.id, { available, log: `Instantly: ${available.toLocaleString()} matches; importing ${limit.toLocaleString()} into list ${listId} (Instantly skips leads you already own). Waiting for email enrichment…` });
    return { done: false, cursor: { list_id: listId } };
  }
  const prog = await instantlyImportProgress(listId);
  if (prog.inProgress) {
    await addStats(run.id, { log: `Instantly still enriching: ${prog.done ?? "?"} of ${prog.total ?? "?"}.` });
    return { done: false, cursor: { ...run.cursor, waiting: true } };
  }
  const { items, next } = await instantlyListLeads(listId, (run.cursor.after as string) ?? null, 100);
  const stored = await ingest(run, items.map((l) => recFromInstantly(l, "instantly")));
  if (stored.some((s) => s.rec.contact.email)) await addStats(run.id, { emails_found: stored.filter((s) => s.rec.contact.email).length });
  return { done: !items.length || !next, cursor: { list_id: listId, after: next } };
}

/** Records you already own: link the next batch that matches the ICP and was never extracted before. */
async function databasePage(run: Run): Promise<PageResult> {
  const { where, args } = databaseWhere(run.filters, [], { excludeExtracted: true, skipUsed: run.skip_used });
  if (!run.cursor.counted) {
    const n = await q1<{ n: number }>(`select count(*)::int n from contacts c left join companies co on co.id=c.company_id ${where}`, args);
    await addStats(run.id, { available: n?.n ?? 0, log: `Central Database: ${(n?.n ?? 0).toLocaleString()} matching records not extracted before.` });
  }
  const left = run.max_new == null ? 500 : Math.max(0, run.max_new - ((run.stats.owned ?? 0) + (run.stats.new ?? 0)));
  const ids = await q<{ id: string }>(`select c.id from contacts c left join companies co on co.id=c.company_id ${where} order by (c.email_status='valid') desc, c.created_at limit ${Math.min(500, left)}`, args);
  for (const r of ids) await q("insert into extraction_run_contacts(run_id, contact_id, outcome) values ($1,$2,'owned') on conflict do nothing", [run.id, r.id]);
  await addStats(run.id, { owned: ids.length, fetched: ids.length, pages: 1 });
  return { done: ids.length < 500 || !left, cursor: { counted: true } };
}

/* ───────────── after-pass: Growme gap filling + MillionVerifier ───────────── */

async function growmeFill(run: Run, budgetEnd: number) {
  const rows = await q<{ id: string; name: string | null; domain: string | null }>(
    `select distinct co.id, co.name, co.domain from extraction_run_contacts x join contacts c on c.id=x.contact_id join companies co on co.id=c.company_id
      where x.run_id=$1 and (co.domain is null or co.phone is null or co.industry is null)
        and not coalesce((co.field_provenance->>'growme_checked')::boolean, false) limit 40`, [run.id]).catch(() => [] as { id: string; name: string | null; domain: string | null }[]);
  let filled = 0, done = 0;
  for (const co of rows) {
    if (Date.now() > budgetEnd) break;
    done++;
    try {
      let domain = co.domain;
      if (!domain && co.name) {
        const r = await callGrowme("convert-company-names", co.name);
        if (growmeOk(r)) domain = normDomain(growmeFacts(r).domain);
      }
      const facts = domain ? await callGrowme("enrich-company", domain).then((r) => (growmeOk(r) ? growmeFacts(r) : null)) : null;
      // no phone from enrichment: read the company website for a phone number
      if (domain && facts && !facts.phone && !co.domain?.includes("linkedin")) {
        const site = await callGrowme("extract-emails-from-urls", `https://${domain}`).catch(() => null);
        if (site && growmeOk(site)) facts.phone = growmeFacts(site).phone ?? (JSON.stringify(site).match(/\+?1?[\s.(-]*\d{3}[\s.)-]*\d{3}[\s.-]*\d{4}/)?.[0] ?? null);
      }
      const upd = await q(
        `update companies set domain=coalesce(domain,$2), phone=coalesce(phone,$3), industry=coalesce(industry,$4), employee_count=coalesce(employee_count,$5),
           field_provenance = field_provenance || '{"growme_checked":true}'::jsonb, updated_at=now() where id=$1 returning (domain is not null) d`,
        [co.id, domain, normPhone(facts?.phone), facts?.industry ?? null, employeesFromText(facts?.employees ?? null)]);
      if (upd.length && (domain !== co.domain || facts?.phone || facts?.industry)) filled++;
    } catch (e) {
      await q(`update companies set field_provenance = field_provenance || '{"growme_checked":true}'::jsonb where id=$1`, [co.id]);
      await addStats(run.id, { log: `Growme: ${shortError(e).text}` });
      if (/rejected|HTTP 4/.test((e as Error).message)) break;
    }
  }
  if (filled) await addStats(run.id, { growme_filled: filled, log: `Growme filled missing domain/phone/industry for ${filled} companies.` });
  return done;
}

export async function verifyPass(run: Run, budgetEnd: number) {
  // Emails already waiting for Email Awesome are skipped; their result updates the contact when it arrives.
  const rows = await q<{ id: string; email_normalized: string }>(
    `select c.id, c.email_normalized from extraction_run_contacts x join contacts c on c.id=x.contact_id
      where x.run_id=$1 and c.email_normalized is not null
        and (c.email_status='unverified' or (c.email_status='error' and c.email_verified_at < now() - interval '1 hour'))
        and not exists (select 1 from email_verification_jobs j where j.email_normalized=c.email_normalized and j.status='pending')
      limit 60`, [run.id]);
  const tally: Record<string, number> = {};
  let done = 0, sent = 0;
  for (const r of rows) {
    if (Date.now() > budgetEnd) break;
    const v = await verifyWithCache(r.email_normalized, 90);
    if (v.status === "unverified" && !v.pending) { // no paid verifier available right now
      if (lastEaError) await addStats(run.id, { log: `Email Awesome: ${shortError(new Error(lastEaError)).text}. Verification paused for 5 minutes.` });
      break;
    }
    done++;
    if (v.pending) { sent++; if (v.status !== "unverified") await applyVerification(r.id, v.status); continue; }
    await applyVerification(r.id, v.status);
    await q("update extraction_run_contacts set stage='verified' where run_id=$1 and contact_id=$2", [run.id, r.id]);
    const k = `${v.status}${v.provider === "builtin" ? " (free check)" : ""}`;
    tally[k] = (tally[k] ?? 0) + 1;
  }
  const parts = Object.entries(tally).map(([k, v]) => `${v} ${k}`);
  if (sent) parts.push(`${sent} sent to Email Awesome`);
  if (parts.length) {
    const verified: Record<string, number> = {};
    for (const [k, v] of Object.entries(tally)) verified[k.replace(" (free check)", "")] = (verified[k.replace(" (free check)", "")] ?? 0) + v;
    await addStats(run.id, { verified, log: `Verification: ${parts.join(", ")}.` });
  }
  return done;
}

/** Email Awesome results still outstanding for this run's emails (submitted within the last 15 minutes). */
async function pendingEa(run: Run) {
  const r = await q1<{ n: number }>(
    `select count(*)::int n from extraction_run_contacts x join contacts c on c.id=x.contact_id
       join email_verification_jobs j on j.email_normalized=c.email_normalized and j.status='pending' and j.created_at > now() - interval '15 minutes'
      where x.run_id=$1`, [run.id]);
  return r?.n ?? 0;
}

/* ───────────── tick ───────────── */

export async function tickRun(id: string, budgetMs = 240_000): Promise<Run | null> {
  const end = Date.now() + budgetMs;
  const pageMargin = Math.min(60_000, budgetMs * 0.25), afterMargin = Math.min(20_000, budgetMs * 0.1);
  const locked = await q1<{ id: string }>(
    `update extraction_runs set locked_until = now() + make_interval(secs => $2) where id=$1 and status='running'
       and (locked_until is null or locked_until < now()) returning id`, [id, Math.ceil(budgetMs / 1000) + 30]);
  if (!locked) return getRun(id);
  try {
    for (;;) {
      const run = await getRun(id);
      if (!run || run.status !== "running") break;
      const phase = (run.cursor.phase as string) ?? "extract";
      if (phase === "extract") {
        if (await capReached(run)) { await saveCursor(id, { ...run.cursor, phase: "after" }); await addStats(id, { log: `Reached the limit of ${run.max_new} new contacts.` }); continue; }
        if (Date.now() > end - pageMargin) break;
        const fn = { smartprospect: smartprospectPage, apollo: apolloPage, instantly: instantlyPage, database: databasePage }[run.source];
        const r = await fn(run);
        await saveCursor(id, r.done ? { ...r.cursor, phase: "after" } : r.cursor);
        if (r.cursor.waiting) break; // Instantly enrichment in progress: next tick checks again
        continue;
      }
      // after-pass: keep going while there is Growme/verification work left
      if (Date.now() > end - afterMargin) break;
      const did = (run.growme_fill ? await growmeFill(run, end - afterMargin) : 0) + (run.verify ? await verifyPass(run, end - afterMargin) : 0);
      if (!did && run.verify) {
        // wait (up to 15 minutes) for Email Awesome results before calling the run finished
        const waiting = await pendingEa(run);
        if (waiting) {
          const p = await pollEmailAwesome(end - afterMargin);
          if (p.settled) await addStats(id, { log: `Email Awesome: ${p.settled} results received.` });
          if (!p.settled) {
            if (!run.cursor.ea_wait_logged) { await addStats(id, { log: `Waiting for ${waiting} Email Awesome results (they usually arrive within minutes)…` }); await saveCursor(id, { ...run.cursor, ea_wait_logged: true }); }
            if (Date.now() + 20_000 > end - afterMargin) break;
            await new Promise((r) => setTimeout(r, 15_000));
          }
          continue;
        }
      }
      if (!did) {
        await addStats(id, { log: "Run finished." });
        await q("update extraction_runs set status='completed', finished_at=now(), updated_at=now() where id=$1 and status='running'", [id]);
        await q("delete from extraction_run_events where run_id=$1 and id < (select coalesce(min(id), 0) from (select id from extraction_run_events where run_id=$1 order by id desc limit 2000) t)", [id]).catch(() => undefined);
        break;
      }
    }
  } catch (e) {
    let { text, blocked: planBlocked } = shortError(e);
    // Instantly: not enough credits for the requested import → say how many records the balance covers
    const credit = /Insufficient credits.*?"creditsRequired":\s*(\d+).*?"creditsAvailable":\s*(\d+)/.exec(text);
    if (credit) {
      const run = await getRun(id);
      const need = Number(credit[1]), have = Number(credit[2]);
      const asked = Number(run?.max_new ?? run?.stats.available ?? 0);
      const perLead = asked ? need / asked : 2;
      text = `Not enough Instantly credits: this import needs ${need.toLocaleString()}, your account has ${have.toLocaleString()}. Nothing was charged. Start a new run with "How many records" set to ${Math.floor(have / perLead).toLocaleString()} or less, or add Instantly credits.`;
      planBlocked = true;
    }
    // A rejected request (4xx other than rate limiting, bad config) won't fix itself: fail the run instead of retrying forever.
    const blocked = planBlocked || (e instanceof ProviderError && !e.retryable);
    await addStats(id, { log: `Error: ${text}` });
    await q(`update extraction_runs set status=$2, error=$3, updated_at=now() where id=$1`, [id, blocked ? "failed" : "running", text]);
    if (!blocked) await q("update extraction_runs set locked_until = now() + interval '20 seconds' where id=$1", [id]); // short back-off, then the next tick retries
    return getRun(id);
  }
  await q("update extraction_runs set locked_until=null where id=$1", [id]);
  return getRun(id);
}
