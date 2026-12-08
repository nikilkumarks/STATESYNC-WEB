"use client";

import type { Workspace } from "@/types/workspace";
import { dispatchLocalPersistenceError } from "@/services/local-session";
import { persistLocalWorkspace } from "@/services/local-workspace-persistence";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { AppError } from "@/lib/errors";

const DEBOUNCE_MS = 650;

let unsubscribeStore: (() => void) | null = null;
let pagehideListener: (() => void) | null = null;
let visibilityListener: (() => void) | null = null;
const pendingWorkspaces = new Map<string, Workspace>();
const timers = new Map<string, number>();
let activeFlush: Promise<void> | null = null;

export function startWorkspacePersistence(): () => void {
  if (typeof window === "undefined" || unsubscribeStore) {
    return () => undefined;
  }
  unsubscribeStore = useWorkspaceStore.subscribe((state, previousState) => {
    const changedIds = new Set<string>();
    for (const workspace of state.workspaces) {
      if (previousState.workspaces.find((item) => item.id === workspace.id) !== workspace) {
        changedIds.add(workspace.id);
      }
    }
    if (state.activeWorkspace && state.activeWorkspace !== previousState.activeWorkspace) {
      changedIds.add(state.activeWorkspace.id);
    }
    for (const workspaceId of changedIds) {
      const workspace = state.workspaces.find((item) => item.id === workspaceId)
        ?? (state.activeWorkspace?.id === workspaceId ? state.activeWorkspace : null);
      if (workspace) {
        scheduleWorkspacePersistence(workspace);
      }
    }
  });
  pagehideListener = () => {
    void flushWorkspacePersistence();
  };
  visibilityListener = () => {
    if (document.visibilityState === "hidden") {
      void flushWorkspacePersistence();
    }
  };
  window.addEventListener("pagehide", pagehideListener);
  document.addEventListener("visibilitychange", visibilityListener);
  return stopWorkspacePersistence;
}

function scheduleWorkspacePersistence(workspace: Workspace): void {
  pendingWorkspaces.set(workspace.id, workspace);
  const existingTimer = timers.get(workspace.id);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
  }
  timers.set(workspace.id, window.setTimeout(() => {
    timers.delete(workspace.id);
    void flushWorkspacePersistence();
  }, DEBOUNCE_MS));
}

async function flushWorkspacePersistence(): Promise<void> {
  if (activeFlush) {
    await activeFlush;
    if (pendingWorkspaces.size > 0) {
      return flushWorkspacePersistence();
    }
    return;
  }
  const batch = [...pendingWorkspaces.values()];
  if (batch.length === 0) {
    return;
  }
  for (const workspace of batch) {
    pendingWorkspaces.delete(workspace.id);
    const timer = timers.get(workspace.id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.delete(workspace.id);
    }
  }
  activeFlush = (async () => {
    for (const workspace of batch) {
      try {
        await persistLocalWorkspace(workspace);
      } catch (error) {
        dispatchLocalPersistenceError(
          error instanceof AppError
            ? error
            : new AppError("PERSISTENCE", "Could not save this workspace to browser storage.", error),
        );
      }
    }
  })();
  try {
    await activeFlush;
  } finally {
    activeFlush = null;
    if (pendingWorkspaces.size > 0) {
      await flushWorkspacePersistence();
    }
  }
}

function stopWorkspacePersistence(): void {
  unsubscribeStore?.();
  unsubscribeStore = null;
  if (pagehideListener) {
    window.removeEventListener("pagehide", pagehideListener);
    pagehideListener = null;
  }
  if (visibilityListener) {
    document.removeEventListener("visibilitychange", visibilityListener);
    visibilityListener = null;
  }
  for (const timer of timers.values()) {
    window.clearTimeout(timer);
  }
  timers.clear();
  void flushWorkspacePersistence();
}

export function flushPendingWorkspacePersistence(): Promise<void> {
  return flushWorkspacePersistence();
}
