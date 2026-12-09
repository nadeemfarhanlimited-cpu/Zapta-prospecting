import { apiError, requireApiUser, type AppUser, type Role } from "./auth";

/** Wraps a route handler with auth + uniform JSON errors. */
export function handler<C = unknown>(min: Role, fn: (req: Request, user: AppUser, ctx: C) => Promise<Response | unknown>) {
  return async (req: Request, ctx: C) => {
    try {
      const user = await requireApiUser(min);
      const out = await fn(req, user, ctx);
      return out instanceof Response ? out : Response.json(out ?? { ok: true });
    } catch (e) {
      return apiError(e);
    }
  };
}
