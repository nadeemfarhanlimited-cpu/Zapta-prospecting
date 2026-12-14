import { PageHeader } from "@/components/ui";
import ExtractionCenter from "./ExtractionCenter";

export default async function Page({ searchParams }: { searchParams: Promise<{ run?: string }> }) {
  const { run } = await searchParams;
  return (
    <>
      <PageHeader title="Extraction Center" subtitle="Watch every run live: where the data comes from, what was saved, what was left out and why, and what it cost." />
      <ExtractionCenter initialRun={run} />
    </>
  );
}
