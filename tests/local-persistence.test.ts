import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Dexie from "dexie";
import { AppError } from "@/lib/errors";
import {
  createCloudSnapshotAction,
  listCloudWorkspacesAction,
} from "@/app/actions/cloud-data";
import {
  closeLocalDatabase,
  getLocalDatabase,
  openLocalDatabase,
  StateSyncDatabase,
  toLocalPersistenceError,
} from "@/lib/persistence/db";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import {
  createWorkspaceSnapshot,
  recoveryService,
  listLocalRecoveryCandidates,
} from "@/lib/recovery/local-recovery";
import { createWorkspace, listWorkspaces } from "@/lib/persistence/workspace-repository";
import { captureWorkspaceState, deserializeWorkspaceState } from "@/services/workspace-state";
import { cleanupLocalSnapshots, persistLocalWorkspace } from "@/services/local-workspace-persistence";
import { startWorkspacePersistence } from "@/services/workspace-persistence";
import { ensureCurrentDevice, removeDevice, renameDevice } from "@/services/device-service";
import { listActivityHistory } from "@/services/activity-history";
import {
  preparePendingActionsForRecovery,
  transitionPendingAction,
} from "@/services/workflow-reconstruction";
import { rememberVerifiedUser, restoreOfflineUser } from "@/services/offline-session";
import { useWorkspaceStore } from "@/stores/workspace-store";
import type { LocalRecoveryMetadata, WorkspaceStateRecord } from "@/types/local-persistence";
import type { SyncOperation } from "@/types/sync";
import type { Workspace } from "@/types/workspace";

vi.mock("@/app/actions/cloud-data", () => ({
  createCloudSnapshotAction: vi.fn(),
  listCloudRecoveryEventsAction: vi.fn(),
  listCloudSnapshotsAction: vi.fn(),
  recordCloudRecoveryEventAction: vi.fn(),
  restoreCloudSnapshotAction: vi.fn(),
  createCloudWorkspaceAction: vi.fn(),
  deleteCloudWorkspaceAction: vi.fn(),
  getCloudWorkspaceAction: vi.fn(),
  listCloudWorkspacesAction: vi.fn(),
}));

const workspaceId = "00000000-0000-4000-8000-000000000101";
let migrationDatabaseName: string;

function makeWorkspace(
  id = workspaceId,
  ownerId: string | null = null,
): Workspace {
  const timestamp = new Date().toISOString();
  return {
    id,
    ownerId,
    name: "Persistence test",
    description: "Offline state test",
    schemaVersion: 2,
    state: createDefaultWorkspaceState(id),
    createdAt: timestamp,
    updatedAt: timestamp,
    originDeviceId: null,
  };
}

async function deleteDatabase(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not delete IndexedDB test database."));
    request.onblocked = () => reject(new Error("IndexedDB test database deletion was blocked."));
  });
}

beforeEach(async () => {
  await closeLocalDatabase();
  await deleteDatabase("statesync");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeLocalDatabase();
  if (migrationDatabaseName) {
    await deleteDatabase(migrationDatabaseName);
  }
});

describe("offline workspace persistence", () => {
  it("restores only the last locally verified account identity for offline filtering", async () => {
    const userId = "00000000-0000-4000-8000-000000000109";
    await getLocalDatabase().localDeviceMetadata.put({
      id: `device:${userId}`,
      deviceId: "00000000-0000-4000-8000-000000000110",
      userId,
      deviceName: "Test browser",
      deviceType: "web",
      userAgent: "Vitest",
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    });
    rememberVerifiedUser(userId);
    await expect(restoreOfflineUser()).resolves.toMatchObject({
      id: userId,
      email: null,
      displayName: null,
    });

    rememberVerifiedUser(null);
    await expect(restoreOfflineUser()).resolves.toBeNull();
  });

  it("registers and removes devices without deleting workspace data", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const userId = "00000000-0000-4000-8000-000000000120";
    const device = await ensureCurrentDevice(userId);
    const database = getLocalDatabase();

    expect(await database.devices.get(device.id)).toMatchObject({
      userId,
      isCurrent: true,
    });
    await renameDevice(device.id, "Research laptop");
    expect((await database.devices.get(device.id))?.name).toBe("Research laptop");

    const workspace = makeWorkspace("00000000-0000-4000-8000-000000000121", userId);
    await persistLocalWorkspace({ ...workspace, originDeviceId: device.id });
    const otherDevice = {
      ...device,
      id: "00000000-0000-4000-8000-000000000122",
      name: "Old tablet",
      isCurrent: false,
    };
    await database.devices.put(otherDevice);
    await database.localDeviceMetadata.put({
      id: `${otherDevice.id}:${userId}`,
      deviceId: otherDevice.id,
      userId,
      deviceName: otherDevice.name,
      deviceType: otherDevice.platform,
      userAgent: otherDevice.userAgent,
      createdAt: otherDevice.createdAt,
      lastActiveAt: otherDevice.lastSeenAt,
    });

    await removeDevice(otherDevice.id, userId);

    expect(await database.devices.get(otherDevice.id)).toBeUndefined();
    expect(await database.workspaces.get(workspace.id)).toBeDefined();
    const deviceEvents = (await database.recoveryEvents.toArray())
      .filter((event) => event.userId === userId);
    expect(deviceEvents.map((event) => event.eventType)).toEqual(
      expect.arrayContaining(["device_connected", "device_renamed", "device_disconnected"]),
    );
  });

  it("lists persisted state captures and snapshots in activity history", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    await createWorkspaceSnapshot({
      workspaceId,
      ownerId: null,
      label: "Manual checkpoint",
      deviceId: null,
      state: workspace.state,
    });

    const events = await listActivityHistory(null);

    expect(events.map((event) => event.eventType)).toContain("state_captured");
    expect(events.map((event) => event.eventType)).toContain("snapshot_created");
  });

  it("uses account-scoped cached workspaces when the cloud read fails offline", async () => {
    const userId = "00000000-0000-4000-8000-000000000111";
    await persistLocalWorkspace(makeWorkspace(workspaceId, userId));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.mocked(listCloudWorkspacesAction).mockRejectedValueOnce(new TypeError("Failed to fetch"));

    try {
      await expect(listWorkspaces(userId)).resolves.toMatchObject([{ id: workspaceId, ownerId: userId }]);
    } finally {
      online.mockRestore();
    }
  });

  it("creates offline account workspaces and recovery points locally", async () => {
    const userId = "00000000-0000-4000-8000-000000000112";
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    try {
      const workspace = await createWorkspace({
        name: "Offline workspace",
        description: "Created without a network",
        ownerId: userId,
        originDeviceId: null,
      });
      const operation = await getLocalDatabase().pendingOperations.get(workspace.state.lastOperationId);
      const snapshot = await createWorkspaceSnapshot({
        workspaceId: workspace.id,
        ownerId: userId,
        label: "Offline point",
        deviceId: null,
        state: workspace.state,
      });

      expect(workspace.state.isDirty).toBe(true);
      expect(operation?.status).toBe("queued_local");
      expect(snapshot.ownerId).toBe(userId);
      expect(await getLocalDatabase().snapshots.get(snapshot.id)).toBeDefined();
      expect(createCloudSnapshotAction).not.toHaveBeenCalled();
    } finally {
      online.mockRestore();
    }
  });

  it("persists versioned state atomically and creates milestone snapshots", async () => {
    const initial = makeWorkspace();
    await persistLocalWorkspace(initial);
    const updatedState = captureWorkspaceState(initial.state, {
      unsavedContent: { document: "Unfinished notes" },
      workflowStage: "review",
      completedSteps: ["intake", "in_progress"],
    });
    const persisted = await persistLocalWorkspace({ ...initial, state: updatedState });
    const db = getLocalDatabase();
    const stateRecord = await db.workspaceStates.get(workspaceId);
    const snapshots = await db.snapshots.where("workspaceId").equals(workspaceId).toArray();

    expect(persisted.state.unsavedContent.document).toBe("Unfinished notes");
    expect(stateRecord?.stateVersion).toBe(updatedState.stateVersion);
    expect(deserializeWorkspaceState(stateRecord?.stateJson, workspaceId)).toEqual(updatedState);
    expect(snapshots).toHaveLength(2);
    expect(snapshots.some((snapshot) => snapshot.label === "Workflow: review")).toBe(true);

    await closeLocalDatabase();
    const reopened = await openLocalDatabase();
    expect((await reopened.workspaceStates.get(workspaceId))?.stateJson).toContain("Unfinished notes");
  });

  it("does not replace a newer persisted state with a stale workspace update", async () => {
    const workspace = makeWorkspace();
    const newerState = captureWorkspaceState(workspace.state, {
      unsavedContent: { document: "Newer persisted draft" },
    });
    await persistLocalWorkspace({ ...workspace, state: newerState });
    const staleState = {
      ...captureWorkspaceState(workspace.state, {
        unsavedContent: { document: "Older draft" },
      }),
      capturedAt: "2000-01-01T00:00:00.000Z",
      lastModifiedAt: "2000-01-01T00:00:00.000Z",
    };
    const result = await persistLocalWorkspace({ ...workspace, state: staleState });

    expect(result.state.unsavedContent.document).toBe("Newer persisted draft");
    expect((await getLocalDatabase().workspaceStates.get(workspaceId))?.stateVersion).toBe(newerState.stateVersion);
  });

  it("refuses to overwrite a corrupted current record", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const db = getLocalDatabase();
    const existing = await db.workspaceStates.get(workspaceId);
    if (!existing) {
      throw new Error("Expected initial state record.");
    }
    await db.workspaceStates.put({ ...existing, stateJson: "{invalid-json" });
    const changed = captureWorkspaceState(workspace.state, {
      unsavedContent: { document: "Must not replace corrupted state" },
    });

    await expect(persistLocalWorkspace({ ...workspace, state: changed })).rejects.toThrow(AppError);
    expect((await db.workspaces.get(workspaceId))?.state.unsavedContent.document).toBe("");
  });

  it("rejects a corrupted snapshot without changing the workspace", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const db = getLocalDatabase();
    await db.snapshots.put({
      id: "00000000-0000-4000-8000-000000000201",
      workspaceId,
      ownerId: null,
      label: "Broken snapshot",
      createdAt: new Date().toISOString(),
      createdByDeviceId: null,
      envelope: {
        schemaVersion: 2,
        capturedAt: new Date().toISOString(),
        state: { ...workspace.state, workspaceId: "00000000-0000-4000-8000-000000000202" },
      },
    });

    await expect(recoveryService.restoreSnapshot("00000000-0000-4000-8000-000000000201")).rejects.toThrow(AppError);
    expect((await db.workspaces.get(workspaceId))?.state.stateVersion).toBe(workspace.state.stateVersion);
  });

  it("restores an older snapshot as a new, monotonic state version", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const workspace = makeWorkspace();
    const latestState = captureWorkspaceState(workspace.state, {
      unsavedContent: { document: "Latest working copy" },
    });
    await persistLocalWorkspace({ ...workspace, state: latestState });
    const db = getLocalDatabase();
    await db.snapshots.put({
      id: "00000000-0000-4000-8000-000000000203",
      workspaceId,
      ownerId: null,
      label: "Older recovery point",
      createdAt: "2000-01-01T00:00:00.000Z",
      createdByDeviceId: null,
      envelope: {
        schemaVersion: 2,
        capturedAt: workspace.state.capturedAt,
        state: workspace.state,
      },
    });

    await recoveryService.restoreSnapshot("00000000-0000-4000-8000-000000000203");
    const restored = await db.workspaces.get(workspaceId);

    expect(restored?.state.unsavedContent.document).toBe("");
    expect(restored?.state.stateVersion).toBe(latestState.stateVersion + 1);
    expect(restored?.state.isDirty).toBe(false);
  });

  it("reconstructs the full analytics workflow from a selected snapshot and preserves action safety", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const workspace = makeWorkspace();
    const timestamp = new Date().toISOString();
    const exportAction = {
      id: "00000000-0000-4000-8000-000000000301",
      label: "Export reviewed revenue",
      type: "export" as const,
      status: "in_progress" as const,
      payload: { widgetId: "revenue", format: "csv" },
      idempotencyKey: "export-revenue-once",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const publishAction = {
      id: "00000000-0000-4000-8000-000000000302",
      label: "Publish dashboard",
      type: "publish" as const,
      status: "pending" as const,
      payload: { destination: "team dashboard" },
      idempotencyKey: "publish-dashboard-once",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const initialState = createDefaultWorkspaceState(workspaceId);
    const snapshotState = captureWorkspaceState(initialState, {
      activeRoute: `/workspace/${workspaceId}`,
      activeTab: "inspector",
      activePanel: "inspector",
      activeComponentId: "engagement",
      selectedComponents: ["revenue", "engagement"],
      componentStates: {
        revenue: { range: "30d", visible: true },
        engagement: { range: "90d", visible: true },
      },
      filters: { ...initialState.filters, query: "enterprise", tags: ["finance"] },
      searchQueries: { dashboard: "enterprise" },
      unsavedContent: { document: "Q4 notes still need review." },
      formValues: {
        workspace: { name: "Recovered analytics dashboard", description: "Q4 project performance" },
        analytics: { reportingPeriod: "Q4", currency: "USD" },
      },
      workflowStage: "review",
      completedSteps: ["intake", "in_progress"],
      workflowProgress: {
        flowId: "analytics_dashboard",
        currentStepId: "review_analytics",
        completedStepIds: ["create_dashboard", "add_widgets", "configure_filters", "edit_notes"],
      },
      temporaryCalculations: { revenueForecast: 238_000, conversionRate: 5.3 },
      pendingActions: [exportAction, { ...exportAction, id: "00000000-0000-4000-8000-000000000303" }, publishAction],
      scrollPositions: { [`/workspace/${workspaceId}`]: 640 },
    });
    const snapshotWorkspace = {
      ...workspace,
      name: "Recovered analytics dashboard",
      description: "Q4 project performance",
      state: snapshotState,
    };
    await persistLocalWorkspace(snapshotWorkspace);
    const snapshot = await createWorkspaceSnapshot({
      workspaceId,
      ownerId: null,
      label: "Analytics workflow checkpoint",
      deviceId: null,
      state: snapshotState,
    });

    const newerState = captureWorkspaceState(snapshotState, {
      unsavedContent: { document: "A newer local draft that must not survive an explicit restore." },
    });
    await persistLocalWorkspace({ ...snapshotWorkspace, state: newerState });
    const currentWorkspace = await getLocalDatabase().workspaces.get(workspaceId);
    if (!currentWorkspace) throw new Error("Expected the newer local workspace.");

    const restored = await recoveryService.restoreSnapshot(snapshot.id, {
      stateVersion: currentWorkspace.state.stateVersion,
      lastOperationId: currentWorkspace.state.lastOperationId,
      ownerId: null,
    });

    expect(restored.workspace).toMatchObject({
      name: "Recovered analytics dashboard",
      description: "Q4 project performance",
      state: {
        activeTab: "inspector",
        activeComponentId: "engagement",
        selectedComponents: ["revenue", "engagement"],
        filters: { query: "enterprise", tags: ["finance"] },
        unsavedContent: { document: "Q4 notes still need review." },
        workflowProgress: {
          currentStepId: "review_analytics",
          completedStepIds: ["create_dashboard", "add_widgets", "configure_filters", "edit_notes"],
        },
        componentStates: { engagement: { range: "90d", visible: true } },
        temporaryCalculations: { revenueForecast: 238_000, conversionRate: 5.3 },
        scrollPositions: { [`/workspace/${workspaceId}`]: 640 },
      },
    });
    expect(restored.workspace.state.stateVersion).toBeGreaterThan(newerState.stateVersion);
    expect(restored.workspace.state.pendingActions).toHaveLength(2);
    expect(restored.workspace.state.pendingActions.map((action) => action.status)).toEqual([
      "pending",
      "requires_confirmation",
    ]);
    expect(restored.summary.restoredElements.map((item) => item.id)).toEqual([
      "workflow",
      "completed-steps",
      "dashboard",
      "widgets",
      "selection",
      "navigation",
      "filters",
      "scroll",
      "notes",
      "calculations",
      "actions",
    ]);
    expect(restored.summary.confirmationRequiredActionCount).toBe(1);
    const restoredDetails = Object.fromEntries(
      restored.summary.restoredElements.map(({ id, value }) => [id, value]),
    );
    expect(restoredDetails.widgets).toContain("revenue, engagement");
    expect(restoredDetails.filters).toContain("enterprise");
    expect(restoredDetails.calculations).toContain("revenueForecast: 238000");
    expect(restoredDetails.actions).toContain("Publish dashboard (requires_confirmation)");

    const repeatedRestore = await recoveryService.restoreSnapshot(snapshot.id, {
      stateVersion: restored.workspace.state.stateVersion,
      lastOperationId: restored.workspace.state.lastOperationId,
      ownerId: null,
    });
    expect(repeatedRestore.workspace.state.pendingActions).toHaveLength(2);
    expect(repeatedRestore.workspace.state.pendingActions.find((action) => action.type === "publish")?.status)
      .toBe("requires_confirmation");
  });

  it("rejects a snapshot if the workspace changed after its restore preview", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const snapshot = await createWorkspaceSnapshot({
      workspaceId,
      ownerId: null,
      label: "Previewed point",
      deviceId: null,
      state: workspace.state,
    });
    const expected = {
      stateVersion: workspace.state.stateVersion,
      lastOperationId: workspace.state.lastOperationId,
      ownerId: null,
    };
    const newerState = captureWorkspaceState(workspace.state, {
      unsavedContent: { document: "Changed after preview" },
    });
    await persistLocalWorkspace({ ...workspace, state: newerState });

    await expect(recoveryService.restoreSnapshot(snapshot.id, expected))
      .rejects.toThrow(/changed after the recovery preview/i);
    expect((await getLocalDatabase().workspaces.get(workspaceId))?.state.unsavedContent.document)
      .toBe("Changed after preview");
  });

  it("never resumes an irreversible action without explicit confirmation", () => {
    const timestamp = new Date().toISOString();
    const action = {
      id: "00000000-0000-4000-8000-000000000304",
      label: "Publish dashboard",
      type: "publish" as const,
      status: "pending" as const,
      payload: {},
      idempotencyKey: "publish-once",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const [recovered] = preparePendingActionsForRecovery([action, { ...action, id: "00000000-0000-4000-8000-000000000305" }]);

    if (!recovered) throw new Error("Expected the irreversible action to remain recoverable.");
    expect(recovered).toMatchObject({ status: "requires_confirmation", idempotencyKey: "publish-once" });
    expect(preparePendingActionsForRecovery([recovered])).toHaveLength(1);
    expect(() => transitionPendingAction(recovered, "in_progress")).toThrow(/confirm/i);
    expect(transitionPendingAction(recovered, "in_progress", true).status).toBe("in_progress");
  });

  it("keeps authenticated local cache records out of demo mode", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const demoWorkspace = makeWorkspace();
    const accountWorkspace = makeWorkspace(
      "00000000-0000-4000-8000-000000000102",
      "00000000-0000-4000-8000-000000000103",
    );
    await persistLocalWorkspace(demoWorkspace);
    await persistLocalWorkspace(accountWorkspace);

    const rows = await listWorkspaces();

    expect(rows.map((workspace) => workspace.id)).toEqual([demoWorkspace.id]);
  });

  it("keeps the newest snapshot while applying configurable retention", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const db = getLocalDatabase();
    const newest = (await db.snapshots.where("workspaceId").equals(workspaceId).first());
    if (!newest) {
      throw new Error("Expected an initial snapshot.");
    }
    await db.snapshots.put({ ...newest, id: "old-snapshot", createdAt: "2000-01-01T00:00:00.000Z" });

    const removed = await cleanupLocalSnapshots({ retentionDays: 1 });
    const rows = await db.snapshots.where("workspaceId").equals(workspaceId).toArray();

    expect(removed).toBe(1);
    expect(rows.map((snapshot) => snapshot.id)).toContain(newest.id);
    expect(rows.map((snapshot) => snapshot.id)).not.toContain("old-snapshot");
  });

  it("offers only valid interrupted workspace sessions for recovery", async () => {
    const workspace = makeWorkspace();
    await persistLocalWorkspace(workspace);
    const db = getLocalDatabase();
    const sessionId = "interrupted-session";
    const state = captureWorkspaceState(workspace.state, {
      unsavedContent: { document: "Recover me" },
    });
    const record = await db.workspaceStates.get(workspaceId);
    if (!record) {
      throw new Error("Expected persisted workspace state.");
    }
    const stateRecord: WorkspaceStateRecord = {
      ...record,
      stateVersion: state.stateVersion,
      stateJson: JSON.stringify(state),
      lastOperationId: state.lastOperationId,
      lastModifiedAt: state.lastModifiedAt,
      sessionId,
    };
    const timestamp = new Date().toISOString();
    const root: LocalRecoveryMetadata = {
      id: sessionId,
      sessionId,
      workspaceId: null,
      stateVersion: null,
      lastOperationId: null,
      status: "interrupted",
      startedAt: timestamp,
      lastActiveAt: timestamp,
      endedAt: timestamp,
    };
    const child: LocalRecoveryMetadata = {
      ...root,
      id: `${sessionId}:${workspaceId}`,
      workspaceId,
      stateVersion: state.stateVersion,
      lastOperationId: state.lastOperationId,
    };
    await db.transaction("rw", db.workspaceStates, db.recoveryMetadata, async () => {
      await db.workspaceStates.put(stateRecord);
      await db.recoveryMetadata.bulkPut([root, child]);
    });

    const candidates = await listLocalRecoveryCandidates(null);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.state.unsavedContent.document).toBe("Recover me");
  });

  it("rolls back all writes when a transaction is interrupted", async () => {
    const db = getLocalDatabase();
    await openLocalDatabase(db);
    await expect(db.transaction("rw", db.workspaces, async () => {
      await db.workspaces.put(makeWorkspace());
      throw new Error("simulated interruption");
    })).rejects.toThrow("simulated interruption");
    expect(await db.workspaces.get(workspaceId)).toBeUndefined();
  });

  it("reports quota failures with an actionable storage message", () => {
    const error = toLocalPersistenceError(
      new DOMException("Storage limit reached", "QuotaExceededError"),
      "write workspace state",
    );

    expect(error.code).toBe("PERSISTENCE");
    expect(error.message).toMatch(/Browser storage is full/);
  });

  it("debounces workspace-store changes into IndexedDB independently of cloud auto-save", async () => {
    const workspace = makeWorkspace();
    useWorkspaceStore.getState().setActiveWorkspace(null);
    useWorkspaceStore.getState().setWorkspaces([]);
    const stop = startWorkspacePersistence();
    try {
      useWorkspaceStore.getState().setActiveWorkspace(workspace);
      useWorkspaceStore.getState().updateWorkspaceState(workspaceId, {
        unsavedContent: { document: "Auto-persisted locally" },
      });

      await new Promise((resolve) => window.setTimeout(resolve, 750));
      const persisted = await getLocalDatabase().workspaceStates.get(workspaceId);
      expect(persisted?.stateJson).toContain("Auto-persisted locally");
    } finally {
      stop();
      useWorkspaceStore.getState().setActiveWorkspace(null);
      useWorkspaceStore.getState().setWorkspaces([]);
    }
  });

  it("migrates the v1 sync queue into pending operations", async () => {
    migrationDatabaseName = `statesync-migration-${Date.now()}`;
    const legacy = new Dexie(migrationDatabaseName);
    legacy.version(1).stores({
      workspaces: "id, ownerId, updatedAt, name",
      snapshots: "id, workspaceId, ownerId, createdAt",
      devices: "id, userId, lastSeenAt",
      syncOperations: "id, workspaceId, status, createdAt, operationType",
      recoveryEvents: "id, workspaceId, snapshotId, createdAt, eventType",
    });
    await legacy.open();
    await legacy.table("devices").put({
      id: "local-device",
      userId: null,
      name: "web browser",
      platform: "web",
      userAgent: "test",
      lastSeenAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      isCurrent: true,
    });
    const operation: SyncOperation = {
      id: "operation-1",
      userId: null,
      workspaceId,
      deviceId: null,
      operationType: "upsert_workspace",
      status: "queued_local",
      payload: { workspaceId },
      errorMessage: null,
      createdAt: new Date().toISOString(),
      appliedAt: null,
    };
    await legacy.table("syncOperations").put(operation);
    legacy.close();

    const upgraded = new StateSyncDatabase(migrationDatabaseName);
    await upgraded.open();
    const migratedOperation = await upgraded.pendingOperations.toArray();
    expect(migratedOperation).toHaveLength(1);
    expect(migratedOperation[0]).toMatchObject({
      userId: operation.userId,
      workspaceId: operation.workspaceId,
      operationType: operation.operationType,
      status: operation.status,
      payload: operation.payload,
      baseVersion: null,
      attemptCount: 0,
      nextAttemptAt: operation.createdAt,
      lastError: null,
    });
    expect(migratedOperation[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(await upgraded.localDeviceMetadata.get("local-device:local")).toMatchObject({
      deviceId: "local-device",
      deviceName: "web browser",
      deviceType: "web",
    });
    const objectStoreNames = await new Promise<string[]>((resolve, reject) => {
      const request = indexedDB.open(migrationDatabaseName);
      request.onsuccess = () => {
        const names = Array.from(request.result.objectStoreNames);
        request.result.close();
        resolve(names);
      };
      request.onerror = () => reject(request.error ?? new Error("Could not inspect upgraded database."));
    });
    expect(objectStoreNames).not.toContain("syncOperations");
    upgraded.close();
  });

  it("migrates legacy conflict choices and revisions to the durable conflict format", async () => {
    migrationDatabaseName = `statesync-conflict-migration-${Date.now()}`;
    const legacy = new Dexie(migrationDatabaseName);
    legacy.version(3).stores({
      workspaces: "id, ownerId, updatedAt, name",
      workspaceStates: "workspaceId, schemaVersion, stateVersion, updatedAt, sessionId",
      snapshots: "id, workspaceId, ownerId, createdAt, [workspaceId+createdAt]",
      devices: "id, userId, lastSeenAt",
      pendingOperations: "id, userId, workspaceId, status, createdAt, nextAttemptAt, operationType",
      localDeviceMetadata: "id, deviceId, userId, lastActiveAt",
      recoveryEvents: "id, workspaceId, snapshotId, createdAt, eventType",
      recoveryMetadata: "id, sessionId, workspaceId, stateVersion, status, lastActiveAt",
      workspaceConflicts: "id, workspaceId, userId, status, detectedAt, remoteVersion",
    });
    await legacy.open();
    const localWorkspace = makeWorkspace();
    const remoteWorkspace = { ...localWorkspace, cloudVersion: 2 };
    await legacy.table("workspaceConflicts").put({
      id: `${workspaceId}:2`,
      workspaceId,
      userId: "00000000-0000-4000-8000-000000000105",
      baseVersion: 1,
      localVersion: localWorkspace.state.stateVersion,
      remoteVersion: 2,
      localWorkspace,
      remoteWorkspace,
      operationIds: [],
      status: "accepted_remote",
      detectedAt: new Date().toISOString(),
      resolvedAt: new Date().toISOString(),
    });
    legacy.close();

    const upgraded = new StateSyncDatabase(migrationDatabaseName);
    await upgraded.open();
    const [conflict] = await upgraded.workspaceConflicts.toArray();
    expect(conflict).toMatchObject({
      workspaceId,
      status: "resolved",
      resolutionChoice: "accept_remote",
      baseWorkspace: null,
      baseRevisionId: null,
      remoteRevisionId: null,
    });
    expect(conflict?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    upgraded.close();
  });
});
