import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeLocalDatabase, getLocalDatabase } from "@/lib/persistence/db";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { createWorkspaceSnapshot, recoveryService } from "@/lib/recovery/local-recovery";
import { persistLocalWorkspace } from "@/services/local-workspace-persistence";
import {
  captureWorkspaceState,
  deserializeWorkspaceState,
  serializeWorkspaceState,
} from "@/services/workspace-state";
import { synchronizePendingOperations } from "@/services/sync-engine";
import { useSessionStore } from "@/stores/session-store";
import type { Workspace, WorkspaceState } from "@/types/workspace";

const cloudActions = vi.hoisted(() => ({
  applyCloudSyncOperationAction: vi.fn(),
  listCloudWorkspacesAction: vi.fn(),
  recordWorkspaceConflictAction: vi.fn(),
  recordCloudDeviceSyncAction: vi.fn(),
}));

vi.mock("@/app/actions/cloud-data", () => cloudActions);

const workspaceId = "00000000-0000-4000-8000-000000000501";
const userId = "00000000-0000-4000-8000-000000000502";

async function deleteDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("statesync");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not delete the performance test database."));
    request.onblocked = () => reject(new Error("Performance test database deletion was blocked."));
  });
}

function makeRealisticState(): WorkspaceState {
  const timestamp = new Date().toISOString();
  const initial = createDefaultWorkspaceState(workspaceId);
  const componentStates = Object.fromEntries(
    Array.from({ length: 75 }, (_, index) => [
      `widget-${index}`,
      {
        range: index % 2 === 0 ? "30d" : "90d",
        visible: index % 5 !== 0,
        values: Array.from({ length: 24 }, (__, point) => (index * 17 + point * 11) % 10_000),
      },
    ]),
  );
  const pendingActions = Array.from({ length: 80 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    label: `Review dashboard widget ${index + 1}`,
    type: "export" as const,
    status: "pending" as const,
    payload: { widgetId: `widget-${index}`, format: "csv" },
    idempotencyKey: `performance-export-${index}`,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  return captureWorkspaceState(initial, {
    selectedComponents: Array.from({ length: 60 }, (_, index) => `widget-${index}`),
    componentStates,
    unsavedContent: { document: "Quarterly analysis, assumptions, and review notes.\n".repeat(300) },
    pendingActions,
    temporaryCalculations: {
      revenueForecast: 238_000,
      conversionRate: 5.3,
      projectedAccounts: 14_250,
    },
  });
}

function makeWorkspace(
  state: WorkspaceState,
  ownerId: string | null,
  id = workspaceId,
): Workspace {
  const timestamp = new Date().toISOString();
  return {
    id,
    ownerId,
    name: "Performance test analytics workspace",
    description: "75 chart widgets, 80 pending actions, and approximately 14 KB of notes.",
    schemaVersion: 2,
    state,
    createdAt: timestamp,
    updatedAt: timestamp,
    originDeviceId: null,
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

async function measure(operation: () => void | Promise<void>, iterations: number): Promise<number> {
  const samples: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const started = performance.now();
    await operation();
    samples.push(performance.now() - started);
  }
  return median(samples);
}

describe("StateSync performance measurements", () => {
  beforeEach(async () => {
    await closeLocalDatabase();
    await deleteDatabase();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.clearAllMocks();
    cloudActions.listCloudWorkspacesAction.mockResolvedValue([]);
    cloudActions.recordWorkspaceConflictAction.mockResolvedValue(undefined);
    cloudActions.recordCloudDeviceSyncAction.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await closeLocalDatabase();
  });

  it("measures capture, serialization, persistence, snapshots, restoration, and simulated sync", async () => {
    let state = makeRealisticState();
    const workspace = makeWorkspace(state, null);
    const componentCount = Object.keys(state.componentStates).length;
    const pendingActionCount = state.pendingActions.length;
    const serialized = serializeWorkspaceState(state, workspaceId);

    const captureMs = await measure(() => {
      state = captureWorkspaceState(state, {
        temporaryCalculations: {
          ...state.temporaryCalculations,
          benchmarkRound: Number(state.temporaryCalculations.benchmarkRound ?? 0) + 1,
        },
      });
    }, 11);
    const serializationMs = await measure(() => {
      const current = serializeWorkspaceState(state, workspaceId);
      deserializeWorkspaceState(current, workspaceId);
    }, 11);

    let persistedWorkspace = await persistLocalWorkspace({ ...workspace, state });
    const localPersistenceMs = await measure(async () => {
      state = captureWorkspaceState(state, {
        temporaryCalculations: {
          ...state.temporaryCalculations,
          benchmarkRound: Number(state.temporaryCalculations.benchmarkRound ?? 0) + 1,
        },
      });
      persistedWorkspace = await persistLocalWorkspace({ ...persistedWorkspace, state });
    }, 7);

    const snapshotStartedAt = performance.now();
    const snapshot = await createWorkspaceSnapshot({
      workspaceId,
      ownerId: null,
      label: "Performance benchmark checkpoint",
      deviceId: null,
      state,
    });
    const snapshotSerializationMs = performance.now() - snapshotStartedAt;

    state = captureWorkspaceState(state, {
      unsavedContent: { document: "Newer work before restore." },
    });
    persistedWorkspace = await persistLocalWorkspace({ ...persistedWorkspace, state });
    const restoreStartedAt = performance.now();
    const restored = await recoveryService.restoreSnapshot(snapshot.id, {
      stateVersion: persistedWorkspace.state.stateVersion,
      lastOperationId: persistedWorkspace.state.lastOperationId,
      ownerId: null,
    });
    const restoreMs = performance.now() - restoreStartedAt;
    expect(restored.workspace.state.unsavedContent.document).toContain("Quarterly analysis");

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://performance.example.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    useSessionStore.getState().setUser({
      id: userId,
      email: "performance@example.test",
      displayName: "Performance Test",
      avatarUrl: null,
      createdAt: new Date().toISOString(),
    });
    const syncWorkspaceId = "00000000-0000-4000-8000-000000000503";
    const syncInitial = createDefaultWorkspaceState(syncWorkspaceId);
    const syncState = captureWorkspaceState(syncInitial, {
      unsavedContent: { document: "Simulated cross-device upload payload." },
    });
    const syncWorkspace = makeWorkspace(syncState, userId, syncWorkspaceId);
    await persistLocalWorkspace(syncWorkspace);
    cloudActions.applyCloudSyncOperationAction.mockImplementation(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 75));
      const current = await getLocalDatabase().workspaces.get(syncWorkspaceId);
      if (!current) {
        throw new Error("Expected the synchronization fixture workspace.");
      }
      return {
        status: "applied",
        operationId: input.operationId,
        operationVersion: 2,
        workspace: {
          ...current,
          cloudVersion: 2,
          cloudRevisionId: input.operationId,
          parentRevisionId: null,
          baseRevisionId: input.operationId,
          baseName: current.name,
          baseDescription: current.description,
          baseState: { ...current.state, isDirty: false },
          state: { ...current.state, isDirty: false },
        },
      };
    });
    const syncStartedAt = performance.now();
    const syncResult = await synchronizePendingOperations({ force: true, workspaceId: syncWorkspaceId });
    const syncMs = performance.now() - syncStartedAt;

    expect(syncResult.status).toBe("synced");
    expect(serialized.length).toBeGreaterThan(10_000);
    console.info(`[PERF] testEnvironment=Vitest/jsdom+fake-indexeddb widgets=${componentCount} actions=${pendingActionCount} stateBytes=${serialized.length} captureMedian=${captureMs.toFixed(2)}ms serialize+deserializeMedian=${serializationMs.toFixed(2)}ms localPersistenceMedian=${localPersistenceMs.toFixed(2)}ms snapshotCreate=${snapshotSerializationMs.toFixed(2)}ms restore=${restoreMs.toFixed(2)}ms syncSimulatedRtt=75ms syncEndToEnd=${syncMs.toFixed(2)}ms`);
  });
});
