"use client";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
export default function RoleSelect({ id, role, disabled }: { id: string; role: string; disabled: boolean }) {
  const router = useRouter();
  return (
    <select className="field w-32 py-1" defaultValue={role} disabled={disabled} onChange={async (e) => { try { await api("/api/users", { id, role: e.target.value }); router.refresh(); } catch (err) { alert((err as Error).message); } }}>
      <option value="admin">admin</option><option value="operator">operator</option><option value="viewer">viewer</option>
    </select>
  );
}
