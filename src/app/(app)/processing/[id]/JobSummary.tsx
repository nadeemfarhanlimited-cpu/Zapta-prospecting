"use client";
import Link from "next/link";
import { explainReason } from "@/lib/explain";

type Step = { stage: string; status: string; processed: number; passed: number; rejected: number; reasons: Record<string, number> };

/** Plain-language "what happened" for a job: funnel, the main blockers, and what to do about them. */
export default function JobSummary({ jobId, status, steps, people, profileId }: { jobId: string; status: string; steps: Step[]; people: { total: number; qualified: number; review: number; rejected: number }; profileId: string | null }) {
  const st = (k: string) => steps.find((s) => s.stage === k);
  const funnel = [
    { label: "People found", n: st("company_discovery")?.passed ?? 0 },
    { label: "At companies that passed", n: st("decision_makers")?.passed ?? 0 },
    { label: "Emails found & saved", n: st("contact_enrichment")?.passed ?? 0 },
    { label: "Passed all ICP rules", n: people.qualified },
  ];
  const blockers = new Map<string, { n: number; fix?: string }>();
  for (const k of ["company_qualification", "qualification", "contact_enrichment", "company_discovery"]) {
    for (const [r, n] of Object.entries(st(k)?.reasons ?? {})) {
      if (/cached|reused|new record|merged|^valid$|^unknown$|^catch_all$/i.test(r) || r === "needs human review") continue;
      const e = explainReason(r);
      const cur = blockers.get(e.text) ?? { n: 0, fix: e.fix };
      cur.n += n; blockers.set(e.text, cur);
    }
  }
  const top = [...blockers.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 4);
  const saved = st("deduplication")?.processed ?? 0;
  const finished = status === "completed";
  return (
    <div className="card p-5">
      <div className="mb-3 text-sm font-semibold">What happened</div>
      <div className="flex flex-wrap items-stretch gap-2">
        {funnel.map((f, i) => (
          <div key={f.label} className="flex items-center gap-2">
            <div className={`rounded-lg px-4 py-2 text-center ${i === funnel.length - 1 ? (f.n ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800") : "bg-slate-50"}`}>
              <div className="tabular text-xl font-semibold">{f.n.toLocaleString()}</div>
              <div className="text-xs">{f.label}</div>
            </div>
            {i < funnel.length - 1 && <span className="text-slate-300">→</span>}
          </div>
        ))}
      </div>
      {top.length > 0 && (
        <div className="mt-4">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Why records were dropped</div>
          <ul className="space-y-1 text-sm">
            {top.map(([text, v]) => (
              <li key={text} className="flex items-start gap-2"><span className="tabular min-w-10 rounded bg-slate-100 px-1.5 text-center text-xs leading-5">{v.n}</span><span>{text}</span></li>
            ))}
          </ul>
        </div>
      )}
      {finished && people.qualified === 0 && saved > 0 && (
        <p className="mt-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          {saved} contact{saved === 1 ? " was" : "s were"} saved to your database but didn&apos;t pass every ICP rule, so they are hidden from the default export.
          You can still see and export them, or loosen the rule that blocked them and run again.
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {saved > 0 && <Link className="btn-primary" href={`/contacts?job=${jobId}`}>See the {saved} saved contact{saved === 1 ? "" : "s"}</Link>}
        {saved > 0 && <Link className="btn-ghost" href={`/export?job_id=${jobId}&qualified_only=0&email_status=&usage_status=`}>Export everything from this job</Link>}
        {profileId && top.some(([, v]) => v.fix && v.fix !== "limits") && <Link className="btn-ghost" href={`/icp?id=${profileId}`}>Edit ICP rules</Link>}
        {profileId && top.some(([, v]) => v.fix === "limits") && <Link className="btn-ghost" href={`/search/advanced?profile=${profileId}`}>Raise limits &amp; run again</Link>}
      </div>
    </div>
  );
}
