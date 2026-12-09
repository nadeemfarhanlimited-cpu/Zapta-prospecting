import { PageHeader } from "@/components/ui";
import { q } from "@/lib/db";
import { providerReady } from "@/lib/integrations";
import SearchBuilder from "./SearchBuilder";
import type { IcpFilters } from "@/lib/icp/schema";

export default async function Page({ searchParams }: { searchParams: Promise<{ profile?: string }> }) {
  const { profile } = await searchParams;
  const profiles = await q<{ id: string; name: string; raw_text: string; filters: IcpFilters; version: number }>("select id, name, raw_text, filters, version from icp_profiles order by updated_at desc limit 200");
  const ready: Record<string, { ready: boolean; reason?: string }> = {};
  for (const p of ["apollo", "smartprospect", "millionverifier", "smartlead"] as const) { const r = await providerReady(p); ready[p] = { ready: r.ready, reason: r.reason }; }
  return (
    <>
      <PageHeader title="Search Builder" subtitle="Review the ICP, set limits and credit budget, and launch an extraction job." />
      <SearchBuilder profiles={profiles} initialId={profile} ready={ready} />
    </>
  );
}
