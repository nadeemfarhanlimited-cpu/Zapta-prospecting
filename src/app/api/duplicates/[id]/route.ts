import { handler } from "@/lib/route";
import { q1, tx } from "@/lib/db";
import { mergeFields } from "@/lib/store";

import { audit } from "@/lib/audit";
type Ctx = { params: Promise<{ id: string }> };
// keep_existing: discard candidate · fill_blanks: copy candidate values only into empty fields · keep_both: insert candidate as its own contact
export const POST = handler<Ctx>("operator", async (req, user, { params }) => {
  const { id } = await params;
  const { action } = await req.json();
  const d = await q1<{ existing_id: string; candidate: Record<string, unknown>; status: string }>("select existing_id, candidate, status from duplicate_reviews where id=$1", [id]);
  if (!d || d.status !== "open") throw new Error("Review not found or already resolved");
  await tx(async (c) => {
    if (action === "fill_blanks") {
      const ex = (await c.query("select * from contacts where id=$1 for update", [d.existing_id])).rows[0];
      const { email: _e, company_id: _c, source, provider_record_id: _p, ...rest } = d.candidate;
      void _e; void _c; void _p;
      const { updates, prov } = mergeFields(ex, rest, {}, String(source ?? "import"));
      const filtered = Object.fromEntries(Object.entries(updates).filter(([k]) => ex[k] == null && k in ex));
      const keys = Object.keys(filtered);
      if (keys.length) await c.query(`update contacts set ${keys.map((k, i) => `${k}=$${i + 2}`).join(",")}, field_provenance = field_provenance || $${keys.length + 2}, updated_at=now() where id=$1`,
        [d.existing_id, ...keys.map((k) => filtered[k]), JSON.stringify(Object.fromEntries(keys.map((k) => [k, prov[k]])))]);
    } else if (action === "keep_both") {
      const cnd = d.candidate as Record<string, string | null>;
      await c.query(`insert into contacts(first_name,last_name,title,seniority,job_level,department,headline,email,email_normalized,phone,city,state,country,company_id,data_source,email_status,name_domain_key)
        values ($1,$2,$3,$4,$5,$6,$7,$8,lower($8),$9,$10,$11,$12,$13,$14,'unverified',$15)`,
        [cnd.first_name, cnd.last_name, cnd.title, cnd.seniority, cnd.job_level, cnd.department, cnd.headline, cnd.email, cnd.phone, cnd.city, cnd.state, cnd.country, cnd.company_id, cnd.source ?? "import",
          null /* no name_domain_key: kept deliberately separate from the matched record */]);
    } else if (action !== "keep_existing" && action !== "dismiss") throw new Error("Unknown action");
    await c.query("update duplicate_reviews set status=$2, resolved_by=$3, resolved_at=now() where id=$1",
      [id, action === "fill_blanks" ? "merged" : action === "keep_both" ? "dismissed" : "kept_existing", user.id]);
  });
  await audit(user.id, `duplicate.${action}`, "duplicate_review", id);
  return { ok: true };
});
