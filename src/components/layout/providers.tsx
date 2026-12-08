"use client";

import { Suspense, useEffect, type ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toast";
import { isSupabaseConfigured } from "@/lib/env";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { mapSupabaseUser } from "@/services/auth-service";
import { ensureCurrentDevice } from "@/services/device-service";
import { useSessionStore } from "@/stores/session-store";
import { registerServiceWorker } from "@/workers/register-service-worker";
import { initializeLocalSession } from "@/services/local-session";
import { startWorkspacePersistence } from "@/services/workspace-persistence";
import { LocalRecoveryPrompt } from "@/components/recovery/local-recovery-prompt";
import { toast } from "sonner";
import { SynchronizationRuntime } from "@/components/sync/synchronization-runtime";
import { isNetworkFailure } from "@/lib/errors";
import { restoreOfflineUser, rememberVerifiedUser } from "@/services/offline-session";
import { OfflineRouteCache } from "@/components/layout/offline-route-cache";

export function AppProviders({ children }: { children: ReactNode }) {
  const setUser = useSessionStore((state) => state.setUser);
  const setHydrated = useSessionStore((state) => state.setHydrated);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    const onPersistenceError = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail?.message;
      toast.error(message ?? "Workspace data could not be saved to browser storage.");
    };
    const onOfflineCache = () => {
      toast.info("Cloud data is temporarily unavailable. Showing this account's local workspace cache.");
    };
    const onWorkspaceConflict = (event: Event) => {
      const workspaceId = (event as CustomEvent<{ workspaceId?: string }>).detail?.workspaceId;
      toast.warning("A workspace conflict was detected. Both versions are preserved.", {
        description: workspaceId
          ? `Review workspace ${workspaceId.slice(0, 8)} in Settings > Synchronization.`
          : "Review the conflict in Settings > Synchronization.",
      });
    };
    window.addEventListener("statesync:persistence-error", onPersistenceError);
    window.addEventListener("statesync:offline-cache", onOfflineCache);
    window.addEventListener("statesync:conflict-detected", onWorkspaceConflict);
    const onOfflineAppLink = (event: MouseEvent) => {
      if (
        navigator.onLine ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      ) {
        return;
      }
      const link = event.target.closest("a[href]");
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || link.target) {
        return;
      }
      const target = new URL(link.href, window.location.href);
      if (
        target.origin !== window.location.origin ||
        !/^\/(dashboard|devices|recovery|settings|workspace)(\/|$)/.test(target.pathname)
      ) {
        return;
      }
      event.preventDefault();
      window.location.assign(target.href);
    };
    document.addEventListener("click", onOfflineAppLink, true);
    const stopLocalPersistence = startWorkspacePersistence();
    void registerServiceWorker();

    void initializeLocalSession().catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : "Local recovery could not be initialized.");
    });

    void (async () => {
      try {
        if (isSupabaseConfigured()) {
          const supabase = createSupabaseBrowserClient();
          const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
            const next = session?.user ? mapSupabaseUser(session.user) : null;
            if (next) {
              rememberVerifiedUser(next.id);
              setUser(next);
            } else if (event === "SIGNED_OUT") {
              rememberVerifiedUser(null);
              setUser(null);
              navigator.serviceWorker?.controller?.postMessage({ type: "STATESYNC_CLEAR_PRIVATE_SHELL" });
            }
            void ensureCurrentDevice(next?.id ?? null)
              .catch((error: unknown) => {
                toast.error(error instanceof Error ? error.message : "Could not register this device.");
              });
          });
          unsubscribe = () => listener.subscription.unsubscribe();
          try {
            const { data, error } = await supabase.auth.getUser();
            if (error) {
              throw error;
            }
            const user = data.user ? mapSupabaseUser(data.user) : null;
            rememberVerifiedUser(user?.id ?? null);
            setUser(user);
            if (!user) {
              navigator.serviceWorker?.controller?.postMessage({ type: "STATESYNC_CLEAR_PRIVATE_SHELL" });
            }
            await ensureCurrentDevice(user?.id ?? null).catch((error: unknown) => {
              toast.error(error instanceof Error ? error.message : "Could not register this device.");
            });
          } catch (error) {
            if (isNetworkFailure(error) || !navigator.onLine) {
              const cachedUser = await restoreOfflineUser();
              if (cachedUser) {
                setUser(cachedUser);
                toast.info("Cloud access is unavailable. Your cached workspaces remain available on this device.");
              } else {
                setUser(null);
                toast.error(error instanceof Error ? error.message : "Could not restore the signed-in session.");
              }
            } else {
              rememberVerifiedUser(null);
              setUser(null);
              navigator.serviceWorker?.controller?.postMessage({ type: "STATESYNC_CLEAR_PRIVATE_SHELL" });
              toast.error(error instanceof Error ? error.message : "Could not restore the signed-in session.");
            }
          }
        } else {
          rememberVerifiedUser(null);
          setUser(null);
          await ensureCurrentDevice(null);
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not restore the session.");
      } finally {
        setHydrated(true);
      }
    })();

    return () => {
      unsubscribe?.();
      stopLocalPersistence();
      window.removeEventListener("statesync:persistence-error", onPersistenceError);
      window.removeEventListener("statesync:offline-cache", onOfflineCache);
      window.removeEventListener("statesync:conflict-detected", onWorkspaceConflict);
      document.removeEventListener("click", onOfflineAppLink, true);
    };
  }, [setHydrated, setUser]);

  return (
    <TooltipProvider delayDuration={200}>
      <Suspense fallback={null}>
        <OfflineRouteCache />
      </Suspense>
      {children}
      <LocalRecoveryPrompt />
      <SynchronizationRuntime />
      <Toaster />
    </TooltipProvider>
  );
}
