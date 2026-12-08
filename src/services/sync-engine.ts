"use client";

import {
  applyCloudSyncOperationAction,
  listCloudWorkspacesAction,
  recordWorkspaceConflictAction,
  recordCloudDeviceSyncAction,
} from "@/app/actions/cloud-data";
import { AppError, toErrorMessage } from "@/lib/errors";
import { isSupabaseConfigured } from "@/lib/env";
import { createStableId } from "@/lib/ids";
import { openLocalDatabase } from "@/lib/persistence/db";
import { listPendingSyncOperations } from "@/lib/synchronization/local-queue";
import { nowIso } from "@/lib/utils";
import { deserializeWorkspaceState, serializeWorkspaceState } from "@/services/workspace-state";
import { persistLocalWorkspace } from "@/services/local-workspace-persistence";
import { mergeWorkspaceThreeWay } from "@/services/workspace-merge";
import { workspaceDescriptionSchema, workspaceNameSchema } from "@/lib/validation/schemas";
import { getStoredDeviceId } from "@/services/device-service";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useWorkspaceSyncStore } from "@/stores/sync-store";
import { useSessionStore } from "@/stores/session-store";
import type {
  SyncOperation,
  SyncStatus,
  WorkspaceConflictDecision,
  WorkspaceConflictRecord,
} from "@/types/sync";
import type { Workspace } from "@/types/workspace";

const MAX_RETRY_DELAY_MS = 5 * 60 * 1000;

export interface SyncRunResult {
  started: boolean;
  completed: number;
  pending: number;
  status: SyncStatus;
}

let activeSync: Promise<SyncRunResult> | null = null;
let queuedFollowUp: { force: boolean; workspaceId?: string } | null = null;

export async function synchronizePendingOperations(options: {
  force?: boolean;
  workspaceId?: string;
} = {}): Promise<SyncRunResult> {
  if (activeSync) {
    const activeRun = activeSync;
    if (queuedFollowUp) {
      queuedFollowUp = {
        force: queuedFollowUp.force || options.force === true,
        workspaceId: queuedFollowUp.workspaceId === options.workspaceId
          ? queuedFollowUp.workspaceId
          : undefined,
      };
    } else {
      queuedFollowUp = {
        force: options.force === true,
        workspaceId: options.workspaceId,
      };
    }
    const result = await activeRun;
    const followUp = queuedFollowUp;
    if (followUp) {
      queuedFollowUp = null;
      return synchronizePendingOperations(followUp);
    }
    return result;
  }
  if (!isSupabaseConfigured()) {
    await refreshLocalSyncStatus();
    useWorkspaceSyncStore.getState().setSyncState({ backendStatus: "unknown" });
    return { started: false, completed: 0, pending: useWorkspaceSyncStore.getState().pendingCount, status: "offline" };
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    useWorkspaceSyncStore.getState().setSyncState({
      status: "offline",
      lastError: null,
      networkStatus: "offline",
      backendStatus: "unavailable",
    });
    await refreshLocalSyncStatus();
    return { started: false, completed: 0, pending: useWorkspaceSyncStore.getState().pendingCount, status: "offline" };
  }

  const trackedRun = runSynchronization(options).finally(() => {
    if (activeSync === trackedRun) {
      activeSync = null;
    }
  });
  activeSync = trackedRun;
  return trackedRun;
}

async function runSynchronization(options: {
  force?: boolean;
  workspaceId?: string;
}): Promise<SyncRunResult> {
  const store = useWorkspaceSyncStore.getState();
  store.setSyncState({
    status: "syncing",
    lastError: null,
    networkStatus: "online",
    backendStatus: "checking",
  });
  let completed = 0;
  let failures = 0;
  let firstFailure: string | null = null;
  const blockedWorkspaceIds = new Set<string>();

  try {
    const database = await openLocalDatabase();
    const initialCloudWorkspaces = await listCloudWorkspacesAction();
    useWorkspaceSyncStore.getState().setSyncState({ backendStatus: "available" });
    for (const workspace of initialCloudWorkspaces) {
      if (!options.workspaceId || workspace.id === options.workspaceId) {
        await receiveCloudWorkspace(workspace);
      }
    }
    const conflictRecordFailure = await uploadUnrecordedConflicts();
    if (conflictRecordFailure) {
      failures += 1;
      firstFailure ??= conflictRecordFailure;
    }
    const operations = await listPendingSyncOperations(options.workspaceId);
    for (const operation of operations) {
      if (blockedWorkspaceIds.has(operation.workspaceId ?? "")) {
        continue;
      }
      if (!options.force && operation.nextAttemptAt && operation.nextAttemptAt > nowIso()) {
        if (operation.workspaceId) {
          blockedWorkspaceIds.add(operation.workspaceId);
        }
        continue;
      }
      const current = await database.pendingOperations.get(operation.id);
      if (!current || !isPendingStatus(current.status)) {
        continue;
      }
      if (current.resolutionOf) {
        const conflict = await database.workspaceConflicts.get(current.resolutionOf);
        if (!conflict?.cloudRecordedAt) {
          blockedWorkspaceIds.add(current.workspaceId ?? "");
          continue;
        }
      }
      if (
        (current.operationType !== "upsert_workspace" && current.operationType !== "delete_workspace") ||
        !current.workspaceId
      ) {
        const message = "This operation type is not supported by workspace sync.";
        await markOperationFailed(current, message);
        failures += 1;
        firstFailure ??= message;
        if (current.workspaceId) {
          blockedWorkspaceIds.add(current.workspaceId);
        }
        continue;
      }

      try {
        await database.pendingOperations.update(current.id, {
          status: "pending_remote",
          errorMessage: null,
          lastError: null,
        });
        const workspace = await database.workspaces.get(current.workspaceId);
        if (!workspace) {
          throw new AppError("NOT_FOUND", "The locally queued workspace is no longer available.");
        }
        const payload = resolveOperationPayload(current, workspace);
        const deviceId = current.deviceId ?? workspace.originDeviceId ?? getStoredDeviceId(current.userId);
        const result = await applyCloudSyncOperationAction({
          operationId: current.id,
          workspaceId: current.workspaceId,
          deviceId,
          baseVersion: current.baseVersion === undefined
            ? workspace.cloudVersion ?? null
            : current.baseVersion,
          baseRevisionId: current.baseRevisionId ?? workspace.baseRevisionId ?? workspace.cloudRevisionId ?? null,
          operationType: current.operationType,
          name: payload.name,
          description: payload.description,
          state: payload.state,
          deletedAt: payload.deletedAt,
          resolution: current.resolutionOf && current.resolutionChoice
            ? { conflictId: current.resolutionOf, choice: current.resolutionChoice }
            : null,
        });

        if (result.status === "conflict") {
          await storeWorkspaceConflict(current, workspace, result.workspace);
          blockedWorkspaceIds.add(current.workspaceId);
        } else {
          if (result.operationVersion === null) {
            throw new AppError("PERSISTENCE", "The server confirmed sync without a workspace version.");
          }
          const laterOperations = await markOperationApplied(current, result.workspace, result.operationVersion);
          completed += 1;
          if (result.workspace.cloudVersion && result.workspace.cloudVersion > result.operationVersion) {
            if (laterOperations) {
              await storeWorkspaceConflict(
                current,
                (await database.workspaces.get(current.workspaceId)) ?? workspace,
                result.workspace,
              );
              blockedWorkspaceIds.add(current.workspaceId);
            } else {
              await applyRemoteWorkspace(result.workspace);
            }
          }
        }
      } catch (error) {
        const message = toErrorMessage(error);
        await markOperationFailed(current, message);
        failures += 1;
        firstFailure ??= message;
        if (current.workspaceId) {
          blockedWorkspaceIds.add(current.workspaceId);
        }
      }
    }

    const cloudWorkspaces = await listCloudWorkspacesAction();
    for (const workspace of cloudWorkspaces) {
      if (!options.workspaceId || workspace.id === options.workspaceId) {
        await receiveCloudWorkspace(workspace);
      }
    }
    const newConflictRecordFailure = await uploadUnrecordedConflicts();
    if (newConflictRecordFailure) {
      failures += 1;
      firstFailure ??= newConflictRecordFailure;
    }

    if (failures === 0) {
      await recordSuccessfulSync();
    }
    const counts = await refreshLocalSyncStatus();
    const status = failures > 0
      ? "error"
      : counts.conflicts > 0
        ? "conflict"
        : counts.pending > 0
          ? "pending"
          : "synced";
    useWorkspaceSyncStore.getState().setSyncState({
      status,
      networkStatus: typeof navigator === "undefined" || navigator.onLine ? "online" : "offline",
      backendStatus: "available",
      remoteUpdatesAvailable: false,
      lastError: firstFailure,
    });
    return { started: true, completed, pending: counts.pending, status };
  } catch (error) {
    const message = toErrorMessage(error);
    const counts = await refreshLocalSyncStatus();
    const status: SyncStatus = typeof navigator !== "undefined" && !navigator.onLine
      ? "offline"
      : counts.conflicts > 0
        ? "conflict"
        : "error";
    useWorkspaceSyncStore.getState().setSyncState({ status, lastError: message });
    useWorkspaceSyncStore.getState().setSyncState({
      networkStatus: typeof navigator === "undefined" || navigator.onLine ? "online" : "offline",
      backendStatus: "unavailable",
    });
    return { started: true, completed, pending: counts.pending, status };
  }
}

function resolveOperationPayload(
  operation: SyncOperation,
  workspace: Workspace,
): { name: string; description: string; state: Workspace["state"]; deletedAt: string | null } {
  const name = operation.payload.name;
  const description = operation.payload.description;
  const rawState = operation.payload.state;
  if (typeof name !== "string" || typeof description !== "string" || rawState === undefined) {
    return {
      name: workspace.name,
      description: workspace.description,
      state: workspace.state,
      deletedAt: workspace.deletedAt ?? null,
    };
  }
  return {
    name,
    description,
    state: deserializeWorkspaceState(rawState, workspace.id),
    deletedAt: typeof operation.payload.deletedAt === "string" ? operation.payload.deletedAt : null,
  };
}

async function markOperationApplied(
  operation: SyncOperation,
  remoteWorkspace: Workspace,
  operationVersion: number,
): Promise<boolean> {
  const database = await openLocalDatabase();
  const timestamp = nowIso();
  const hasLaterOperations = await database.transaction(
    "rw",
    [database.pendingOperations, database.workspaces, database.workspaceStates, database.workspaceConflicts],
    async () => {
      const current = await database.pendingOperations.get(operation.id);
      if (current) {
        await database.pendingOperations.put({
          ...current,
          status: "applied",
          errorMessage: null,
          lastError: null,
          appliedAt: timestamp,
          nextAttemptAt: null,
        });
      }

      const siblings = operation.workspaceId
        ? await database.pendingOperations.where("workspaceId").equals(operation.workspaceId).toArray()
        : [];
      const laterOperations = siblings.filter((item) =>
        item.id !== operation.id &&
        isPendingStatus(item.status) &&
        item.createdAt >= operation.createdAt,
      );
      for (const sibling of laterOperations) {
        if (sibling.baseVersion === operation.baseVersion) {
          await database.pendingOperations.update(sibling.id, {
            baseVersion: operationVersion,
            baseRevisionId: operation.id,
          });
        }
      }

      const localWorkspace = operation.workspaceId
        ? await database.workspaces.get(operation.workspaceId)
        : undefined;
      if (localWorkspace) {
        const hasLaterOperation = laterOperations.length > 0;
        const useRemoteState = localWorkspace.state.lastOperationId === operation.id && !hasLaterOperation;
        const state = useRemoteState
          ? remoteWorkspace.state
          : localWorkspace.state;
        const nextWorkspace: Workspace = {
          ...(useRemoteState ? remoteWorkspace : localWorkspace),
          cloudVersion: operationVersion,
          cloudRevisionId: operation.id,
          parentRevisionId: operation.baseRevisionId ?? localWorkspace.cloudRevisionId ?? null,
          baseRevisionId: operation.id,
          baseName: remoteWorkspace.name,
          baseDescription: remoteWorkspace.description,
          baseDeletedAt: remoteWorkspace.deletedAt ?? null,
          baseState: remoteWorkspace.state,
          deletedAt: useRemoteState ? remoteWorkspace.deletedAt ?? null : localWorkspace.deletedAt ?? null,
          state,
        };
        await database.workspaces.put(nextWorkspace);
        const stateRecord = await database.workspaceStates.get(localWorkspace.id);
        if (stateRecord && state !== localWorkspace.state) {
          await database.workspaceStates.put({
            ...stateRecord,
            schemaVersion: state.schemaVersion,
            stateVersion: state.stateVersion,
            stateJson: serializeWorkspaceState(state, localWorkspace.id),
            capturedAt: state.capturedAt,
            lastModifiedAt: state.lastModifiedAt,
            lastOperationId: state.lastOperationId,
            updatedAt: timestamp,
          });
        }
      }

      if (operation.resolutionOf) {
        const conflict = await database.workspaceConflicts.get(operation.resolutionOf);
        if (conflict?.resolutionOperationId === operation.id) {
          await database.workspaceConflicts.update(operation.resolutionOf, {
            status: "resolved",
            resolutionChoice: operation.resolutionChoice ?? conflict.resolutionChoice,
            resolvedAt: timestamp,
            cloudRecordError: null,
          });
        }
      }
      return laterOperations.length > 0;
    },
  );
  const persistedWorkspace = operation.workspaceId
    ? await database.workspaces.get(operation.workspaceId)
    : undefined;
  if (persistedWorkspace) {
    updateWorkspaceStore(persistedWorkspace);
  }
  return hasLaterOperations;
}

async function storeWorkspaceConflict(
  operation: SyncOperation,
  localWorkspace: Workspace,
  remoteWorkspace: Workspace,
): Promise<void> {
  const database = await openLocalDatabase();
  const timestamp = nowIso();
  const saved = await database.transaction(
    "rw",
    [database.pendingOperations, database.workspaceConflicts, database.workspaces],
    async () => {
      const currentLocalWorkspace = await database.workspaces.get(localWorkspace.id) ?? localWorkspace;
      const userId = currentLocalWorkspace.ownerId ?? operation.userId;
      if (!userId) {
        throw new AppError("AUTH", "A user account is required to record this sync conflict.");
      }
      const baseWorkspace = currentLocalWorkspace.baseState
        ? {
            ...currentLocalWorkspace,
            name: currentLocalWorkspace.baseName ?? currentLocalWorkspace.name,
            description: currentLocalWorkspace.baseDescription ?? currentLocalWorkspace.description,
            state: currentLocalWorkspace.baseState,
            cloudVersion: operation.baseVersion ?? currentLocalWorkspace.cloudVersion ?? null,
            cloudRevisionId: operation.baseRevisionId ?? currentLocalWorkspace.baseRevisionId ?? null,
            baseRevisionId: operation.baseRevisionId ?? currentLocalWorkspace.baseRevisionId ?? null,
            deletedAt: currentLocalWorkspace.baseDeletedAt ?? null,
          }
        : null;
      const merge = baseWorkspace
        ? mergeWorkspaceThreeWay(baseWorkspace, currentLocalWorkspace, remoteWorkspace)
        : null;
      const siblingOperations = await database.pendingOperations
        .where("workspaceId")
        .equals(localWorkspace.id)
        .toArray();
      const operationIds = new Set<string>();
      operationIds.add(operation.id);
      for (const sibling of siblingOperations) {
        if (isPendingStatus(sibling.status)) {
          operationIds.add(sibling.id);
          await database.pendingOperations.update(sibling.id, {
            status: "conflict",
            errorMessage: "A newer cloud version requires explicit conflict resolution.",
            lastError: null,
            nextAttemptAt: null,
          });
        }
      }
      const remoteRevisionId = remoteWorkspace.cloudRevisionId ?? null;
      const localRevisionId = isUuid(currentLocalWorkspace.state.lastOperationId)
        ? currentLocalWorkspace.state.lastOperationId
        : operation.id;
      const baseRevisionId = operation.baseRevisionId
        ?? currentLocalWorkspace.baseRevisionId
        ?? currentLocalWorkspace.cloudRevisionId
        ?? null;
      const existingRows = await database.workspaceConflicts
        .where("workspaceId")
        .equals(currentLocalWorkspace.id)
        .toArray();
      const existing = existingRows.find((candidate) =>
        candidate.remoteRevisionId === remoteRevisionId &&
        candidate.localRevisionId === localRevisionId &&
        candidate.baseRevisionId === baseRevisionId &&
        candidate.status !== "superseded",
      );
      for (const existingOperationId of existing?.operationIds ?? []) {
        operationIds.add(existingOperationId);
      }
      const conflict: WorkspaceConflictRecord = {
        id: existing?.id ?? createStableId(),
        workspaceId: currentLocalWorkspace.id,
        userId,
        baseVersion: operation.baseVersion ?? currentLocalWorkspace.cloudVersion ?? null,
        baseRevisionId,
        localVersion: currentLocalWorkspace.state.stateVersion,
        localRevisionId,
        remoteVersion: remoteWorkspace.cloudVersion ?? 0,
        remoteRevisionId,
        baseWorkspace,
        localWorkspace: currentLocalWorkspace,
        remoteWorkspace,
        changes: merge?.changes ?? [],
        localDeviceId: currentLocalWorkspace.originDeviceId,
        remoteDeviceId: remoteWorkspace.originDeviceId,
        operationIds: [...operationIds],
        status: operation.resolutionOf
          ? "unresolved"
          : existing?.status === "resolution_pending"
            ? "resolution_pending"
            : "unresolved",
        resolutionChoice: operation.resolutionOf ? null : existing?.resolutionChoice ?? null,
        resolutionOperationId: operation.resolutionOf ? null : existing?.resolutionOperationId ?? null,
        cloudRecordedAt: existing?.cloudRecordedAt ?? null,
        cloudRecordError: existing?.cloudRecordError ?? null,
        detectedAt: existing?.detectedAt ?? timestamp,
        resolvedAt: operation.resolutionOf ? null : existing?.resolvedAt ?? null,
      };
      if (!existing) {
        for (const previous of existingRows) {
          if (previous.status === "unresolved" || previous.status === "resolution_pending") {
            await database.workspaceConflicts.update(previous.id, { status: "superseded" });
          }
        }
      }
      await database.workspaceConflicts.put(conflict);
      return { conflict, isNew: !existing };
    },
  );
  await refreshLocalSyncStatus();
  await recordConflictSnapshot(saved.conflict);
  if (saved.isNew && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("statesync:conflict-detected", {
      detail: { workspaceId: saved.conflict.workspaceId },
    }));
  }
  const savedRecord = await database.workspaceConflicts.get(saved.conflict.id);
  if (
    savedRecord?.status === "unresolved" &&
    savedRecord.baseWorkspace &&
    !savedRecord.resolutionOperationId
  ) {
    const merge = mergeWorkspaceThreeWay(
      savedRecord.baseWorkspace,
      savedRecord.localWorkspace,
      savedRecord.remoteWorkspace,
    );
    if (merge.conflicts.length === 0) {
      await resolveWorkspaceConflict(savedRecord.id, "merge");
    }
  }
}

async function recordConflictSnapshot(conflict: WorkspaceConflictRecord): Promise<void> {
  if (!isSupabaseConfigured() || conflict.cloudRecordedAt) {
    return;
  }
  const database = await openLocalDatabase();
  try {
    await recordWorkspaceConflictAction(conflict);
    await database.workspaceConflicts.update(conflict.id, {
      cloudRecordedAt: nowIso(),
      cloudRecordError: null,
    });
  } catch (error) {
    const message = toErrorMessage(error);
    await database.workspaceConflicts.update(conflict.id, { cloudRecordError: message });
    useWorkspaceSyncStore.getState().setSyncState({
      status: "error",
      lastError: `Conflict snapshots could not be uploaded: ${message}`,
    });
  }
}

async function uploadUnrecordedConflicts(): Promise<string | null> {
  if (!isSupabaseConfigured()) {
    return null;
  }
  const database = await openLocalDatabase();
  const conflicts = (await database.workspaceConflicts.toArray())
    .filter((conflict) =>
      (conflict.status === "unresolved" || conflict.status === "resolution_pending") &&
      !conflict.cloudRecordedAt,
    );
  let firstFailure: string | null = null;
  for (const conflict of conflicts) {
    await recordConflictSnapshot(conflict);
    const updated = await database.workspaceConflicts.get(conflict.id);
    if (updated?.cloudRecordError) {
      firstFailure ??= updated.cloudRecordError;
    }
  }
  return firstFailure;
}

export async function receiveCloudWorkspace(workspace: Workspace): Promise<void> {
  await applyRemoteWorkspace(workspace);
}

async function applyRemoteWorkspace(remoteWorkspace: Workspace): Promise<void> {
  const database = await openLocalDatabase();
  const localWorkspace = await database.workspaces.get(remoteWorkspace.id);
  if (!localWorkspace) {
    const persisted = await persistLocalWorkspace(remoteWorkspace, {
      queueSync: false,
      recordActivity: false,
    });
    updateWorkspaceStore(persisted);
    return;
  }

  const remoteVersion = remoteWorkspace.cloudVersion ?? 0;
  const localVersion = localWorkspace.cloudVersion ?? 0;
  if (remoteVersion < localVersion) {
    return;
  }

  if (remoteVersion === localVersion) {
    if (
      localWorkspace.cloudRevisionId &&
      remoteWorkspace.cloudRevisionId &&
      localWorkspace.cloudRevisionId !== remoteWorkspace.cloudRevisionId
    ) {
      const conflictOperation = await createRevisionMismatchOperation(localWorkspace);
      await storeWorkspaceConflict(conflictOperation, localWorkspace, remoteWorkspace);
      return;
    }
    if (!localWorkspace.cloudRevisionId && remoteWorkspace.cloudRevisionId) {
      await backfillCloudRevision(localWorkspace, remoteWorkspace);
    }
    return;
  }

  const pending = await listPendingSyncOperations(remoteWorkspace.id);
  if (pending.length > 0 || localWorkspace.state.isDirty) {
    const conflictOperation = pending[0] ?? {
      id: localWorkspace.state.lastOperationId,
      userId: localWorkspace.ownerId,
      workspaceId: localWorkspace.id,
      deviceId: localWorkspace.originDeviceId,
      operationType: "upsert_workspace" as const,
      status: "queued_local" as const,
      payload: {},
      errorMessage: null,
      createdAt: localWorkspace.state.lastModifiedAt,
      appliedAt: null,
      baseVersion: localWorkspace.cloudVersion ?? null,
      baseRevisionId: localWorkspace.baseRevisionId ?? localWorkspace.cloudRevisionId ?? null,
    };
    await storeWorkspaceConflict(conflictOperation, localWorkspace, remoteWorkspace);
    return;
  }

  const persisted = await persistLocalWorkspace(remoteWorkspace, {
    queueSync: false,
    recordActivity: false,
  });
  updateWorkspaceStore(persisted);
}

async function backfillCloudRevision(
  localWorkspace: Workspace,
  remoteWorkspace: Workspace,
): Promise<void> {
  const database = await openLocalDatabase();
  const pending = await listPendingSyncOperations(localWorkspace.id);
  const hydrated = await database.transaction(
    "rw",
    [database.pendingOperations, database.workspaces],
    async () => {
      const current = await database.workspaces.get(localWorkspace.id) ?? localWorkspace;
      const canAdoptRemote = !current.state.isDirty && pending.length === 0;
      const next: Workspace = canAdoptRemote
        ? remoteWorkspace
        : {
            ...current,
            cloudVersion: remoteWorkspace.cloudVersion,
            cloudRevisionId: remoteWorkspace.cloudRevisionId,
            parentRevisionId: remoteWorkspace.parentRevisionId,
            baseRevisionId: remoteWorkspace.cloudRevisionId,
            baseName: remoteWorkspace.name,
            baseDescription: remoteWorkspace.description,
            baseDeletedAt: remoteWorkspace.deletedAt ?? null,
            baseState: remoteWorkspace.state,
          };
      await database.workspaces.put(next);
      for (const operation of pending) {
        if (
          (operation.baseVersion === remoteWorkspace.cloudVersion || operation.baseVersion == null) &&
          !operation.baseRevisionId
        ) {
          await database.pendingOperations.update(operation.id, {
            baseVersion: remoteWorkspace.cloudVersion ?? null,
            baseRevisionId: remoteWorkspace.cloudRevisionId ?? null,
            payload: {
              ...operation.payload,
              baseState: remoteWorkspace.state,
            },
          });
        }
      }
      return next;
    },
  );
  updateWorkspaceStore(hydrated);
}

async function createRevisionMismatchOperation(workspace: Workspace): Promise<SyncOperation> {
  const pending = await listPendingSyncOperations(workspace.id);
  const operation = pending[0];
  if (operation) {
    return operation;
  }
  return {
    id: isUuid(workspace.state.lastOperationId) ? workspace.state.lastOperationId : createStableId(),
    userId: workspace.ownerId,
    workspaceId: workspace.id,
    deviceId: workspace.originDeviceId,
    operationType: workspace.deletedAt ? "delete_workspace" : "upsert_workspace",
    status: "queued_local",
    payload: {},
    errorMessage: null,
    createdAt: workspace.state.lastModifiedAt,
    appliedAt: null,
    baseVersion: workspace.cloudVersion ?? null,
    baseRevisionId: workspace.cloudRevisionId ?? null,
  };
}

export async function listLocalWorkspaceConflicts(
  includeResolved = false,
): Promise<WorkspaceConflictRecord[]> {
  const database = await openLocalDatabase();
  const records = await database.workspaceConflicts.toArray();
  return records
    .filter((record) => includeResolved ||
      record.status === "unresolved" ||
      record.status === "resolution_pending",
    )
    .sort((left, right) => right.detectedAt.localeCompare(left.detectedAt));
}

export async function resolveWorkspaceConflict(
  conflictId: string,
  choice: WorkspaceConflictDecision | {
    choice: WorkspaceConflictDecision;
    workspace?: {
      name: string;
      description: string;
      state: unknown;
      deletedAt?: string | null;
    };
  },
): Promise<void> {
  const database = await openLocalDatabase();
  const request = typeof choice === "string" ? { choice } : choice;
  const conflict = await database.workspaceConflicts.get(conflictId);
  if (!conflict || (conflict.status !== "unresolved" && conflict.status !== "resolution_pending")) {
    throw new AppError("NOT_FOUND", "This synchronization conflict is no longer available.");
  }
  if (conflict.status === "resolution_pending") {
    if (conflict.resolutionChoice !== request.choice) {
      throw new AppError("VALIDATION", "A different resolution is already waiting to synchronize.");
    }
    return;
  }
  if (isSupabaseConfigured() && !conflict.cloudRecordedAt) {
    await recordConflictSnapshot(conflict);
    const savedConflict = await database.workspaceConflicts.get(conflictId);
    if (!savedConflict?.cloudRecordedAt) {
      throw new AppError("PERSISTENCE", "Conflict branches must be preserved in cloud history before resolution.");
    }
  }

  const currentLocal = await database.workspaces.get(conflict.workspaceId);
  if (!currentLocal) {
    throw new AppError("NOT_FOUND", "The local workspace version could not be found.");
  }
  const latestLocal = currentLocal;
  const merge = conflict.baseWorkspace
    ? mergeWorkspaceThreeWay(conflict.baseWorkspace, latestLocal, conflict.remoteWorkspace)
    : null;
  let selectedWorkspace: Pick<Workspace, "name" | "description" | "state" | "deletedAt">;
  if (request.choice === "keep_local") {
    selectedWorkspace = latestLocal;
  } else if (request.choice === "accept_remote") {
    selectedWorkspace = conflict.remoteWorkspace;
  } else if (request.choice === "merge") {
    if (!merge || merge.conflicts.length > 0) {
      throw new AppError("VALIDATION", "This conflict needs field-by-field manual resolution before merging.");
    }
    selectedWorkspace = merge.workspace;
  } else {
    if (!request.workspace) {
      throw new AppError("VALIDATION", "Manual resolution requires a complete workspace draft.");
    }
    const state = deserializeWorkspaceState(request.workspace.state, conflict.workspaceId);
    const name = workspaceNameSchema.safeParse(request.workspace.name);
    const description = workspaceDescriptionSchema.safeParse(request.workspace.description);
    if (!name.success || !description.success) {
      throw new AppError("VALIDATION", "Manual workspace details are invalid.");
    }
    if (
      request.workspace.deletedAt !== undefined &&
      request.workspace.deletedAt !== null &&
      !Number.isFinite(Date.parse(request.workspace.deletedAt))
    ) {
      throw new AppError("VALIDATION", "Manual deletion time must be a valid timestamp.");
    }
    selectedWorkspace = {
      ...request.workspace,
      name: name.data,
      description: description.data,
      deletedAt: request.workspace.deletedAt ?? null,
      state,
    };
  }

  const operationId = conflict.resolutionOperationId ?? createStableId();
  const reservedConflict = await database.transaction("rw", [database.workspaceConflicts], async () => {
    const current = await database.workspaceConflicts.get(conflictId);
    if (!current || current.status !== "unresolved") {
      throw new AppError("VALIDATION", "Another resolution attempt already owns this conflict.");
    }
    const reserved = {
      ...current,
      localWorkspace: latestLocal,
      localVersion: latestLocal.state.stateVersion,
      localRevisionId: latestLocal.state.lastOperationId,
      changes: merge?.changes ?? current.changes,
      status: "resolution_pending" as const,
      resolutionChoice: request.choice,
      resolutionOperationId: operationId,
      resolvedAt: null,
    };
    await database.workspaceConflicts.put(reserved);
    return reserved;
  });
  try {
    const currentTimestamp = nowIso();
    if (!isSupabaseConfigured()) {
      const persisted = await persistLocalWorkspace({
        ...latestLocal,
        ...selectedWorkspace,
        cloudVersion: conflict.remoteVersion,
        cloudRevisionId: conflict.remoteRevisionId,
        baseRevisionId: conflict.remoteRevisionId,
        baseName: conflict.remoteWorkspace.name,
        baseDescription: conflict.remoteWorkspace.description,
        baseDeletedAt: conflict.remoteWorkspace.deletedAt ?? null,
        baseState: conflict.remoteWorkspace.state,
        state: {
          ...selectedWorkspace.state,
          stateVersion: Math.max(latestLocal.state.stateVersion, conflict.remoteWorkspace.state.stateVersion) + 1,
          lastOperationId: operationId,
          capturedAt: currentTimestamp,
          lastModifiedAt: currentTimestamp,
          isDirty: false,
        },
        updatedAt: currentTimestamp,
      }, { queueSync: false, notifySync: false });
      await database.workspaceConflicts.update(conflictId, {
        status: "resolved",
        resolutionChoice: request.choice,
        resolutionOperationId: operationId,
        resolvedAt: currentTimestamp,
      });
      updateWorkspaceStore(persisted);
      await refreshLocalSyncStatus();
      return;
    }
    const state = {
      ...selectedWorkspace.state,
      stateVersion: Math.max(latestLocal.state.stateVersion, conflict.remoteWorkspace.state.stateVersion) + 1,
      lastOperationId: operationId,
      capturedAt: currentTimestamp,
      lastModifiedAt: currentTimestamp,
      isDirty: true,
    };
    const persisted = await persistLocalWorkspace({
      ...latestLocal,
      ...selectedWorkspace,
      cloudVersion: conflict.remoteVersion,
      cloudRevisionId: conflict.remoteRevisionId,
      parentRevisionId: conflict.baseRevisionId,
      baseRevisionId: conflict.remoteRevisionId,
      baseName: conflict.remoteWorkspace.name,
      baseDescription: conflict.remoteWorkspace.description,
      baseDeletedAt: conflict.remoteWorkspace.deletedAt ?? null,
      baseState: conflict.remoteWorkspace.state,
      state,
      updatedAt: currentTimestamp,
    }, { notifySync: false });
    await database.pendingOperations.update(operationId, {
      baseVersion: conflict.remoteVersion,
      baseRevisionId: conflict.remoteRevisionId,
      resolutionOf: conflict.id,
      resolutionChoice: request.choice,
    });
    await database.workspaceConflicts.update(conflictId, {
      localWorkspace: persisted,
      localVersion: persisted.state.stateVersion,
      localRevisionId: operationId,
      operationIds: [...new Set([...reservedConflict.operationIds, operationId])],
      resolvedAt: null,
    });
    updateWorkspaceStore(persisted);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("statesync:sync-queued"));
    }
  } catch (error) {
    await database.workspaceConflicts.update(conflictId, {
      status: "unresolved",
      resolutionChoice: null,
      resolutionOperationId: null,
      resolvedAt: null,
    });
    throw error;
  }
  await refreshLocalSyncStatus();
}

export async function refreshLocalSyncStatus(): Promise<{ pending: number; conflicts: number }> {
  const database = await openLocalDatabase();
  const [operations, conflicts, deviceRows] = await Promise.all([
    database.pendingOperations.toArray(),
    database.workspaceConflicts.toArray(),
    database.localDeviceMetadata.toArray(),
  ]);
  const pending = operations.filter((operation) => isPendingStatus(operation.status)).length;
  const unresolvedConflicts = conflicts.filter((conflict) =>
    conflict.status === "unresolved" || conflict.status === "resolution_pending",
  ).length;
  const userId = useSessionStore.getState().user?.id
    ?? useWorkspaceStore.getState().activeWorkspace?.ownerId
    ?? null;
  const deviceId = getStoredDeviceId(userId);
  const metadata = deviceRows.find((row) => row.deviceId === deviceId && row.userId === userId);
  useWorkspaceSyncStore.getState().setSyncState({
    status: unresolvedConflicts > 0
      ? "conflict"
      : useWorkspaceSyncStore.getState().status === "conflict"
        ? pending > 0 ? "pending" : "synced"
        : useWorkspaceSyncStore.getState().status,
    pendingCount: pending,
    unresolvedConflictCount: unresolvedConflicts,
    lastSuccessfulAt: metadata?.lastSyncAt ?? null,
  });
  return { pending, conflicts: unresolvedConflicts };
}

async function recordSuccessfulSync(): Promise<void> {
  const userId = useSessionStore.getState().user?.id
    ?? useWorkspaceStore.getState().activeWorkspace?.ownerId
    ?? null;
  const deviceId = getStoredDeviceId(userId);
  if (!deviceId) {
    return;
  }
  const timestamp = nowIso();
  const database = await openLocalDatabase();
  const metadataId = `${deviceId}:${userId ?? "local"}`;
  await database.transaction("rw", [database.localDeviceMetadata, database.devices], async () => {
    const metadata = await database.localDeviceMetadata.get(metadataId);
    if (metadata) {
      await database.localDeviceMetadata.put({ ...metadata, lastActiveAt: timestamp, lastSyncAt: timestamp });
    }
    const device = await database.devices.get(deviceId);
    if (device) {
      await database.devices.put({ ...device, lastSeenAt: timestamp, lastSyncAt: timestamp });
    }
  });
  if (userId) {
    await recordCloudDeviceSyncAction(deviceId);
  }
  useWorkspaceSyncStore.getState().setSyncState({ lastSuccessfulAt: timestamp });
}

async function markOperationFailed(operation: SyncOperation, message: string): Promise<void> {
  const database = await openLocalDatabase();
  const current = await database.pendingOperations.get(operation.id);
  if (!current || !isPendingStatus(current.status)) {
    return;
  }
  const attemptCount = (current.attemptCount ?? 0) + 1;
  const delay = Math.min(1_000 * 2 ** Math.min(attemptCount, 9), MAX_RETRY_DELAY_MS);
  await database.pendingOperations.put({
    ...current,
    status: "failed",
    errorMessage: message,
    lastError: message,
    attemptCount,
    nextAttemptAt: new Date(Date.now() + delay).toISOString(),
  });
}

function isPendingStatus(status: SyncOperation["status"]): boolean {
  return status === "queued_local" || status === "pending_remote" || status === "failed";
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function upsertWorkspaceInStore(workspaces: Workspace[], workspace: Workspace): Workspace[] {
  const index = workspaces.findIndex((item) => item.id === workspace.id);
  return index < 0
    ? [...workspaces, workspace]
    : workspaces.map((item) => item.id === workspace.id ? workspace : item);
}

function updateWorkspaceStore(workspace: Workspace): void {
  const store = useWorkspaceStore.getState();
  const workspaces = workspace.deletedAt
    ? store.workspaces.filter((item) => item.id !== workspace.id)
    : upsertWorkspaceInStore(store.workspaces, workspace);
  store.setWorkspaces(workspaces);
  if (store.activeWorkspace?.id === workspace.id) {
    store.setActiveWorkspace(workspace.deletedAt ? null : workspace);
  }
}
