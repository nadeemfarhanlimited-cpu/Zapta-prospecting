"use client";
import { useState } from "react";
import type { IcpFilters, Tri } from "@/lib/icp/schema";
import { CONTACT_FIELDS, SENIORITIES } from "@/lib/icp/schema";

type TriKey = "industries" | "subindustries" | "company_keywords" | "countries" | "states" | "cities" | "titles" | "seniorities" | "departments" | "contact_locations";
const BUCKETS: { k: keyof Tri; label: string; cls: string }[] = [
  { k: "required", label: "Required", cls: "bg-emerald-50 text-emerald-800 ring-emerald-200" },
  { k: "preferred", label: "Preferred", cls: "bg-sky-50 text-sky-800 ring-sky-200" },
  { k: "excluded", label: "Excluded", cls: "bg-red-50 text-red-800 ring-red-200" },
];

function Chips({ values, cls, onRemove }: { values: string[]; cls: string; onRemove: (v: string) => void }) {
  return (
    <>
      {values.map((v) => (
        <span key={v} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ring-1 ring-inset ${cls}`}>
          {v}<button type="button" className="opacity-60 hover:opacity-100" onClick={() => onRemove(v)} aria-label={`remove ${v}`}>×</button>
        </span>
      ))}
    </>
  );
}

function TriRow({ label, tri, onChange, suggestions, hint }: { label: string; tri: Tri; onChange: (t: Tri) => void; suggestions?: readonly string[]; hint?: string }) {
  const [text, setText] = useState(""), [bucket, setBucket] = useState<keyof Tri>("required");
  const add = () => {
    const vals = text.split(",").map((s) => s.trim()).filter(Boolean);
    if (!vals.length) return;
    const next = { ...tri, [bucket]: [...new Set([...tri[bucket], ...vals])] };
    onChange(next); setText("");
  };
  return (
    <div className="grid grid-cols-[150px_1fr] gap-3 border-b border-slate-100 py-2.5 last:border-0">
      <div className="pt-1 text-sm font-medium text-slate-700">{label}{hint && <div className="text-xs font-normal text-slate-400">{hint}</div>}</div>
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1">
          {BUCKETS.map((b) => <Chips key={b.k} values={tri[b.k]} cls={b.cls} onRemove={(v) => onChange({ ...tri, [b.k]: tri[b.k].filter((x) => x !== v) })} />)}
          {!tri.required.length && !tri.preferred.length && !tri.excluded.length && <span className="text-xs text-slate-400">any</span>}
        </div>
        <div className="flex gap-1.5">
          <select className="field w-28 py-1 text-xs" value={bucket} onChange={(e) => setBucket(e.target.value as keyof Tri)}>
            {BUCKETS.map((b) => <option key={b.k} value={b.k}>{b.label}</option>)}
          </select>
          {suggestions ? (
            <select className="field py-1 text-xs" value="" onChange={(e) => { if (e.target.value) onChange({ ...tri, [bucket]: [...new Set([...tri[bucket], e.target.value])] }); }}>
              <option value="">Add…</option>{suggestions.map((s) => <option key={s}>{s}</option>)}
            </select>
          ) : (
            <>
              <input className="field py-1 text-xs" placeholder="Add values (comma-separated)" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
              <button type="button" className="btn-ghost py-1 text-xs" onClick={add}>Add</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function FilterEditor({ value, onChange }: { value: IcpFilters; onChange: (f: IcpFilters) => void }) {
  const set = <K extends keyof IcpFilters>(k: K, v: IcpFilters[K]) => onChange({ ...value, [k]: v });
  const tri = (k: TriKey, label: string, extra?: { suggestions?: readonly string[]; hint?: string }) => <TriRow label={label} tri={value[k]} onChange={(t) => set(k, t)} {...extra} />;
  const er = value.employee_range, hs = value.hiring_signals;
  return (
    <div className="space-y-4">
      <section className="card px-4 py-1">
        <h3 className="pt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Company</h3>
        {tri("industries", "Industry")}
        {tri("subindustries", "Subindustry")}
        {tri("company_keywords", "Company keywords")}
        <TriRow label="Excluded company types" hint="always excluded" tri={{ required: [], preferred: [], excluded: value.excluded_company_types }} onChange={(t) => set("excluded_company_types", [...new Set([...t.excluded, ...t.required, ...t.preferred])])} />
        <div className="grid grid-cols-[150px_1fr] gap-3 py-2.5">
          <div className="pt-1 text-sm font-medium text-slate-700">Employee headcount</div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <input className="field w-24" type="number" placeholder="min" value={er.min ?? ""} onChange={(e) => set("employee_range", { ...er, min: e.target.value === "" ? null : Number(e.target.value) })} />
            <span>to</span>
            <input className="field w-24" type="number" placeholder="max" value={er.max ?? ""} onChange={(e) => set("employee_range", { ...er, max: e.target.value === "" ? null : Number(e.target.value) })} />
            <select className="field w-32" value={er.state} onChange={(e) => set("employee_range", { ...er, state: e.target.value as typeof er.state })}>
              <option value="required">Required</option><option value="preferred">Preferred</option><option value="off">Off</option>
            </select>
          </div>
        </div>
      </section>
      <section className="card px-4 py-1">
        <h3 className="pt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Location</h3>
        {tri("countries", "Country")}
        {tri("states", "State")}
        {tri("cities", "City")}
        <label className="flex items-center gap-2 py-2.5 text-sm"><input type="checkbox" checked={value.hq_location_only} onChange={(e) => set("hq_location_only", e.target.checked)} /> Location applies to company headquarters</label>
      </section>
      <section className="card px-4 py-1">
        <h3 className="pt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Contacts</h3>
        {tri("titles", "Job titles", { hint: "required titles OR seniorities" })}
        {tri("seniorities", "Seniority", { suggestions: SENIORITIES })}
        {tri("departments", "Department")}
        {tri("contact_locations", "Contact location", { hint: "only if people must be located there" })}
        <label className="flex items-center gap-2 py-2.5 text-sm"><input type="checkbox" checked={value.include_similar_titles} onChange={(e) => set("include_similar_titles", e.target.checked)} /> Include similar titles</label>
      </section>
      <section className="card space-y-3 px-4 py-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Hiring signals</h3>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select className="field w-32" value={hs.state} onChange={(e) => set("hiring_signals", { ...hs, state: e.target.value as typeof hs.state })}>
            <option value="off">Off</option><option value="preferred">Preferred</option><option value="required">Required</option>
          </select>
          <span>posted within</span>
          <input className="field w-20" type="number" placeholder="any" value={hs.posted_within_days ?? ""} onChange={(e) => set("hiring_signals", { ...hs, posted_within_days: e.target.value === "" ? null : Number(e.target.value) })} />
          <span>days</span>
        </div>
        <TriRow label="Roles being hired" tri={{ required: hs.job_titles, preferred: [], excluded: [] }} onChange={(t) => set("hiring_signals", { ...hs, job_titles: [...t.required, ...t.preferred] })} />
      </section>
      <section className="card space-y-3 px-4 py-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Data requirements</h3>
        <div className="text-sm">
          <div className="mb-1 font-medium text-slate-700">Required fields</div>
          <div className="flex flex-wrap gap-3">
            {CONTACT_FIELDS.map((f) => (
              <label key={f} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={value.required_fields.includes(f)} onChange={(e) => set("required_fields", e.target.checked ? [...value.required_fields, f] : value.required_fields.filter((x) => x !== f))} />{f}</label>
            ))}
          </div>
        </div>
        <div className="text-sm">
          <div className="mb-1 font-medium text-slate-700">Accepted email verification results</div>
          <div className="flex gap-3">
            {(["valid", "catch_all", "unknown"] as const).map((s) => (
              <label key={s} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={value.email_policy.allowed_statuses.includes(s)} onChange={(e) => set("email_policy", { allowed_statuses: e.target.checked ? [...value.email_policy.allowed_statuses, s] : value.email_policy.allowed_statuses.filter((x) => x !== s) })} />{s}</label>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
