// Growme Organic → app: rows posted by a Growme webhook (directly, or via Zapier / Make / Pabbly) land in the Central Database.
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { q1, tx } from "./db";
import { fromImportRow, headerMap } from "./mappers";
import { upsertCompany, upsertContact } from "./store";
import { mergeIntegrationConfig } from "./integrations";

export async function hookToken(rotate = false): Promise<string> {
  const row = await q1<{ config: Record<string, unknown> }>("select config from integrations where provider='growme'");
  const cur = row?.config?.webhook_token as string | undefined;
  if (cur && !rotate) return cur;
  const t = randomBytes(24).toString("base64url");
  await mergeIntegrationConfig("growme", { webhook_token: t });
  return t;
}

export async function checkHookToken(t: string | null) {
  if (!t) return false;
  const row = await q1<{ config: Record<string, unknown> }>("select config from integrations where provider='growme'");
  const cur = row?.config?.webhook_token as string | undefined;
  if (!cur) return false;
  const a = Buffer.from(cur), b = Buffer.from(t);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Accepts one lead, an array, or {data|leads|rows|contacts: [...]}. Nested objects are flattened ("company.name" → "company name"). */
export function hookRows(body: unknown): Record<string, string>[] {
  const list = Array.isArray(body) ? body : (["data", "leads", "rows", "contacts", "records", "items"].map((k) => (body as Record<string, unknown>)?.[k]).find(Array.isArray) as unknown[] | undefined) ?? [body];
  const flat = (o: unknown, pre = "", out: Record<string, string> = {}) => {
    if (o && typeof o === "object" && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) flat(v, pre ? `${pre} ${k}` : k, out);
    else if (o != null && pre) out[pre.replace(/_/g, " ")] = Array.isArray(o) ? o.join(", ") : String(o);
    return out;
  };
  return list.filter((x) => x && typeof x === "object").slice(0, 5000).map((x) => flat(x));
}

export async function ingestHookRows(rows: Record<string, string>[]) {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const map = headerMap(headers);
  const stats = { received: rows.length, new: 0, merged: 0, duplicate_review: 0, skipped: 0, errors: 0 };
  for (const row of rows) {
    const { contact, company } = fromImportRow(row, map);
    if (!contact.email && !contact.linkedin_url) { stats.skipped++; continue; }
    const recId = contact.email ?? contact.linkedin_url ?? createHash("sha1").update(JSON.stringify(row)).digest("hex");
    try {
      const out = await tx(async (c) => {
        let companyId: string | null = null;
        if (company) companyId = (await upsertCompany(c, company, "growme", { providerRecordId: `growme:${company.domain ?? company.normalized_name}`, raw: { via: "webhook" }, jobId: null })).id;
        return upsertContact(c, contact, companyId, company?.domain ?? null, "growme", { providerRecordId: `growme:${recId}`, raw: row, jobId: null });
      });
      stats[out.outcome]++;
    } catch { stats.errors++; }
  }
  return { ...stats, mapped: map };
}
