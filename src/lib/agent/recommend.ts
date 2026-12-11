// Recommends the best data source for an ICP by sampling every connected source (free calls only).
// "Best" = the most COMPLETE records: first + last name, title, email, personal phone, company and website (that's what gets exported).
import type { IcpFilters } from "../icp/schema";
import { q } from "../db";
import { providerReady } from "../integrations";
import { COMPLETE_SQL } from "../exportQuery";
import { previewSource, type PreviewResult, type PreviewSource } from "../preview";

export const REQUIRED_FIELDS = ["name", "title", "email", "phone", "company", "website"] as const;
export type RequiredField = (typeof REQUIRED_FIELDS)[number];
/** in = already in the data; credits = filled when you run with credits; growme = filled by the Growme API;
 *  unknown = this source may have it, but only a real credits run shows how often; none = can't be filled here */
export type FieldHow = "in" | "credits" | "growme" | "unknown" | "none";
export type FieldReadiness = { pct: number; how: FieldHow; note: string };

export type SourceScore = {
  source: PreviewSource; label: string; total: number | null; sample: number; blocked: boolean; error?: string; note?: string;
  fields: Record<RequiredField, FieldReadiness>;
  readiness: number;          // estimated % of records that end up complete
  history: { runs: number; records: number; completePct: number } | null; // measured on earlier runs from this source
  expectedComplete: number;   // total × readiness
  score: number; reasons: string[]; cost: string; freeMode: string;
};

export const SOURCE_INFO: Record<PreviewSource, { label: string; cost: string; freeMode: string }> = {
  smartprospect: { label: "SmartProspect", cost: "1 SmartProspect credit per valid email found", freeMode: "Every matching contact, paged through in full: name, title, company, website, LinkedIn, location. No emails or phones." },
  apollo: { label: "Apollo", cost: "Apollo credits per email reveal", freeMode: "Every matching person (paid Apollo plan needed for API search). No emails." },
  instantly: { label: "Instantly SuperSearch", cost: "Instantly credits per enriched lead", freeMode: "First 100 matches only (Instantly's free preview has no paging). No emails or websites." },
  database: { label: "Central Database (Growme + imports)", cost: "Free: you already own these", freeMode: "Every matching record you own that hasn't been extracted before, with the emails you already have." },
};

const pct = (rows: PreviewResult["rows"], k: (r: PreviewResult["rows"][number]) => string | undefined) =>
  (rows.length ? Math.round((rows.filter((r) => (k(r) ?? "").trim()).length / rows.length) * 100) : 0);

/** How each required field gets filled for a source. Obtainable-but-not-yet-present fields count at half weight: fill rates vary. */
function fieldsFor(p: PreviewResult, growme: boolean): Record<RequiredField, FieldReadiness> {
  const rows = p.rows;
  const has = { name: pct(rows, (r) => (/\S+\s+\S+/.test(r.name) ? r.name : "")), email: pct(rows, (r) => r.email), phone: pct(rows, (r) => r.phone), title: pct(rows, (r) => r.title), company: pct(rows, (r) => r.company), website: pct(rows, (r) => r.domain) };
  const inData = (v: number): FieldReadiness => ({ pct: v, how: "in", note: `${v}% in the data` });
  const via = (how: FieldHow, base: number, note: string): FieldReadiness => ({ pct: Math.round(base / 2), how, note });
  const none = (note: string): FieldReadiness => ({ pct: 0, how: "none", note });
  const best = (...xs: (FieldReadiness | null)[]) => xs.filter((x): x is FieldReadiness => !!x).sort((a, b) => b.pct - a.pct)[0];
  const website = best(has.website ? inData(has.website) : null, growme ? via("growme", has.company, "Growme finds the domain from the company name") : null) ?? none("not in this source");
  const site = website.how === "in" ? has.website : website.pct;
  // Personal phone only (a company switchboard from Growme doesn't count).
  const phone = has.phone ? inData(has.phone)
    : p.source === "instantly" ? { pct: 0, how: "unknown" as FieldHow, note: "only if Instantly's enrichment finds a direct phone; the first credits run shows the real rate" }
    : p.source === "database" ? none("no personal phones in these records")
    : none(p.source === "smartprospect" ? "SmartProspect doesn't provide personal phones" : "personal phone reveal isn't available here");
  const email = p.source === "database" ? inData(has.email)
    : p.source === "smartprospect" ? via("credits", has.website, "found with credits (needs the company website)")
    : p.source === "instantly" ? via("credits", 100, "found with Instantly enrichment")
    : p.source === "apollo" ? via("credits", pct(rows, (r) => (/available/.test(r.email_status) ? "y" : "")), "revealed with Apollo credits")
    : none("");
  return { name: inData(has.name), title: inData(has.title), email, phone, company: inData(has.company), website };
}

async function history(): Promise<Record<string, { runs: number; records: number; completePct: number }>> {
  try {
    const rows = await q<{ source: string; runs: number; records: number; complete: number }>(
      `select r.source, count(distinct r.id)::int runs, count(*)::int records, count(*) filter (where ${COMPLETE_SQL})::int complete
         from extraction_runs r join extraction_run_contacts x on x.run_id = r.id join contacts c on c.id = x.contact_id left join companies co on co.id = c.company_id
        where r.mode = 'credits' or r.source = 'database' group by r.source`);
    return Object.fromEntries(rows.map((r) => [r.source, { runs: r.runs, records: r.records, completePct: r.records ? Math.round((r.complete / r.records) * 100) : 0 }]));
  } catch { return {}; }
}

export function scoreSource(p: PreviewResult, growme = false, hist: { runs: number; records: number; completePct: number } | null = null): SourceScore {
  const info = SOURCE_INFO[p.source];
  const fields = fieldsFor(p, growme);
  const base = { source: p.source, label: info.label, total: p.total, sample: p.rows.length, note: p.note, fields, history: hist, cost: info.cost, freeMode: info.freeMode };
  if (p.blocked || p.error || p.total == null) {
    return { ...base, blocked: true, error: p.error, readiness: 0, expectedComplete: 0, score: 0, reasons: [p.error ?? "Not available"] };
  }
  // A record is complete only when ALL fields are there, so the weakest field limits the estimate.
  // "unknown" fields are left out of the estimate (and flagged) until a real run measures them.
  const known = REQUIRED_FIELDS.filter((k) => fields[k].how !== "unknown");
  const estimate = Math.min(...known.map((k) => fields[k].pct));
  const readiness = hist && hist.records >= 30 ? hist.completePct : estimate; // real results beat estimates
  const expectedComplete = Math.round((p.total * readiness) / 100);
  const reasons: string[] = [`${p.total.toLocaleString()} matches`, `≈ ${expectedComplete.toLocaleString()} complete records`];
  if (hist && hist.records >= 30) reasons.push(`${hist.completePct}% complete on your earlier runs`);
  const missing = REQUIRED_FIELDS.filter((k) => fields[k].how === "none");
  if (missing.length) reasons.push(`can't fill ${missing.join(", ")}`);
  const unknown = REQUIRED_FIELDS.filter((k) => fields[k].how === "unknown");
  if (unknown.length && !(hist && hist.records >= 30)) reasons.push(`${unknown.join(", ")}: unknown until a credits run`);
  if (!p.total) reasons.push("nothing matches this ICP here");
  // Rank by complete records, with a small bonus for free data you already own.
  const score = expectedComplete ? Math.min(100, Math.round(20 * Math.log10(expectedComplete + 1) + readiness * 0.3 + (p.source === "database" ? 5 : 0))) : 0;
  return { ...base, blocked: false, readiness, expectedComplete, score, reasons };
}

export async function recommendSources(f: IcpFilters, sources: PreviewSource[] = ["smartprospect", "instantly", "apollo", "database"]) {
  const [results, hist, growme] = await Promise.all([
    Promise.all(sources.map((s) => previewSource(s, f, { limit: 100 }).catch((e) => ({ source: s, total: null, rows: [], error: (e as Error).message, blocked: true }) as PreviewResult))),
    history(),
    providerReady("growme").then((r) => r.ready),
  ]);
  const scores = results.map((r) => scoreSource(r, growme, hist[r.source] ?? null)).sort((a, b) => b.expectedComplete - a.expectedComplete || b.score - a.score);
  const best = scores.find((s) => !s.blocked && s.expectedComplete > 0) ?? scores.find((s) => !s.blocked && (s.total ?? 0) > 0) ?? null;
  return { scores, recommended: best?.source ?? null };
}
