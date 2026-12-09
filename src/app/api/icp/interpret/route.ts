import { handler } from "@/lib/route";
import { interpretIcp } from "@/lib/icp/claude";
import { validateForRun } from "@/lib/icp/schema";
export const maxDuration = 60;
export const POST = handler("operator", async (req) => {
  const { text } = await req.json();
  if (!text || String(text).trim().length < 10) throw new Error("Describe the ICP in a sentence or more.");
  const filters = await interpretIcp(String(text));
  return { filters, issues: validateForRun(filters) };
});
