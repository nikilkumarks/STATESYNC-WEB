import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { workspaceStateSchema } from "@/lib/validation/schemas";
import {
  captureWorkspaceState,
  deserializeWorkspaceState,
  serializeWorkspaceState,
} from "@/services/workspace-state";

const workspaceId = "00000000-0000-4000-8000-000000000001";

describe("workspace state capture", () => {
  it("captures reconstructable editor changes and assigns stable operation IDs", () => {
    const initial = createDefaultWorkspaceState(workspaceId);
    const captured = captureWorkspaceState(initial, {
      activeRoute: `/workspace/${workspaceId}`,
      activeTab: "inspector",
      activePanel: "inspector",
      selectedComponents: ["Canvas", "Timeline"],
      filters: { ...initial.filters, query: "launch" },
      searchQueries: { filter: "launch" },
      unsavedContent: { document: "Working notes" },
      workflowStage: "review",
      completedSteps: ["intake", "in_progress"],
      temporaryCalculations: { estimate: 42 },
      scrollPositions: { [`/workspace/${workspaceId}`]: 480 },
    });

    expect(captured.stateVersion).toBe(initial.stateVersion + 1);
    expect(captured.lastOperationId).not.toBe(initial.lastOperationId);
    expect(captured.isDirty).toBe(true);
    expect(captured.selectedComponents).toEqual(["Canvas", "Timeline"]);
    expect(captured.unsavedContent.document).toBe("Working notes");

    const unchanged = captureWorkspaceState(captured, { activeTab: "inspector" });
    expect(unchanged).toBe(captured);
    expect(unchanged.lastOperationId).toBe(captured.lastOperationId);
  });

  it("serializes and restores the current version while removing unsafe values", () => {
    const initial = createDefaultWorkspaceState(workspaceId);
    const circularValue: Record<string, unknown> = {};
    circularValue.self = circularValue;
    const unsafeState: unknown = {
      ...initial,
      unsavedContent: { document: "Draft" },
      componentStates: { preview: circularValue },
      userPreferences: {
        denseMode: true,
        access_token: "must-not-persist",
        callback: () => "not serializable",
      },
    };

    const serialized = serializeWorkspaceState(unsafeState, workspaceId);
    const restored = deserializeWorkspaceState(serialized, workspaceId);

    expect(serialized).not.toContain("must-not-persist");
    expect(serialized).not.toContain("access_token");
    expect(restored).toMatchObject({
      workspaceId,
      schemaVersion: 2,
      unsavedContent: { document: "Draft" },
      componentStates: { preview: {} },
      userPreferences: { denseMode: true },
    });
  });

  it("migrates schema v1 operational state into the current shape", () => {
    const migrated = deserializeWorkspaceState({
      schemaVersion: 1,
      unsavedWork: "Legacy draft",
      selectedComponentIds: ["Canvas"],
      workflowStage: "review",
      filters: {
        query: "launch",
        tags: ["release"],
        assigneeIds: [],
        includeArchived: false,
      },
      navigation: {
        currentPath: `/workspace/${workspaceId}`,
        selectedPanel: "inspector",
        scrollPositions: { [`/workspace/${workspaceId}`]: 120 },
      },
      pendingActions: [],
      lastLocalSavedAt: "2026-12-04T00:00:00.000Z",
    }, workspaceId);

    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.activeTab).toBe("inspector");
    expect(migrated.activeRoute).toBe(`/workspace/${workspaceId}`);
    expect(migrated.unsavedContent.document).toBe("Legacy draft");
    expect(migrated.searchQueries.filter).toBe("launch");
    expect(migrated.isDirty).toBe(false);
  });

  it("hydrates compatible v2 snapshots with workflow and idempotent action metadata", () => {
    const initial = createDefaultWorkspaceState(workspaceId);
    const legacyState = Object.fromEntries(
      Object.entries(initial).filter(([key]) =>
        key !== "activeComponentId" && key !== "workflowProgress",
      ),
    );
    const actionId = "00000000-0000-4000-8000-000000000099";
    const migrated = deserializeWorkspaceState({
      ...legacyState,
      activeTab: "inspector",
      selectedComponents: ["revenue"],
      pendingActions: [{
        id: actionId,
        label: "Update dashboard",
        kind: "mutate",
        status: "running",
        payload: {},
        createdAt: "2026-12-04T00:00:00.000Z",
      }],
    }, workspaceId);

    expect(migrated.activeComponentId).toBe("revenue");
    expect(migrated.workflowProgress).toMatchObject({
      flowId: "analytics_dashboard",
      currentStepId: "create_dashboard",
      completedStepIds: [],
    });
    expect(migrated.pendingActions[0]).toMatchObject({
      id: actionId,
      type: "edit_dashboard",
      status: "in_progress",
      idempotencyKey: actionId,
      updatedAt: "2026-12-04T00:00:00.000Z",
    });
  });

  it("rejects malformed schemas, invalid JSON, and cross-workspace state", () => {
    const initial = createDefaultWorkspaceState(workspaceId);
    expect(workspaceStateSchema.safeParse({ ...initial, stateVersion: 0 }).success).toBe(false);
    expect(() => deserializeWorkspaceState("{not-json", workspaceId)).toThrow(AppError);
    expect(() => deserializeWorkspaceState({
      ...initial,
      workspaceId: "00000000-0000-4000-8000-000000000002",
    }, workspaceId)).toThrow(/different workspace/);
  });
});
