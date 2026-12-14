import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
import { getRun, setRunStatus } from "@/lib/agent/run";
import { COMPLETE_SQL } from "@/lib/exportQuery";
type Ctx = { params: Promise<{ id: string }> };

const OUTCOMES = ["saved", "duplicate_skipped", "duplicate_kept", "outside_icp", "suppressed", "merged"];

export const GET = handler<Ctx>("viewer", async (req, _u, { params }) => {
  const { id } = await params;
  const run = await getRun(id);
  if (!run) return Response.json({ error: "Not found" }, { status: 404 });
  const icp = run.icp_profile_id ? await q1<{ name: string }>("select name from icp_profiles where id=$1", [run.icp_profile_id]) : null;
  const outcome = new URL(req.url).searchParams.get("outcome");
  const counts = await q1(`select count(*)::int total, count(c.email_normalized)::int with_email,
      count(*) filter (where c.email_status='valid')::int valid, count(*) filter (where c.email_status='invalid')::int invalid,
      count(*) filter (where c.email_status='catch_all')::int catch_all, count(*) filter (where c.email_status='unknown')::int unknown,
      count(*) filter (where c.email_status='disposable')::int disposable,
      count(*) filter (where c.email_status='unverified' and c.email_normalized is not null)::int unverified,
      count(*) filter (where ${COMPLETE_SQL})::int complete,
      count(*) filter (where x.outcome in ('new','owned'))::int new_records, count(*) filter (where x.outcome='duplicate_kept')::int kept,
      count(*) filter (where exists (select 1 from email_verification_jobs j where j.email_normalized=c.email_normalized and j.status='pending'))::int verifying,
      count(nullif(c.phone,''))::int with_phone, count(nullif(co.phone,''))::int with_company_phone, count(nullif(co.domain,''))::int with_website, count(nullif(c.title,''))::int with_title
      from extraction_run_contacts x join contacts c on c.id=x.contact_id left join companies co on co.id=c.company_id where x.run_id=$1`, [id]);
  const sample = await q(`select c.first_name, c.last_name, c.title, c.email, c.email_status, c.phone phone, co.phone company_phone, c.linkedin_url, c.state, c.country, co.name company, co.domain, co.industry, co.employee_count, x.outcome, ${COMPLETE_SQL} complete
      from extraction_run_contacts x join contacts c on c.id=x.contact_id left join companies co on co.id=c.company_id where x.run_id=$1 order by ${COMPLETE_SQL} desc, x.created_at desc limit 50`, [id]);
  const events = await q(
    `select e.id, e.at, e.outcome, e.name, e.title, e.company, coalesce(c.email, e.email) email, c.email_status, e.reason
       from extraction_run_events e left join contacts c on c.id = e.contact_id
      where e.run_id=$1 ${outcome && OUTCOMES.includes(outcome) ? "and e.outcome=$2" : ""} order by e.id desc limit 100`,
    outcome && OUTCOMES.includes(outcome) ? [id, outcome] : [id]).catch(() => []);
  const eventCounts = Object.fromEntries((await q<{ outcome: string; n: number }>("select outcome, count(*)::int n from extraction_run_events where run_id=$1 group by 1", [id]).catch(() => [])).map((r) => [r.outcome, r.n]));
  const suppressionSize = (await q1<{ n: number }>("select count(*)::int n from suppression_list"))?.n ?? 0;
  return { run: { ...run, icp_name: icp?.name ?? null }, counts, sample, events, eventCounts, suppressionSize };
});

export const POST = handler<Ctx>("operator", async (req, _u, { params }) => {
  const { id } = await params;
  const { action } = (await req.json()) as { action: "pause" | "resume" | "cancel" };
  if (!["pause", "resume", "cancel"].includes(action)) throw new Error("Unknown action");
  await setRunStatus(id, action);
  return { ok: true };
});
