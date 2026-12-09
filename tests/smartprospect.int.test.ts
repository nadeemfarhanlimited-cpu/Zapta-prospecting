/** End-to-end SmartProspect job on real Postgres, provider HTTP stubbed with the documented response shapes. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "child_process";

const DB = "zapta_sp_test";
process.env.DATABASE_URL = `postgresql://postgres@localhost:5433/${DB}?host=/tmp/pg`;
process.env.SMARTLEAD_API_KEY = "test-sl-key";
process.env.APP_ENCRYPTION_KEY = "x".repeat(40);
delete process.env.APOLLO_API_KEY; delete process.env.MILLIONVERIFIER_API_KEY;

const psql = (sql: string) => execSync(`psql -h /tmp/pg -p 5433 -U postgres -d postgres -q -c "${sql}"`, { stdio: "pipe" });
const person = (id: string, first: string, last: string, title: string, co: string, domain: string, hc: string, city = "Austin") =>
  ({ id, firstName: first, lastName: last, fullName: `${first} ${last}`, title, company: { name: co, website: domain }, department: ["Operations"], level: "Manager-Level", industry: "Real Estate", subIndustry: "Property Management", companyHeadCount: hc, country: "United States", state: "Texas", city, email: "masked@example.com", linkedin: `linkedin.com/in/${first}-${last}`.toLowerCase(), emailDeliverability: 0.95 });
const LIST = [
  person("s1", "Rita", "Gomez", "Regional Property Manager", "Acme PM", "acmepm.com", "25 - 100"),
  person("s2", "Sam", "Lee", "Assistant Property Manager", "Acme PM", "acmepm.com", "25 - 100"),
  person("s3", "Bo", "King", "Property Manager", "Mega Realty", "megarealty.com", "1K - 10K"),
  person("s4", "Al", "Ray", "Property Manager", "Mid Co", "midco.com", "100 - 250"),
  person("s5", "Di", "Fox", "Property Manager", "Far Away PM", "farpm.com", "25 - 100", "Dallas"),
  person("s6", "No", "Domain", "Property Manager", "", "", "25 - 100"),
];
const finds: unknown[] = [];

beforeAll(() => {
  psql(`drop database if exists ${DB}`); psql(`create database ${DB}`);
  execSync(`psql -h /tmp/pg -p 5433 -U postgres -d ${DB} -q -v ON_ERROR_STOP=1 -f /tmp/pg/auth_stub.sql -f supabase/migrations/0001_init.sql -f supabase/migrations/0002_smartprospect.sql`, { stdio: "pipe" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname.endsWith("/search-contacts")) return json({ success: true, data: { list: JSON.parse(init!.body as string).scroll_id ? [] : LIST, scroll_id: "abc", filter_id: 1, total_count: 6 } });
    if (u.pathname.endsWith("/find-emails")) {
      const { contacts } = JSON.parse(init!.body as string); finds.push(contacts);
      return json({ success: true, credits_used: contacts.length, credits_remaining: 100, data: contacts.map((c: { firstName: string; lastName: string; companyDomain: string }) => ({ ...c, email_id: `${c.firstName.toLowerCase()}@${c.companyDomain}`, status: "Found", verification_status: "Valid", source: "sl-verifier" })) });
    }
    return new Response("nf", { status: 404 });
  });
});
afterAll(async () => { const { pool } = await import("@/lib/db"); await pool().end(); });

describe("SmartProspect job", () => {
  let jobId = "";
  it("runs to completion", async () => {
    const { createJob, runTick } = await import("@/lib/pipeline/worker");
    const { coerceFilters } = await import("@/lib/icp/schema");
    const f = coerceFilters({ industries: { required: ["Property Management"] }, countries: { required: ["United States Of America"] }, states: { required: ["Texas"] }, cities: { required: ["Austin"] },
      employee_range: { min: 11, max: 200, state: "required" }, titles: { required: ["Property Manager"], excluded: ["Assistant"] } });
    jobId = await createJob({ name: "SP test", icpProfileId: null, filters: f, options: { max_companies: 10 }, userId: null, source: "smartprospect" });
    let status: string | undefined, n = 0;
    while (status !== "completed" && status !== "failed" && n++ < 400) ({ status } = await runTick(20, jobId));
    const { q1 } = await import("@/lib/db");
    expect((await q1<{ error: string | null }>("select error from search_jobs where id=$1", [jobId]))!.error).toBeNull();
    expect(status).toBe("completed");
  });
  it("qualifies strictly and only pays for people at qualifying companies", async () => {
    const { q } = await import("@/lib/db");
    const companies = await q<{ domain: string; state: string }>("select co.domain, jc.state from job_companies jc join companies co on co.id=jc.company_id where job_id=$1 order by domain", [jobId]);
    expect(Object.fromEntries(companies.map((c) => [c.domain, c.state]))).toEqual({ "acmepm.com": "people_searched", "farpm.com": "people_searched", "megarealty.com": "rejected", "midco.com": "review" });
    // only acme (2) + farpm (1) were looked up — never the rejected/review companies or the no-domain record
    expect(finds.flat().map((c) => (c as { companyDomain: string }).companyDomain).sort()).toEqual(["acmepm.com", "acmepm.com", "farpm.com"]);
    const people = await q<{ provider_person_id: string; state: string; reject_reason: string | null }>("select provider_person_id, state, reject_reason from job_people where job_id=$1 order by provider_person_id", [jobId]);
    const m = Object.fromEntries(people.map((p) => [p.provider_person_id, [p.state, p.reject_reason]]));
    expect(m.s1[0]).toBe("qualified");
    expect(m.s2).toEqual(["rejected", expect.stringMatching(/excluded "Assistant"/)]);
    expect(m.s3).toEqual(["rejected", "company did not qualify"]);
    expect(m.s4).toEqual(["rejected", "company needs review (criteria unknown)"]);
    expect(m.s5).toEqual(["rejected", expect.stringMatching(/contact location/)]); // Dallas ≠ Austin, checked per contact
    expect(m.s6).toBeUndefined(); // no company domain → skipped at discovery
  });
  it("uses SmartProspect's verification (no second verifier needed) and exports the 23 columns", async () => {
    const { q } = await import("@/lib/db");
    const rita = (await q<Record<string, string>>("select email, email_status, data_source, job_level from contacts where email='rita@acmepm.com'"))[0];
    expect(rita).toEqual({ email: "rita@acmepm.com", email_status: "valid", data_source: "smartprospect", job_level: "Manager-Level" });
    const { fetchExportRecords } = await import("@/lib/exportQuery");
    const { buildCsv } = await import("@/lib/csv/export");
    const { csv, rows } = buildCsv(await fetchExportRecords({ job_id: jobId, qualified_only: true }));
    expect(rows).toBe(1);
    expect(csv.split("\r\n")[1]).toBe('Rita,Gomez,Regional Property Manager,Manager-Level,rita@acmepm.com,acmepm.com,Acme PM,,,https://www.linkedin.com/in/rita-gomez,"Austin, Texas, United States",Real Estate,Property Management,,,Operations,,USA,,25-100-Emp,Unused,SmartProspect,Texas');
  });
});
