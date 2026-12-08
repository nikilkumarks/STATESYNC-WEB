"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Layers3, ShieldCheck } from "lucide-react";
import { APP_NAV } from "@/components/layout/nav-config";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui-store";
import { isSupabaseConfigured } from "@/lib/env";

export function Sidebar() {
  const pathname = usePathname();
  const sidebarOpen = useUiStore((state) => state.sidebarOpen);
  const setSidebarOpen = useUiStore((state) => state.setSidebarOpen);

  return (
    <>
      {sidebarOpen ? (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-[17rem] flex-col border-r border-white/[0.07] bg-[#080f1c]/95 px-4 py-5 shadow-2xl backdrop-blur-xl transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 lg:shadow-none",
          sidebarOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <Link href="/" className="mb-9 flex items-center gap-3 px-2">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-blue-300/15 bg-blue-400/10 text-blue-300">
            <Layers3 className="h-5 w-5" />
          </span>
          <span>
            <span className="block text-sm font-semibold tracking-tight text-slate-100">StateSync</span>
            <span className="block text-[11px] text-slate-500">Operational continuity</span>
          </span>
        </Link>
        <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-600">Workspace</p>
        <nav className="flex flex-1 flex-col gap-1">
          {APP_NAV.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setSidebarOpen(false)}
                className={cn(
                  "flex items-center gap-3 rounded-lg border border-transparent px-3 py-2.5 text-[13px] font-medium transition-colors",
                  active
                    ? "border-blue-300/10 bg-blue-400/[0.09] text-blue-200 shadow-[inset_2px_0_0_#60a5fa]"
                    : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-100",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-300"><ShieldCheck className="h-4 w-4 text-cyan-300" /> {isSupabaseConfigured() ? "Account storage" : "Demo storage"}</div>
          <p className="mt-2 text-[11px] leading-5 text-slate-500">{isSupabaseConfigured() ? "Workspace data is scoped to your signed-in account." : "This demo saves only in this browser and does not create an account."}</p>
        </div>
      </aside>
    </>
  );
}
