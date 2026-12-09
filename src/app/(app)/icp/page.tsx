import { PageHeader } from "@/components/ui";
import { q } from "@/lib/db";
import IcpStudio from "./IcpStudio";
import type { IcpFilters } from "@/lib/icp/schema";

export default async function Page({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { id } = await searchParams;
  const profiles = await q<{ id: string; name: string; raw_text: string; filters: IcpFilters; version: number }>("select id, name, raw_text, filters, version from icp_profiles order by updated_at desc limit 200");
  return (
    <>
      <PageHeader title="ICP Studio" subtitle="Describe your ideal customer; Claude turns it into editable, structured filters." />
      <IcpStudio profiles={profiles} initialId={id} />
    </>
  );
}
