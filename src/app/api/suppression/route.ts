import { handler } from "@/lib/route";
import { q } from "@/lib/db";
import { normCompanyName, normDomain, normEmail, normLinkedIn, phoneKey } from "@/lib/normalize";
import { audit } from "@/lib/audit";

const norm = (type: string, v: string) =>
  type === "email" ? normEmail(v) : type === "domain" ? normDomain(v) : type === "linkedin" ? normLinkedIn(v) : type === "company" ? normCompanyName(v) : type === "phone" ? phoneKey(v) : null;

export const POST = handler("operator", async (req, user) => {
  const { type, values, reason } = await req.json();
  if (!["email", "domain", "company", "linkedin", "phone"].includes(type)) throw new Error("Bad type");
  const list = (Array.isArray(values) ? values : String(values).split(/[\n,;]+/)).map((v: string) => norm(type, v)).filter(Boolean) as string[];
  if (!list.length) throw new Error("No valid values");
  const r = await q(`insert into suppression_list(type, value, reason, source, created_by) select $1, unnest($2::text[]), $3, 'manual', $4 on conflict do nothing returning id`, [type, list, reason ?? null, user.id]);
  await audit(user.id, "suppression.add", "suppression", type, { added: r.length });
  return { added: r.length, ignored: list.length - r.length };
});
export const DELETE = handler("admin", async (req, user) => {
  const { id } = await req.json();
  await q("delete from suppression_list where id=$1", [id]);
  await audit(user.id, "suppression.remove", "suppression", id);
  return { ok: true };
});
