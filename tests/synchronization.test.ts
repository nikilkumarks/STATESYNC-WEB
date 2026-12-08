import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { closeLocalDatabase, getLocalDatabase } from "@/lib/persistence/db";
import { deleteWorkspace } from "@/lib/persistence/workspace-repository";
import { captureWorkspaceState } from "@/services/workspace-state";
import { persistLocalWorkspace } from "@/services/local-workspace-persistence";
import {
  receiveCloudWorkspace,
  resolveWorkspaceConflict,
  synchronizePendingOperations,
} from "@/services/sync-engine";
import { mergeWorkspaceThreeWay } from "@/services/workspace-merge";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceSyncStore } from "@/stores/sync-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import type { Workspace } from "@/types/workspace";

const cloudActions = vi.hoisted(() => ({
  applyCloudSyncOperationAction: vi.fn(),
  listCloudWorkspacesAction: vi.fn(),
  recordWorkspaceConflictAction: vi.fn(),
  recordCloudDeviceSyncAction: vi.fn(),
}));

vi.mock("@/app/actions/cloud-data", () => cloudActions);

const userId = "00000000-0000-4000-8000-000000000201";
const baseRevisionId = "00000000-0000-4000-8000-000000000203";

function revisionId(version: number): string {
  return `00000000-0000-4000-8000-${String(200 + version).padStart(12, "0")}`;
}

function makeWorkspace(): Workspace {
  const id = "00000000-0000-4000-8000-000000000202";
  const initial = createDefaultWorkspaceState(id);
  const baseState = initial;
  const state = captureWorkspaceState(initial, {
    unsavedContent: { document: "Offline draft" },
  });
  const timestamp = new Date().toISOString();
  return {
    id,
    ownerId: userId,
    name: "Sync test",
    description: "Cross-device test",
    schemaVersion: 2,
    state,
    createdAt: timestamp,
    updatedAt: timestamp,
    originDeviceId: null,
    cloudVersion: 1,
    cloudRevisionId: baseRevisionId,
    baseRevisionId,
    baseName: "Sync test",
    baseDescription: "Cross-device test",
    baseDeletedAt: null,
    baseState,
  };
}

function makeRemoteWorkspace(workspace: Workspace, version: number, content = "Offline draft"): Workspace {
  return {
    ...workspace,
    cloudVersion: version,
    cloudRevisionId: revisionId(version),
    parentRevisionId: workspace.cloudRevisionId ?? null,
    baseRevisionId: revisionId(version),
    baseName: workspace.name,
    baseDescription: workspace.description,
    baseDeletedAt: null,
    baseState: {
      ...workspace.state,
      isDirty: false,
      unsavedContent: { document: content },
    },
    state: {
      ...workspace.state,
      isDirty: false,
      unsavedContent: { document: content },
    },
  };
}

async function deleteDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("statesync");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not delete test database."));
    request.onblocked = () => reject(new Error("Test database deletion was blocked."));
  });
}

beforeEach(async () => {
  await closeLocalDatabase();
  await deleteDatabase();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.clearAllMocks();
  cloudActions.listCloudWorkspacesAction.mockResolvedValue([]);
  cloudActions.recordWorkspaceConflictAction.mockResolvedValue(undefined);
  cloudActions.recordCloudDeviceSyncAction.mockResolvedValue(undefined);
  useSessionStore.getState().setUser({
    id: userId,
    email: "sync@example.test",
    displayName: "Sync Tester",
    avatarUrl: null,
    createdAt: new Date().toISOString(),
  });
  useWorkspaceStore.getState().setWorkspaces([]);
  useWorkspaceStore.getState().setActiveWorkspace(null);
  useWorkspaceSyncStore.setState({
    status: "synced",
    realtimeStatus: "disconnected",
    pendingCount: 0,
    unresolvedConflictCount: 0,
    lastSuccessfulAt: null,
    lastError: null,
    remoteUpdatesAvailable: false,
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeLocalDatabase();
});

describe("cross-device workspace synchronization", () => {
  it("retries a failed upload with the same stable operation ID", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    await persistLocalWorkspace(workspace);
    const queued = await getLocalDatabase().pendingOperations.toArray();
    expect(queued).toHaveLength(1);
    const operation = queued[0];
    if (!operation) {
      throw new Error("Expected a queued workspace operation.");
    }

    cloudActions.applyCloudSyncOperationAction
      .mockRejectedValueOnce(new Error("Temporary network failure"))
      .mockResolvedValueOnce({
        status: "applied",
        operationId: operation.id,
        operationVersion: 2,
        workspace: makeRemoteWorkspace(workspace, 2),
      });

    const first = await synchronizePendingOperations({ force: true });
    const failed = await getLocalDatabase().pendingOperations.get(operation.id);
    expect(first.status).toBe("error");
    expect(failed?.status).toBe("failed");
    expect(failed?.attemptCount).toBe(1);
    expect(new Date(failed?.nextAttemptAt ?? "").getTime()).toBeGreaterThan(Date.now());

    await synchronizePendingOperations({ force: true });
    const applied = await getLocalDatabase().pendingOperations.get(operation.id);
    const operationIds = cloudActions.applyCloudSyncOperationAction.mock.calls.flatMap(([input]) =>
      input ? [input.operationId] : [],
    );
    expect(operationIds).toEqual([operation.id, operation.id]);
    expect(applied?.status).toBe("applied");
    expect((await getLocalDatabase().workspaces.get(workspace.id))?.cloudVersion).toBe(2);
    await synchronizePendingOperations({ force: true });
    expect(cloudActions.applyCloudSyncOperationAction).toHaveBeenCalledTimes(2);
  });

  it("retains both versions and marks queued operations conflicted on a cloud version mismatch", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const queued = await getLocalDatabase().pendingOperations.toArray();
    const operation = queued[0];
    if (!operation) {
      throw new Error("Expected a queued workspace operation.");
    }
    const remoteWorkspace = makeRemoteWorkspace(workspace, 2, "Cloud draft");
    cloudActions.applyCloudSyncOperationAction.mockResolvedValue({
      status: "conflict",
      operationId: operation.id,
      operationVersion: null,
      workspace: remoteWorkspace,
    });
    cloudActions.listCloudWorkspacesAction
      .mockResolvedValueOnce([])
      .mockResolvedValue([remoteWorkspace]);

    const result = await synchronizePendingOperations({ force: true });
    const local = await getLocalDatabase().workspaces.get(workspace.id);
    const pendingOperation = await getLocalDatabase().pendingOperations.get(operation.id);
    const conflicts = await getLocalDatabase().workspaceConflicts.toArray();
    const conflict = conflicts[0];
    if (!conflict) {
      throw new Error("Expected a persisted workspace conflict.");
    }

    expect(result.status).toBe("conflict");
    expect(useWorkspaceSyncStore.getState().status).toBe("conflict");
    expect(pendingOperation?.status).toBe("conflict");
    expect(local?.state.unsavedContent.document).toBe("Offline draft");
    expect(conflicts).toHaveLength(1);
    expect(conflict.remoteWorkspace.state.unsavedContent.document).toBe("Cloud draft");
    expect(cloudActions.applyCloudSyncOperationAction.mock.calls[0]?.[0]?.baseVersion).toBe(1);

    await resolveWorkspaceConflict(conflict.id, "keep_local");
    const resolved = await getLocalDatabase().workspaces.get(workspace.id);
    const operationsAfterResolution = await getLocalDatabase().pendingOperations.toArray();
    const replacement = operationsAfterResolution.find((item) => item.status === "queued_local");
    expect(resolved?.cloudVersion).toBe(2);
    expect(resolved?.state.unsavedContent.document).toBe("Offline draft");
    expect(resolved?.state.isDirty).toBe(true);
    expect(replacement?.baseVersion).toBe(2);
    const queuedConflict = await getLocalDatabase().workspaceConflicts.get(conflict.id);
    expect(queuedConflict?.status).toBe("resolution_pending");
    expect(queuedConflict?.resolutionChoice).toBe("keep_local");

    cloudActions.applyCloudSyncOperationAction.mockResolvedValueOnce({
      status: "applied",
      operationId: replacement?.id,
      operationVersion: 3,
      workspace: makeRemoteWorkspace(resolved as Workspace, 3, "Offline draft"),
    });
    await synchronizePendingOperations({ force: true });
    expect((await getLocalDatabase().workspaceConflicts.get(conflict.id))?.status).toBe("resolved");
  });

  it("automatically merges independent fields and queues a revision-checked resolution", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const remoteWorkspace = makeRemoteWorkspace(workspace, 2, "Offline draft");
    remoteWorkspace.state = {
      ...remoteWorkspace.state,
      filters: { ...remoteWorkspace.state.filters, query: "cloud filter" },
    };
    const operation = (await getLocalDatabase().pendingOperations.toArray())[0];
    if (!operation) {
      throw new Error("Expected a queued workspace operation.");
    }
    cloudActions.applyCloudSyncOperationAction.mockImplementation(async (input) => ({
      status: "applied",
      operationId: input.operationId,
      operationVersion: 3,
      workspace: {
        ...remoteWorkspace,
        cloudVersion: 3,
        cloudRevisionId: input.operationId,
        parentRevisionId: remoteWorkspace.cloudRevisionId ?? null,
        baseRevisionId: input.operationId,
        baseState: input.state,
        state: { ...input.state, isDirty: false },
      },
    }));
    cloudActions.listCloudWorkspacesAction.mockResolvedValue([remoteWorkspace]);

    const result = await synchronizePendingOperations({ force: true });

    const local = await getLocalDatabase().workspaces.get(workspace.id);
    const conflict = (await getLocalDatabase().workspaceConflicts.toArray())[0];
    const resolution = (await getLocalDatabase().pendingOperations.toArray())
      .find((item) => item.resolutionOf === conflict?.id);
    expect(result.status).toBe("synced");
    expect(local?.state.unsavedContent.document).toBe("Offline draft");
    expect(local?.state.filters.query).toBe("cloud filter");
    expect(conflict?.status).toBe("resolved");
    expect(conflict?.resolutionChoice).toBe("merge");
    expect(resolution?.baseRevisionId).toBe(remoteWorkspace.cloudRevisionId);
    expect(resolution?.status).toBe("applied");
  });

  it("does not apply an older cloud version over a newer local version", async () => {
    const workspace = { ...makeWorkspace(), cloudVersion: 4 };
    await persistLocalWorkspace(workspace);
    const older = makeRemoteWorkspace(workspace, 3, "Stale cloud data");
    await receiveCloudWorkspace(older);

    expect((await getLocalDatabase().workspaces.get(workspace.id))?.state.unsavedContent.document)
      .toBe("Offline draft");
  });

  it("persists a cloud deletion as a versioned tombstone without dropping local content", async () => {
    const workspace = makeWorkspace();
    window.localStorage.setItem("statesync.preferences", JSON.stringify({
      autoSave: false,
      snapshotOnSave: false,
      allowLocalSyncQueue: true,
      snapshotRetentionDays: 30,
      autoSync: false,
    }));
    await persistLocalWorkspace(workspace);

    await deleteWorkspace(workspace.id);

    const stored = await getLocalDatabase().workspaces.get(workspace.id);
    const operations = await getLocalDatabase().pendingOperations.toArray();
    const deletion = operations.find((operation) => operation.operationType === "delete_workspace");
    expect(stored?.deletedAt).toBeTruthy();
    expect(stored?.state.unsavedContent.document).toBe("Offline draft");
    expect(deletion?.baseRevisionId).toBe(baseRevisionId);
    expect(deletion?.payload.deletedAt).toBe(stored?.deletedAt);
    expect(deletion?.payload.state).toMatchObject({
      unsavedContent: { document: "Offline draft" },
    });
  });

  it("detects a tombstone-versus-edit conflict after a deleted workspace reconnects", async () => {
    const workspace = makeWorkspace();
    window.localStorage.setItem("statesync.preferences", JSON.stringify({
      autoSave: false,
      snapshotOnSave: false,
      allowLocalSyncQueue: true,
      snapshotRetentionDays: 30,
      autoSync: false,
    }));
    await persistLocalWorkspace(workspace);
    await deleteWorkspace(workspace.id);
    const remoteWorkspace = makeRemoteWorkspace(workspace, 2, "Tablet edit");
    cloudActions.applyCloudSyncOperationAction.mockResolvedValue({
      status: "conflict",
      operationId: "conflicted-delete",
      operationVersion: null,
      workspace: remoteWorkspace,
    });
    cloudActions.listCloudWorkspacesAction.mockResolvedValue([remoteWorkspace]);

    await synchronizePendingOperations({ force: true });

    const [conflict] = await getLocalDatabase().workspaceConflicts.toArray();
    expect(conflict?.localWorkspace.deletedAt).toBeTruthy();
    expect(conflict?.remoteWorkspace.deletedAt).toBeFalsy();
    expect(conflict?.changes).toContainEqual(expect.objectContaining({
      path: "workspace",
      conflictKind: "deleted_vs_modified",
    }));
  });

  it("applies the cloud version only after the user accepts it", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const database = getLocalDatabase();
    const operation = (await database.pendingOperations.toArray())[0];
    if (!operation) {
      throw new Error("Expected a queued workspace operation.");
    }
    await database.pendingOperations.update(operation.id, { status: "conflict" });
    const remoteWorkspace = makeRemoteWorkspace(workspace, 2, "Cloud draft");
    const conflictId = `${workspace.id}:2`;
    await database.workspaceConflicts.add({
      id: conflictId,
      workspaceId: workspace.id,
      userId,
      baseVersion: 1,
      baseRevisionId,
      localVersion: workspace.state.stateVersion,
      localRevisionId: workspace.state.lastOperationId,
      remoteVersion: 2,
      remoteRevisionId: remoteWorkspace.cloudRevisionId ?? null,
      baseWorkspace: {
        ...workspace,
        state: workspace.baseState ?? workspace.state,
        cloudRevisionId: baseRevisionId,
      },
      localWorkspace: workspace,
      remoteWorkspace,
      changes: [],
      localDeviceId: null,
      remoteDeviceId: null,
      operationIds: [operation.id],
      status: "unresolved",
      resolutionChoice: null,
      resolutionOperationId: null,
      cloudRecordedAt: new Date().toISOString(),
      cloudRecordError: null,
      detectedAt: new Date().toISOString(),
      resolvedAt: null,
    });

    await resolveWorkspaceConflict(conflictId, "accept_remote");

    const stored = await database.workspaces.get(workspace.id);
    expect(stored?.cloudVersion).toBe(2);
    expect(stored?.state.unsavedContent.document).toBe("Cloud draft");
    expect(stored?.state.isDirty).toBe(true);
    expect((await database.workspaceConflicts.get(conflictId))?.status).toBe("resolution_pending");
    expect((await database.pendingOperations.get(
      (await database.workspaceConflicts.get(conflictId))?.resolutionOperationId ?? "",
    ))?.resolutionChoice).toBe("accept_remote");
  });

  it("allows only one simultaneous local resolution attempt", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const conflict = await addTestConflict(workspace);

    const results = await Promise.allSettled([
      resolveWorkspaceConflict(conflict.id, "keep_local"),
      resolveWorkspaceConflict(conflict.id, "accept_remote"),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((await getLocalDatabase().workspaceConflicts.get(conflict.id))?.status).toBe("resolution_pending");
    expect((await getLocalDatabase().pendingOperations.toArray()).filter((item) => item.resolutionOf === conflict.id))
      .toHaveLength(1);
  });

  it("queues a deterministic merge of independent branch edits", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const remoteWorkspace = makeRemoteWorkspace(workspace, 2, "Offline draft");
    remoteWorkspace.state = {
      ...remoteWorkspace.state,
      filters: { ...remoteWorkspace.state.filters, query: "urgent" },
      selectedComponents: ["chart"],
    };
    const conflict = await addTestConflict(workspace, remoteWorkspace);

    await resolveWorkspaceConflict(conflict.id, "merge");

    const stored = await getLocalDatabase().workspaces.get(workspace.id);
    const operation = (await getLocalDatabase().pendingOperations.toArray())
      .find((item) => item.resolutionOf === conflict.id);
    expect(stored?.state.unsavedContent.document).toBe("Offline draft");
    expect(stored?.state.filters.query).toBe("urgent");
    expect(stored?.state.selectedComponents).toEqual(["chart"]);
    expect(operation?.resolutionChoice).toBe("merge");
  });

  it("retries a resolution using the same operation ID and records it only after confirmation", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const conflict = await addTestConflict(workspace);
    await resolveWorkspaceConflict(conflict.id, "keep_local");
    const conflictAfterQueue = await getLocalDatabase().workspaceConflicts.get(conflict.id);
    const resolutionOperationId = conflictAfterQueue?.resolutionOperationId;
    if (!resolutionOperationId) {
      throw new Error("Expected a durable resolution operation.");
    }

    cloudActions.applyCloudSyncOperationAction
      .mockRejectedValueOnce(new Error("Temporary resolution failure"))
      .mockResolvedValueOnce({
        status: "applied",
        operationId: resolutionOperationId,
        operationVersion: 3,
        workspace: makeRemoteWorkspace(workspace, 3, "Offline draft"),
      });

    const failed = await synchronizePendingOperations({ force: true });
    expect(failed.status).toBe("error");
    expect((await getLocalDatabase().workspaceConflicts.get(conflict.id))?.status).toBe("resolution_pending");

    await synchronizePendingOperations({ force: true });
    const operationIds = cloudActions.applyCloudSyncOperationAction.mock.calls.map(([input]) => input?.operationId);
    expect(operationIds).toEqual([resolutionOperationId, resolutionOperationId]);
    expect((await getLocalDatabase().workspaceConflicts.get(conflict.id))?.status).toBe("resolved");
  });
});

async function addTestConflict(
  workspace: Workspace,
  remoteWorkspace = makeRemoteWorkspace(workspace, 2, "Cloud draft"),
): Promise<import("@/types/sync").WorkspaceConflictRecord> {
  const database = getLocalDatabase();
  const operation = (await database.pendingOperations.toArray())[0];
  if (!operation) {
    throw new Error("Expected a pending workspace operation.");
  }
  const baseWorkspace: Workspace = {
    ...workspace,
    state: workspace.baseState ?? workspace.state,
  };
  const conflict: import("@/types/sync").WorkspaceConflictRecord = {
    id: "00000000-0000-4000-8000-000000000399",
    workspaceId: workspace.id,
    userId,
    baseVersion: 1,
    baseRevisionId,
    localVersion: workspace.state.stateVersion,
    localRevisionId: workspace.state.lastOperationId,
    remoteVersion: 2,
    remoteRevisionId: remoteWorkspace.cloudRevisionId ?? null,
    baseWorkspace,
    localWorkspace: workspace,
    remoteWorkspace,
    changes: mergeWorkspaceThreeWay(baseWorkspace, workspace, remoteWorkspace).changes,
    localDeviceId: workspace.originDeviceId,
    remoteDeviceId: remoteWorkspace.originDeviceId,
    operationIds: [operation.id],
    status: "unresolved",
    resolutionChoice: null,
    resolutionOperationId: null,
    cloudRecordedAt: new Date().toISOString(),
    cloudRecordError: null,
    detectedAt: new Date().toISOString(),
    resolvedAt: null,
  };
  await database.pendingOperations.update(operation.id, { status: "conflict" });
  await database.workspaceConflicts.add(conflict);
  return conflict;
}
