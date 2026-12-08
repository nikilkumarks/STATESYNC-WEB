import Dexie, { type Table } from "dexie";
import type { Device } from "@/types/device";
import type { RecoveryEvent } from "@/types/recovery";
import type { WorkspaceSnapshot } from "@/types/snapshot";
import type { SyncOperation, WorkspaceConflictRecord } from "@/types/sync";
import type { Workspace } from "@/types/workspace";
import { createStableId } from "@/lib/ids";
import type {
  LocalDeviceMetadata,
  LocalRecoveryMetadata,
  WorkspaceStateRecord,
} from "@/types/local-persistence";
import { AppError } from "@/lib/errors";

export class StateSyncDatabase extends Dexie {
  workspaces!: Table<Workspace, string>;
  workspaceStates!: Table<WorkspaceStateRecord, string>;
  snapshots!: Table<WorkspaceSnapshot, string>;
  devices!: Table<Device, string>;
  pendingOperations!: Table<SyncOperation, string>;
  localDeviceMetadata!: Table<LocalDeviceMetadata, string>;
  recoveryEvents!: Table<RecoveryEvent, string>;
  recoveryMetadata!: Table<LocalRecoveryMetadata, string>;
  workspaceConflicts!: Table<WorkspaceConflictRecord, string>;

  constructor(name = "statesync") {
    super(name);
    this.version(1).stores({
      workspaces: "id, ownerId, updatedAt, name",
      snapshots: "id, workspaceId, ownerId, createdAt",
      devices: "id, userId, lastSeenAt",
      syncOperations: "id, workspaceId, status, createdAt, operationType",
      recoveryEvents: "id, workspaceId, snapshotId, createdAt, eventType",
    });
    this.version(2)
      .stores({
        workspaces: "id, ownerId, updatedAt, name",
        workspaceStates: "workspaceId, schemaVersion, stateVersion, updatedAt, sessionId",
        snapshots: "id, workspaceId, ownerId, createdAt, [workspaceId+createdAt]",
        devices: "id, userId, lastSeenAt",
        pendingOperations: "id, workspaceId, status, createdAt, operationType",
        localDeviceMetadata: "id, deviceId, userId, lastActiveAt",
        recoveryEvents: "id, workspaceId, snapshotId, createdAt, eventType",
        recoveryMetadata: "id, sessionId, workspaceId, stateVersion, status, lastActiveAt",
        syncOperations: null,
      })
      .upgrade(async (transaction) => {
        const oldOperations = await transaction.table("syncOperations").toArray();
        if (oldOperations.length > 0) {
          await transaction.table("pendingOperations").bulkPut(oldOperations);
        }
        const oldDevices = await transaction.table("devices").toArray();
        if (oldDevices.length > 0) {
          await transaction.table("localDeviceMetadata").bulkPut(
            oldDevices.map((device) => ({
              id: `${device.id}:${device.userId ?? "local"}`,
              deviceId: device.id,
              userId: device.userId,
              deviceName: device.name,
              deviceType: device.platform,
              userAgent: device.userAgent,
              createdAt: device.createdAt,
              lastActiveAt: device.lastSeenAt,
            })),
          );
        }
      });
    this.version(3)
      .stores({
        workspaces: "id, ownerId, updatedAt, name",
        workspaceStates: "workspaceId, schemaVersion, stateVersion, updatedAt, sessionId",
        snapshots: "id, workspaceId, ownerId, createdAt, [workspaceId+createdAt]",
        devices: "id, userId, lastSeenAt",
        pendingOperations: "id, userId, workspaceId, status, createdAt, nextAttemptAt, operationType",
        localDeviceMetadata: "id, deviceId, userId, lastActiveAt",
        recoveryEvents: "id, workspaceId, snapshotId, createdAt, eventType",
        recoveryMetadata: "id, sessionId, workspaceId, stateVersion, status, lastActiveAt",
        workspaceConflicts: "id, workspaceId, userId, status, detectedAt, remoteVersion",
      })
      .upgrade(async (transaction) => {
        const operations: SyncOperation[] = await transaction.table("pendingOperations").toArray();
        const workspaces: Workspace[] = await transaction.table("workspaces").toArray();
        const workspaceById = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
        const migratedOperations = operations.map((operation) => {
            const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operation.id)
              ? operation.id
              : createStableId();
            return {
              ...operation,
              id,
              baseVersion: operation.baseVersion ?? workspaceById.get(operation.workspaceId ?? "")?.cloudVersion ?? null,
              attemptCount: operation.attemptCount ?? 0,
              nextAttemptAt: operation.nextAttemptAt ?? operation.createdAt,
              lastError: operation.lastError ?? operation.errorMessage,
            };
          });
        await transaction.table("pendingOperations").clear();
        await transaction.table("pendingOperations").bulkPut(migratedOperations);
      });
    this.version(4)
      .stores({
        workspaces: "id, ownerId, updatedAt, name",
        workspaceStates: "workspaceId, schemaVersion, stateVersion, updatedAt, sessionId",
        snapshots: "id, workspaceId, ownerId, createdAt, [workspaceId+createdAt]",
        devices: "id, userId, lastSeenAt",
        pendingOperations: "id, userId, workspaceId, status, createdAt, nextAttemptAt, operationType",
        localDeviceMetadata: "id, deviceId, userId, lastActiveAt",
        recoveryEvents: "id, workspaceId, snapshotId, createdAt, eventType",
        recoveryMetadata: "id, sessionId, workspaceId, stateVersion, status, lastActiveAt",
        workspaceConflicts: "id, workspaceId, userId, status, detectedAt, remoteVersion",
      })
      .upgrade(async (transaction) => {
        const conflicts: Array<Record<string, unknown>> = await transaction.table("workspaceConflicts").toArray();
        const migrated = conflicts.map((record) => {
          const localWorkspace = record.localWorkspace as Workspace;
          const remoteWorkspace = record.remoteWorkspace as Workspace;
          const oldStatus = record.status;
          const status = oldStatus === "kept_local" || oldStatus === "accepted_remote"
            ? "resolved"
            : "unresolved";
          return {
            ...record,
            id: isUuid(record.id) ? record.id : createStableId(),
            baseRevisionId: record.baseRevisionId
              ?? localWorkspace.baseRevisionId
              ?? localWorkspace.cloudRevisionId
              ?? null,
            localRevisionId: record.localRevisionId
              ?? (isUuid(localWorkspace.state.lastOperationId) ? localWorkspace.state.lastOperationId : null),
            remoteRevisionId: record.remoteRevisionId ?? remoteWorkspace.cloudRevisionId ?? null,
            baseWorkspace: record.baseWorkspace ?? (
              localWorkspace.baseState
                ? {
                    ...localWorkspace,
                    name: localWorkspace.baseName ?? localWorkspace.name,
                    description: localWorkspace.baseDescription ?? localWorkspace.description,
                    state: localWorkspace.baseState,
                    deletedAt: localWorkspace.baseDeletedAt ?? null,
                  }
                : null
            ),
            changes: Array.isArray(record.changes) ? record.changes : [],
            localDeviceId: record.localDeviceId ?? localWorkspace.originDeviceId ?? null,
            remoteDeviceId: record.remoteDeviceId ?? remoteWorkspace.originDeviceId ?? null,
            status,
            resolutionChoice: oldStatus === "kept_local"
              ? "keep_local"
              : oldStatus === "accepted_remote"
                ? "accept_remote"
                : record.resolutionChoice ?? null,
            resolutionOperationId: record.resolutionOperationId ?? null,
            cloudRecordedAt: record.cloudRecordedAt ?? null,
            cloudRecordError: record.cloudRecordError ?? null,
            resolvedAt: record.resolvedAt ?? null,
          };
        });
        await transaction.table("workspaceConflicts").clear();
        if (migrated.length > 0) {
          await transaction.table("workspaceConflicts").bulkPut(migrated);
        }
      });
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

let database: StateSyncDatabase | null = null;

export function getLocalDatabase(): StateSyncDatabase {
  if (typeof window === "undefined") {
    throw new AppError("CONFIGURATION", "Browser storage is only available in a browser.");
  }
  if (!window.indexedDB) {
    throw new AppError("CONFIGURATION", "IndexedDB is unavailable in this browser.");
  }
  if (!database) {
    database = new StateSyncDatabase();
  }
  return database;
}

export async function openLocalDatabase(
  localDatabase: StateSyncDatabase = getLocalDatabase(),
): Promise<StateSyncDatabase> {
  try {
    await localDatabase.open();
    return localDatabase;
  } catch (error) {
    if (localDatabase === database && !localDatabase.isOpen()) {
      database = null;
    }
    throw toLocalPersistenceError(error, "open browser storage");
  }
}

export async function closeLocalDatabase(): Promise<void> {
  if (database) {
    await database.close();
    database = null;
  }
}

export function toLocalPersistenceError(error: unknown, operation: string): AppError {
  const cause = error instanceof Error ? error : undefined;
  const errorName = findErrorName(error);
  if (errorName === "QuotaExceededError") {
    return new AppError(
      "PERSISTENCE",
      "Browser storage is full. Remove old snapshots or free device storage and try again.",
      cause,
    );
  }
  if (errorName === "InvalidStateError" || errorName === "SecurityError") {
    return new AppError(
      "CONFIGURATION",
      "IndexedDB is unavailable or blocked by this browser.",
      cause,
    );
  }
  return new AppError("PERSISTENCE", `Could not ${operation}.`, cause);
}

function findErrorName(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current !== "object") {
      return null;
    }
    const candidate = current as {
      name?: unknown;
      cause?: unknown;
      inner?: unknown;
      originalError?: unknown;
    };
    if (typeof candidate.name === "string" && candidate.name !== "DexieError") {
      return candidate.name;
    }
    current = candidate.cause ?? candidate.inner ?? candidate.originalError;
  }
  return null;
}
