import Nav from "@/components/Nav";
import SignOut from "@/components/SignOut";
import { requirePageUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePageUser();
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col bg-[var(--color-ink)] p-3">
        <div className="mb-4 px-3 pt-2">
          <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-teal-300">Zapta</div>
          <div className="text-base font-semibold text-white">Prospector</div>
        </div>
        <Nav />
        <div className="mt-auto border-t border-white/10 px-3 pt-3 text-xs text-slate-400">
          <div className="truncate text-slate-200">{user.email}</div>
          <div className="mb-1 capitalize">{user.role}</div>
          <SignOut />
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-6 lg:p-8">{children}</main>
    </div>
  );
}
