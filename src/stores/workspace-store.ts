"use client";

import { create } from "zustand";
import type { Workspace, WorkspaceState } from "@/types/workspace";
import { captureWorkspaceState } from "@/services/workspace-state";

interface WorkspaceStoreState {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  setWorkspaces: (workspaces: Workspace[]) => void;
  setActiveWorkspace: (workspace: Workspace | null) => void;
  updateWorkspace: (
    workspaceId: string,
    workspacePatch: Partial<Pick<Workspace, "name" | "description">>,
    statePatch?: Partial<WorkspaceState>,
  ) => void;
  updateWorkspaceState: (workspaceId: string, patch: Partial<WorkspaceState>) => void;
}

function upsertWorkspace(workspaces: Workspace[], workspace: Workspace): Workspace[] {
  const index = workspaces.findIndex((item) => item.id === workspace.id);
  if (index < 0) {
    return [...workspaces, workspace];
  }
  return workspaces.map((item) => item.id === workspace.id ? workspace : item);
}

export const useWorkspaceStore = create<WorkspaceStoreState>((set, get) => ({
  workspaces: [],
  activeWorkspace: null,
  setWorkspaces: (workspaces) => set((state) => ({
    workspaces,
    activeWorkspace: state.activeWorkspace
      ? workspaces.find((workspace) => workspace.id === state.activeWorkspace?.id) ?? state.activeWorkspace
      : null,
  })),
  setActiveWorkspace: (activeWorkspace) => {
    if (!activeWorkspace) {
      set({ activeWorkspace: null });
      return;
    }
    set((state) => ({
      workspaces: upsertWorkspace(state.workspaces, activeWorkspace),
      activeWorkspace,
    }));
  },
  updateWorkspace: (workspaceId, workspacePatch, statePatch) => {
    const current = get().workspaces.find((workspace) => workspace.id === workspaceId)
      ?? (get().activeWorkspace?.id === workspaceId ? get().activeWorkspace : null);
    if (!current) {
      return;
    }
    const workspace: Workspace = {
      ...current,
      ...workspacePatch,
      state: statePatch
        ? captureWorkspaceState(current.state, statePatch)
        : current.state,
    };
    set((state) => ({
      workspaces: upsertWorkspace(state.workspaces, workspace),
      activeWorkspace: state.activeWorkspace?.id === workspaceId
        ? workspace
        : state.activeWorkspace,
    }));
  },
  updateWorkspaceState: (workspaceId, patch) => {
    get().updateWorkspace(workspaceId, {}, patch);
  },
}));
