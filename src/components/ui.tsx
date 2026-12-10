import Link from "next/link";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

const TONES: Record<string, string> = {
  green: "bg-emerald-50 text-emerald-700 ring-emerald-200", red: "bg-red-50 text-red-700 ring-red-200", amber: "bg-amber-50 text-amber-800 ring-amber-200",
  blue: "bg-sky-50 text-sky-700 ring-sky-200", gray: "bg-slate-100 text-slate-600 ring-slate-200", teal: "bg-[var(--color-accent-soft)] text-[var(--color-accent)] ring-teal-200",
};
const STATUS_TONE: Record<string, string> = {
  completed: "green", qualified: "green", valid: "green", approved: "green", ok: "green", sent: "green", pass: "green", people_searched: "green", Used: "blue",
  running: "blue", queued: "gray", pending: "gray", unverified: "gray", Unused: "gray", configured: "teal", limited: "amber", review: "amber", catch_all: "amber", unknown: "amber",
  paused: "amber", retrying: "amber", open: "amber", failed: "red", rejected: "red", invalid: "red", error: "red", cancelled: "gray", disposable: "red",
  not_configured: "gray", disabled: "gray", no_email: "gray", skipped: "gray", discovered: "gray",
};
export function Badge({ children, tone }: { children: React.ReactNode; tone?: string }) {
  const t = tone ?? STATUS_TONE[String(children)] ?? "gray";
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[t]}`}>{String(children).replace(/_/g, " ")}</span>;
}

export function Stat({ label, value, hint, href }: { label: string; value: React.ReactNode; hint?: string; href?: string }) {
  const body = (
    <div className="card p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="tabular mt-1 text-2xl font-semibold">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-slate-400">{hint}</div>}
    </div>
  );
  return href ? <Link href={href} className="block hover:opacity-90">{body}</Link> : body;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-10 text-center text-sm text-slate-500">{children}</div>;
}

export const fmt = (n: number | null | undefined) => (n == null ? "—" : Number(n).toLocaleString("en-US"));
export const when = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "—");

export function Pager({ page, total, perPage, base }: { page: number; total: number; perPage: number; base: string }) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  const link = (p: number) => `${base}${base.includes("?") ? "&" : "?"}page=${p}`;
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-3 py-2 text-xs text-slate-500">
      <span>{fmt(total)} records · page {page} of {pages}</span>
      <span className="flex gap-2">
        {page > 1 && <Link className="btn-ghost py-0.5" href={link(page - 1)}>Prev</Link>}
        {page < pages && <Link className="btn-ghost py-0.5" href={link(page + 1)}>Next</Link>}
      </span>
    </div>
  );
}
