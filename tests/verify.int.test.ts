/** Verification waterfall on real Postgres: free check → MillionVerifier → Email Awesome (async), with provider HTTP stubbed. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "child_process";

const DB = "zapta_verify_test";
process.env.DATABASE_URL = `postgresql://postgres@localhost:5433/${DB}?host=/tmp/pg`;
process.env.MILLIONVERIFIER_API_KEY = "test-mv-key";
process.env.EMAILAWESOME_API_KEY = "test-ea-key";
process.env.APP_URL = "https://zapta.example.com";
process.env.APP_ENCRYPTION_KEY = "x".repeat(40);

// DNS: "nomail.test" has no mail servers; everything else (and the gmail.com health probe) resolves.
vi.mock("dns", () => {
  const err = (code: string) => Object.assign(new Error(code), { code });
  const resolveMx = async (d: string) => { if (d === "nomail.test") throw err("ENOTFOUND"); return [{ exchange: `mx.${d}`, priority: 10 }]; };
  return { promises: { resolveMx, resolve4: async () => ["1.2.3.4"] }, default: { promises: { resolveMx, resolve4: async () => ["1.2.3.4"] } } };
});

const psql = (sql: string) => execSync(`psql -h /tmp/pg -p 5433 -U postgres -d postgres -q -c "${sql}"`, { stdio: "pipe" });
const calls: { host: string; path: string; body: Record<string, unknown> }[] = [];
const eaJobs = new Map<string, { email: string; done: boolean; status: string }>();
let n = 0;

beforeAll(() => {
  psql(`drop database if exists ${DB}`); psql(`create database ${DB}`);
  execSync(`psql -h /tmp/pg -p 5433 -U postgres -d ${DB} -q -v ON_ERROR_STOP=1 -f /tmp/pg/auth_stub.sql -f supabase/migrations/0001_init.sql -f supabase/migrations/0002_smartprospect.sql -f supabase/migrations/0003_extraction_agent.sql -f supabase/migrations/0004_verification_waterfall.sql -f supabase/migrations/0005_extraction_center.sql`, { stdio: "pipe" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const body = init?.body ? JSON.parse(init.body as string) : {};
    calls.push({ host: u.host, path: u.pathname, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (u.host === "api.millionverifier.com") {
      const e = u.searchParams.get("email") ?? "";
      return json({ result: e.startsWith("ok") ? "ok" : e.startsWith("bad") ? "invalid" : "catch_all", resultcode: 1 });
    }
    if (u.host === "api.emailawesome.com") {
      expect(new Headers(init?.headers).get("x-api-key")).toBe("test-ea-key");
      if (init?.method === "POST") {
        const id = `ea-${++n}`;
        eaJobs.set(id, { email: body.email, done: false, status: body.email.startsWith("real") ? "VALID" : "UNKNOWN" });
        return json({ id, status: "PENDING", email_address: body.email, email_address_status: "UNKNOWN" }, 201);
      }
      const id = u.pathname.split("/").pop()!;
      const j = eaJobs.get(id);
      if (!j) return json({ error: "not found" }, 404);
      return json({ id, status: j.done ? "COMPLETE" : "IN_PROGRESS", email_address: j.email, email_address_status: j.done ? j.status : "UNKNOWN" });
    }
    return new Response("not stubbed " + u.pathname, { status: 404 });
  });
});
afterAll(async () => { const { pool } = await import("@/lib/db"); await pool().end(); });
beforeEach(() => { calls.length = 0; });

async function contact(email: string) {
  const { q1 } = await import("@/lib/db");
  return (await q1<{ id: string }>("insert into contacts(first_name, email, email_normalized, email_status, data_source) values ('T', $1, $1, 'unverified', 'smartprospect') returning id", [email]))!.id;
}

describe("verification waterfall", () => {
  it("free check rules out bad emails without spending credits", async () => {
    const { verifyWithCache } = await import("@/lib/verify");
    expect(await verifyWithCache("someone@nomail.test")).toMatchObject({ status: "invalid", provider: "builtin" });
    expect(await verifyWithCache("x@mailinator.com")).toMatchObject({ status: "disposable", provider: "builtin" });
    expect(await verifyWithCache("not..an@email.com")).toMatchObject({ status: "invalid", provider: "builtin" });
    expect(calls.length).toBe(0);
  });

  it("MillionVerifier's clear answers are final; Email Awesome is not called", async () => {
    const { verifyWithCache } = await import("@/lib/verify");
    expect(await verifyWithCache("ok.person@acme.com")).toMatchObject({ status: "valid", provider: "millionverifier" });
    expect(await verifyWithCache("bad.person@acme.com")).toMatchObject({ status: "invalid", provider: "millionverifier" });
    expect(calls.filter((c) => c.host === "api.emailawesome.com").length).toBe(0);
    expect(await verifyWithCache("ok.person@acme.com")).toMatchObject({ status: "valid", cached: true }); // no second charge
    expect(calls.length).toBe(2);
  });

  it("catch-all goes on to Email Awesome; the webhook result updates the contact, and nothing is paid for twice", async () => {
    const { verifyWithCache } = await import("@/lib/verify");
    const { q1 } = await import("@/lib/db");
    const id = await contact("real.person@catchall.com");
    const v = await verifyWithCache("real.person@catchall.com");
    expect(v).toMatchObject({ status: "catch_all", pending: true, provider: "emailawesome" });
    const sub = calls.find((c) => c.host === "api.emailawesome.com" && c.path === "/api/validations/email_validation")!;
    expect(sub.body.email).toBe("real.person@catchall.com");
    const cb = sub.body.results_callback as { url: string; method: string; headers: Record<string, string> };
    expect(cb.url).toMatch(/^https:\/\/zapta\.example\.com\/api\/hooks\/emailawesome\?token=/);
    expect(cb.method).toBe("POST");

    // asking again while it's pending does not submit again
    calls.length = 0;
    expect(await verifyWithCache("real.person@catchall.com")).toMatchObject({ pending: true });
    expect(calls.length).toBe(0);

    // the webhook rejects a wrong token, accepts the right one
    const { POST } = await import("@/app/api/hooks/emailawesome/route");
    const jobId = [...eaJobs.keys()].find((k) => eaJobs.get(k)!.email === "real.person@catchall.com")!;
    const payload = JSON.stringify({ id: jobId, status: "COMPLETE", email_address: "real.person@catchall.com", email_address_status: "VALID" });
    expect((await POST(new Request("https://x/api/hooks/emailawesome?token=wrong", { method: "POST", body: payload }))).status).toBe(401);
    const ok = await POST(new Request(cb.url, { method: "POST", body: payload, headers: cb.headers }));
    expect(await ok.json()).toMatchObject({ settled: 1 });
    expect((await q1<{ email_status: string }>("select email_status from contacts where id=$1", [id]))!.email_status).toBe("valid");
    // a repeated callback changes nothing
    expect(await (await POST(new Request(cb.url, { method: "POST", body: payload }))).json()).toMatchObject({ settled: 0 });

    calls.length = 0;
    expect(await verifyWithCache("real.person@catchall.com")).toMatchObject({ status: "valid", cached: true });
    expect(calls.length).toBe(0);
  });

  it("polling picks up results the webhook never delivered", async () => {
    const { verifyWithCache, pollEmailAwesome } = await import("@/lib/verify");
    const { q, q1 } = await import("@/lib/db");
    const id = await contact("maybe.person@catchall.com");
    await verifyWithCache("maybe.person@catchall.com");
    const jobId = [...eaJobs.keys()].find((k) => eaJobs.get(k)!.email === "maybe.person@catchall.com")!;
    await q("update email_verification_jobs set created_at = now() - interval '2 minutes' where provider_job_id=$1", [jobId]);
    expect(await pollEmailAwesome(Date.now() + 10_000)).toMatchObject({ checked: 1, settled: 0 }); // still in progress
    eaJobs.get(jobId)!.done = true;
    await q("update email_verification_jobs set checked_at = now() - interval '2 minutes' where provider_job_id=$1", [jobId]);
    expect(await pollEmailAwesome(Date.now() + 10_000)).toMatchObject({ settled: 1 });
    // UNKNOWN is final for the waterfall (last step) and costs no Email Awesome credit
    expect((await q1<{ email_status: string }>("select email_status from contacts where id=$1", [id]))!.email_status).toBe("unknown");
    const usage = await q1<{ credits: number }>("select sum(credits)::float credits from api_usage where provider='emailawesome'");
    expect(usage!.credits).toBe(1); // only the VALID result above
  });

  it("a double click starts one run, not two", async () => {
    const { createRun } = await import("@/lib/agent/run");
    const { blankFilters } = await import("@/lib/icp/schema");
    const { q1 } = await import("@/lib/db");
    const u = (await q1<{ id: string }>("insert into auth.users(email) values ('a@b.c') returning id"))!.id;
    await q1("insert into public.users(id, email) values ($1, 'a@b.c') on conflict do nothing", [u]);
    const args = { name: "x", icpProfileId: null, filters: blankFilters(), source: "database" as const, mode: "free" as const, verify: true, growmeFill: false, maxNew: 50, userId: u };
    const ids = await Promise.all([createRun(args), createRun(args), createRun(args)]); // three clicks at the same moment
    expect(new Set(ids).size).toBe(1);
    expect(await createRun(args)).toBe(ids[0]);
    expect(await createRun({ ...args, maxNew: 100 })).not.toBe(ids[0]); // a different run is still allowed
  });
});
