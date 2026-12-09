import { currentUser } from "@/lib/auth";
import JobView from "./JobView";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const u = await currentUser();
  return <JobView id={id} canOperate={u?.role !== "viewer"} />;
}
