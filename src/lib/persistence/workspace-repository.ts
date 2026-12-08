import { AppError, isNetworkFailure } from "@/lib/errors";
import { createStableId } from "@/lib/ids";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { getLocalDatabase } from "@/lib/persistence/db";
import {
  persistLocalWorkspace,
  type PersistLocalWorkspaceOptions,
} from "@/services/local-workspace-persistence";
import { nowIso } from "@/lib/utils";
import type { Workspace, WorkspaceState } from "@/types/workspace";
import type { WorkspaceId } from "@/types/ids";
import { STATE_SCHEMA_VERSION } from "@/types/state-schema";
import { isSupabaseConfigured } from "@/lib/env";
import { getAppPreferences } from "@/lib/preferences";
import { dispatchLocalPersistenceError } from "@/services/local-session";
import { receiveCloudWorkspace, synchronizePendingOperations } from "@/services/sync-engine";
import {
  deserializeWorkspaceState,
  serializeWorkspaceState,
} from "@/services/workspace-state";
import {
  createCloudWorkspaceAction,
  getCloudWorkspaceAction,
  listCloudWorkspacesAction,
} from "@/app/actions/cloud-data";

export async function listWorkspaces(ownerId: string | null = null): Promise<Workspace[]> {
  if (isSupabaseConfigured()) {
    let cloudWorkspaces: Workspace[];
    try {
      cloudWorkspaces = await listCloudWorkspacesAction();
    } catch (error) {
      if (!ownerId || !isOfflineFailure(error)) {
        throw error;
      }
      const localRows = await listLocalWorkspaces(ownerId);
      dispatchOfflineCacheNotice();
      return localRows;
    }
    await Promise.all(cloudWorkspaces.map((workspace) => receiveCloudWorkspace(workspace)));
    const database = getLocalDatabase();
    return (await Promise.all(cloudWorkspaces.map(async (workspace) =>
      await database.workspaces.get(workspace.id) ?? workspace,
    ))).filter((workspace) => !workspace.deletedAt);
  }
  return listLocalWorkspaces(null);
}

export async function getWorkspace(
  id: WorkspaceId,
  ownerId: string | null = null,
): Promise<Workspace | undefined> {
  if (isSupabaseConfigured()) {
    let cloudWorkspace: Workspace | null;
    try {
      cloudWorkspace = await getCloudWorkspaceAction(id);
    } catch (error) {
      if (!ownerId || !isOfflineFailure(error)) {
        throw error;
      }
      const workspace = await getLocalDatabase().workspaces.get(id);
      if (!workspace || workspace.ownerId !== ownerId) {
        throw error;
      }
      dispatchOfflineCacheNotice();
      return {
        ...workspace,
        schemaVersion: STATE_SCHEMA_VERSION,
        state: deserializeWorkspaceState(workspace.state, workspace.id),
      };
    }
    if (cloudWorkspace) {
      await receiveCloudWorkspace(cloudWorkspace);
    }
    if (!cloudWorkspace) {
      const local = await getLocalDatabase().workspaces.get(id);
      if (!local || local.ownerId !== ownerId || !local.state.isDirty) {
        return undefined;
      }
      return {
        ...local,
        schemaVersion: STATE_SCHEMA_VERSION,
        state: deserializeWorkspaceState(local.state, local.id),
      };
    }
    const stored = await getLocalDatabase().workspaces.get(id) ?? cloudWorkspace;
    return stored.deletedAt ? undefined : stored;
  }
  const workspace = await getLocalDatabase().workspaces.get(id);
  if (!workspace || workspace.deletedAt || workspace.ownerId !== null) {
    return undefined;
  }
  return {
    ...workspace,
    schemaVersion: STATE_SCHEMA_VERSION,
    state: deserializeWorkspaceState(workspace.state, workspace.id),
  };
}

export async function createWorkspace(input: {
  name: string;
  description: string;
  ownerId: string | null;
  originDeviceId: string | null;
}): Promise<Workspace> {
  if (isSupabaseConfigured() && navigator.onLine) {
    const workspace = await createCloudWorkspaceAction({
      name: input.name,
      description: input.description,
      deviceId: input.originDeviceId,
    });
    await persistLocalWorkspace(workspace);
    return workspace;
  }
  if (isSupabaseConfigured() && !input.ownerId) {
    throw new AppError("AUTH", "Sign in while online before creating an account workspace offline.");
  }
  const id = createStableId();
  const initialState = createDefaultWorkspaceState(id);
  const defaultState: WorkspaceState = {
    ...initialState,
    formValues: {
      ...initialState.formValues,
      workspace: { name: input.name, description: input.description },
    },
  };
  const workspace: Workspace = {
    id,
    ownerId: input.ownerId,
    name: input.name,
    description: input.description,
    schemaVersion: STATE_SCHEMA_VERSION,
    state: isSupabaseConfigured()
      ? {
          ...defaultState,
          lastOperationId: createStableId(),
          isDirty: true,
        }
      : defaultState,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    originDeviceId: input.originDeviceId,
    cloudVersion: null,
  };
  return persistLocalWorkspace(workspace);
}

export async function saveWorkspace(
  workspace: Workspace,
  options: PersistLocalWorkspaceOptions = {},
): Promise<Workspace> {
  const state = deserializeWorkspaceState(
    serializeWorkspaceState(workspace.state, workspace.id),
    workspace.id,
  );
  let locallySaved = await persistLocalWorkspace(
    { ...workspace, state, updatedAt: nowIso() },
    options,
  );
  if (!isSupabaseConfigured()) {
    locallySaved = await persistLocalWorkspace({
      ...locallySaved,
      state: { ...locallySaved.state, isDirty: false },
    }, {
      ...options,
      expectedCurrentState: {
        stateVersion: locallySaved.state.stateVersion,
        lastOperationId: locallySaved.state.lastOperationId,
      },
    });
    return locallySaved;
  }

  let autoSync = false;
  try {
    autoSync = getAppPreferences().autoSync;
  } catch (error) {
    dispatchLocalPersistenceError(new AppError(
      "CONFIGURATION",
      "Synchronization preferences are invalid; this save remains queued locally.",
      error,
    ));
  }
  if (autoSync) {
    await synchronizePendingOperations({ workspaceId: workspace.id });
  }
  return (await getLocalDatabase().workspaces.get(workspace.id)) ?? locallySaved;
}

async function listLocalWorkspaces(ownerId?: string | null): Promise<Workspace[]> {
  const rows = await getLocalDatabase().workspaces.toArray();
  return rows
    .filter((row) => !row.deletedAt && (ownerId === undefined || row.ownerId === ownerId))
    .map((row) => ({
      ...row,
      schemaVersion: STATE_SCHEMA_VERSION,
      state: deserializeWorkspaceState(row.state, row.id),
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function dispatchOfflineCacheNotice(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("statesync:offline-cache"));
  }
}

function isOfflineFailure(error: unknown): boolean {
  return (typeof navigator !== "undefined" && !navigator.onLine) || isNetworkFailure(error);
}

export async function updateWorkspaceState(
  id: WorkspaceId,
  state: WorkspaceState,
): Promise<Workspace> {
  const existing = await getWorkspace(id);
  if (!existing) {
    throw new AppError("NOT_FOUND", "Workspace was not found in local storage.");
  }
  return saveWorkspace({ ...existing, state });
}

export async function deleteWorkspace(id: WorkspaceId): Promise<void> {
  if (isSupabaseConfigured()) {
    const workspace = await getLocalDatabase().workspaces.get(id);
    if (!workspace || workspace.deletedAt) {
      throw new AppError("NOT_FOUND", "Workspace was not found in local storage.");
    }
    const timestamp = nowIso();
    await saveWorkspace({
      ...workspace,
      deletedAt: timestamp,
      state: {
        ...workspace.state,
        stateVersion: workspace.state.stateVersion + 1,
        lastOperationId: createStableId(),
        capturedAt: timestamp,
        lastModifiedAt: timestamp,
        isDirty: true,
      },
    });
    return;
  } else {
    const workspace = await getLocalDatabase().workspaces.get(id);
    if (workspace && workspace.ownerId !== null) {
      throw new AppError("NOT_FOUND", "Workspace was not found in local demo storage.");
    }
  }
  const db = getLocalDatabase();
  await db.transaction("rw", [
    db.workspaces,
    db.workspaceStates,
    db.snapshots,
    db.recoveryEvents,
    db.pendingOperations,
    db.recoveryMetadata,
  ], async () => {
    await db.workspaces.delete(id);
    await db.workspaceStates.delete(id);
    await db.snapshots.where("workspaceId").equals(id).delete();
    await db.recoveryEvents.where("workspaceId").equals(id).delete();
    await db.pendingOperations.where("workspaceId").equals(id).delete();
    await db.recoveryMetadata.where("workspaceId").equals(id).delete();
  });
}
