import { handler } from "@/lib/route";
import { q } from "@/lib/db";
import { audit } from "@/lib/audit";
// Human decision on companies whose required criteria were "unknown". Approved companies are picked up by Retry.
export const POST = handler("operator", async (req, user) => {
  const { job_id, company_ids, decision } = await req.json();
  if (!["qualified", "rejected"].includes(decision)) throw new Error("decision must be qualified or rejected");
  const r = await q(
    `update job_companies set state=$3, evaluation = coalesce(evaluation,'{}'::jsonb) || jsonb_build_object('decision', case when $3='qualified' then 'pass' else 'reject' end, 'human_override', $4::text)
     where job_id=$1 and company_id = any($2) and state='review' returning company_id`, [job_id, company_ids, decision, user.email]);
  await audit(user.id, `companies.review.${decision}`, "search_job", job_id, { count: r.length });
  return { updated: r.length };
});
