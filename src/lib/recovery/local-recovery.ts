import { AppError, isNetworkFailure, toErrorMessage } from "@/lib/errors";
import { createStableId } from "@/lib/ids";
import { getLocalDatabase, toLocalPersistenceError } from "@/lib/persistence/db";
import { saveWorkspace } from "@/lib/persistence/workspace-repository";
import { nowIso } from "@/lib/utils";
import { sanitizeRecord } from "@/utils/sanitize-state";
import type { RecoveryEvent, RecoveryService, WorkflowReconstructionSummary } from "@/types/recovery";
import type { WorkspaceSnapshot } from "@/types/snapshot";
import type { WorkspaceState } from "@/types/workspace";
import { STATE_SCHEMA_VERSION } from "@/types/state-schema";
import { isSupabaseConfigured } from "@/lib/env";
import {
  createCloudSnapshotAction,
  listCloudRecoveryEventsAction,
  listCloudSnapshotsAction,
  recordCloudRecoveryEventAction,
  restoreCloudSnapshotAction,
} from "@/app/actions/cloud-data";
import { ensureCurrentDevice } from "@/services/device-service";
import { receiveCloudWorkspace } from "@/services/sync-engine";
import {
  deserializeWorkspaceState,
  captureWorkspaceState,
} from "@/services/workspace-state";
import {
  markLocalSessionCorrupted,
  markLocalSessionRecovered,
  dispatchLocalPersistenceError,
} from "@/services/local-session";
import type { LocalRecoveryMetadata } from "@/types/local-persistence";
import type { Workspace } from "@/types/workspace";
import {
  preparePendingActionsForRecovery,
  summarizeWorkspaceReconstruction,
} from "@/services/workflow-reconstruction";
import {
  workspaceDescriptionSchema,
  workspaceNameSchema,
} from "@/lib/validation/schemas";

export async function createWorkspaceSnapshot(input: {
  workspaceId: string;
  ownerId: string | null;
  label: string;
  deviceId: string | null;
  snapshotType?: "automatic" | "manual";
  state: WorkspaceState;
}): Promise<WorkspaceSnapshot> {
  const sanitized = deserializeWorkspaceState(
    sanitizeRecord(input.state),
    input.workspaceId,
  );
  if (isSupabaseConfigured() && isBrowserOnline()) {
    let snapshot: WorkspaceSnapshot;
    try {
      const currentDevice = input.ownerId
        ? await ensureCurrentDevice(input.ownerId)
        : null;
      snapshot = await createCloudSnapshotAction({
        workspaceId: input.workspaceId,
        label: input.label,
        deviceId: currentDevice?.id ?? null,
        snapshotType: input.snapshotType ?? "manual",
        state: sanitized,
      });
    } catch (error) {
      await createLocalWorkspaceSnapshot(input, sanitized);
      throw new AppError(
        "PERSISTENCE",
        `Snapshot saved on this device, but cloud upload failed: ${toErrorMessage(error)}`,
        error,
      );
    }
    const db = getLocalDatabase();
    try {
      await db.snapshots.put(snapshot);
    } catch (error) {
      throw toLocalPersistenceError(error, "cache the recovery snapshot locally");
    }
    return snapshot;
  }

  return createLocalWorkspaceSnapshot(input, sanitized);
}

async function createLocalWorkspaceSnapshot(
  input: {
    workspaceId: string;
    ownerId: string | null;
    label: string;
    deviceId: string | null;
    snapshotType?: "automatic" | "manual";
  },
  state: WorkspaceState,
): Promise<WorkspaceSnapshot> {
  const snapshot: WorkspaceSnapshot = {
    id: createStableId(),
    workspaceId: input.workspaceId,
    ownerId: input.ownerId,
    label: input.label,
    createdAt: nowIso(),
    createdByDeviceId: input.deviceId,
    snapshotType: input.snapshotType ?? "manual",
    workspaceVersion: state.stateVersion,
    envelope: {
      schemaVersion: STATE_SCHEMA_VERSION,
      capturedAt: nowIso(),
      state,
    },
  };
  const db = getLocalDatabase();
  try {
    await db.transaction("rw", db.snapshots, db.recoveryEvents, async () => {
      await db.snapshots.add(snapshot);
      await db.recoveryEvents.add({
        id: createStableId(),
        userId: input.ownerId,
        workspaceId: input.workspaceId,
        snapshotId: snapshot.id,
        eventType: "snapshot_created",
        metadata: {
          label: input.label,
          snapshotType: snapshot.snapshotType ?? "manual",
          deviceId: input.deviceId,
          stateVersion: state.stateVersion,
        },
        createdAt: snapshot.createdAt,
      });
    });
  } catch (error) {
    throw toLocalPersistenceError(error, "save the recovery snapshot");
  }
  return snapshot;
}

function isBrowserOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine;
}

function isOfflineFailure(error: unknown): boolean {
  return !isBrowserOnline() || isNetworkFailure(error);
}

export async function listSnapshots(
  workspaceId?: string,
  ownerId: string | null = null,
): Promise<WorkspaceSnapshot[]> {
  if (isSupabaseConfigured()) {
    let cloudSnapshots: WorkspaceSnapshot[];
    try {
      cloudSnapshots = await listCloudSnapshotsAction(workspaceId);
    } catch (error) {
      if (!ownerId || !isOfflineFailure(error)) {
        throw error;
      }
      const localRows = await listLocalSnapshots(workspaceId, ownerId);
      return localRows;
    }
    const db = getLocalDatabase();
    try {
      await db.snapshots.bulkPut(cloudSnapshots);
    } catch (error) {
      throw toLocalPersistenceError(error, "cache recovery snapshots locally");
    }
    if (!ownerId) {
      return normalizeSnapshots(cloudSnapshots);
    }
    const cloudIds = new Set(cloudSnapshots.map((snapshot) => snapshot.id));
    const localOnly = (await listLocalSnapshots(workspaceId, ownerId))
      .filter((snapshot) => !cloudIds.has(snapshot.id));
    return normalizeSnapshots([...cloudSnapshots, ...localOnly]);
  }
  return listLocalSnapshots(workspaceId, null);
}

async function listLocalSnapshots(
  workspaceId?: string,
  ownerId?: string | null,
): Promise<WorkspaceSnapshot[]> {
  const table = getLocalDatabase().snapshots;
  const rows = workspaceId
    ? await table.where("workspaceId").equals(workspaceId).toArray()
    : await table.toArray();
  const workspaces = await getLocalDatabase().workspaces.toArray();
  const ownedWorkspaceIds = new Set(
    workspaces
      .filter((workspace) => ownerId === undefined || workspace.ownerId === ownerId)
      .map((workspace) => workspace.id),
  );
  const matchingRows = ownerId === undefined
    ? rows
    : rows.filter((snapshot) => ownedWorkspaceIds.has(snapshot.workspaceId));
  return normalizeSnapshots(matchingRows);
}

function normalizeSnapshots(rows: WorkspaceSnapshot[]): WorkspaceSnapshot[] {
  return rows
    .map((snapshot) => {
      const state = deserializeWorkspaceState(snapshot.envelope.state, snapshot.workspaceId);
      return {
        ...snapshot,
        snapshotType: snapshot.snapshotType
          ?? (snapshot.label.startsWith("Workflow:") ? "automatic" : "manual"),
        workspaceVersion: snapshot.workspaceVersion ?? state.stateVersion,
        envelope: {
          ...snapshot.envelope,
          schemaVersion: state.schemaVersion,
          state,
        },
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface LocalRecoveryCandidate {
  sessionId: string;
  workspaceId: string;
  lastActiveAt: string;
  workspace: Workspace;
  state: WorkspaceState;
}

export async function listLocalRecoveryCandidates(
  ownerId?: string | null,
): Promise<LocalRecoveryCandidate[]> {
  const db = getLocalDatabase();
  const interruptedRoots: LocalRecoveryMetadata[] = await db.recoveryMetadata
    .where("status")
    .equals("interrupted")
    .filter((record) => record.workspaceId === null)
    .toArray();
  const candidates: LocalRecoveryCandidate[] = [];
  for (const root of interruptedRoots) {
    const workspaceRecords = await db.recoveryMetadata
      .where("sessionId")
      .equals(root.sessionId)
      .filter((record) =>
        record.workspaceId !== null &&
        (record.status === "interrupted" || record.status === "active"),
      )
      .toArray();
    for (const record of workspaceRecords) {
      if (!record.workspaceId) {
        continue;
      }
      const [stateRecord, workspace] = await Promise.all([
        db.workspaceStates.get(record.workspaceId),
        db.workspaces.get(record.workspaceId),
      ]);
      if (
        !stateRecord ||
        !workspace ||
        stateRecord.sessionId !== record.sessionId ||
        stateRecord.stateVersion !== record.stateVersion ||
        stateRecord.lastOperationId !== record.lastOperationId ||
        (ownerId !== undefined && workspace.ownerId !== ownerId)
      ) {
        continue;
      }
      try {
        const state = deserializeWorkspaceState(stateRecord.stateJson, record.workspaceId);
        if (!state.isDirty) {
          await markLocalSessionRecovered(root.sessionId, record.workspaceId);
          continue;
        }
        candidates.push({
          sessionId: root.sessionId,
          workspaceId: record.workspaceId,
          lastActiveAt: record.lastActiveAt,
          workspace,
          state,
        });
      } catch (error) {
        await markLocalSessionCorrupted(root.sessionId, record.workspaceId);
        dispatchLocalPersistenceError(
          error instanceof AppError
            ? error
            : new AppError("VALIDATION", "An interrupted workspace state is corrupted.", error),
        );
      }
    }
  }
  return candidates.sort((left, right) => right.lastActiveAt.localeCompare(left.lastActiveAt));
}

export const recoveryService: RecoveryService = {
  async record(event) {
    if (isSupabaseConfigured()) {
      return recordCloudRecoveryEventAction({
        workspaceId: event.workspaceId,
        snapshotId: event.snapshotId,
        eventType: event.eventType,
        metadata: event.metadata,
      });
    }
    const row: RecoveryEvent = {
      id: event.id ?? createStableId(),
      userId: event.userId,
      workspaceId: event.workspaceId,
      snapshotId: event.snapshotId,
      eventType: event.eventType,
      metadata: event.metadata,
      createdAt: nowIso(),
    };
    await getLocalDatabase().recoveryEvents.put(row);
    return row;
  },

  async listForWorkspace(workspaceId) {
    if (isSupabaseConfigured()) {
      try {
        return await listCloudRecoveryEventsAction(workspaceId);
      } catch (error) {
        if (!isOfflineFailure(error)) {
          throw error;
        }
        return getLocalDatabase().recoveryEvents
          .where("workspaceId")
          .equals(workspaceId)
          .toArray();
      }
    }
    const rows = await getLocalDatabase()
      .recoveryEvents.where("workspaceId")
      .equals(workspaceId)
      .toArray();
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  async restoreSnapshot(snapshotId, expected) {
    if (isSupabaseConfigured() && isBrowserOnline()) {
      if (expected?.cloudVersion === undefined || expected.cloudVersion === null) {
        throw new AppError(
          "CONFLICT",
          "The current cloud version is unknown. Reload the workspace before restoring this snapshot.",
        );
      }
      try {
        const cloudWorkspace = await restoreCloudSnapshotAction(snapshotId, expected.cloudVersion);
        const pendingActions = preparePendingActionsForRecovery(cloudWorkspace.state.pendingActions);
        const state = captureWorkspaceState(cloudWorkspace.state, { pendingActions });
        const restoredWorkspace = {
          ...cloudWorkspace,
          state: state === cloudWorkspace.state ? state : { ...state, isDirty: true },
        };
        await receiveCloudWorkspace(restoredWorkspace);
        const locallyRestored = await getLocalDatabase().workspaces.get(cloudWorkspace.id)
          ?? restoredWorkspace;
        const cachedSnapshot = await getLocalDatabase().snapshots.get(snapshotId);
        return {
          restored: true,
          workspaceId: cloudWorkspace.id,
          workspace: locallyRestored,
          summary: summarizeWorkspaceReconstruction(
            locallyRestored,
            locallyRestored.state,
            cachedSnapshot?.envelope.state.stateVersion ?? cloudWorkspace.state.stateVersion,
          ),
        };
      } catch (error) {
        if (!isOfflineFailure(error)) {
          throw error;
        }
      }
    }
    return restoreLocalWorkspaceSnapshot(snapshotId, expected);
  },
};

async function restoreLocalWorkspaceSnapshot(
  snapshotId: string,
  expected?: {
    stateVersion: number;
    lastOperationId: string;
    ownerId?: string | null;
  },
): Promise<{
  restored: true;
  workspaceId: string;
  workspace: Workspace;
  summary: WorkflowReconstructionSummary;
}> {
  const db = getLocalDatabase();
  const snapshot = await db.snapshots.get(snapshotId);
  if (!snapshot) {
    throw new AppError("NOT_FOUND", "Snapshot was not found locally.");
  }
  const workspace = await db.workspaces.get(snapshot.workspaceId);
  if (!workspace) {
    throw new AppError(
      "NOT_FOUND",
      "The workspace for this snapshot is not present on this device.",
    );
  }
  if (
    (expected?.ownerId !== undefined && workspace.ownerId !== expected.ownerId) ||
    (snapshot.ownerId !== workspace.ownerId)
  ) {
    throw new AppError("NOT_FOUND", "This snapshot is not available for the current workspace owner.");
  }
  if (
    expected &&
    (workspace.state.stateVersion !== expected.stateVersion ||
      workspace.state.lastOperationId !== expected.lastOperationId)
  ) {
    throw new AppError(
      "CONFLICT",
      "Workspace changed after the recovery preview. Reload the latest state before restoring.",
    );
  }
  const snapshotState = deserializeWorkspaceState(snapshot.envelope.state, workspace.id);
  const timestamp = nowIso();
  const pendingActions = preparePendingActionsForRecovery(snapshotState.pendingActions);
  const savedDashboard = snapshotState.formValues.workspace;
  const restoredName = typeof savedDashboard?.name === "string"
    ? workspaceNameSchema.safeParse(savedDashboard.name)
    : null;
  const restoredDescription = typeof savedDashboard?.description === "string"
    ? workspaceDescriptionSchema.safeParse(savedDashboard.description)
    : null;
  if (restoredName && !restoredName.success) {
    throw new AppError("VALIDATION", "Snapshot dashboard title is invalid.");
  }
  if (restoredDescription && !restoredDescription.success) {
    throw new AppError("VALIDATION", "Snapshot dashboard description is invalid.");
  }
  const restoredState: WorkspaceState = {
    ...snapshotState,
    pendingActions,
    stateVersion: Math.max(workspace.state.stateVersion, snapshotState.stateVersion) + 1,
    capturedAt: timestamp,
    lastModifiedAt: timestamp,
    lastOperationId: createStableId(),
    isDirty: true,
  };
  const restoredWorkspace = await saveWorkspace({
    ...workspace,
    name: restoredName?.success ? restoredName.data : workspace.name,
    description: restoredDescription?.success ? restoredDescription.data : workspace.description,
    state: restoredState,
  }, {
    expectedCurrentState: {
      stateVersion: workspace.state.stateVersion,
      lastOperationId: workspace.state.lastOperationId,
    },
  });
  await db.recoveryEvents.put({
    id: createStableId(),
    userId: snapshot.ownerId,
    workspaceId: snapshot.workspaceId,
    snapshotId: snapshot.id,
    eventType: "snapshot_restored",
    metadata: { label: snapshot.label },
    createdAt: timestamp,
  });
  return {
    restored: true,
    workspaceId: snapshot.workspaceId,
    workspace: restoredWorkspace,
    summary: summarizeWorkspaceReconstruction(
      restoredWorkspace,
      restoredWorkspace.state,
      snapshotState.stateVersion,
    ),
  };
}
