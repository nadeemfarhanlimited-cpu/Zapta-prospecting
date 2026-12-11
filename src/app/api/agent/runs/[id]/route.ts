import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
import { getRun, setRunStatus } from "@/lib/agent/run";
import { COMPLETE_SQL } from "@/lib/exportQuery";
type Ctx = { params: Promise<{ id: string }> };

export const GET = handler<Ctx>("viewer", async (_req, _u, { params }) => {
  const { id } = await params;
  const run = await getRun(id);
  if (!run) return Response.json({ error: "Not found" }, { status: 404 });
  const counts = await q1(`select count(*)::int total, count(c.email_normalized)::int with_email,
      count(*) filter (where c.email_status='valid')::int valid, count(*) filter (where ${COMPLETE_SQL})::int complete,
      count(coalesce(nullif(c.phone,''), nullif(co.phone,'')))::int with_phone, count(nullif(co.domain,''))::int with_website, count(nullif(c.title,''))::int with_title
      from extraction_run_contacts x join contacts c on c.id=x.contact_id left join companies co on co.id=c.company_id where x.run_id=$1`, [id]);
  const sample = await q(`select c.first_name, c.last_name, c.title, c.email, c.email_status, coalesce(c.phone, co.phone) phone, c.linkedin_url, c.state, c.country, co.name company, co.domain, co.industry, co.employee_count, ${COMPLETE_SQL} complete
      from extraction_run_contacts x join contacts c on c.id=x.contact_id left join companies co on co.id=c.company_id where x.run_id=$1 order by ${COMPLETE_SQL} desc, x.created_at desc limit 50`, [id]);
  return { run, counts, sample };
});

export const POST = handler<Ctx>("operator", async (req, _u, { params }) => {
  const { id } = await params;
  const { action } = (await req.json()) as { action: "pause" | "resume" | "cancel" };
  if (!["pause", "resume", "cancel"].includes(action)) throw new Error("Unknown action");
  await setRunStatus(id, action);
  return { ok: true };
});
