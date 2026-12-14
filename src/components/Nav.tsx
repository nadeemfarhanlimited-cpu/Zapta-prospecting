"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  ["/", "Dashboard"], ["/icp", "ICP Studio"], ["/search", "Search Builder"], ["/extraction", "Extraction Center"], ["/integrations", "Source Integrations"], ["/processing", "Processing Center"],
  ["/companies", "Companies"], ["/contacts", "Contacts"], ["/quality", "Data Quality Center"], ["/database", "Central Database"], ["/export", "Export Center"],
  ["/smartlead", "Smartlead Handoff"], ["/settings", "Settings"],
] as const;

export default function Nav() {
  const path = usePathname();
  return (
    <nav className="space-y-0.5">
      {ITEMS.map(([href, label]) => {
        const active = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <Link key={href} href={href} className={`block rounded-md px-3 py-1.5 text-sm ${active ? "bg-white/10 font-medium text-white" : "text-slate-300 hover:bg-white/5 hover:text-white"}`}>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
