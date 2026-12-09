import { handler } from "@/lib/route";
import { q } from "@/lib/db";
import { audit } from "@/lib/audit";
export const POST = handler("operator", async (req, user) => {
  const { ids, status } = await req.json();
  if (!["approved", "rejected", "pending"].includes(status) || !Array.isArray(ids) || !ids.length) throw new Error("Bad request");
  const r = await q("update contacts set review_status=$2, updated_at=now() where id = any($1) returning id", [ids, status]);
  await audit(user.id, `contacts.${status}`, "contact", undefined, { count: r.length });
  return { updated: r.length };
});
