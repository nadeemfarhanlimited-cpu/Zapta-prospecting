import { redirect } from "next/navigation";
import { q1 } from "./db";
import { supabaseServer } from "./supabase-server";

export type Role = "admin" | "operator" | "viewer";
export type AppUser = { id: string; email: string; role: Role };

const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };

export function authConfigured() {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

/** Local development only (`next dev`): impersonate an existing user without Supabase Auth. Never active in production builds. */
const devBypass = () => process.env.NODE_ENV === "development" && !!process.env.DEV_AUTH_USER_ID;

export async function currentUser(): Promise<AppUser | null> {
  if (devBypass()) {
    const row = await q1<{ id: string; role: Role; email: string }>("select id, role, email from users where id = $1", [process.env.DEV_AUTH_USER_ID]);
    return row ? { id: row.id, email: row.email, role: row.role } : null;
  }
  if (!authConfigured()) return null;
  const sb = await supabaseServer();
  const { data } = await sb.auth.getUser();
  if (!data.user) return null;
  const row = await q1<{ role: Role; email: string }>("select role, email from users where id = $1", [data.user.id]);
  return { id: data.user.id, email: row?.email ?? data.user.email ?? "", role: row?.role ?? "viewer" };
}

/** For server components/pages: redirect to /login when signed out. */
export async function requirePageUser(min: Role = "viewer"): Promise<AppUser> {
  const u = await currentUser();
  if (!u) redirect("/login");
  if (RANK[u.role] < RANK[min]) redirect("/?forbidden=1");
  return u;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** For route handlers. */
export async function requireApiUser(min: Role = "viewer"): Promise<AppUser> {
  const u = await currentUser();
  if (!u) throw new HttpError(401, "Not signed in");
  if (RANK[u.role] < RANK[min]) throw new HttpError(403, `Requires ${min} role`);
  return u;
}

export function apiError(e: unknown) {
  const status = e instanceof HttpError ? e.status : 500;
  const message = e instanceof Error ? e.message : String(e);
  if (status === 500) console.error("[api]", message);
  return Response.json({ error: message }, { status });
}
