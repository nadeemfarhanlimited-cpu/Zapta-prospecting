import { handler } from "@/lib/route";
import { tx } from "@/lib/db";
import { fromImportRow, headerMap } from "@/lib/mappers";
import { upsertCompany, upsertContact } from "@/lib/store";
import { audit } from "@/lib/audit";
import { createHash } from "crypto";

export const maxDuration = 300;

function sourceFor(row: Record<string, string>, col: string | undefined, fallback: string) {
  const v = col ? (row[col] ?? "").trim() : "";
  if (!v) return fallback;
  if (/growme/i.test(v)) return "growme";
  if (/apollo/i.test(v)) return "apollo";
  return v; // preserve the original source label (e.g. "Instantly")
}

/** Imports one chunk (≤1000 rows) of a CSV parsed in the browser. Idempotent: re-sending a chunk merges, never duplicates. */
export const POST = handler("operator", async (req, user) => {
  const { rows, headers, source = "import", file } = (await req.json()) as { rows: Record<string, string>[]; headers: string[]; source?: string; file?: string };
  if (!Array.isArray(rows) || rows.length > 1000) throw new Error("Send 1–1000 rows per chunk");
  if (!["growme", "import"].includes(source)) throw new Error("source must be growme or import");
  const map = headerMap(headers);
  if (!map.email && !map.linkedin) throw new Error("File needs an Email or LinkedIn column");
  const sourceCol = headers.find((h) => h.toLowerCase().replace(/\s+/g, "") === "datasource");
  const statusCol = headers.find((h) => h.toLowerCase().trim() === "status");
  const stats = { new: 0, merged: 0, duplicate_review: 0, skipped: 0, errors: 0 };
  const errors: string[] = [];
  for (const row of rows) {
    const { contact, company } = fromImportRow(row, map);
    if (!contact.email && !contact.linkedin_url) { stats.skipped++; continue; }
    const src = sourceFor(row, sourceCol, source);
    const recId = contact.email ?? contact.linkedin_url ?? createHash("sha1").update(JSON.stringify(row)).digest("hex");
    try {
      const out = await tx(async (c) => {
        let companyId: string | null = null, domain: string | null = null;
        if (company) { companyId = (await upsertCompany(c, company, src, { providerRecordId: `${src}:${company.domain ?? company.normalized_name}`, raw: { file }, jobId: null })).id; domain = company.domain; }
        return upsertContact(c, contact, companyId, domain, src, { providerRecordId: `${src}:${recId}`, raw: row, jobId: null, usageStatus: statusCol && /^used$/i.test(row[statusCol] ?? "") ? "Used" : "Unused" });
      });
      stats[out.outcome]++;
    } catch (e) {
      stats.errors++;
      if (errors.length < 5) errors.push(`${contact.email ?? recId}: ${(e as Error).message}`);
    }
  }
  await audit(user.id, "import.chunk", "import", file ?? undefined, stats);
  return { ...stats, error_samples: errors, mapped: map };
});
