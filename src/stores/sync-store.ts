"use client";

import { create } from "zustand";
import type { SyncStatus } from "@/types/sync";

export type RealtimeStatus = "connecting" | "connected" | "reconnecting" | "disconnected";
export type NetworkStatus = "online" | "offline";
export type BackendStatus = "unknown" | "checking" | "available" | "unavailable";

interface WorkspaceSyncState {
  status: SyncStatus;
  networkStatus: NetworkStatus;
  backendStatus: BackendStatus;
  realtimeStatus: RealtimeStatus;
  pendingCount: number;
  unresolvedConflictCount: number;
  lastSuccessfulAt: string | null;
  lastError: string | null;
  remoteUpdatesAvailable: boolean;
  setSyncState: (patch: Partial<Omit<WorkspaceSyncState, "setSyncState">>) => void;
}

export const useWorkspaceSyncStore = create<WorkspaceSyncState>((set) => ({
  status: "synced",
  networkStatus: "online",
  backendStatus: "unknown",
  realtimeStatus: "disconnected",
  pendingCount: 0,
  unresolvedConflictCount: 0,
  lastSuccessfulAt: null,
  lastError: null,
  remoteUpdatesAvailable: false,
  setSyncState: (patch) => set(patch),
}));
