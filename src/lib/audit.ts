import { q } from "./db";

export async function audit(actorId: string | null, action: string, entityType?: string, entityId?: string, details?: unknown) {
  await q(
    "insert into audit_logs(actor_id, action, entity_type, entity_id, details) values ($1,$2,$3,$4,$5)",
    [actorId, action, entityType ?? null, entityId ?? null, details === undefined ? null : JSON.stringify(details)],
  );
}
