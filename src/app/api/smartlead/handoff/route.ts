import { randomUUID } from "crypto";
import { handler } from "@/lib/route";
import { q } from "@/lib/db";
import { addLeads, SMARTLEAD_BATCH, type SmartleadLead } from "@/lib/providers/smartlead";
import { locationString } from "@/lib/normalize";
import { audit } from "@/lib/audit";

export const maxDuration = 300;

/**
 * Pushes APPROVED contacts to a Smartlead campaign. Guarantees:
 *  - only approved, non-suppressed contacts whose email status is allowed
 *  - a contact is never submitted twice to the same campaign (unique constraint + skip)
 *  - every contact gets a tracked status: sent / failed / rejected_by_provider
 */
export const POST = handler("operator", async (req, user) => {
  const { campaign_id, campaign_name, contact_ids, allow_catch_all } = await req.json();
  if (!campaign_id) throw new Error("Choose a campaign");
  if (!Array.isArray(contact_ids) || !contact_ids.length || contact_ids.length > 2000) throw new Error("Select 1–2000 contacts");
  const statuses = allow_catch_all ? ["valid", "catch_all"] : ["valid"];
  const eligible = await q<Record<string, string | null>>(
    `select c.id, c.email, c.first_name, c.last_name, c.title, c.phone, c.linkedin_url, c.city, c.state, c.country, co.name company, co.domain, co.website
     from contacts c left join companies co on co.id = c.company_id
     where c.id = any($1) and c.review_status = 'approved' and c.email is not null and c.email_status = any($2)
       and not exists (select 1 from campaign_handoffs h where h.contact_id = c.id and h.provider='smartlead' and h.campaign_id = $3)
       and not exists (select 1 from suppression_list s where (s.type='email' and s.value=c.email_normalized) or (s.type='domain' and s.value in (split_part(c.email_normalized,'@',2), co.domain)))`,
    [contact_ids, statuses, String(campaign_id)]);
  const skipped = contact_ids.length - eligible.length;
  const batchId = randomUUID();
  let sent = 0, failed = 0, rejected = 0;
  const responses: unknown[] = [];
  for (let i = 0; i < eligible.length; i += SMARTLEAD_BATCH) {
    const chunk = eligible.slice(i, i + SMARTLEAD_BATCH);
    // reserve rows first (unique constraint blocks concurrent duplicate submissions)
    const reserved = await q<{ contact_id: string }>(
      `insert into campaign_handoffs(contact_id, campaign_id, campaign_name, batch_id, created_by)
       select unnest($1::uuid[]), $2, $3, $4, $5 on conflict do nothing returning contact_id`,
      [chunk.map((c) => c.id), String(campaign_id), campaign_name ?? null, batchId, user.id]);
    const ids = new Set(reserved.map((r) => r.contact_id));
    const leads: (SmartleadLead & { _id: string })[] = chunk.filter((c) => ids.has(c.id!)).map((c) => ({
      _id: c.id!, email: c.email!, first_name: c.first_name ?? undefined, last_name: c.last_name ?? undefined, phone_number: c.phone ?? undefined,
      company_name: c.company ?? undefined, website: c.domain ?? undefined, company_url: c.website ?? undefined, linkedin_profile: c.linkedin_url ?? undefined,
      location: locationString(c.city, c.state, c.country) || undefined, custom_fields: c.title ? { title: c.title } : undefined,
    }));
    if (!leads.length) continue;
    try {
      const res = await addLeads(String(campaign_id), leads.map(({ _id, ...l }) => { void _id; return l; }));
      responses.push(res);
      const invalid = new Set(((res.invalid_emails as string[]) ?? []).map((e) => e.toLowerCase()));
      const bad = leads.filter((l) => invalid.has(l.email.toLowerCase())).map((l) => l._id);
      const good = leads.filter((l) => !invalid.has(l.email.toLowerCase())).map((l) => l._id);
      if (bad.length) await q("update campaign_handoffs set status='rejected_by_provider', error='invalid email per Smartlead', provider_response=$3 where batch_id=$1 and contact_id = any($2)", [batchId, bad, JSON.stringify(res)]);
      if (good.length) {
        await q("update campaign_handoffs set status='sent', sent_at=now(), provider_response=$3 where batch_id=$1 and contact_id = any($2)", [batchId, good, JSON.stringify(res)]);
        await q("update contacts set usage_status='Used', updated_at=now() where id = any($1)", [good]);
      }
      sent += good.length; rejected += bad.length;
    } catch (e) {
      failed += leads.length;
      await q("update campaign_handoffs set status='failed', error=$3 where batch_id=$1 and contact_id = any($2)", [batchId, leads.map((l) => l._id), (e as Error).message.slice(0, 500)]);
    }
  }
  await audit(user.id, "smartlead.handoff", "campaign", String(campaign_id), { sent, failed, rejected, skipped });
  return { batch_id: batchId, sent, failed, rejected_by_provider: rejected, skipped_ineligible_or_duplicate: skipped, provider_responses: responses };
});
