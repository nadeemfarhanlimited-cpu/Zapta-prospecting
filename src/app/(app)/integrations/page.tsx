import { PageHeader } from "@/components/ui";
import { requirePageUser } from "@/lib/auth";
import Integrations from "./Integrations";
export default async function Page() {
  const u = await requirePageUser();
  return (<><PageHeader title="Source Integrations" subtitle="Configure, test, enable or disable each provider connector." /><Integrations isAdmin={u.role === "admin"} /></>);
}
