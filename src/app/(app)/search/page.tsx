import { PageHeader } from "@/components/ui";
import { q } from "@/lib/db";
import { providerReady, searchReady } from "@/lib/integrations";
import ExtractionAgent from "./ExtractionAgent";

export default async function Page({ searchParams }: { searchParams: Promise<{ profile?: string }> }) {
  const { profile } = await searchParams;
  const profiles = await q<{ id: string; name: string; raw_text: string; recommended_source: null; source_scores: null; scored_at: string | null }>(
    "select id, name, raw_text, recommended_source, source_scores, scored_at from icp_profiles order by updated_at desc limit 200");
  const ready: Record<string, { ready: boolean; reason?: string }> = {};
  for (const p of ["apollo", "smartprospect", "instantly"] as const) ready[p] = await searchReady(p);
  for (const p of ["millionverifier", "emailawesome", "growme", "smartlead"] as const) { const r = await providerReady(p); ready[p] = { ready: r.ready, reason: r.reason }; }
  ready.verify = { ready: !!(ready.millionverifier?.ready || ready.emailawesome?.ready), reason: "Add a MillionVerifier or Email Awesome API key" };
  return (
    <>
      <PageHeader title="Search Builder" subtitle="Pick an ICP, let the agent pick the best source, and extract. Duplicates are skipped automatically." />
      <ExtractionAgent profiles={profiles} ready={ready} initialId={profile} />
    </>
  );
}
