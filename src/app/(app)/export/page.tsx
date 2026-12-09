import { PageHeader } from "@/components/ui";
import { q } from "@/lib/db";
import ExportCenter from "./ExportCenter";
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const jobs = await q<{ id: string; name: string }>("select id, name || ' · ' || to_char(created_at, 'Mon DD') as name from search_jobs order by created_at desc limit 100");
  const sources = (await q<{ data_source: string }>("select distinct data_source from contacts order by 1")).map((r) => r.data_source);
  const recent = await q<{ row_count: number; created_at: string }>("select row_count, created_at from exports order by created_at desc limit 5");
  return (
    <>
      <PageHeader title="Export Center" subtitle="Preview and download in the exact 23-column template (headers, order and spelling from your sample file)." />
      <ExportCenter jobs={jobs} initial={sp} sources={sources} />
      {recent.length > 0 && <p className="mt-4 text-xs text-slate-500">Recent exports: {recent.map((r) => `${r.row_count} rows (${new Date(r.created_at).toLocaleString()})`).join(" · ")}</p>}
    </>
  );
}
