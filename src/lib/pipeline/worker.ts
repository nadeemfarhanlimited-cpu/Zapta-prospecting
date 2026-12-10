import { randomUUID } from "crypto";
import { pool, q, q1, tx } from "../db";
import { coerceFilters, validateForRun, type IcpFilters } from "../icp/schema";
import { providerReady, searchReady } from "../integrations";
import { companyFromApollo, companyFromSmartProspect, contactFromApollo, contactFromSmartProspect, type CompanyInput, type ContactInput } from "../mappers";
import * as sp from "../providers/smartprospect";
import { requiredContactLocations } from "../providers/smartprospect-params";
import * as apollo from "../providers/apollo";
import { ProviderError } from "../providers/http";
import { qualifyCompany, qualifyContact, titleMatches, type Decision } from "../qualify";
import { suppressionReason, upsertCompany, upsertContact } from "../store";
import { applyVerification, verifyWithCache } from "../verify";
import { nameDomainKey, normCompanyName } from "../normalize";
import { DEFAULT_OPTIONS, STAGES, type JobOptions, type StageKey } from "./stages";

type Job = { id: string; status: string; filters_snapshot: unknown; options: Partial<JobOptions>; providers: string[]; attempts: number };
type Step = { stage: StageKey; status: string; cursor: Record<string, unknown>; processed: number; passed: number; rejected: number };
type Ctx = { job: Job; f: IcpFilters; o: JobOptions; step: Step };
/** A stage handler processes ONE bounded batch and reports whether the stage is finished. */
type Handler = (ctx: Ctx) => Promise<{ done: boolean; note?: string }>;

const WORKER_ID = `w-${randomUUID().slice(0, 8)}`;

// ───────────── job lifecycle ─────────────
export type Source = "apollo" | "smartprospect";
const sourceOf = (job: { providers: string[] }): Source => (job.providers?.[0] === "smartprospect" ? "smartprospect" : "apollo");

export async function createJob(args: { name: string; icpProfileId: string | null; filters: IcpFilters; options: Partial<JobOptions>; userId: string | null; source?: Source }) {
  const issues = validateForRun(args.filters);
  if (issues.length) throw new Error(`Filters are not ready: ${issues.join(" ")}`);
  return tx(async (c) => {
    const r = await c.query(
      `insert into search_jobs(name, icp_profile_id, filters_snapshot, options, providers, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [args.name, args.icpProfileId, JSON.stringify(args.filters), JSON.stringify({ ...DEFAULT_OPTIONS, ...args.options }), [args.source ?? "apollo"], args.userId],
    );
    const id = r.rows[0].id as string;
    for (const [i, s] of STAGES.entries()) await c.query("insert into job_steps(job_id, stage, ordinal) values ($1,$2,$3)", [id, s.key, i + 1]);
    return id;
  });
}

export async function setJobStatus(jobId: string, action: "pause" | "resume" | "cancel" | "retry") {
  if (action === "pause") return q("update search_jobs set status='paused', updated_at=now() where id=$1 and status in ('queued','running')", [jobId]);
  if (action === "resume") return q("update search_jobs set status='queued', locked_until=null, updated_at=now() where id=$1 and status='paused'", [jobId]);
  if (action === "cancel") return q("update search_jobs set status='cancelled', finished_at=now(), updated_at=now() where id=$1 and status not in ('completed','cancelled')", [jobId]);
  // retry: failed/cancelled/completed jobs resume from the first unfinished stage; the failed stage restarts from its checkpoint.
  await q("update job_steps set status='pending' where job_id=$1 and status in ('failed','running')", [jobId]);
  // a job that found nobody searches again from scratch (filters may have been fixed since, or the source was down)
  const found = await q1<{ n: number }>("select count(*)::int n from job_people where job_id=$1", [jobId]);
  if (!found?.n) {
    await q(`update job_steps set status='pending', finished_at=null, cursor='{}'::jsonb, processed=0, passed=0, rejected=0 where job_id=$1
             and stage not in ('icp_interpretation') and exists (select 1 from search_jobs where id=$1 and status in ('completed','failed','cancelled'))`, [jobId]);
  }
  // a completed job re-opens people stages so companies approved in review get picked up
  await q(`update job_steps set status='pending', finished_at=null where job_id=$1 and status in ('completed','skipped')
           and stage in ('decision_makers','contact_enrichment','normalization','deduplication','email_verification','qualification','human_review','storage_export')
           and exists (select 1 from search_jobs where id=$1 and status in ('completed','failed','cancelled'))`, [jobId]);
  return q("update search_jobs set status='queued', error=null, attempts=0, locked_until=null, finished_at=null, updated_at=now() where id=$1 and status in ('failed','cancelled','completed')", [jobId]);
}

async function log(jobId: string, stage: string | null, level: "info" | "warn" | "error", message: string, data?: unknown) {
  await q("insert into job_logs(job_id, stage, level, message, data) values ($1,$2,$3,$4,$5)", [jobId, stage, level, message, data === undefined ? null : JSON.stringify(data)]);
}

async function bump(jobId: string, stage: StageKey, d: { processed?: number; passed?: number; rejected?: number; errors?: number; reasons?: Record<string, number> }) {
  await q(
    `update job_steps set processed = processed + $3, passed = passed + $4, rejected = rejected + $5, errors = errors + $6,
       reasons = (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from (
         select k, sum(v)::int as v from (
           select key as k, value::int as v from jsonb_each_text(reasons)
           union all select key, value::int from jsonb_each_text($7::jsonb)) s group by k) t),
       updated_at = now()
     where job_id = $1 and stage = $2`,
    [jobId, stage, d.processed ?? 0, d.passed ?? 0, d.rejected ?? 0, d.errors ?? 0, JSON.stringify(d.reasons ?? {})],
  );
}
const saveCursor = (jobId: string, stage: StageKey, cursor: Record<string, unknown>) =>
  q("update job_steps set cursor = $3, updated_at = now() where job_id=$1 and stage=$2", [jobId, stage, JSON.stringify(cursor)]);

function tally(reasons: string[], into: Record<string, number>) {
  for (const r of reasons) { const k = r.replace(/"[^"]*"/g, "…").slice(0, 80); into[k] = (into[k] ?? 0) + 1; }
}

// ───────────── stage handlers ─────────────
const icpInterpretation: Handler = async ({ job, f }) => {
  const issues = validateForRun(f);
  if (issues.length) throw new ProviderError("icp", 0, issues.join(" "), false);
  const src = sourceOf(job);
  const ready = await searchReady(src);
  const label = src === "smartprospect" ? "SmartProspect" : "Apollo";
  if (!ready.ready) throw new ProviderError(src, 0, `${label} is required for live discovery: ${ready.reason}`, false);
  await bump(job.id, "icp_interpretation", { processed: 1, passed: 1 });
  return { done: true, note: `Filters validated; ${label} connector ready.` };
};

/** SmartProspect is people-first: each free search page yields contacts and, through them, their companies. */
const spDiscovery: Handler = async ({ job, f, o, step }) => {
  const pageNo = Number(step.cursor.page ?? 1);
  const companies = Number(step.cursor.companies ?? 0);
  if (companies >= o.max_companies) return { done: true, note: `Reached company limit (${o.max_companies}).` };
  // Page 1: match filter values to SmartProspect's own spelling, and widen step by step if nothing matches.
  // The chosen request is kept in the cursor so every later page uses exactly the same search.
  let body = step.cursor.body as Record<string, unknown> | undefined;
  if (pageNo === 1 && !body) {
    const { spSearchBody } = await import("../providers/smartprospect-params");
    const resolved = await sp.spResolveBody(spSearchBody(f, 100));
    for (const n of resolved.notes) await log(job.id, "company_discovery", "info", `Filter matched: ${n}`);
    const probe = await sp.spSearchWiden({ ...resolved.body, limit: 1 });
    body = probe.body;
    for (const w of probe.widened) await log(job.id, "company_discovery", "warn", `SmartProspect found nothing with the exact filters, so the search was widened: ${w}. Your ICP rules are still applied to every contact.`);
    await log(job.id, "company_discovery", "info", `SmartProspect reports ${probe.total.toLocaleString()} matching contacts.`, { request: body });
  }
  const { contacts, scrollId, total } = await sp.spSearch(f, (step.cursor.scroll as string) ?? null, 100, body);
  let newCompanies = 0, people = 0, noDomain = 0, overCap = 0, dup = 0;
  for (const c of contacts) {
    const company = companyFromSmartProspect(c);
    if (!company?.domain) { noDomain++; continue; } // email finding needs a company domain
    await tx(async (cl) => {
      const existing = (await cl.query("select company_id from job_companies jc join companies co on co.id = jc.company_id where jc.job_id=$1 and co.domain=$2", [job.id, company.domain])).rows[0];
      if (!existing && companies + newCompanies >= o.max_companies) { overCap++; return; }
      const { id } = await upsertCompany(cl, company, "smartprospect", { providerRecordId: company.domain!, raw: c.company ?? {}, jobId: job.id });
      const ins = await cl.query("insert into job_companies(job_id, company_id) values ($1,$2) on conflict do nothing", [job.id, id]);
      if (ins.rowCount) newCompanies++;
      const n = Number((await cl.query("select count(*) n from job_people where job_id=$1 and company_id=$2", [job.id, id])).rows[0].n);
      if (n >= o.max_contacts_per_company) { overCap++; return; }
      const p = await cl.query(`insert into job_people(job_id, company_id, provider, provider_person_id, raw_search) values ($1,$2,'smartprospect',$3,$4)
        on conflict (job_id, provider, provider_person_id) do nothing`, [job.id, id, c.id, JSON.stringify(c)]);
      if (p.rowCount) people++; else dup++;
    });
  }
  const reasons: Record<string, number> = {};
  if (noDomain) reasons["no company domain (can't find email)"] = noDomain;
  if (overCap) reasons["over company/contact limits"] = overCap;
  if (dup) reasons["duplicate in this job"] = dup;
  await bump(job.id, "company_discovery", { processed: contacts.length, passed: people, rejected: noDomain + overCap + dup, reasons });
  await saveCursor(job.id, "company_discovery", { page: pageNo + 1, scroll: scrollId, companies: companies + newCompanies, total_entries: total, body });
  if (pageNo === 1 && !contacts.length) await log(job.id, "company_discovery", "warn", "SmartProspect returned 0 contacts even after widening the search. Open Search Builder → SmartProspect tab → “Check filters” to see which filter removes everything.", { request: body });
  const done = !contacts.length || !scrollId || pageNo >= 50 || companies + newCompanies >= o.max_companies;
  return { done, note: done ? `${companies + newCompanies} companies discovered via SmartProspect (${total.toLocaleString()} matching contacts in database).` : undefined };
};

const companyDiscovery: Handler = async (ctx) => {
  if (sourceOf(ctx.job) === "smartprospect") return spDiscovery(ctx);
  return apolloDiscovery(ctx);
};

const apolloDiscovery: Handler = async ({ job, f, o, step }) => {
  const page = Number(step.cursor.page ?? 1);
  const found = Number(step.cursor.found ?? 0);
  if (found >= o.max_companies) return { done: true, note: `Reached company limit (${o.max_companies}).` };
  const { orgs, totalPages, totalEntries } = await apollo.searchCompanies(f, page);
  let added = 0, dup = 0, skipped = 0;
  for (const org of orgs) {
    if (found + added >= o.max_companies) break;
    const input = companyFromApollo(org);
    if (!input) { skipped++; continue; }
    await tx(async (c) => {
      const { id } = await upsertCompany(c, input, "apollo", { providerRecordId: input.apollo_id ?? input.domain ?? input.normalized_name ?? input.name ?? "unknown", raw: org, jobId: job.id });
      const ins = await c.query("insert into job_companies(job_id, company_id) values ($1,$2) on conflict do nothing", [job.id, id]);
      if (ins.rowCount) added++; else dup++;
    });
  }
  await bump(job.id, "company_discovery", { processed: orgs.length, passed: added, rejected: skipped + dup, reasons: { ...(dup ? { "duplicate in this job": dup } : {}), ...(skipped ? { "no company name": skipped } : {}) } });
  await saveCursor(job.id, "company_discovery", { page: page + 1, found: found + added, total_entries: totalEntries, total_pages: totalPages });
  const done = !orgs.length || page >= totalPages || page >= 500 || found + added >= o.max_companies;
  return { done, note: done ? `${found + added} companies discovered (Apollo reports ${totalEntries} matches).` : undefined };
};

async function companyFacts(companyId: string) {
  return q1<CompanyInput & { id: string }>("select * from companies where id = $1", [companyId]);
}

const companyQualification: Handler = async ({ job, f, o }) => {
  const batch = await q<{ company_id: string }>("select company_id from job_companies where job_id=$1 and state='discovered' order by company_id limit 50", [job.id]);
  if (!batch.length) return { done: true };
  // Fill missing facts from Apollo org enrichment (credits) so "unknown" is reduced honestly, not assumed.
  const isSp = sourceOf(job) === "smartprospect";
  if (o.enrich_companies && (await providerReady("apollo")).ready) {
    const missing = await q<{ domain: string }>(
      "select domain from companies where id = any($1) and domain is not null and (industry is null or employee_count is null or hq_country is null)",
      [batch.map((b) => b.company_id)],
    );
    for (let i = 0; i < missing.length; i += 10) {
      try {
        const orgs = await apollo.enrichOrganizations(missing.slice(i, i + 10).map((m) => m.domain));
        for (const org of orgs) {
          const input = companyFromApollo(org);
          if (input) await tx((c) => upsertCompany(c, input, "apollo", { providerRecordId: input.apollo_id ?? input.domain!, raw: org, jobId: job.id }));
        }
      } catch (e) {
        await log(job.id, "company_qualification", "warn", `Org enrichment failed; qualifying with available data: ${(e as Error).message}`);
      }
    }
  }
  const noHiring: IcpFilters = { ...f, hiring_signals: { ...f.hiring_signals, state: "off" } };
  const reasons: Record<string, number> = {};
  let passed = 0, rejected = 0;
  for (const b of batch) {
    const c = await companyFacts(b.company_id);
    if (!c) continue;
    const d = qualifyCompany({ ...c, keywords: c.keywords ?? [], hiring: null }, noHiring, { hqLocationFromContact: isSp });
    const state = d.decision === "pass" ? "qualified" : d.decision === "review" ? "review" : "rejected";
    if (state === "qualified") passed++; else rejected++;
    if (state !== "qualified") tally(d.reasons, reasons);
    await q("update job_companies set state=$3, evaluation=$4, score=$5 where job_id=$1 and company_id=$2", [job.id, b.company_id, state, JSON.stringify(d), d.score]);
  }
  await bump(job.id, "company_qualification", { processed: batch.length, passed, rejected, reasons });
  return { done: false };
};

const hiringSignals: Handler = async ({ job, f, step }) => {
  if (f.hiring_signals.state === "off") return { done: true, note: "Skipped — ICP has no hiring-signal criterion." };
  if (!(await providerReady("apollo")).ready) {
    if (f.hiring_signals.state === "required") {
      const r = await q("update job_companies set state='review', evaluation = coalesce(evaluation,'{}'::jsonb) || '{\"decision\":\"review\"}'::jsonb where job_id=$1 and state='qualified' returning company_id", [job.id]);
      await bump(job.id, "hiring_signals", { processed: r.length, rejected: r.length, reasons: { "hiring signal unknown (needs Apollo job postings)": r.length } });
      return { done: true, note: "Hiring signals need Apollo job postings, which aren't available — required criterion is unknown, companies sent to review." };
    }
    return { done: true, note: "Hiring signals need Apollo job postings — skipped (preferred only)." };
  }
  const after = String(step.cursor.after ?? "00000000-0000-0000-0000-000000000000");
  const batch = await q<{ company_id: string; apollo_id: string | null; evaluation: Decision }>(
    `select jc.company_id, c.apollo_id, jc.evaluation from job_companies jc join companies c on c.id = jc.company_id
     where jc.job_id=$1 and jc.state in ('qualified','review') and jc.company_id > $2 order by jc.company_id limit 10`, [job.id, after]);
  if (!batch.length) return { done: true };
  const reasons: Record<string, number> = {};
  let passed = 0, rejected = 0;
  for (const b of batch) {
    let postings: { title: string | null; posted_at: string | null; is_active: boolean | null }[] | null = null;
    if (b.apollo_id) {
      try {
        const raw = await apollo.jobPostings(b.apollo_id);
        postings = [];
        for (const p of raw) {
          const lastSeen = p.last_seen_at ? Date.parse(String(p.last_seen_at)) : NaN;
          const isActive = Number.isFinite(lastSeen) ? Date.now() - lastSeen < 30 * 86_400_000 : null;
          const loc = [p.city, p.state, p.country].filter(Boolean).join(", ") || null;
          postings.push({ title: (p.title as string) ?? null, posted_at: (p.posted_at as string) ?? null, is_active: isActive });
          await q(
            `insert into hiring_signals(company_id, provider, provider_posting_id, title, location, posted_at, is_active, source_url, job_id)
             values ($1,'apollo',$2,$3,$4,$5,$6,$7,$8)
             on conflict (provider, provider_posting_id) do update set is_active=excluded.is_active, last_checked_at=now(), title=excluded.title`,
            [b.company_id, String(p.id), p.title ?? null, loc, p.posted_at ?? null, isActive, p.url ?? null, job.id]);
        }
      } catch (e) {
        if (e instanceof ProviderError && !e.retryable && e.status !== 404) throw e;
        await log(job.id, "hiring_signals", "warn", `Job postings unavailable for company ${b.company_id}: ${(e as Error).message}`);
      }
    }
    const c = await companyFacts(b.company_id);
    const d = qualifyCompany({ ...c!, keywords: c!.keywords ?? [], hiring: postings }, f, { hqLocationFromContact: sourceOf(job) === "smartprospect" });
    const matched = (postings ?? []).filter((p) => p.title && f.hiring_signals.job_titles.some((t) => titleMatches(t, p.title!, true)));
    let state = d.decision === "pass" ? "qualified" : d.decision === "review" ? "review" : "rejected";
    if (b.evaluation?.decision === "review" && state === "qualified") state = "review"; // earlier unknowns still stand
    if (state === "rejected") { rejected++; tally(d.reasons, reasons); } else passed++;
    if (matched.length) reasons["has matching job postings"] = (reasons["has matching job postings"] ?? 0) + 1;
    await q("update job_companies set state=$3, evaluation=$4, score=$5 where job_id=$1 and company_id=$2", [job.id, b.company_id, state, JSON.stringify(d), d.score]);
  }
  await bump(job.id, "hiring_signals", { processed: batch.length, passed, rejected, reasons });
  await saveCursor(job.id, "hiring_signals", { after: batch[batch.length - 1].company_id });
  return { done: false };
};

const decisionMakers: Handler = async ({ job, f, o }) => {
  const states = o.search_review_companies ? ["qualified", "review"] : ["qualified"];
  if (sourceOf(job) === "smartprospect") {
    // People came with discovery. Keep those at qualifying companies; the rest never reach (paid) email finding.
    const keep = await q<{ n: number }>(`select count(*)::int n from job_people jp join job_companies jc on jc.job_id=jp.job_id and jc.company_id=jp.company_id where jp.job_id=$1 and jp.state='found' and jc.state = any($2)`, [job.id, states]);
    const dropped = await q(`update job_people jp set state='rejected', updated_at=now(),
        reject_reason = case when jc.state='review' then 'company needs review (criteria unknown)' else 'company did not qualify' end
      from job_companies jc where jc.job_id=jp.job_id and jc.company_id=jp.company_id and jp.job_id=$1 and jp.state='found' and not (jc.state = any($2)) returning jp.id`, [job.id, states]);
    await q("update job_companies set state='people_searched' where job_id=$1 and state = any($2)", [job.id, states]);
    await bump(job.id, "decision_makers", { processed: keep[0].n + dropped.length, passed: keep[0].n, rejected: dropped.length, reasons: dropped.length ? { "company did not qualify / needs review": dropped.length } : {} });
    return { done: true, note: `${keep[0].n} people at qualifying companies (found during SmartProspect discovery).` };
  }
  const batch = await q<{ company_id: string; apollo_id: string | null; name: string }>(
    `select jc.company_id, c.apollo_id, c.name from job_companies jc join companies c on c.id = jc.company_id
     where jc.job_id=$1 and jc.state = any($2) order by jc.score desc, jc.company_id limit 25`, [job.id, states]);
  if (!batch.length) return { done: true };
  const withApollo = batch.filter((b) => b.apollo_id);
  const byOrgId = new Map(withApollo.map((b) => [b.apollo_id!, b.company_id]));
  const byName = new Map(batch.filter((b) => b.name).map((b) => [normCompanyName(b.name) ?? b.name.toLowerCase(), b.company_id]));
  const perCompany = new Map<string, number>();
  let found = 0, overCap = 0, unmatched = 0;
  if (withApollo.length) {
    for (const pass of apollo.peopleSearchPasses(f)) {
      for (let page = 1; page <= 5; page++) {
        const { people } = await apollo.searchPeople(pass, withApollo.map((b) => b.apollo_id!), page);
        for (const p of people) {
          const org = (p.organization ?? {}) as Record<string, unknown>;
          const companyId = byOrgId.get(String(p.organization_id ?? org.id ?? "")) ?? byName.get(normCompanyName(org.name) ?? "") ?? null;
          if (!companyId) unmatched++;
          if (companyId) {
            const n = perCompany.get(companyId) ?? 0;
            if (n >= o.max_contacts_per_company) { overCap++; continue; }
            perCompany.set(companyId, n + 1);
          }
          const ins = await q(
            `insert into job_people(job_id, company_id, provider, provider_person_id, raw_search) values ($1,$2,'apollo',$3,$4)
             on conflict (job_id, provider, provider_person_id) do nothing returning id`, [job.id, companyId, p.id, JSON.stringify(p)]);
          if (ins.length) found++;
        }
        if (people.length < 100) break;
      }
    }
  }
  await q("update job_companies set state='people_searched' where job_id=$1 and company_id = any($2)", [job.id, batch.map((b) => b.company_id)]);
  const reasons: Record<string, number> = {};
  if (overCap) reasons[`over ${o.max_contacts_per_company}-per-company cap`] = overCap;
  if (batch.length - withApollo.length) reasons["company has no Apollo id"] = batch.length - withApollo.length;
  if (unmatched) reasons["company attributed after enrichment"] = unmatched;
  await bump(job.id, "decision_makers", { processed: batch.length, passed: found, rejected: overCap, reasons });
  return { done: false };
};

const spEnrichment: Handler = async ({ job, o, step }) => {
  const batch = await q<{ id: string; raw_search: Record<string, unknown>; domain: string | null }>(
    `select jp.id, jp.raw_search, co.domain from job_people jp left join companies co on co.id = jp.company_id where jp.job_id=$1 and jp.state='found' order by jp.created_at, jp.id limit 10`, [job.id]);
  if (!batch.length) return { done: true };
  const reasons: Record<string, number> = {};
  // Reuse: same person (name + domain) already stored with an email → no lookup, no credit.
  const todo: typeof batch = [];
  let reused = 0;
  for (const b of batch) {
    const key = nameDomainKey(String(b.raw_search.firstName ?? ""), String(b.raw_search.lastName ?? ""), b.domain);
    const hit = key ? await q1<{ id: string }>("select id from contacts where name_domain_key=$1 and email_normalized is not null limit 1", [key]) : null;
    if (hit) { reused++; await q("update job_people set state='stored', contact_id=$2, dedupe_outcome='merged', updated_at=now() where id=$1", [b.id, hit.id]); }
    else if (!b.raw_search.firstName || !b.raw_search.lastName || !b.domain) { await q("update job_people set state='rejected', reject_reason='missing name or domain for email lookup', updated_at=now() where id=$1", [b.id]); reasons["missing name/domain"] = (reasons["missing name/domain"] ?? 0) + 1; }
    else todo.push(b);
  }
  if (reused) reasons["reused from central database (0 credits)"] = reused;
  const lookups = Number(step.cursor.lookups ?? 0);
  if (todo.length && lookups + todo.length > o.max_enrichment_credits) {
    const r = await q("update job_people set state='rejected', reject_reason='not enriched: job credit budget reached', updated_at=now() where job_id=$1 and state='found' returning id", [job.id]);
    await bump(job.id, "contact_enrichment", { processed: batch.length, passed: reused, reasons: { ...reasons, "credit budget reached": r.length } });
    return { done: true, note: `Email-lookup budget (${o.max_enrichment_credits}) reached; ${r.length} people not looked up.` };
  }
  let found = 0;
  if (todo.length) {
    const { results } = await sp.spFindEmails(todo.map((t) => ({ firstName: String(t.raw_search.firstName), lastName: String(t.raw_search.lastName), companyDomain: t.domain! })));
    for (const [i, t] of todo.entries()) {
      const r = results.find((x) => x.firstName === t.raw_search.firstName && x.lastName === t.raw_search.lastName && x.companyDomain === t.domain) ?? results[i];
      const ok = r && r.status === "Found" && r.email_id;
      if (ok) { found++; await q("update job_people set state='enriched', raw_enriched=$2, updated_at=now() where id=$1", [t.id, JSON.stringify({ search: t.raw_search, find: r })]); }
      else {
        const why = r?.status === "Found" ? `email not usable (${r.verification_status || "unverified"})` : "no email found";
        reasons[why] = (reasons[why] ?? 0) + 1;
        await q("update job_people set state='rejected', reject_reason=$2, raw_enriched=$3, updated_at=now() where id=$1", [t.id, why, JSON.stringify({ search: t.raw_search, find: r ?? null })]);
      }
    }
  }
  await saveCursor(job.id, "contact_enrichment", { lookups: lookups + todo.length });
  await bump(job.id, "contact_enrichment", { processed: batch.length, passed: found + reused, rejected: batch.length - found - reused, reasons });
  return { done: false };
};

const contactEnrichment: Handler = async (ctx) => (sourceOf(ctx.job) === "smartprospect" ? spEnrichment(ctx) : apolloEnrichment(ctx));

const apolloEnrichment: Handler = async ({ job, o, step }) => {
  const batch = await q<{ id: string; provider_person_id: string }>("select id, provider_person_id from job_people where job_id=$1 and state='found' order by created_at, id limit 10", [job.id]);
  if (!batch.length) return { done: true };
  // Reuse: people already in the central database with an email cost no credits.
  const existing = await q<{ apollo_id: string; id: string }>("select apollo_id, id from contacts where apollo_id = any($1) and email_normalized is not null", [batch.map((b) => b.provider_person_id)]);
  const reuse = new Map(existing.map((e) => [e.apollo_id, e.id]));
  for (const b of batch.filter((b) => reuse.has(b.provider_person_id))) {
    await q("update job_people set state='stored', contact_id=$2, dedupe_outcome='merged', updated_at=now() where id=$1", [b.id, reuse.get(b.provider_person_id)]);
  }
  const todo = batch.filter((b) => !reuse.has(b.provider_person_id));
  const spent = Number(step.cursor.credits ?? 0);
  const reasons: Record<string, number> = {};
  if (reuse.size) reasons["reused from central database (0 credits)"] = reuse.size;
  if (todo.length && spent + todo.length > o.max_enrichment_credits) {
    await q("update job_people set state='rejected', reject_reason='not enriched: job credit budget reached', updated_at=now() where job_id=$1 and state='found'", [job.id]);
    const left = (await q1<{ n: number }>("select count(*)::int n from job_people where job_id=$1 and reject_reason='not enriched: job credit budget reached'", [job.id]))!.n;
    await bump(job.id, "contact_enrichment", { processed: batch.length, passed: reuse.size, reasons: { ...reasons, "credit budget reached": left } });
    return { done: true, note: `Enrichment credit budget (${o.max_enrichment_credits}) reached; ${left} people not enriched.` };
  }
  let matched = 0;
  if (todo.length) {
    const matches = await apollo.enrichPeople(todo.map((t) => t.provider_person_id));
    const byId = new Map(matches.map((m) => [m.id, m]));
    for (const t of todo) {
      const m = byId.get(t.provider_person_id);
      if (m) { matched++; await q("update job_people set state='enriched', raw_enriched=$2, updated_at=now() where id=$1", [t.id, JSON.stringify(m)]); }
      else await q("update job_people set state='rejected', reject_reason='enrichment returned no match', updated_at=now() where id=$1", [t.id]);
    }
    if (todo.length - matched) reasons["enrichment returned no match"] = todo.length - matched;
  }
  await saveCursor(job.id, "contact_enrichment", { credits: spent + todo.length });
  await bump(job.id, "contact_enrichment", { processed: batch.length, passed: matched + reuse.size, rejected: todo.length - matched, reasons });
  return { done: false };
};

const normalization: Handler = async ({ job }) => {
  const batch = await q<{ id: string; raw_enriched: Record<string, unknown> }>("select id, raw_enriched from job_people where job_id=$1 and state='enriched' limit 100", [job.id]);
  if (!batch.length) return { done: true };
  let noEmail = 0;
  const isSp = sourceOf(job) === "smartprospect";
  for (const b of batch) {
    const raw = b.raw_enriched as Record<string, unknown>;
    const contact = isSp ? contactFromSmartProspect(raw.search as Record<string, unknown>, raw.find as { email_id?: string }) : contactFromApollo(raw);
    const org = isSp ? null : ((raw.organization ?? null) as Record<string, unknown> | null);
    const company = isSp ? companyFromSmartProspect(raw.search as Record<string, unknown>) : org ? companyFromApollo(org) : null;
    if (!contact.email) noEmail++;
    await q("update job_people set state='normalized', normalized=$2, updated_at=now() where id=$1", [b.id, JSON.stringify({ contact, company })]);
  }
  await bump(job.id, "normalization", { processed: batch.length, passed: batch.length, reasons: noEmail ? { "no email from provider": noEmail } : {} });
  return { done: false };
};

const deduplication: Handler = async ({ job }) => {
  const batch = await q<{ id: string; company_id: string | null; provider_person_id: string; normalized: { contact: ContactInput; company: CompanyInput | null }; raw_enriched: unknown }>(
    "select id, company_id, provider_person_id, normalized, raw_enriched from job_people where job_id=$1 and state='normalized' limit 50", [job.id]);
  if (!batch.length) return { done: true };
  const reasons: Record<string, number> = {};
  let passed = 0, review = 0;
  for (const b of batch) {
    const res = await tx(async (c) => {
      let companyId = b.company_id;
      const src = sourceOf(job);
      if (b.normalized.company && !(src === "smartprospect" && companyId)) {
        const up = await upsertCompany(c, b.normalized.company, src, { providerRecordId: b.normalized.company.apollo_id ?? b.normalized.company.domain ?? b.normalized.company.normalized_name ?? "unknown", raw: (b.raw_enriched as Record<string, unknown>)?.organization ?? {}, jobId: job.id });
        companyId = companyId ?? up.id;
      }
      const domain = companyId ? ((await c.query("select domain from companies where id=$1", [companyId])).rows[0]?.domain ?? null) : null;
      const out = await upsertContact(c, b.normalized.contact, companyId, domain, src, { providerRecordId: b.provider_person_id, raw: b.raw_enriched, jobId: job.id });
      // SmartProspect verifies at lookup time — record it as a real verification result so no second provider is charged.
      const find = src === "smartprospect" ? ((b.raw_enriched as Record<string, unknown>)?.find as { verification_status?: string; email_id?: string } | undefined) : undefined;
      if (find?.email_id && b.normalized.contact.email) {
        const vs = String(find.verification_status ?? "").toLowerCase();
        const result = vs === "valid" ? "valid" : vs.includes("catch") ? "catch_all" : vs === "invalid" ? "invalid" : "unknown";
        await c.query("insert into email_verifications(email_normalized, provider, result, provider_result, raw) values ($1,'smartprospect',$2,$3,$4)", [b.normalized.contact.email.toLowerCase(), result, find.verification_status ?? null, JSON.stringify(find)]);
      }
      const state = out.outcome === "duplicate_review" ? "review" : "stored";
      await c.query("update job_people set state=$2, contact_id=$3, dedupe_outcome=$4, company_id=coalesce(company_id,$5), reject_reason=$6, updated_at=now() where id=$1",
        [b.id, state, out.contactId, out.outcome, companyId, out.outcome === "duplicate_review" ? `possible duplicate (${out.matchKey}) — see Data Quality` : null]);
      return out;
    });
    const k = res.outcome === "new" ? "new record" : res.outcome === "merged" ? `merged with existing (${res.matchKey})` : "sent to duplicate review";
    reasons[k] = (reasons[k] ?? 0) + 1;
    if (res.outcome === "duplicate_review") review++; else passed++;
  }
  await bump(job.id, "deduplication", { processed: batch.length, passed, rejected: review, reasons });
  return { done: false };
};

async function mapLimit<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => { while (queue.length) await fn(queue.shift()!); }));
}

const emailVerification: Handler = async ({ job, o, step }) => {
  const batch = await q<{ id: string; contact_id: string; email_normalized: string | null }>(
    `select jp.id, jp.contact_id, c.email_normalized from job_people jp join contacts c on c.id = jp.contact_id
     where jp.job_id=$1 and jp.state='stored' limit 25`, [job.id]);
  if (!batch.length) return { done: true };
  const reasons: Record<string, number> = {};
  let passed = 0, failed = 0, errors = 0;
  await mapLimit(batch, 5, async (b) => {
    let status = "no_email";
    if (b.email_normalized) {
      try {
        const r = await verifyWithCache(b.email_normalized, o.verification_ttl_days);
        status = r.status;
        if (r.cached) reasons["cached result reused"] = (reasons["cached result reused"] ?? 0) + 1;
      } catch (e) {
        errors++; status = "unverified";
        await log(job.id, "email_verification", "warn", `Verification failed for contact ${b.contact_id}: ${(e as Error).message}`);
      }
      await applyVerification(b.contact_id, status);
    }
    reasons[status] = (reasons[status] ?? 0) + 1;
    if (["valid", "catch_all"].includes(status)) passed++; else if (["invalid", "disposable", "no_email"].includes(status)) failed++;
    await q("update job_people set state='verified', updated_at=now() where id=$1", [b.id]);
  });
  if (!step.cursor.warned && reasons.unverified && !(await providerReady("millionverifier")).ready) {
    await log(job.id, "email_verification", "warn", "No email verification provider configured — emails stay 'unverified' and contacts go to review.");
    await saveCursor(job.id, "email_verification", { warned: true });
  }
  await bump(job.id, "email_verification", { processed: batch.length, passed, rejected: failed, errors, reasons });
  return { done: false };
};

const qualification: Handler = async ({ job, f: baseF }) => {
  // SmartProspect knows where the PERSON is, not the HQ — so the ICP location is enforced on each contact.
  const locs = sourceOf(job) === "smartprospect" ? requiredContactLocations(baseF) : [];
  const f: IcpFilters = locs.length ? { ...baseF, contact_locations: { ...baseF.contact_locations, required: [...new Set([...baseF.contact_locations.required, ...locs])] } } : baseF;
  const batch = await q<Record<string, unknown>>(
    `select c.*, jp.id as jp_id, jp.company_id as jp_company_id, co.name as company_name, co.domain as company_domain, coalesce(jc.evaluation->>'decision', 'review') as company_decision
     from job_people jp join contacts c on c.id = jp.contact_id
     left join companies co on co.id = c.company_id
     left join job_companies jc on jc.job_id = jp.job_id and jc.company_id = coalesce(jp.company_id, c.company_id)
     where jp.job_id=$1 and jp.state='verified' limit 200`, [job.id]);
  if (!batch.length) return { done: true };
  const reasons: Record<string, number> = {};
  let passed = 0, rejected = 0, review = 0;
  for (const r of batch) {
    const suppressed = await suppressionReason(pool(), {
      email: r.email_normalized as string | null, domain: r.company_domain as string | null, companyName: r.company_name as string | null, linkedin: r.linkedin_normalized as string | null,
    });
    const d = qualifyContact({
      title: r.title as string | null, seniority: r.seniority as string | null, department: r.department as string | null,
      city: r.city as string | null, state: r.state as string | null, country: r.country as string | null,
      fields: {
        email: r.email as string | null, first_name: r.first_name as string | null, last_name: r.last_name as string | null, title: r.title as string | null,
        linkedin_url: r.linkedin_url as string | null, phone: r.phone as string | null, company: r.company_name as string | null,
        website: r.company_domain as string | null, state: r.state as string | null, country: r.country as string | null,
      },
      email_status: r.email_status as string, suppressed, company_decision: (r.company_decision as "pass" | "review" | "reject"),
    }, f);
    const state = d.decision === "pass" ? "qualified" : d.decision === "review" ? "review" : "rejected";
    if (state === "qualified") passed++; else if (state === "review") review++; else rejected++;
    if (state !== "qualified") tally(d.reasons, reasons);
    await q("update job_people set state=$2, evaluation=$3, reject_reason=$4, updated_at=now() where id=$1", [r.jp_id, state, JSON.stringify(d), d.reasons[0] ?? null]);
  }
  if (review) reasons["needs human review"] = review;
  await bump(job.id, "qualification", { processed: batch.length, passed, rejected: rejected + review, reasons });
  return { done: false };
};

const humanReview: Handler = async ({ job }) => {
  const r = (await q1<{ qualified: number; review: number }>(
    "select count(*) filter (where state='qualified')::int qualified, count(*) filter (where state='review')::int review from job_people where job_id=$1", [job.id]))!;
  await bump(job.id, "human_review", { processed: r.qualified + r.review, passed: r.qualified, rejected: r.review });
  return { done: true, note: `${r.qualified} qualified contacts ready to approve/reject in Contacts; ${r.review} need review.` };
};

const storageExport: Handler = async ({ job }) => {
  const r = (await q1<{ n: number }>("select count(distinct contact_id)::int n from job_people where job_id=$1 and state in ('qualified','review') and contact_id is not null", [job.id]))!;
  await bump(job.id, "storage_export", { processed: r.n, passed: r.n });
  return { done: true, note: `${r.n} contacts stored and available in Export Center (filter by this job).` };
};

const HANDLERS: Record<StageKey, Handler> = {
  icp_interpretation: icpInterpretation, company_discovery: companyDiscovery, company_qualification: companyQualification,
  hiring_signals: hiringSignals, decision_makers: decisionMakers, contact_enrichment: contactEnrichment, normalization,
  deduplication, email_verification: emailVerification, qualification, human_review: humanReview, storage_export: storageExport,
};

// ───────────── tick ─────────────
/** Claim one runnable job and advance it in bounded batches until the time budget runs out. */
export async function runTick(budgetMs = 50_000, jobId?: string): Promise<{ jobId: string | null; advanced: number; status?: string }> {
  const deadline = Date.now() + budgetMs;
  const job = await q1<Job>(
    `update search_jobs set status='running', locked_by=$1, locked_until=now() + make_interval(secs => $2), started_at=coalesce(started_at, now()), updated_at=now()
     where id = (select id from search_jobs where status in ('queued','running') and (locked_until is null or locked_until < now())
                 ${jobId ? "and id = $3" : ""} order by created_at limit 1 for update skip locked)
     returning id, status, filters_snapshot, options, providers, attempts`,
    jobId ? [WORKER_ID, Math.ceil(budgetMs / 1000) + 60, jobId] : [WORKER_ID, Math.ceil(budgetMs / 1000) + 60],
  );
  if (!job) return { jobId: null, advanced: 0 };
  const f = coerceFilters(job.filters_snapshot);
  const o = { ...DEFAULT_OPTIONS, ...job.options };
  let advanced = 0;
  try {
    while (Date.now() < deadline) {
      const live = await q1<{ status: string }>("select status from search_jobs where id=$1", [job.id]);
      if (live?.status !== "running") return { jobId: job.id, advanced, status: live?.status };
      const step = await q1<Step>("select stage, status, cursor, processed, passed, rejected from job_steps where job_id=$1 and status not in ('completed','skipped') order by ordinal limit 1", [job.id]);
      if (!step) {
        await q("update search_jobs set status='completed', current_stage=null, finished_at=now(), locked_until=null, updated_at=now() where id=$1", [job.id]);
        await log(job.id, null, "info", "Job completed.");
        return { jobId: job.id, advanced, status: "completed" };
      }
      if (step.status === "pending") {
        await q("update job_steps set status='running', started_at=coalesce(started_at, now()) where job_id=$1 and stage=$2", [job.id, step.stage]);
        await q("update search_jobs set current_stage=$2 where id=$1", [job.id, step.stage]);
      }
      const res = await HANDLERS[step.stage]({ job, f, o, step });
      advanced++;
      if (res.done) {
        await q("update job_steps set status='completed', finished_at=now(), note=$3 where job_id=$1 and stage=$2", [job.id, step.stage, res.note ?? null]);
        await log(job.id, step.stage, "info", res.note ?? "Stage completed.");
      }
      await q("update search_jobs set locked_until = now() + interval '90 seconds' where id=$1", [job.id]); // heartbeat
    }
    await q("update search_jobs set locked_until=null, attempts=0 where id=$1", [job.id]);
    return { jobId: job.id, advanced, status: "running" };
  } catch (e) {
    const msg = (e as Error).message;
    const fatal = e instanceof ProviderError && !e.retryable;
    const attempts = job.attempts + 1;
    if (fatal || attempts >= 5) {
      await q("update job_steps set status='failed' where job_id=$1 and status='running'", [job.id]);
      await q("update search_jobs set status='failed', error=$2, locked_until=null, finished_at=now() where id=$1", [job.id, msg]);
      await log(job.id, null, "error", `Job failed: ${msg}`);
      return { jobId: job.id, advanced, status: "failed" };
    }
    // transient: release with backoff; checkpoint lets the next tick resume where this one stopped
    await q("update search_jobs set attempts=$2, error=$3, locked_until=now() + make_interval(secs => $4) where id=$1", [job.id, attempts, msg, 30 * 2 ** attempts]);
    await log(job.id, null, "warn", `Transient error (attempt ${attempts}/5), will retry: ${msg}`);
    return { jobId: job.id, advanced, status: "retrying" };
  }
}
