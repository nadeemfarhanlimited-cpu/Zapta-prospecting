/** Extraction Agent on real Postgres with provider HTTP stubbed (documented response shapes). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "child_process";

const DB = "zapta_agent_test";
process.env.DATABASE_URL = `postgresql://postgres@localhost:5433/${DB}?host=/tmp/pg`;
process.env.SMARTLEAD_API_KEY = "test-sl-key";
process.env.MILLIONVERIFIER_API_KEY = "test-mv-key";
process.env.INSTANTLY_API_KEY = "test-inst-key";
process.env.GROWME_API_KEY = "test-growme-key";
process.env.APP_ENCRYPTION_KEY = "x".repeat(40);
delete process.env.APOLLO_API_KEY;

const psql = (sql: string) => execSync(`psql -h /tmp/pg -p 5433 -U postgres -d postgres -q -c "${sql}"`, { stdio: "pipe" });
const person = (id: string, first: string, last: string, title: string, co: string, domain: string, city = "Austin", state = "Texas") =>
  ({ id, firstName: first, lastName: last, fullName: `${first} ${last}`, title, company: { name: co, website: domain }, level: "Manager-Level", industry: "Real Estate", subIndustry: "Property Management", companyHeadCount: "25 - 100", country: "United States", state, city, linkedin: `linkedin.com/in/${first}-${last}`.toLowerCase() });
const PAGE1 = [
  person("s1", "Rita", "Gomez", "Regional Property Manager", "Acme PM", "acmepm.com"),
  person("s2", "Sam", "Lee", "Property Manager", "Acme PM", "acmepm.com"),
  person("s3", "Ex", "Isting", "Property Manager", "Old Co", "oldco.com"),        // already in DB → skipped
  person("s4", "Wrong", "State", "Property Manager", "Far PM", "farpm.com", "Miami", "Florida"), // outside ICP
];
const PAGE2 = [person("s5", "Al", "Ray", "Property Manager", "Mid Co", "midco.com"), person("s6", "Bo", "King", "Leasing Manager", "Mid Co", "midco.com")];
const calls: string[] = [];
let lastSpKey: string | null = null;
let instProgress = 0;
const importLimits: number[] = [];

beforeAll(() => {
  psql(`drop database if exists ${DB}`); psql(`create database ${DB}`);
  execSync(`psql -h /tmp/pg -p 5433 -U postgres -d ${DB} -q -v ON_ERROR_STOP=1 -f /tmp/pg/auth_stub.sql -f supabase/migrations/0001_init.sql -f supabase/migrations/0002_smartprospect.sql -f supabase/migrations/0003_extraction_agent.sql -f supabase/migrations/0004_verification_waterfall.sql -f supabase/migrations/0005_extraction_center.sql`, { stdio: "pipe" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push(u.host + u.pathname);
    if (u.host === "prospect-api.smartlead.ai") lastSpKey = u.searchParams.get("api_key");
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const body = init?.body ? JSON.parse(init.body as string) : {};
    if (u.pathname.endsWith("/search-contacts/find-emails"))
      return json({ success: true, data: body.contacts.map((c: { firstName: string; lastName: string; companyDomain: string }) => ({ ...c, email_id: `${c.firstName.toLowerCase()}@${c.companyDomain}`, status: "Found", verification_status: "Valid", source: "x" })), credits_used: body.contacts.length });
    if (u.pathname.endsWith("/search-contacts")) {
      if (body.limit === 1) return json({ success: true, data: { list: PAGE1.slice(0, 1), total_count: 6 } });
      const list = !body.scroll_id ? PAGE1 : body.scroll_id === "p2" ? PAGE2 : [];
      return json({ success: true, data: { list, scroll_id: !body.scroll_id ? "p2" : body.scroll_id === "p2" ? "p3" : null, total_count: 6 } });
    }
    if (u.pathname.match(/\/(countries|states|cities|industries|sub-industries)$/)) return json({ data: [{ name: u.searchParams.get("search") }] });
    if (u.host === "api.millionverifier.com") return json({ result: u.searchParams.get("email")?.startsWith("sam") ? "invalid" : "ok", resultcode: 1 });
    if (u.pathname.endsWith("/count-leads-from-supersearch")) return json({ number_of_leads: 3 });
    if (u.pathname.endsWith("/enrich-leads-from-supersearch")) {
      importLimits.push(body.limit);
      if (body.limit > 500000) return new Response(JSON.stringify({ statusCode: 400, error: "limit too high" }), { status: 400 });
      if (String(body.list_name).includes("nocredits")) return new Response(JSON.stringify({ statusCode: 402, error: "Insufficient credits", message: "Insufficient credits", creditsRequired: 6, creditsAvailable: 2 }), { status: 402 });
      return json({ id: "enr1", resource_id: "list-1", resource_type: 2 });
    }
    if (u.pathname.endsWith("/supersearch-enrichment/list-1")) { instProgress++; return json(instProgress < 2 ? { in_progress: true, done: 1, total: 3 } : { in_progress: false, exists: true }); }
    if (u.pathname.endsWith("/leads/list")) {
      const lead = (id: string, f: string, l: string, e: string) => ({ id, email: e, first_name: f, last_name: l, job_title: "Property Manager", company_name: "Inst PM", company_domain: e.split("@")[1], payload: { location: "Austin, Texas, United States" } });
      return json(!body.starting_after ? { items: [{ ...lead("i1", "Ivy", "Ng", "ivy@instpm.com"), payload: { location: "Austin, Texas, United States", mobilePhone: "+1 512 555 0142" } }, lead("i2", "Rita", "Gomez", "rita@acmepm.com")], next_starting_after: "i2" } : { items: [lead("i3", "Joe", "Park", "joe@instpm.com")], next_starting_after: null });
    }
    if (u.host === "myapiconnect.com") return json(u.pathname.endsWith("convert-company-names") ? { data: { domain: "nodomainco.com" } } : { state: true, data: { company: { phone: "+1 512 555 0199", industry: "Real Estate" } } });
    return new Response("not stubbed " + u.pathname, { status: 404 });
  });
});
afterAll(async () => { const { pool } = await import("@/lib/db"); await pool().end(); });

async function icp() {
  const { blankFilters } = await import("@/lib/icp/schema");
  const f = blankFilters();
  f.titles.required = ["Property Manager", "Leasing Manager"];
  f.industries.required = ["Property Management"];
  f.countries.required = ["United States"];
  f.states.required = ["Texas"];
  f.employee_range = { min: 10, max: 500, state: "required" };
  return f;
}

describe("extraction agent", () => {
  it("SmartProspect with credits: pages through, skips existing and off-ICP, finds + verifies emails, exports 23 columns", async () => {
    const { tx } = await import("@/lib/db");
    const { upsertContact } = await import("@/lib/store");
    await tx((c) => upsertContact(c, { first_name: "Ex", last_name: "Isting", title: "PM", seniority: null, job_level: null, department: null, headline: null, summary: null, email: null, phone: null, linkedin_url: "https://www.linkedin.com/in/ex-isting", city: null, state: null, country: null, apollo_id: null }, null, null, "import", { providerRecordId: "seed", raw: {}, jobId: null }));

    const { createRun, tickRun } = await import("@/lib/agent/run");
    const id = await createRun({ name: "SP credits", icpProfileId: null, filters: await icp(), source: "smartprospect", mode: "credits", verify: true, growmeFill: false, maxNew: null, userId: null });
    const run = await tickRun(id, 120_000);
    expect(run?.status).toBe("completed");
    const s = run!.stats;
    expect(s.pages).toBe(3);
    expect(s.new).toBe(4);             // s1, s2, s5, s6
    expect(s.skipped_existing).toBe(1); // s3
    expect(s.skipped_icp).toBe(1);      // s4 (Florida)
    expect(s.emails_found).toBe(4);
    expect(s.verified).toEqual({ valid: 3, invalid: 1 });

    const { fetchExportRecords } = await import("@/lib/exportQuery");
    const { buildCsv, EXPORT_HEADERS } = await import("@/lib/csv/export");
    const recs = await fetchExportRecords({ run_id: id });
    expect(recs).toHaveLength(4);
    const { csv } = buildCsv(recs, { bom: false });
    expect(csv.split("\n")[0].split(",").length).toBe(EXPORT_HEADERS.length);
    expect((await fetchExportRecords({ run_id: id, email_status: ["valid"] })).length).toBe(3);

    // second run over the same ICP extracts nothing new and spends no find-email credits
    const before = calls.filter((c) => c.endsWith("find-emails")).length;
    const id2 = await createRun({ name: "SP again", icpProfileId: null, filters: await icp(), source: "smartprospect", mode: "credits", verify: false, growmeFill: false, maxNew: null, userId: null });
    const r2 = await tickRun(id2, 120_000);
    expect(r2?.stats.new ?? 0).toBe(0);
    expect(r2?.stats.skipped_existing).toBe(5);
    expect(calls.filter((c) => c.endsWith("find-emails")).length).toBe(before);
    expect(r2?.stats.credits_avoided).toBe(6); // 5 duplicates + 1 outside ICP never reached a paid lookup

    // the live feed says what happened to every record
    const { q } = await import("@/lib/db");
    const ev = Object.fromEntries((await q<{ outcome: string; n: number }>("select outcome, count(*)::int n from extraction_run_events where run_id=$1 group by 1", [id])).map((r) => [r.outcome, r.n]));
    expect(ev).toEqual({ saved: 4, duplicate_skipped: 1, outside_icp: 1 });
    const withEmail = await q("select 1 from extraction_run_events where run_id=$1 and outcome='saved' and email is not null", [id]);
    expect(withEmail.length).toBe(4); // emails found later are shown on the feed line
  });

  it("keeps duplicates when asked (without paying again) and always leaves out suppressed / DNC records", async () => {
    const { q } = await import("@/lib/db");
    await q("insert into suppression_list(type, value, reason, source) values ('domain','acmepm.com','client asked','manual')");
    await q("update contacts set usage_status='Used' where first_name='Al' and last_name='Ray'");
    const { createRun, tickRun } = await import("@/lib/agent/run");
    const before = calls.filter((c) => c.endsWith("find-emails")).length;
    const id = await createRun({ name: "keep dups", icpProfileId: null, filters: await icp(), source: "smartprospect", mode: "credits", verify: false, growmeFill: false, maxNew: null, userId: null, duplicates: "keep", skipUsed: true });
    const run = await tickRun(id, 120_000);
    expect(run?.status).toBe("completed");
    expect(run?.stats.suppressed).toBe(2);        // s1, s2 at acmepm.com
    expect(run?.stats.kept_duplicates).toBe(2);   // s3 (Ex Isting) and s6 (Bo King)
    expect(run?.stats.skipped_existing).toBe(1);  // s5 (Al Ray) was already used in a campaign
    expect(run?.stats.new ?? 0).toBe(0);
    expect(calls.filter((c) => c.endsWith("find-emails")).length).toBe(before); // nothing paid for
    const { fetchExportRecords } = await import("@/lib/exportQuery");
    expect((await fetchExportRecords({ run_id: id })).length).toBe(2); // kept duplicates are in the run's download
    const ev = Object.fromEntries((await q<{ outcome: string; n: number }>("select outcome, count(*)::int n from extraction_run_events where run_id=$1 group by 1", [id])).map((r) => [r.outcome, r.n]));
    expect(ev).toEqual({ suppressed: 2, duplicate_kept: 2, duplicate_skipped: 1, outside_icp: 1 });
    await q("delete from suppression_list"); await q("update contacts set usage_status='Unused'");
  });

  it("uses a separate SmartProspect key when one is saved, and the Smartlead key otherwise", async () => {
    const { q } = await import("@/lib/db");
    const { encryptSecret } = await import("@/lib/crypto");
    const { smartProspectKey, getSecret } = await import("@/lib/integrations");
    expect(await smartProspectKey()).toBe("test-sl-key");
    await q("insert into integrations(provider, enabled, secret_ciphertext, status) values ('smartprospect', true, $1, 'configured') on conflict (provider) do update set secret_ciphertext=excluded.secret_ciphertext", [encryptSecret("free-account-2")]);
    expect(await smartProspectKey()).toBe("free-account-2");
    expect(await getSecret("smartlead")).toBe("test-sl-key"); // campaign sending is unaffected
    const { testSmartProspect } = await import("@/lib/providers/smartprospect");
    await testSmartProspect();
    expect(lastSpKey).toBe("free-account-2");
    await q("update integrations set secret_ciphertext=null where provider='smartprospect'");
    expect(await smartProspectKey()).toBe("test-sl-key");
  });

  it("matches do-not-contact phone numbers in any format", async () => {
    const { q, pool } = await import("@/lib/db");
    const { suppressionReason } = await import("@/lib/store");
    const { phoneKey } = await import("@/lib/normalize");
    await q("insert into suppression_list(type, value, reason, source) values ('phone',$1,'DNC','manual')", [phoneKey("+1 (512) 555-0142")]);
    expect(await suppressionReason(pool(), { email: null, domain: null, companyName: null, linkedin: null, phones: ["512.555.0142"] })).toMatch(/do-not-contact phone/);
    expect(await suppressionReason(pool(), { email: null, domain: null, companyName: null, linkedin: null, phones: ["512 555 0143"] })).toBeNull();
    await q("delete from suppression_list");
  });

  it("a rejected request fails the run instead of retrying forever", async () => {
    const { createRun, tickRun } = await import("@/lib/agent/run");
    const id = await createRun({ name: "bad", icpProfileId: null, filters: await icp(), source: "instantly", mode: "credits", verify: false, growmeFill: false, maxNew: null, userId: null });
    const { pool } = await import("@/lib/db");
    await pool().query(`update extraction_runs set cursor='{"list_id":"bad-list"}' where id=$1`, [id]);
    const run = await tickRun(id, 30_000);
    expect(run?.status).toBe("failed");
    expect(run?.error).toMatch(/404|not stubbed/);
  });

  it("explains an Instantly credit shortfall and how many records the balance covers", async () => {
    const { createRun, tickRun } = await import("@/lib/agent/run");
    const id = await createRun({ name: "nocredits", icpProfileId: null, filters: await icp(), source: "instantly", mode: "credits", verify: false, growmeFill: false, maxNew: null, userId: null });
    const run = await tickRun(id, 30_000);
    expect(run?.status).toBe("failed");
    expect(run?.error).toMatch(/needs 6, your account has 2\. Nothing was charged.*set to 1 or less/);
  });

  it("stops at the run limit", async () => {
    const { pool } = await import("@/lib/db");
    await pool().query("delete from contacts where data_source='smartprospect'");
    const { createRun, tickRun } = await import("@/lib/agent/run");
    const id = await createRun({ name: "cap", icpProfileId: null, filters: await icp(), source: "smartprospect", mode: "free", verify: false, growmeFill: false, maxNew: 2, userId: null });
    const run = await tickRun(id, 60_000);
    expect(run?.status).toBe("completed");
    expect(run?.stats.new).toBe(2);
  });

  it("Growme webhook rows (no state/headcount) land in the Central Database and are extracted once", async () => {
    const { hookRows, ingestHookRows } = await import("@/lib/growme-hook");
    const rows = hookRows({ data: [
      { "First Name": "Gina", "Last Name": "Owl", "Title": "Property Manager", "Email": "gina@gpm.com", "Company Name": "G Property Management", "Website": "gpm.com", "Industry": "Property Management", "Country": "United States" },
      { "First Name": "Hal", "Last Name": "Pine", "Title": "Property Manager", "Email": "hal@hpm.com", "Company Name": "H Property Management", "Website": "hpm.com", "Industry": "Property Management" },
      { "First Name": "Cal", "Last Name": "Ifornia", "Title": "Property Manager", "Email": "cal@cpm.com", "Company Name": "C Property Management", "Industry": "Property Management", "State": "California", "Country": "United States" },
    ] });
    const st = await ingestHookRows(rows);
    expect(st.new).toBe(3);
    const { createRun, tickRun } = await import("@/lib/agent/run");
    const id = await createRun({ name: "db", icpProfileId: null, filters: await icp(), source: "database", mode: "free", verify: false, growmeFill: true, maxNew: null, userId: null });
    const run = await tickRun(id, 60_000);
    expect(run?.status).toBe("completed");
    const { q } = await import("@/lib/db");
    const got = await q<{ email: string }>("select c.email from extraction_run_contacts x join contacts c on c.id=x.contact_id where x.run_id=$1 and c.data_source='growme' order by 1", [id]);
    expect(got.map((r) => r.email)).toEqual(["gina@gpm.com", "hal@hpm.com"]); // California one excluded; unknown state kept
    expect(run?.stats.growme_filled).toBeGreaterThan(0);
    const phone = await q<{ phone: string }>("select phone from companies where domain='gpm.com'");
    expect(phone[0].phone).toBeTruthy();
    const id2 = await createRun({ name: "db again", icpProfileId: null, filters: await icp(), source: "database", mode: "free", verify: false, growmeFill: false, maxNew: null, userId: null });
    const r2 = await tickRun(id2, 60_000);
    expect(r2?.stats.owned ?? 0).toBe(0);
  });

  it("Instantly with credits: imports, waits for enrichment, pages the list, dedupes", async () => {
    const { createRun, tickRun, getRun } = await import("@/lib/agent/run");
    const id = await createRun({ name: "inst", icpProfileId: null, filters: await icp(), source: "instantly", mode: "credits", verify: false, growmeFill: false, maxNew: null, userId: null });
    let run = await tickRun(id, 60_000);
    for (let i = 0; i < 5 && run?.status === "running"; i++) {
      const { pool } = await import("@/lib/db");
      await pool().query("update extraction_runs set locked_until=null where id=$1", [id]);
      run = await tickRun(id, 60_000);
    }
    run = await getRun(id);
    expect(run?.status).toBe("completed");
    expect(run?.stats.new).toBe(2);             // Ivy, Joe
    expect(run?.stats.skipped_existing).toBe(1); // Rita came back from the capped SmartProspect run
    expect(importLimits.at(-1)).toBe(3);         // sized from the free count, never over Instantly's 500k max
    const { fetchExportRecords } = await import("@/lib/exportQuery");
    // complete no longer needs a phone: both have name, title, email, company and website
    expect((await fetchExportRecords({ run_id: id, complete_only: true })).map((r) => r.email)).toEqual(["ivy@instpm.com", "joe@instpm.com"]);
    // Ivy's lead carries a mobile number inside payload → picked up; Joe has none
    expect((await fetchExportRecords({ run_id: id, has_phone: true })).map((r) => r.email)).toEqual(["ivy@instpm.com"]);
    const { pool } = await import("@/lib/db");
    await pool().query("update companies set phone='+15125550100' where domain='instpm.com'"); // a company switchboard isn't a personal phone
    expect((await fetchExportRecords({ run_id: id, has_phone: true })).map((r) => r.email)).toEqual(["ivy@instpm.com"]);
  });

  it("enrichment waterfall fills missing emails and phones, counts and verified export", async () => {
    const { pool } = await import("@/lib/db");
    const { startEnrichment, enrichTick } = await import("@/lib/enrich");
    const { runCounts, fetchExportRecords } = await import("@/lib/exportQuery");
    process.env.PROSPEO_API_KEY = "test-prospeo";
    process.env.SNOV_API_KEY = "id:secret";
    const run = (await pool().query("select id from extraction_runs where name='inst'")).rows[0];
    await pool().query("update contacts set email=null, email_normalized=null, email_status='no_email', phone=null where email_normalized='joe@instpm.com'");
    await pool().query("update contacts set email_status='valid' where email_normalized='ivy@instpm.com'");
    const prev = (globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>);
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      if (u.host === "api.snov.io") { seen.push("snov" + u.pathname); if (u.pathname.includes("oauth")) return json({ access_token: "t", expires_in: 3600 }); if (u.pathname.endsWith("/start")) return json({ data: { task_hash: "h" } }); return json({ status: "completed", data: [{ people: "Joe Park", result: [] }] }); }
      if (u.host === "api.prospeo.io") {
        seen.push("prospeo");
        const b = JSON.parse(String(init?.body));
        expect(b.data.company_website).toBe("instpm.com");
        return json({ error: false, free_enrichment: false, person: { email: { status: "VERIFIED", email: "joe.park@instpm.com" }, mobile: { status: "VERIFIED", mobile: "+1 512 555 0199" } } });
      }
      return prev(url, init);
    });
    const before = await runCounts(run.id);
    expect(before?.missing_email).toBe(1);
    await startEnrichment(run.id, { providers: ["snov", "prospeo"], email: true, phone: true, verify: false, limit: null });
    let st = await enrichTick(run.id, 60_000);
    for (let i = 0; i < 3 && st?.status === "running"; i++) st = await enrichTick(run.id, 60_000);
    expect(st?.status).toBe("done");
    expect(st?.emails_found).toBe(1);
    expect(st?.phones_found).toBe(1);
    expect(seen[0]).toContain("snov"); // waterfall order kept: Snov first, Prospeo only for what Snov missed
    const after = await runCounts(run.id);
    expect(after?.with_email).toBe(2);
    expect(after?.with_phone).toBe(2);
    expect(after?.valid).toBe(2); // Prospeo "VERIFIED" kept because verification was off
    expect((await fetchExportRecords({ run_id: run.id, email_status: ["valid"] })).map((r) => r.email).sort()).toEqual(["ivy@instpm.com", "joe.park@instpm.com"]);
    // a second pass asks nobody again
    seen.length = 0;
    await startEnrichment(run.id, { providers: ["prospeo"], email: true, phone: true, verify: false, limit: null });
    st = await enrichTick(run.id, 60_000);
    expect(seen).toEqual([]);
  });
});
