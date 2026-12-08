"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Menu, Wifi, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { isSupabaseConfigured } from "@/lib/env";
import { signOut } from "@/services/auth-service";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceSyncStore } from "@/stores/sync-store";
import { useUiStore } from "@/stores/ui-store";
import { toast } from "sonner";

export function Header() {
  const router = useRouter();
  const online = useOnlineStatus();
  const user = useSessionStore((state) => state.user);
  const backendStatus = useWorkspaceSyncStore((state) => state.backendStatus);
  const setUser = useSessionStore((state) => state.setUser);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);

  async function handleSignOut() {
    try {
      await signOut();
      setUser(null);
      toast.success("Signed out.");
      router.replace("/");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Sign-out failed.");
    }
  }

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-white/[0.06] bg-[#080f1c]/75 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" className="lg:hidden" onClick={toggleSidebar}>
          <Menu className="h-5 w-5" />
          <span className="sr-only">Toggle navigation</span>
        </Button>
        <div className="hidden text-xs text-slate-500 sm:block">
          Your work, ready to resume
        </div>
      </div>
      <div className="flex items-center gap-3">
        <span
          className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.025] px-2.5 py-1.5 text-[11px] text-slate-400"
          title={online ? "This browser has a network connection" : "This browser is offline"}
          aria-label={online ? "Browser online" : "Browser offline"}
        >
          {online ? <Wifi className="h-3.5 w-3.5 text-emerald-400" /> : <WifiOff className="h-3.5 w-3.5 text-amber-400" />}
          {online ? "Online" : "Offline"}
        </span>
        {isSupabaseConfigured() ? (
          <span
            className={`hidden rounded-full border px-2.5 py-1.5 text-[11px] sm:inline-flex ${
              backendStatus === "available"
                ? "border-emerald-400/15 text-emerald-300"
                : backendStatus === "unavailable"
                  ? "border-amber-400/15 text-amber-200"
                  : "border-white/[0.08] text-slate-400"
            }`}
            aria-label={`Cloud backend ${backendStatus}`}
          >
            Cloud {backendStatus === "unknown" ? "unchecked" : backendStatus}
          </span>
        ) : null}
        <span className="hidden rounded-full border border-white/[0.08] bg-white/[0.025] px-2.5 py-1.5 text-[11px] text-slate-400 sm:inline-flex">
          {isSupabaseConfigured() ? "Account data" : "Demo · local only"}
        </span>
        {user ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                {user.displayName ?? user.email ?? "Account"}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild>
                <Link href="/settings">Settings</Link>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleSignOut()}>Sign out</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/login">Sign in</Link>
            </Button>
            {isSupabaseConfigured() ? (
              <Button size="sm" asChild>
                <Link href="/register">Create account</Link>
              </Button>
            ) : null}
          </div>
        )}
      </div>
    </header>
  );
}
