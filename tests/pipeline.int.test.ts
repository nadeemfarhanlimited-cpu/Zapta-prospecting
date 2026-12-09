/**
 * End-to-end pipeline test on a REAL Postgres database with the provider HTTP layer stubbed.
 * Stub responses follow the field shapes in Apollo / MillionVerifier docs. This verifies orchestration,
 * checkpoints, qualification, dedupe/merge, verification caching and CSV export — it does NOT prove
 * live provider connectivity (that needs real API keys; see Settings > Integrations > Test).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "child_process";

const DB = "zapta_test";
process.env.DATABASE_URL = `postgresql://postgres@localhost:5433/${DB}?host=/tmp/pg`;
process.env.APOLLO_API_KEY = "test-apollo-key";
process.env.MILLIONVERIFIER_API_KEY = "test-mv-key";
process.env.APP_ENCRYPTION_KEY = "x".repeat(40);

const psql = (sql: string, db = "postgres") => execSync(`psql -h /tmp/pg -p 5433 -U postgres -d ${db} -q -v ON_ERROR_STOP=1 -c "${sql}"`, { stdio: "pipe" });

const org = (id: string, name: string, domain: string, emp: number | null, extra: Record<string, unknown> = {}) => ({
  id, name, primary_domain: domain, website_url: `https://${domain}`, industry: "real estate", keywords: ["property management", "leasing"],
  estimated_num_employees: emp, city: "Austin", state: "Texas", country: "United States", primary_phone: { sanitized_number: "+15125550100" }, ...extra,
});
const ORGS = [org("o1", "Acme Property Management LLC", "acmepm.com", 45), org("o2", "Big Corp Realty", "bigcorp.com", 900), org("o3", "Mystery PM", "mysterypm.com", null)];
const person = (id: string, first: string, last: string, title: string, email: string, seniority: string) => ({
  id, first_name: first, last_name: last, title, email, email_status: "verified", seniority, departments: ["master_operations"], headline: `${title} at Acme`,
  linkedin_url: `http://www.linkedin.com/in/${first.toLowerCase()}-${last.toLowerCase()}`, city: "Austin", state: "Texas", country: "United States",
  organization: ORGS[0], organization_id: "o1",
});
const PEOPLE = [
  person("p1", "Rita", "Gomez", "Regional Property Manager", "rita@acmepm.com", "manager"),
  person("p2", "Sam", "Lee", "Assistant Property Manager", "sam@acmepm.com", "entry"),
  person("p3", "Dana", "Ortiz", "Director of Operations", "dana@acmepm.com", "director"),
];
const calls: string[] = [];

function stubFetch() {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push(u.pathname);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname.endsWith("/mixed_companies/search")) return json({ organizations: Number(u.searchParams.get("page")) === 1 ? ORGS : [], pagination: { page: 1, total_pages: 1, total_entries: 3 } });
    if (u.pathname.endsWith("/organizations/bulk_enrich")) return json({ organizations: [org("o3", "Mystery PM", "mysterypm.com", null)] });
    if (u.pathname.includes("/job_postings")) return json({ organization_job_postings: u.pathname.includes("o1") ? [{ id: "jp1", title: "Property Manager", url: "https://linkedin.com/jobs/1", country: "United States", posted_at: new Date().toISOString(), last_seen_at: new Date().toISOString() }] : [] });
    if (u.pathname.endsWith("/mixed_people/api_search")) {
      const titles = u.searchParams.getAll("person_titles[]");
      const list = titles.length ? PEOPLE.slice(0, 2) : PEOPLE.slice(2); // title pass vs seniority pass
      return json({ total_entries: list.length, people: list.map((p) => ({ id: p.id, first_name: p.first_name, last_name_obfuscated: "X***", title: p.title, organization_id: "o1", organization: { name: ORGS[0].name } })) });
    }
    if (u.pathname.endsWith("/people/bulk_match")) {
      const { details } = JSON.parse(init!.body as string);
      return json({ matches: details.map((d: { id: string }) => PEOPLE.find((p) => p.id === d.id) ?? null), credits_consumed: details.length });
    }
    if (u.hostname === "api.millionverifier.com") {
      const email = u.searchParams.get("email");
      return json({ email, result: "ok", resultcode: 1, quality: "good", credits: 999, error: "" });
    }
    return new Response("not found", { status: 404 });
  });
}

beforeAll(() => {
  psql(`drop database if exists ${DB}`); psql(`create database ${DB}`);
  execSync(`psql -h /tmp/pg -p 5433 -U postgres -d ${DB} -q -v ON_ERROR_STOP=1 -f /tmp/pg/auth_stub.sql -f supabase/migrations/0001_init.sql -f supabase/migrations/0002_smartprospect.sql`, { stdio: "pipe" });
  stubFetch();
});
afterAll(async () => { const { pool } = await import("@/lib/db"); await pool().end(); });

describe("full pipeline", () => {
  let jobId = "";
  it("pre-seeds an existing contact (historical import) to test cross-campaign dedupe", async () => {
    const { tx } = await import("@/lib/db");
    const { upsertCompany, upsertContact } = await import("@/lib/store");
    const { fromImportRow, headerMap } = await import("@/lib/mappers");
    const row = { "First Name": "Dana", "Last Name": "Ortiz", Title: "Director", Email: "DANA@acmepm.com", Website: "acmepm.com", Company: "Acme Property Management", Status: "Used", Contact: "5125550199" };
    const m = headerMap(Object.keys(row));
    const { contact, company } = fromImportRow(row, m);
    await tx(async (c) => {
      const co = await upsertCompany(c, company!, "import", { providerRecordId: "acmepm.com", raw: row, jobId: null });
      await upsertContact(c, contact, co.id, "acmepm.com", "import", { providerRecordId: "row-1", raw: row, jobId: null, usageStatus: "Used" });
    });
  });

  it("creates and runs a job to completion via resumable ticks", async () => {
    const { createJob, runTick } = await import("@/lib/pipeline/worker");
    const { coerceFilters } = await import("@/lib/icp/schema");
    const f = coerceFilters({
      industries: { required: ["Property Management"] }, countries: { required: ["United States"] }, states: { required: ["Texas"] }, cities: { required: ["Austin"] },
      employee_range: { min: 11, max: 200, state: "required" },
      titles: { required: ["Property Manager"], excluded: ["Assistant"] }, seniorities: { required: ["director"] },
      hiring_signals: { job_titles: ["Property Manager"], state: "preferred" },
    });
    jobId = await createJob({ name: "Austin PM test", icpProfileId: null, filters: f, options: { max_companies: 10 }, userId: null });
    let status: string | undefined, ticks = 0;
    // tiny budgets force many ticks → exercises checkpoint/resume between batches
    while (status !== "completed" && status !== "failed" && ticks < 300) { ({ status } = await runTick(1, jobId)); ticks++; }
    expect(status).toBe("completed");
    console.log("ticks used", ticks);
    expect(ticks).toBeGreaterThan(5);
  });

  it("records per-stage progress and outcomes", async () => {
    const { q } = await import("@/lib/db");
    const steps = await q<{ stage: string; status: string; processed: number; passed: number; rejected: number; reasons: Record<string, number> }>("select stage, status, processed, passed, rejected, reasons from job_steps where job_id=$1 order by ordinal", [jobId]);
    const s = Object.fromEntries(steps.map((x) => [x.stage, x]));
    expect(steps.every((x) => x.status === "completed")).toBe(true);
    expect(s.company_discovery).toMatchObject({ processed: 3, passed: 3 });
    expect(s.company_qualification).toMatchObject({ processed: 3, passed: 1, rejected: 2 });
    const companies = await q<{ name: string; state: string }>("select c.name, jc.state from job_companies jc join companies c on c.id=jc.company_id where job_id=$1 order by name", [jobId]);
    expect(companies).toEqual([
      { name: "Acme Property Management", state: "people_searched" }, // merged with the pre-seeded company by domain; import name kept (no blanks overwritten... name exists)
      { name: "Big Corp Realty", state: "rejected" },
      { name: "Mystery PM", state: "review" },                        // unknown headcount → review, not silently passed
    ].map((x) => ({ ...x, name: expect.stringContaining(x.name.split(" ")[0]) })));
    const signals = await q("select title, is_active from hiring_signals");
    expect(signals).toEqual([{ title: "Property Manager", is_active: true }]);
  });

  it("deduplicates against existing data and qualifies contacts", async () => {
    const { q } = await import("@/lib/db");
    const people = await q<{ provider_person_id: string; state: string; dedupe_outcome: string; reject_reason: string | null }>("select provider_person_id, state, dedupe_outcome, reject_reason from job_people where job_id=$1 order by provider_person_id", [jobId]);
    expect(people.map((p) => [p.provider_person_id, p.state, p.dedupe_outcome])).toEqual([["p1", "qualified", "new"], ["p2", "rejected", "new"], ["p3", "qualified", "merged"]]);
    expect(people[1].reject_reason).toMatch(/excluded "Assistant"/);
    const dana = (await q<Record<string, unknown>>("select * from contacts where email_normalized='dana@acmepm.com'"))[0];
    expect(dana.title).toBe("Director of Operations");        // apollo (80) outranks import (50)
    expect(dana.phone).toBe("(512) 555-0199");                // kept: apollo had no phone, never overwrite with empty
    expect(dana.usage_status).toBe("Used");                   // campaign history preserved
    expect(dana.email_status).toBe("valid");
    expect((dana.field_provenance as Record<string, { source: string }>).phone.source).toBe("import");
    expect((await q("select count(*)::int n from contacts"))[0].n).toBe(3);
  });

  it("reuses cached verification and does not re-spend credits on a rerun", async () => {
    const { verifyWithCache } = await import("@/lib/verify");
    const before = calls.filter((c) => c === "/api/v3/").length;
    const r = await verifyWithCache("rita@acmepm.com");
    expect(r).toMatchObject({ status: "valid", cached: true });
    expect(calls.filter((c) => c === "/api/v3/").length).toBe(before);
  });

  it("exports the exact 23-column CSV for qualified contacts of the job", async () => {
    const { fetchExportRecords } = await import("@/lib/exportQuery");
    const { buildCsv, EXPORT_HEADERS } = await import("@/lib/csv/export");
    const recs = await fetchExportRecords({ job_id: jobId, qualified_only: true });
    const { csv, rows } = buildCsv(recs, { tier: "Owner Level" });
    expect(rows).toBe(2);
    const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe(EXPORT_HEADERS.join(","));
    const rita = lines.find((l) => l.startsWith("Rita"))!;
    expect(rita).toBe('Rita,Gomez,Regional Property Manager,Manager,rita@acmepm.com,acmepm.com,Acme Property Management LLC,,(512) 555-0100,https://www.linkedin.com/in/rita-gomez,"Austin, Texas, United States",Real Estate,Property Management,,Regional Property Manager at Acme,Operations,,USA,Owner Level,11-50-Emp,Unused,Apollo,Texas');
    const dana = lines.find((l) => l.startsWith("Dana"))!;
    expect(dana).toContain(",Used,Import,");
  });

  it("supports pause / resume / cancel / retry transitions", async () => {
    const { setJobStatus, createJob } = await import("@/lib/pipeline/worker");
    const { q1 } = await import("@/lib/db");
    const { coerceFilters } = await import("@/lib/icp/schema");
    const id = await createJob({ name: "t2", icpProfileId: null, filters: coerceFilters({ industries: { required: ["x"] }, titles: { required: ["CEO"] } }), options: {}, userId: null });
    await setJobStatus(id, "pause"); expect((await q1("select status from search_jobs where id=$1", [id]))!.status).toBe("paused");
    await setJobStatus(id, "resume"); expect((await q1("select status from search_jobs where id=$1", [id]))!.status).toBe("queued");
    await setJobStatus(id, "cancel"); expect((await q1("select status from search_jobs where id=$1", [id]))!.status).toBe("cancelled");
    await setJobStatus(id, "retry"); expect((await q1("select status from search_jobs where id=$1", [id]))!.status).toBe("queued");
  });

  it("fails fast with a clear message when Apollo is not configured", async () => {
    delete process.env.APOLLO_API_KEY;
    const { createJob, runTick } = await import("@/lib/pipeline/worker");
    const { coerceFilters } = await import("@/lib/icp/schema");
    const { q1 } = await import("@/lib/db");
    const id = await createJob({ name: "t3", icpProfileId: null, filters: coerceFilters({ industries: { required: ["x"] }, titles: { required: ["CEO"] } }), options: {}, userId: null });
    await q1("update search_jobs set status='cancelled' where id <> $1 and status='queued'", [id]);
    const r = await runTick(5000, id);
    expect(r.status).toBe("failed");
    expect((await q1<{ error: string }>("select error from search_jobs where id=$1", [id]))!.error).toMatch(/Apollo is required.*API key not configured/);
    process.env.APOLLO_API_KEY = "test-apollo-key";
  });
});
