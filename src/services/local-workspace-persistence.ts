import { AppError } from "@/lib/errors";
import { createStableId } from "@/lib/ids";
import {
  getLocalDatabase,
  openLocalDatabase,
  toLocalPersistenceError,
  type StateSyncDatabase,
} from "@/lib/persistence/db";
import { getAppPreferences } from "@/lib/preferences";
import { isSupabaseConfigured } from "@/lib/env";
import { nowIso } from "@/lib/utils";
import { deserializeWorkspaceState, serializeWorkspaceState } from "@/services/workspace-state";
import {
  dispatchLocalPersistenceError,
  getCurrentLocalSessionId,
} from "@/services/local-session";
import { STATE_SCHEMA_VERSION } from "@/types/state-schema";
import type { LocalRecoveryMetadata, WorkspaceStateRecord } from "@/types/local-persistence";
import type { Workspace, WorkspaceState } from "@/types/workspace";
import type { WorkspaceSnapshot } from "@/types/snapshot";
import type { RecoveryEvent } from "@/types/recovery";

const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_MAX_SNAPSHOTS = 50;
const PERIODIC_SNAPSHOT_INTERVAL_MS = 15 * 60 * 1000;
let retentionPreferenceWarningShown = false;

export interface SnapshotCleanupOptions {
  retentionDays?: number;
  maxSnapshotsPerWorkspace?: number;
}

export interface PersistLocalWorkspaceOptions extends SnapshotCleanupOptions {
  queueSync?: boolean;
  notifySync?: boolean;
  recordActivity?: boolean;
  expectedCurrentState?: Pick<WorkspaceState, "stateVersion" | "lastOperationId">;
}

export async function persistLocalWorkspace(
  workspace: Workspace,
  options: PersistLocalWorkspaceOptions = {},
): Promise<Workspace> {
  const state = deserializeWorkspaceState(workspace.state, workspace.id);
  serializeWorkspaceState(state, workspace.id);
  const database = await openLocalDatabase();
  const savedAt = nowIso();
  const sessionId = getCurrentLocalSessionId();
  const nextWorkspace: Workspace = {
    ...workspace,
    schemaVersion: STATE_SCHEMA_VERSION,
    updatedAt: workspace.updatedAt || savedAt,
    state,
  };
  const retention = resolveCleanupOptions(options);

  try {
    const saved = await persistWithinTransaction(
      database,
      nextWorkspace,
      sessionId,
      savedAt,
      retention,
      options.queueSync !== false,
      options.expectedCurrentState,
      options.recordActivity !== false,
    );
    if (
      options.notifySync !== false &&
      isSupabaseConfigured() &&
      saved.ownerId &&
      saved.state.isDirty &&
      typeof window !== "undefined"
    ) {
      window.dispatchEvent(new CustomEvent("statesync:sync-queued"));
    }
    return saved;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw toLocalPersistenceError(error, "persist workspace data");
  }
}

async function persistWithinTransaction(
  database: StateSyncDatabase,
  workspace: Workspace,
  sessionId: string | null,
  savedAt: string,
  retention: Required<SnapshotCleanupOptions>,
  queueSync: boolean,
  expectedCurrentState?: PersistLocalWorkspaceOptions["expectedCurrentState"],
  recordActivity = true,
): Promise<Workspace> {
  return database.transaction(
    "rw",
    [
      database.workspaces,
      database.workspaceStates,
      database.snapshots,
      database.recoveryEvents,
      database.recoveryMetadata,
      database.pendingOperations,
    ],
    async () => {
      const currentRecord = await database.workspaceStates.get(workspace.id);
      const currentWorkspace = await database.workspaces.get(workspace.id);
      if (expectedCurrentState) {
        const currentVersion = currentRecord?.stateVersion ?? currentWorkspace?.state.stateVersion;
        const currentOperationId = currentRecord?.lastOperationId ?? currentWorkspace?.state.lastOperationId;
        if (
          currentVersion !== expectedCurrentState.stateVersion ||
          currentOperationId !== expectedCurrentState.lastOperationId
        ) {
          throw new AppError(
            "CONFLICT",
            "Workspace changed after the recovery preview. Reload the latest state before restoring.",
          );
        }
      }
      const currentState = currentRecord
        ? deserializeWorkspaceState(currentRecord.stateJson, workspace.id)
        : currentWorkspace
          ? deserializeWorkspaceState(currentWorkspace.state, workspace.id)
          : null;
      const baseRevisionState = workspace.baseState
        ? deserializeWorkspaceState(workspace.baseState, workspace.id)
        : currentWorkspace?.baseState
          ? deserializeWorkspaceState(currentWorkspace.baseState, workspace.id)
          : !workspace.state.isDirty
            ? workspace.state
            : undefined;
      const newerCloudVersion = workspace.cloudVersion !== undefined &&
        workspace.cloudVersion !== null &&
        workspace.cloudVersion > (currentWorkspace?.cloudVersion ?? 0);
      const workspaceMetadataChanged = Boolean(
        currentWorkspace &&
        (workspace.name !== currentWorkspace.name || workspace.description !== currentWorkspace.description),
      );
      const sameOperation = Boolean(
        currentRecord &&
        !workspaceMetadataChanged &&
        workspace.state.stateVersion === currentRecord.stateVersion &&
        workspace.state.lastOperationId === currentRecord.lastOperationId,
      );
      const incomingIsOlder = currentRecord && !newerCloudVersion && (
        workspace.state.stateVersion < currentRecord.stateVersion ||
        (workspace.state.stateVersion === currentRecord.stateVersion &&
          workspace.state.lastModifiedAt <= currentRecord.lastModifiedAt &&
          workspace.state.lastOperationId !== currentRecord.lastOperationId)
      );
      const baseState = incomingIsOlder && currentState ? currentState : workspace.state;
      const shouldQueueCloudChange = Boolean(
        queueSync &&
        isSupabaseConfigured() &&
        workspace.ownerId &&
        !incomingIsOlder &&
        (baseState.isDirty || workspaceMetadataChanged),
      );
      const effectiveState = shouldQueueCloudChange && (!baseState.isDirty || workspaceMetadataChanged)
        ? {
            ...baseState,
            stateVersion: baseState.stateVersion + 1,
            capturedAt: savedAt,
            lastModifiedAt: savedAt,
            lastOperationId: createStableId(),
            isDirty: true,
          }
        : baseState;
      const effectiveStateJson = incomingIsOlder && currentRecord
        ? currentRecord.stateJson
        : serializeWorkspaceState(effectiveState, workspace.id);
      const effectiveWorkspace: Workspace = incomingIsOlder && currentWorkspace
        ? currentWorkspace
        : {
            ...workspace,
            cloudRevisionId: workspace.cloudRevisionId ?? currentWorkspace?.cloudRevisionId ?? null,
            parentRevisionId: workspace.parentRevisionId ?? currentWorkspace?.parentRevisionId ?? null,
            baseRevisionId: workspace.baseRevisionId
              ?? currentWorkspace?.baseRevisionId
              ?? currentWorkspace?.cloudRevisionId
              ?? null,
            baseName: workspace.baseName ?? currentWorkspace?.baseName
              ?? (!workspace.state.isDirty ? workspace.name : undefined),
            baseDescription: workspace.baseDescription ?? currentWorkspace?.baseDescription
              ?? (!workspace.state.isDirty ? workspace.description : undefined),
            baseDeletedAt: workspace.baseDeletedAt ?? currentWorkspace?.baseDeletedAt
              ?? (!workspace.state.isDirty ? workspace.deletedAt ?? null : null),
            baseState: baseRevisionState,
            updatedAt: maxTimestamp(workspace.updatedAt, currentWorkspace?.updatedAt),
            state: effectiveState,
          };
      const stateRecord: WorkspaceStateRecord = {
        workspaceId: workspace.id,
        schemaVersion: effectiveState.schemaVersion,
        stateVersion: effectiveState.stateVersion,
        stateJson: effectiveStateJson,
        capturedAt: effectiveState.capturedAt,
        lastModifiedAt: effectiveState.lastModifiedAt,
        lastOperationId: effectiveState.lastOperationId,
        sessionId: incomingIsOlder || sameOperation ? currentRecord?.sessionId ?? null : sessionId,
        updatedAt: incomingIsOlder || sameOperation ? currentRecord?.updatedAt ?? savedAt : savedAt,
      };

      await database.workspaces.put(effectiveWorkspace);
      if ((!incomingIsOlder && !sameOperation) || !currentRecord || effectiveStateJson !== currentRecord.stateJson) {
        await database.workspaceStates.put(stateRecord);
      }

      if (recordActivity && !incomingIsOlder && !sameOperation) {
        const event: RecoveryEvent = {
          id: createStableId(),
          userId: effectiveWorkspace.ownerId,
          workspaceId: effectiveWorkspace.id,
          snapshotId: null,
          eventType: "state_captured",
          metadata: {
            deviceId: effectiveWorkspace.originDeviceId,
            stateVersion: effectiveState.stateVersion,
            operationId: effectiveState.lastOperationId,
          },
          createdAt: savedAt,
        };
        await database.recoveryEvents.add(event);
      }

      if (
        isSupabaseConfigured() &&
        effectiveWorkspace.ownerId &&
        effectiveState.isDirty &&
        !incomingIsOlder
      ) {
        const operationId = effectiveState.lastOperationId;
        const existingOperation = await database.pendingOperations.get(operationId);
        if (!existingOperation) {
          await database.pendingOperations.add({
            id: operationId,
            userId: effectiveWorkspace.ownerId,
            workspaceId: effectiveWorkspace.id,
            deviceId: effectiveWorkspace.originDeviceId,
            operationType: effectiveWorkspace.deletedAt ? "delete_workspace" : "upsert_workspace",
            status: "queued_local",
            payload: {
              name: effectiveWorkspace.name,
              description: effectiveWorkspace.description,
              state: JSON.parse(effectiveStateJson) as WorkspaceState,
              deletedAt: effectiveWorkspace.deletedAt ?? null,
              baseState: effectiveWorkspace.baseState ?? null,
            },
            errorMessage: null,
            createdAt: effectiveState.lastModifiedAt,
            appliedAt: null,
            baseVersion: effectiveWorkspace.cloudVersion ?? null,
            baseRevisionId: effectiveWorkspace.baseRevisionId ?? effectiveWorkspace.cloudRevisionId ?? null,
            attemptCount: 0,
            nextAttemptAt: savedAt,
            lastError: null,
          });
        }
      }

      if (sessionId && !incomingIsOlder && !sameOperation) {
        await recordWorkspaceRecoveryMetadata(database, effectiveState, sessionId);
      }

      if (!incomingIsOlder && !sameOperation && shouldCreateSnapshot(currentState, effectiveState, await latestWorkspaceSnapshot(database, workspace.id), savedAt)) {
        const snapshot = createAutomaticSnapshot(effectiveWorkspace, savedAt);
        await database.snapshots.add(snapshot);
        await database.recoveryEvents.add({
          id: createStableId(),
          userId: effectiveWorkspace.ownerId,
          workspaceId: effectiveWorkspace.id,
          snapshotId: snapshot.id,
          eventType: "snapshot_created",
          metadata: {
            label: snapshot.label,
            snapshotType: "automatic",
            deviceId: snapshot.createdByDeviceId,
            stateVersion: snapshot.envelope.state.stateVersion,
          },
          createdAt: savedAt,
        });
      }

      await cleanupWorkspaceSnapshots(database, workspace.id, retention);
      return effectiveWorkspace;
    },
  );
}

function shouldCreateSnapshot(
  previousState: WorkspaceState | null,
  currentState: WorkspaceState,
  latestSnapshot: WorkspaceSnapshot | undefined,
  savedAt: string,
): boolean {
  if (!latestSnapshot || !previousState) {
    return true;
  }
  if (latestSnapshot.envelope.state.lastOperationId === currentState.lastOperationId) {
    return false;
  }
  const milestoneChanged =
    previousState.workflowStage !== currentState.workflowStage ||
    previousState.completedSteps.length !== currentState.completedSteps.length;
  const lastSnapshotAt = new Date(latestSnapshot.createdAt).getTime();
  const currentTime = new Date(savedAt).getTime();
  const periodicDue = Number.isFinite(lastSnapshotAt) &&
    currentTime - lastSnapshotAt >= PERIODIC_SNAPSHOT_INTERVAL_MS;
  return milestoneChanged || periodicDue;
}

function createAutomaticSnapshot(workspace: Workspace, createdAt: string): WorkspaceSnapshot {
  const milestoneLabel = `Workflow: ${workspace.state.workflowStage.replaceAll("_", " ")}`;
  return {
    id: createStableId(),
    workspaceId: workspace.id,
    ownerId: workspace.ownerId,
    label: milestoneLabel,
    createdAt,
    createdByDeviceId: workspace.originDeviceId,
    snapshotType: "automatic",
    workspaceVersion: workspace.cloudVersion ?? workspace.state.stateVersion,
    envelope: {
      schemaVersion: workspace.state.schemaVersion,
      capturedAt: workspace.state.capturedAt,
      state: workspace.state,
    },
  };
}

async function latestWorkspaceSnapshot(
  database: StateSyncDatabase,
  workspaceId: string,
): Promise<WorkspaceSnapshot | undefined> {
  const rows = await database.snapshots.where("workspaceId").equals(workspaceId).toArray();
  return rows.sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

async function recordWorkspaceRecoveryMetadata(
  database: StateSyncDatabase,
  state: WorkspaceState,
  sessionId: string,
): Promise<void> {
  const id = `${sessionId}:${state.workspaceId}`;
  const existing = await database.recoveryMetadata.get(id);
  const record: LocalRecoveryMetadata = {
    id,
    sessionId,
    workspaceId: state.workspaceId,
    stateVersion: state.stateVersion,
    lastOperationId: state.lastOperationId,
    status: "active",
    startedAt: existing?.startedAt ?? state.lastModifiedAt,
    lastActiveAt: state.lastModifiedAt,
    endedAt: null,
  };
  await database.recoveryMetadata.put(record);
}

function resolveCleanupOptions(options: SnapshotCleanupOptions): Required<SnapshotCleanupOptions> {
  let preferenceDays = DEFAULT_RETENTION_DAYS;
  if (options.retentionDays === undefined && typeof window !== "undefined") {
    try {
      preferenceDays = getAppPreferences().snapshotRetentionDays;
    } catch (error) {
      if (!retentionPreferenceWarningShown) {
        retentionPreferenceWarningShown = true;
        dispatchLocalPersistenceError(new AppError(
          "CONFIGURATION",
          "Snapshot retention settings are unavailable; using the 30-day default.",
          error,
        ));
      }
    }
  }
  const retentionDays = options.retentionDays ?? preferenceDays;
  const maxSnapshotsPerWorkspace = options.maxSnapshotsPerWorkspace ?? DEFAULT_MAX_SNAPSHOTS;
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new AppError("VALIDATION", "Snapshot retention must be between 1 and 3650 days.");
  }
  if (!Number.isInteger(maxSnapshotsPerWorkspace) || maxSnapshotsPerWorkspace < 1) {
    throw new AppError("VALIDATION", "Snapshot retention must keep at least one snapshot.");
  }
  return { retentionDays, maxSnapshotsPerWorkspace };
}

async function cleanupWorkspaceSnapshots(
  database: StateSyncDatabase,
  workspaceId: string,
  options: Required<SnapshotCleanupOptions>,
): Promise<void> {
  const rows = await database.snapshots.where("workspaceId").equals(workspaceId).toArray();
  const sorted = rows.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const cutoff = Date.now() - options.retentionDays * 24 * 60 * 60 * 1000;
  const staleIds = sorted
    .slice(1)
    .filter((snapshot, index) =>
      new Date(snapshot.createdAt).getTime() < cutoff ||
      index + 1 >= options.maxSnapshotsPerWorkspace,
    )
    .map((snapshot) => snapshot.id);
  if (staleIds.length > 0) {
    await database.snapshots.bulkDelete(staleIds);
  }
}

export async function cleanupLocalSnapshots(
  options: SnapshotCleanupOptions = {},
): Promise<number> {
  const retention = resolveCleanupOptions(options);
  const database = await openLocalDatabase();
  try {
    return await database.transaction("rw", [database.snapshots], async () => {
      const rows = await database.snapshots.toArray();
      const workspaceIds = new Set(rows.map((snapshot) => snapshot.workspaceId));
      let removedCount = 0;
      for (const workspaceId of workspaceIds) {
        const before = await database.snapshots.where("workspaceId").equals(workspaceId).count();
        await cleanupWorkspaceSnapshots(database, workspaceId, retention);
        const after = await database.snapshots.where("workspaceId").equals(workspaceId).count();
        removedCount += before - after;
      }
      return removedCount;
    });
  } catch (error) {
    throw toLocalPersistenceError(error, "clean up local snapshots");
  }
}

export async function getLocalStorageUsage(): Promise<{
  usage: number | null;
  quota: number | null;
  usagePercent: number | null;
}> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
    return { usage: null, quota: null, usagePercent: null };
  }
  const estimate = await navigator.storage.estimate();
  const usage = estimate.usage ?? null;
  const quota = estimate.quota ?? null;
  return {
    usage,
    quota,
    usagePercent: usage !== null && quota ? Math.min(100, (usage / quota) * 100) : null,
  };
}

function maxTimestamp(value: string, previous: string | undefined): string {
  return previous && previous > value ? previous : value;
}

export async function readLocalWorkspaceStateRecord(
  workspaceId: string,
  database: StateSyncDatabase = getLocalDatabase(),
): Promise<WorkspaceStateRecord | undefined> {
  const opened = await openLocalDatabase(database);
  return opened.workspaceStates.get(workspaceId);
}
