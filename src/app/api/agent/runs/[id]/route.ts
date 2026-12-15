import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
import { getRun, setRunStatus } from "@/lib/agent/run";
import { COMPLETE_SQL, runCounts } from "@/lib/exportQuery";
import { enrichersStatus } from "@/lib/enrich";
type Ctx = { params: Promise<{ id: string }> };

const OUTCOMES = ["saved", "duplicate_skipped", "duplicate_kept", "outside_icp", "suppressed", "merged"];

export const GET = handler<Ctx>("viewer", async (req, _u, { params }) => {
  const { id } = await params;
  const run = await getRun(id);
  if (!run) return Response.json({ error: "Not found" }, { status: 404 });
  const icp = run.icp_profile_id ? await q1<{ name: string }>("select name from icp_profiles where id=$1", [run.icp_profile_id]) : null;
  const outcome = new URL(req.url).searchParams.get("outcome");
  const counts = await runCounts(id);
  const sample = await q(`select c.first_name, c.last_name, c.title, c.email, c.email_status, c.phone phone, co.phone company_phone, c.linkedin_url, c.state, c.country, co.name company, co.domain, co.industry, co.employee_count, x.outcome, ${COMPLETE_SQL} complete
      from extraction_run_contacts x join contacts c on c.id=x.contact_id left join companies co on co.id=c.company_id where x.run_id=$1 order by ${COMPLETE_SQL} desc, x.created_at desc limit 50`, [id]);
  const events = await q(
    `select e.id, e.at, e.outcome, e.name, e.title, e.company, coalesce(c.email, e.email) email, c.email_status, e.reason
       from extraction_run_events e left join contacts c on c.id = e.contact_id
      where e.run_id=$1 ${outcome && OUTCOMES.includes(outcome) ? "and e.outcome=$2" : ""} order by e.id desc limit 100`,
    outcome && OUTCOMES.includes(outcome) ? [id, outcome] : [id]).catch(() => []);
  const eventCounts = Object.fromEntries((await q<{ outcome: string; n: number }>("select outcome, count(*)::int n from extraction_run_events where run_id=$1 group by 1", [id]).catch(() => [])).map((r) => [r.outcome, r.n]));
  const suppressionSize = (await q1<{ n: number }>("select count(*)::int n from suppression_list"))?.n ?? 0;
  const enrichers = await enrichersStatus();
  return { run: { ...run, icp_name: icp?.name ?? null }, counts, sample, events, eventCounts, suppressionSize, enrichers };
});

export const POST = handler<Ctx>("operator", async (req, _u, { params }) => {
  const { id } = await params;
  const { action } = (await req.json()) as { action: "pause" | "resume" | "cancel" };
  if (!["pause", "resume", "cancel"].includes(action)) throw new Error("Unknown action");
  await setRunStatus(id, action);
  return { ok: true };
});
