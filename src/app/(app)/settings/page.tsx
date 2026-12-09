import Link from "next/link";
import { PageHeader, when } from "@/components/ui";
import { q } from "@/lib/db";
import { requirePageUser } from "@/lib/auth";
import { EXPORT_HEADERS } from "@/lib/csv/export";
import RoleSelect from "./RoleSelect";

export default async function Page() {
  const me = await requirePageUser();
  const users = await q<{ id: string; email: string; role: string; created_at: string }>("select id, email, role, created_at from users order by created_at");
  const logs = await q<{ id: number; action: string; entity_type: string | null; entity_id: string | null; created_at: string; email: string | null }>(
    "select a.id, a.action, a.entity_type, a.entity_id, a.created_at, u.email from audit_logs a left join users u on u.id = a.actor_id order by a.id desc limit 100");
  return (
    <>
      <PageHeader title="Settings" subtitle="Users and roles, integrations, export template and audit log." actions={<Link className="btn-ghost" href="/integrations">Integrations →</Link>} />
      <div className="grid gap-6 xl:grid-cols-2">
        <section className="card overflow-hidden">
          <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Users & roles</h2>
          <table className="w-full"><tbody>{users.map((u) => (
            <tr key={u.id} className="border-t border-slate-100 first:border-0"><td className="td">{u.email}<div className="text-xs text-slate-400">joined {when(u.created_at)}</div></td>
              <td className="td text-right"><RoleSelect id={u.id} role={u.role} disabled={me.role !== "admin" || u.id === me.id} /></td></tr>))}</tbody></table>
          <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">admin: everything incl. credentials & roles · operator: run jobs, review, export, hand off · viewer: read-only. New users sign up on the login page and start as operator.</p>
        </section>
        <section className="card p-4">
          <h2 className="mb-2 text-sm font-semibold">Export template (locked)</h2>
          <ol className="grid grid-cols-2 gap-x-4 text-xs text-slate-600 md:grid-cols-3">{EXPORT_HEADERS.map((h) => <li key={h} className="list-inside list-decimal font-mono">{h}</li>)}</ol>
          <p className="mt-3 text-xs text-slate-500">Contact = person’s own phone · Company Contact = company main phone · Status = Unused until sent to Smartlead · unknown values are left blank.</p>
        </section>
      </div>
      <section className="card mt-6 overflow-hidden">
        <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Audit log</h2>
        <table className="w-full"><tbody>{logs.map((l) => (
          <tr key={l.id} className="border-t border-slate-100 first:border-0"><td className="td text-xs text-slate-400">{when(l.created_at)}</td><td className="td text-xs">{l.email ?? "system"}</td><td className="td font-mono text-xs">{l.action}</td><td className="td text-xs text-slate-500">{l.entity_type} {l.entity_id?.slice(0, 12)}</td></tr>))}
          {!logs.length && <tr><td className="td text-slate-500">No activity yet.</td></tr>}</tbody></table>
      </section>
    </>
  );
}
