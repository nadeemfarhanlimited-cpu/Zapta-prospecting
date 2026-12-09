import { handler } from "@/lib/route";
import { q } from "@/lib/db";
import { audit } from "@/lib/audit";
export const POST = handler("admin", async (req, user) => {
  const { id, role } = await req.json();
  if (!["admin", "operator", "viewer"].includes(role)) throw new Error("Bad role");
  if (id === user.id && role !== "admin") throw new Error("You cannot remove your own admin role");
  await q("update users set role=$2 where id=$1", [id, role]);
  await audit(user.id, "user.role", "user", id, { role });
  return { ok: true };
});
