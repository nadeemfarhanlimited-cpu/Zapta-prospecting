import { handler } from "@/lib/route";
import { q, q1 } from "@/lib/db";
import { coerceFilters } from "@/lib/icp/schema";
import { diffFilters } from "@/lib/icp/diff";
import { audit } from "@/lib/audit";

export const GET = handler("viewer", async () => q("select id, name, raw_text, filters, version, updated_at from icp_profiles order by updated_at desc limit 200"));

export const POST = handler("operator", async (req, user) => {
  const b = await req.json();
  const filters = coerceFilters(b.filters);
  if (!b.name?.trim()) throw new Error("Give the ICP profile a name.");
  if (b.id) {
    const prev = await q1<{ filters: unknown; version: number }>("select filters, version from icp_profiles where id=$1", [b.id]);
    if (!prev) throw new Error("Profile not found");
    const changes = diffFilters(coerceFilters(prev.filters), filters);
    const entry = { version: prev.version + 1, at: new Date().toISOString(), by: user.email, instruction: b.instruction ?? null, changes };
    await q(`update icp_profiles set name=$2, raw_text=$3, filters=$4, version=version+1, history = history || $5::jsonb, updated_at=now() where id=$1`,
      [b.id, b.name, b.raw_text ?? "", JSON.stringify(filters), JSON.stringify([entry])]);
    await audit(user.id, "icp.update", "icp_profile", b.id, { changes: changes.length });
    return { id: b.id };
  }
  const r = await q1<{ id: string }>("insert into icp_profiles(name, raw_text, filters, created_by) values ($1,$2,$3,$4) returning id", [b.name, b.raw_text ?? "", JSON.stringify(filters), user.id]);
  await audit(user.id, "icp.create", "icp_profile", r!.id);
  return { id: r!.id };
});
