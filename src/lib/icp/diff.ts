import type { IcpFilters } from "./schema";

export type FilterChange = { path: string; kind: "added" | "removed" | "changed"; before?: unknown; after?: unknown };

function flatten(obj: unknown, prefix = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (Array.isArray(obj)) {
    for (const v of obj) out.set(`${prefix}[${String(v).toLowerCase()}]`, v);
    if (obj.length === 0) out.set(`${prefix}[]`, "__empty__");
    return out;
  }
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) for (const [kk, vv] of flatten(v, prefix ? `${prefix}.${k}` : k)) out.set(kk, vv);
    return out;
  }
  out.set(prefix, obj);
  return out;
}

/** Deterministic, human-readable diff between two filter sets (shown before running a job). */
export function diffFilters(a: IcpFilters, b: IcpFilters): FilterChange[] {
  const A = flatten(a), B = flatten(b);
  const changes: FilterChange[] = [];
  for (const [k, v] of B) {
    if (v === "__empty__") continue;
    if (k.endsWith("]")) {
      if (!A.has(k)) changes.push({ path: k.replace(/\[.*\]$/, ""), kind: "added", after: v });
    } else if (!A.has(k)) changes.push({ path: k, kind: "added", after: v });
    else if (JSON.stringify(A.get(k)) !== JSON.stringify(v)) changes.push({ path: k, kind: "changed", before: A.get(k), after: v });
  }
  for (const [k, v] of A) {
    if (v === "__empty__") continue;
    if (k.endsWith("]") && !B.has(k)) changes.push({ path: k.replace(/\[.*\]$/, ""), kind: "removed", before: v });
  }
  return changes;
}
