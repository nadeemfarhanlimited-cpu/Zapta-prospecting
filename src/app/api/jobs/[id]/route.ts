import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
type Ctx = { params: Promise<{ id: string }> };
export const GET = handler<Ctx>("viewer", async (_req, _u, { params }) => {
  const { id } = await params;
  const job = await q1("select id, name, status, current_stage, error, attempts, options, filters_snapshot, icp_profile_id, providers, created_at, started_at, finished_at, locked_until from search_jobs where id=$1", [id]);
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });
  const steps = await q("select stage, ordinal, status, processed, passed, rejected, errors, reasons, note, started_at, finished_at, updated_at from job_steps where job_id=$1 order by ordinal", [id]);
  const logs = await q("select id, stage, level, message, created_at from job_logs where job_id=$1 order by id desc limit 50", [id]);
  const people = await q1("select count(*)::int total, count(*) filter (where state='qualified')::int qualified, count(*) filter (where state='review')::int review, count(*) filter (where state='rejected')::int rejected from job_people where job_id=$1", [id]);
  return { job, steps, logs, people };
});
