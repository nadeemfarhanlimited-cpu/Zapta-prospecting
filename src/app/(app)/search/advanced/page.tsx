import { PageHeader } from "@/components/ui";
import { q } from "@/lib/db";
import { providerReady, searchReady } from "@/lib/integrations";
import SearchBuilder from "../SearchBuilder";
import type { IcpFilters } from "@/lib/icp/schema";

export default async function Page({ searchParams }: { searchParams: Promise<{ profile?: string }> }) {
  const { profile } = await searchParams;
  const profiles = await q<{ id: string; name: string; raw_text: string; filters: IcpFilters; version: number }>("select id, name, raw_text, filters, version from icp_profiles order by updated_at desc limit 200");
  const ready: Record<string, { ready: boolean; reason?: string }> = {};
  for (const p of ["apollo", "smartprospect", "instantly"] as const) ready[p] = await searchReady(p);
  for (const p of ["millionverifier", "emailawesome", "smartlead"] as const) { const r = await providerReady(p); ready[p] = { ready: r.ready, reason: r.reason }; }
  ready.verify = { ready: !!(ready.millionverifier?.ready || ready.emailawesome?.ready), reason: "Add a MillionVerifier or Email Awesome API key" };
  const origins = (await q<{ data_source: string }>("select distinct data_source from contacts where data_source is not null order by 1 limit 30")).map((r) => r.data_source);
  return (
    <>
      <PageHeader title="Advanced search" subtitle="Filter details, per-source previews, A/B comparison and the full 12-stage job pipeline." actions={<a href="/search" className="btn-ghost">Back to simple view</a>} />
      <SearchBuilder profiles={profiles} initialId={profile} ready={ready} origins={origins} />
    </>
  );
}
