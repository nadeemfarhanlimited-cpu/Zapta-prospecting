// Enrichment waterfall for an extraction run: fills missing emails and/or personal phones with the providers the user picks,
// in the order they pick. Provider 1 goes through every record that still needs data, then provider 2 gets only what is still
// missing, and so on, so nothing is paid for twice. Progress is saved in extraction_runs.stats.enrich, so it resumes any time.
import { pool, q, q1 } from "./db";
import { providerReady } from "./integrations";
import { suppressionReason } from "./store";
import { normPhone } from "./normalize";
import { ENRICHERS, enrichOne, snovEnrichBatch, type EnrichInput, type EnrichOutput, type EnricherId } from "./providers/enrichers";
import { ProviderError } from "./providers/http";
import { addStats, getRun, setEmail, verifyPass } from "./agent/run";

export type EnrichState = {
  status: "running" | "done" | "stopped" | "failed";
  providers: EnricherId[]; email: boolean; phone: boolean; verify: boolean; limit: number | null;
  step: number; processed: number; emails_found: number; phones_found: number;
  by_provider: Record<string, { tried: number; emails: number; phones: number }>;
  error?: string | null; started_at: string; finished_at?: string | null;
};

export async function enrichersStatus() {
  return Promise.all((Object.keys(ENRICHERS) as EnricherId[]).map(async (id) => {
    const r = await providerReady(id);
    return { id, ...ENRICHERS[id], ready: r.ready, reason: r.ready ? null : r.reason ?? "Not set up" };
  }));
}

const getState = async (runId: string) => (await q1<{ e: EnrichState | null }>("select stats->'enrich' e from extraction_runs where id=$1", [runId]))?.e ?? null;
const saveState = (runId: string, s: EnrichState) => q("update extraction_runs set stats = coalesce(stats,'{}'::jsonb) || jsonb_build_object('enrich', $2::jsonb), updated_at=now() where id=$1", [runId, JSON.stringify(s)]);

export async function startEnrichment(runId: string, o: { providers: EnricherId[]; email: boolean; phone: boolean; verify: boolean; limit: number | null }) {
  const run = await getRun(runId);
  if (!run) throw new Error("Run not found");
  if (run.status === "running") throw new Error("This run is still extracting. Pause it or wait until it finishes, then enrich.");
  const providers = [...new Set(o.providers)].filter((p) => p in ENRICHERS);
  if (!providers.length) throw new Error("Pick at least one enrichment provider.");
  if (!o.email && !o.phone) throw new Error("Pick what to find: emails, phones, or both.");
  for (const p of providers) {
    const r = await providerReady(p);
    if (!r.ready) throw new Error(`${ENRICHERS[p].label} isn't connected (${r.reason}). Add its API key in Source Integrations.`);
  }
  if (o.phone && !o.email && !providers.some((p) => ENRICHERS[p].phone)) throw new Error("None of the picked providers find phone numbers. Add Prospeo or ContactOut.");
  const s: EnrichState = {
    status: "running", providers, email: o.email, phone: o.phone, verify: o.verify, limit: o.limit && o.limit > 0 ? o.limit : null,
    step: 0, processed: 0, emails_found: 0, phones_found: 0, by_provider: {}, error: null, started_at: new Date().toISOString(), finished_at: null,
  };
  await saveState(runId, s);
  await addStats(runId, { log: `Enrichment started: ${providers.map((p) => ENRICHERS[p].label).join(" → ")} for ${[o.email && "emails", o.phone && "phones"].filter(Boolean).join(" and ")}.` });
  return s;
}

export async function stopEnrichment(runId: string) {
  const s = await getState(runId);
  if (s && s.status === "running") { s.status = "stopped"; s.finished_at = new Date().toISOString(); await saveState(runId, s); await addStats(runId, { log: "Enrichment stopped." }); }
  return s;
}

type Row = EnrichInput & { id: string; need_email: boolean; need_phone: boolean };

async function candidates(runId: string, p: EnricherId, s: EnrichState, n: number): Promise<Row[]> {
  const phoneOk = s.phone && ENRICHERS[p].phone;
  return q<Row>(
    `select c.id, c.first_name, c.last_name, c.title, c.linkedin_url, c.apollo_id, co.domain, co.name company,
            (c.email_normalized is null) need_email, (nullif(c.phone,'') is null) need_phone
       from extraction_run_contacts x join contacts c on c.id=x.contact_id left join companies co on co.id=c.company_id
      where x.run_id=$1 and not coalesce((c.field_provenance->>$2)::boolean, false)
        and (($3::boolean and c.email_normalized is null) or ($4::boolean and nullif(c.phone,'') is null))
      order by x.created_at limit $5`,
    [runId, `enrich_tried_${p}`, s.email, phoneOk, n]);
}

async function save(runId: string, row: Row, p: EnricherId, out: EnrichOutput, s: EnrichState) {
  const tally = (s.by_provider[p] ??= { tried: 0, emails: 0, phones: 0 });
  tally.tried++; s.processed++;
  await q(`update contacts set field_provenance = field_provenance || jsonb_build_object($2::text, true) where id=$1`, [row.id, `enrich_tried_${p}`]);
  if (s.email && row.need_email && out.email && !(await suppressionReason(pool(), { email: out.email, domain: null, companyName: null, linkedin: null }))) {
    // with verification on, our own verifier has the final say; otherwise the provider's "verified" is kept
    if (await setEmail(row.id, out.email, out.email_status && !s.verify ? out.email_status : null, runId)) {
      await q(`update contacts set field_provenance = field_provenance || jsonb_build_object('email', jsonb_build_object('source', $2::text, 'at', now())) where id=$1`, [row.id, p]);
      tally.emails++; s.emails_found++;
    }
  }
  const phone = normPhone(out.phone);
  if (s.phone && row.need_phone && phone) {
    const r = await q1(`update contacts set phone=$2, field_provenance = field_provenance || jsonb_build_object('phone', jsonb_build_object('source', $3::text, 'at', now())), updated_at=now()
                         where id=$1 and nullif(phone,'') is null returning id`, [row.id, phone, p]);
    if (r) { tally.phones++; s.phones_found++; }
  }
}

/** Works for up to budgetMs, saving progress as it goes. Returns the state (status "running" means call again). */
export async function enrichTick(runId: string, budgetMs = 240_000): Promise<EnrichState | null> {
  const end = Date.now() + budgetMs - 20_000;
  const s = await getState(runId);
  if (!s || s.status !== "running") return s;
  // simple lease so two open tabs don't enrich the same run at once
  const lease = await q1(`update extraction_runs set stats = jsonb_set(stats, '{enrich_lease}', to_jsonb(now() + make_interval(secs => $2)))
       where id=$1 and (stats->>'enrich_lease' is null or (stats->>'enrich_lease')::timestamptz < now()) returning id`, [runId, Math.ceil(budgetMs / 1000) + 30]);
  if (!lease) return s;
  try {
    while (s.step < s.providers.length && Date.now() < end) {
      if (s.limit && s.processed >= s.limit) { s.step = s.providers.length; break; }
      const p = s.providers[s.step];
      const room = s.limit ? Math.max(0, s.limit - s.processed) : 50;
      const rows = await candidates(runId, p, s, Math.min(50, room || 50));
      if (!rows.length) {
        const t = s.by_provider[p];
        await addStats(runId, { log: `${ENRICHERS[p].label}: checked ${t?.tried ?? 0}, found ${t?.emails ?? 0} emails${ENRICHERS[p].phone && s.phone ? ` and ${t?.phones ?? 0} phones` : ""}.` });
        s.step++; await saveState(runId, s); continue;
      }
      if (p === "snov") {
        for (let i = 0; i < rows.length && Date.now() < end; i += 10) {
          const batch = rows.slice(i, i + 10);
          const outs = await snovEnrichBatch(batch);
          for (let j = 0; j < batch.length; j++) await save(runId, batch[j], p, outs[j], s);
          await saveState(runId, s);
        }
      } else {
        for (const row of rows) {
          if (Date.now() > end) break;
          const out = await enrichOne(p, row, s.phone && row.need_phone && ENRICHERS[p].phone);
          await save(runId, row, p, out, s);
          if (s.processed % 10 === 0) await saveState(runId, s);
        }
        await saveState(runId, s);
      }
      // re-read in case the user pressed Stop
      const now = await getState(runId);
      if (now?.status !== "running") return now;
    }
    if (s.step >= s.providers.length) {
      if (s.verify && s.email) {
        const run = await getRun(runId);
        if (run && Date.now() < end) {
          const did = await verifyPass({ ...run, verify: true }, end);
          if (did) { await saveState(runId, s); return s; } // more to verify: next call continues
        } else { await saveState(runId, s); return s; }
      }
      s.status = "done"; s.finished_at = new Date().toISOString();
      await saveState(runId, s);
      await addStats(runId, { log: `Enrichment finished: ${s.emails_found} emails and ${s.phones_found} phones found for ${s.processed} lookups.` });
    }
    return s;
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    if (e instanceof ProviderError && e.retryable) { await saveState(runId, { ...s, error: msg }); return { ...s, error: msg }; }
    s.status = "failed"; s.error = msg; s.finished_at = new Date().toISOString();
    await saveState(runId, s);
    await addStats(runId, { log: `Enrichment stopped: ${msg}` });
    return s;
  } finally {
    await q(`update extraction_runs set stats = stats - 'enrich_lease' where id=$1`, [runId]).catch(() => undefined);
  }
}
