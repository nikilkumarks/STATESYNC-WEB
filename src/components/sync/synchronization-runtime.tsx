"use client";

import { useEffect, useSyncExternalStore } from "react";
import { isSupabaseConfigured } from "@/lib/env";
import { checkCloudAvailabilityAction } from "@/app/actions/cloud-data";
import { toast } from "sonner";
import {
  getAppPreferencesSnapshot,
  getDefaultPreferencesSnapshot,
  parseAppPreferencesSnapshot,
  subscribeAppPreferences,
} from "@/lib/preferences";
import { listPendingSyncOperations } from "@/lib/synchronization/local-queue";
import { toErrorMessage } from "@/lib/errors";
import { startWorkspaceRealtimeSync } from "@/services/realtime-sync";
import { refreshLocalSyncStatus, synchronizePendingOperations } from "@/services/sync-engine";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceSyncStore } from "@/stores/sync-store";

export function SynchronizationRuntime() {
  const user = useSessionStore((state) => state.user);
  const userId = user?.id ?? null;
  const preferencesSnapshot = useSyncExternalStore(
    subscribeAppPreferences,
    getAppPreferencesSnapshot,
    getDefaultPreferencesSnapshot,
  );
  const autoSync = parseAppPreferencesSnapshot(preferencesSnapshot).preferences.autoSync;

  useEffect(() => {
    const updateNetworkStatus = () => {
      useWorkspaceSyncStore.getState().setSyncState({
        networkStatus: navigator.onLine ? "online" : "offline",
      });
    };
    updateNetworkStatus();
    window.addEventListener("online", updateNetworkStatus);
    window.addEventListener("offline", updateNetworkStatus);
    return () => {
      window.removeEventListener("online", updateNetworkStatus);
      window.removeEventListener("offline", updateNetworkStatus);
    };
  }, []);

  useEffect(() => {
    if (!userId || !isSupabaseConfigured()) {
      useWorkspaceSyncStore.getState().setSyncState({
        realtimeStatus: "disconnected",
        backendStatus: "unknown",
        remoteUpdatesAvailable: false,
      });
      return;
    }

    let active = true;
    let retryTimer: number | null = null;
    let wasOffline = !navigator.onLine;
    const runSync = (reconnected = false) => {
      if (!autoSync || !active) {
        return;
      }
      if (!navigator.onLine) {
        useWorkspaceSyncStore.getState().setSyncState({
          status: "offline",
          networkStatus: "offline",
          backendStatus: "unavailable",
        });
        return;
      }
      useWorkspaceSyncStore.getState().setSyncState({ backendStatus: "checking" });
      void synchronizePendingOperations()
        .then((result) => {
          const available = result.status !== "error" && result.status !== "offline";
          useWorkspaceSyncStore.getState().setSyncState({
            backendStatus: available ? "available" : "unavailable",
          });
          if (reconnected && available) {
            toast.success("Connection restored. Pending work is being synchronized.");
          } else if (reconnected && !available) {
            toast.warning("The browser is online, but the cloud is not responding. Local work is preserved.");
          }
          void scheduleNextRetry();
        })
        .catch((error: unknown) => {
          useWorkspaceSyncStore.getState().setSyncState({
            status: "error",
            backendStatus: "unavailable",
            lastError: toErrorMessage(error),
          });
          if (reconnected) {
            toast.warning("The browser is online, but the cloud is unavailable. Local work is preserved.");
          }
          void scheduleNextRetry();
        });
    };
    const probeCloud = (reconnected = false) => {
      if (!active) {
        return;
      }
      if (!navigator.onLine) {
        useWorkspaceSyncStore.getState().setSyncState({
          status: "offline",
          networkStatus: "offline",
          backendStatus: "unavailable",
        });
        return;
      }
      useWorkspaceSyncStore.getState().setSyncState({ backendStatus: "checking" });
      void checkCloudAvailabilityAction()
        .then(() => {
          if (!active) {
            return;
          }
          useWorkspaceSyncStore.getState().setSyncState({
            backendStatus: "available",
            lastError: null,
          });
          if (reconnected) {
            useWorkspaceSyncStore.getState().setSyncState({ remoteUpdatesAvailable: true });
            toast.success("Connection restored. Use Sync now to retrieve cloud updates.");
          }
        })
        .catch((error: unknown) => {
          if (!active) {
            return;
          }
          useWorkspaceSyncStore.getState().setSyncState({
            backendStatus: "unavailable",
            lastError: toErrorMessage(error),
          });
          if (reconnected) {
            toast.warning("The browser is online, but the cloud is unavailable. Local work is preserved.");
          }
        });
    };
    const scheduleNextRetry = async () => {
      if (!autoSync || !active || !navigator.onLine) {
        return;
      }
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
      try {
        const operations = await listPendingSyncOperations();
        if (!active || !autoSync || !navigator.onLine) {
          return;
        }
        const now = Date.now();
        const nextAttempt = operations
          .map((operation) => operation.nextAttemptAt ? new Date(operation.nextAttemptAt).getTime() : Number.NaN)
          .filter((time) => Number.isFinite(time) && time > now)
          .sort((left, right) => left - right)[0];
        if (nextAttempt !== undefined) {
          retryTimer = window.setTimeout(runSync, nextAttempt - now);
        } else if (operations.some((operation) =>
          operation.status === "queued_local" || operation.status === "pending_remote",
        )) {
          retryTimer = window.setTimeout(runSync, 0);
        } else if (useWorkspaceSyncStore.getState().backendStatus === "unavailable") {
          retryTimer = window.setTimeout(runSync, 30_000);
        }
      } catch (error) {
        useWorkspaceSyncStore.getState().setSyncState({
          status: "error",
          lastError: toErrorMessage(error),
        });
      }
    };
    const onQueued = () => {
      if (autoSync) {
        void registerBackgroundSync();
        runSync();
      } else {
        void refreshLocalSyncStatus()
          .then(({ pending }) => {
            useWorkspaceSyncStore.getState().setSyncState({ status: pending > 0 ? "pending" : "synced" });
          })
          .catch((error: unknown) => {
            useWorkspaceSyncStore.getState().setSyncState({
              status: "error",
              lastError: toErrorMessage(error),
            });
          });
      }
    };
    const onOnline = () => {
      useWorkspaceSyncStore.getState().setSyncState({ networkStatus: "online" });
      const reconnected = wasOffline;
      wasOffline = false;
      if (autoSync) {
        void registerBackgroundSync();
        runSync(reconnected);
      } else {
        probeCloud(reconnected);
      }
    };
    const onOffline = () => {
      wasOffline = true;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      useWorkspaceSyncStore.getState().setSyncState({
        status: "offline",
        networkStatus: "offline",
        backendStatus: "unavailable",
      });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        if (autoSync) {
          runSync();
        } else {
          probeCloud();
        }
      }
    };
    const onServiceWorkerMessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "STATESYNC_SYNC_REQUESTED") {
        runSync();
      }
    };

    const stopRealtime = startWorkspaceRealtimeSync(userId, {
      onWorkspaceChange: (workspaceId) => {
        if (autoSync) {
          void synchronizePendingOperations({ workspaceId }).catch((error: unknown) => {
            useWorkspaceSyncStore.getState().setSyncState({
              status: "error",
              lastError: toErrorMessage(error),
            });
          });
        } else {
          void refreshLocalSyncStatus()
            .then(() => useWorkspaceSyncStore.getState().setSyncState({
              status: "pending",
              remoteUpdatesAvailable: true,
            }))
            .catch((error: unknown) => {
              useWorkspaceSyncStore.getState().setSyncState({
                status: "error",
                lastError: toErrorMessage(error),
              });
            });
        }
      },
      onReconnected: () => {
        if (autoSync) {
          runSync();
        } else {
          probeCloud(true);
        }
      },
    });

    window.addEventListener("statesync:sync-queued", onQueued);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    navigator.serviceWorker?.addEventListener("message", onServiceWorkerMessage);
    document.addEventListener("visibilitychange", onVisibilityChange);
    void refreshLocalSyncStatus().catch((error: unknown) => {
      useWorkspaceSyncStore.getState().setSyncState({
        status: "error",
        lastError: toErrorMessage(error),
      });
    });
    if (autoSync) {
      void registerBackgroundSync();
      runSync();
    } else {
      probeCloud();
    }

    return () => {
      active = false;
      stopRealtime();
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
      window.removeEventListener("statesync:sync-queued", onQueued);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      navigator.serviceWorker?.removeEventListener("message", onServiceWorkerMessage);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [autoSync, userId]);

  return null;
}

async function registerBackgroundSync(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.ready;
    const syncManager = (registration as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    }).sync;
    if (syncManager) {
      await syncManager.register("statesync-pending-operations");
    }
  } catch (error) {
    console.warn("Background Sync could not be registered; foreground retries remain active.", error);
  }
}
