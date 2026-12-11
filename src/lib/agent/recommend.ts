// Recommends the best data source for an ICP by sampling every connected source (free calls only).
import type { IcpFilters } from "../icp/schema";
import { previewSource, type PreviewResult, type PreviewSource } from "../preview";

export type SourceScore = {
  source: PreviewSource; label: string; total: number | null; sample: number; blocked: boolean; error?: string; note?: string;
  coverage: { domain: number; linkedin: number; industry: number; headcount: number; location: number; email: number };
  score: number; reasons: string[]; cost: string; freeMode: string;
};

export const SOURCE_INFO: Record<PreviewSource, { label: string; cost: string; freeMode: string }> = {
  smartprospect: { label: "SmartProspect", cost: "1 SmartProspect credit per valid email found", freeMode: "Every matching contact, paged through in full: name, title, company, domain, LinkedIn, location, industry, headcount. No emails." },
  apollo: { label: "Apollo", cost: "Apollo credits per email reveal", freeMode: "Every matching person (paid Apollo plan needed for API search). No emails." },
  instantly: { label: "Instantly SuperSearch", cost: "Instantly credits per enriched lead", freeMode: "First 100 matches only (Instantly's free preview has no paging). No emails." },
  database: { label: "Central Database (Growme + imports)", cost: "Free: you already own these", freeMode: "Every matching record you own that hasn't been extracted before, with the emails you already have." },
};

const pct = (rows: PreviewResult["rows"], k: (r: PreviewResult["rows"][number]) => string) => (rows.length ? Math.round((rows.filter((r) => k(r).trim()).length / rows.length) * 100) : 0);

export function scoreSource(p: PreviewResult): SourceScore {
  const info = SOURCE_INFO[p.source];
  const rows = p.rows;
  const coverage = {
    domain: pct(rows, (r) => r.domain), linkedin: pct(rows, (r) => r.linkedin), industry: pct(rows, (r) => r.industry),
    headcount: pct(rows, (r) => r.headcount), location: pct(rows, (r) => r.state || r.country), email: pct(rows, (r) => r.email),
  };
  const reasons: string[] = [];
  if (p.blocked || p.error || p.total == null) {
    return { source: p.source, label: info.label, total: p.total, sample: rows.length, blocked: true, error: p.error, note: p.note, coverage, score: 0, reasons: [p.error ?? "Not available"], cost: info.cost, freeMode: info.freeMode };
  }
  // Volume (0–40): log scale, 100k+ matches = full marks.
  const volume = Math.min(40, Math.round((Math.log10(p.total + 1) / 5) * 40));
  // Completeness of the 23-column export (0–40).
  const completeness = Math.round((coverage.domain * 0.3 + coverage.linkedin * 0.2 + coverage.industry * 0.15 + coverage.headcount * 0.15 + coverage.location * 0.2) * 0.4);
  // How reliably an email can be obtained (0–20).
  const emailable = p.source === "database" ? Math.round(coverage.email * 0.2) : p.source === "smartprospect" ? Math.round(coverage.domain * 0.2) : p.source === "instantly" ? 14 : 16;
  const score = volume + completeness + emailable;
  reasons.push(`${p.total.toLocaleString()} matches`);
  if (coverage.domain >= 80) reasons.push(`${coverage.domain}% have a company domain`);
  if (coverage.linkedin >= 80) reasons.push(`${coverage.linkedin}% have LinkedIn`);
  if (p.source === "database" && coverage.email) reasons.push(`${coverage.email}% already have an email (free)`);
  if (coverage.headcount < 30 && p.source !== "instantly") reasons.push("headcount mostly missing");
  if (p.source === "instantly") reasons.push("preview hides website/industry/headcount; they're filtered in the search itself");
  if (!p.total) reasons.push("nothing matches this ICP here");
  return { source: p.source, label: info.label, total: p.total, sample: rows.length, blocked: false, note: p.note, coverage, score: p.total ? score : 0, reasons, cost: info.cost, freeMode: info.freeMode };
}

export async function recommendSources(f: IcpFilters, sources: PreviewSource[] = ["smartprospect", "instantly", "apollo", "database"]) {
  const results = await Promise.all(sources.map((s) => previewSource(s, f, { limit: 100 }).catch((e) => ({ source: s, total: null, rows: [], error: (e as Error).message, blocked: true }) as PreviewResult)));
  const scores = results.map(scoreSource).sort((a, b) => b.score - a.score);
  const best = scores.find((s) => !s.blocked && s.score > 0) ?? null;
  return { scores, recommended: best?.source ?? null, samples: Object.fromEntries(results.map((r) => [r.source, r.rows.slice(0, 25)])) };
}
