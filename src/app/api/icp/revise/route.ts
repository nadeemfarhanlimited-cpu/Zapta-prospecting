import { handler } from "@/lib/route";
import { reviseFilters } from "@/lib/icp/claude";
import { coerceFilters, validateForRun } from "@/lib/icp/schema";
import { diffFilters } from "@/lib/icp/diff";
export const maxDuration = 60;
export const POST = handler("operator", async (req) => {
  const { filters, instruction } = await req.json();
  const current = coerceFilters(filters);
  const next = await reviseFilters(current, String(instruction));
  return { filters: next, changes: diffFilters(current, next), issues: validateForRun(next) };
});
