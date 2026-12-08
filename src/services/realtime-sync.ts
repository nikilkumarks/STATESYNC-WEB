"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import type { Database } from "@/lib/supabase/database.types";
import { useWorkspaceSyncStore, type RealtimeStatus } from "@/stores/sync-store";

const INITIAL_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 30_000;

export interface RealtimeHandlers {
  onStatus: (status: string) => void;
  onWorkspaceChange: (workspaceId: string, version: number) => void;
}

export type RealtimeConnector = (handlers: RealtimeHandlers) => () => void;

export function createRealtimeSyncController(
  connect: RealtimeConnector,
  onWorkspaceChange: (workspaceId: string, version: number) => void,
  onStatus: (status: RealtimeStatus) => void,
  onReconnected: () => void,
): () => void {
  let disconnect: (() => void) | null = null;
  let retryTimer: number | null = null;
  let retryCount = 0;
  let connectedBefore = false;
  let disposed = false;
  let connectionVersion = 0;
  const seenVersions = new Map<string, number>();

  const connectNow = () => {
    if (disposed) {
      return;
    }
    const currentConnectionVersion = ++connectionVersion;
    onStatus(connectedBefore ? "reconnecting" : "connecting");
    disconnect = connect({
      onStatus: (status) => {
        if (disposed || currentConnectionVersion !== connectionVersion) {
          return;
        }
        if (status === "SUBSCRIBED") {
          const wasConnected = connectedBefore;
          connectedBefore = true;
          retryCount = 0;
          onStatus("connected");
          if (wasConnected) {
            onReconnected();
          }
          return;
        }
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          scheduleReconnect();
        }
      },
      onWorkspaceChange: (workspaceId, version) => {
        if (disposed || currentConnectionVersion !== connectionVersion ||
          version <= (seenVersions.get(workspaceId) ?? -1)) {
          return;
        }
        seenVersions.set(workspaceId, version);
        onWorkspaceChange(workspaceId, version);
      },
    });
  };

  const scheduleReconnect = () => {
    if (retryTimer !== null || disposed) {
      return;
    }
    onStatus("reconnecting");
    const delay = Math.min(INITIAL_RETRY_DELAY_MS * 2 ** retryCount, MAX_RETRY_DELAY_MS);
    retryCount += 1;
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      connectionVersion += 1;
      disconnect?.();
      disconnect = null;
      connectNow();
    }, delay);
  };

  connectNow();
  return () => {
    disposed = true;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
    }
    disconnect?.();
    disconnect = null;
  };
}

export function startWorkspaceRealtimeSync(
  userId: string,
  callbacks: {
    onWorkspaceChange: (workspaceId: string, version: number) => void;
    onReconnected: () => void;
  },
  client: SupabaseClient<Database> = createSupabaseBrowserClient(),
): () => void {
  return createRealtimeSyncController(
    (handlers) => {
      const channel = client
        .channel(`workspace-sync:${userId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "workspaces",
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            if (payload.eventType === "DELETE") {
              return;
            }
            const row = payload.new as Partial<Database["public"]["Tables"]["workspaces"]["Row"]>;
            if (typeof row.id === "string" && typeof row.current_version === "number") {
              handlers.onWorkspaceChange(row.id, row.current_version);
            }
          },
        )
        .subscribe(handlers.onStatus);
      return () => {
        void client.removeChannel(channel);
      };
    },
    callbacks.onWorkspaceChange,
    (status) => useWorkspaceSyncStore.getState().setSyncState({ realtimeStatus: status }),
    callbacks.onReconnected,
  );
}
