import { describe, expect, it } from "vitest";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { mergeWorkspaceThreeWay } from "@/services/workspace-merge";
import type { Workspace } from "@/types/workspace";

const workspaceId = "00000000-0000-4000-8000-000000000311";
const userId = "00000000-0000-4000-8000-000000000312";
const deviceA = "00000000-0000-4000-8000-000000000313";
const deviceB = "00000000-0000-4000-8000-000000000314";

function makeBase(): Workspace {
  const timestamp = "2026-12-04T10:00:00.000Z";
  const state = {
    ...createDefaultWorkspaceState(workspaceId),
    capturedAt: timestamp,
    lastModifiedAt: timestamp,
    lastOperationId: "base-revision",
  };
  return {
    id: workspaceId,
    ownerId: userId,
    name: "Workspace",
    description: "Base",
    schemaVersion: 2,
    state,
    createdAt: timestamp,
    updatedAt: timestamp,
    originDeviceId: deviceA,
    cloudVersion: 4,
    cloudRevisionId: "revision-base",
    parentRevisionId: "revision-parent",
    baseRevisionId: "revision-base",
    baseName: "Workspace",
    baseDescription: "Base",
    baseDeletedAt: null,
    baseState: state,
  };
}

function branch(
  base: Workspace,
  deviceId: string,
  patch: Partial<Omit<Workspace, "state">> & { state?: Partial<Workspace["state"]> },
): Workspace {
  return {
    ...base,
    ...patch,
    originDeviceId: deviceId,
    state: {
      ...base.state,
      ...patch.state,
      isDirty: true,
    },
  };
}

describe("three-way workspace merge", () => {
  it("merges independent notes, filters, and component changes", () => {
    const base = makeBase();
    const local = branch(base, deviceA, {
      state: {
        unsavedContent: { noteA: "Laptop note" },
        selectedComponents: ["chart", "table"],
        filters: { ...base.state.filters, tags: ["open"] },
      },
    });
    const remote = branch(base, deviceB, {
      state: {
        unsavedContent: { noteB: "Tablet note" },
        selectedComponents: ["chart", "summary"],
        filters: { ...base.state.filters, query: "urgent" },
      },
    });

    const result = mergeWorkspaceThreeWay(base, local, remote);

    expect(result.conflicts).toEqual([]);
    expect(result.workspace.state.unsavedContent).toEqual({ noteA: "Laptop note", noteB: "Tablet note" });
    expect(result.workspace.state.selectedComponents).toEqual(["chart", "summary", "table"]);
    expect(result.workspace.state.filters.query).toBe("urgent");
    expect(result.workspace.state.filters.tags).toEqual(["open"]);
    expect(result.changes.map((change) => change.path)).toContain("state.unsavedContent.noteA");
  });

  it("reports divergent edits to the same note and component field", () => {
    const base = makeBase();
    const local = branch(base, deviceA, {
      state: {
        unsavedContent: { notes: "Laptop" },
        componentStates: { chart: { color: "blue" } },
      },
    });
    const remote = branch(base, deviceB, {
      state: {
        unsavedContent: { notes: "Tablet" },
        componentStates: { chart: { color: "red" } },
      },
    });

    const result = mergeWorkspaceThreeWay(base, local, remote);

    expect(result.conflicts.map(({ path }) => path)).toEqual([
      "state.componentStates.chart.color",
      "state.unsavedContent.notes",
    ]);
    expect(result.conflicts.every((conflict) => conflict.conflictKind === "same_field")).toBe(true);
  });

  it("detects component selection membership changes without losing independent additions", () => {
    const base = makeBase();
    const withSelected = {
      ...base,
      state: { ...base.state, selectedComponents: ["chart"] },
    };
    const local = branch(withSelected, deviceA, {
      state: { ...withSelected.state, selectedComponents: ["chart", "table"] },
    });
    const remote = branch(withSelected, deviceB, {
      state: { ...withSelected.state, selectedComponents: ["chart", "summary"] },
    });

    const result = mergeWorkspaceThreeWay(withSelected, local, remote);

    expect(result.conflicts).toEqual([]);
    expect(result.workspace.state.selectedComponents).toEqual(["chart", "summary", "table"]);
    expect(result.changes.map(({ path }) => path)).toContain("state.selectedComponents");
  });

  it("marks delete-versus-modify as a destructive conflict", () => {
    const base = makeBase();
    const local = branch(base, deviceA, { deletedAt: "2026-12-04T10:01:00.000Z" });
    const remote = branch(base, deviceB, {
      state: { ...base.state, unsavedContent: { document: "Changed remotely" } },
    });

    const result = mergeWorkspaceThreeWay(base, local, remote);

    expect(result.conflicts.map(({ path, conflictKind }) => [path, conflictKind])).toContainEqual([
      "workspace",
      "deleted_vs_modified",
    ]);
  });

  it("does not report a conflict when the remote branch is unchanged", () => {
    const base = makeBase();
    const local = branch(base, deviceA, {
      state: { ...base.state, unsavedContent: { document: "Local update" } },
    });

    const result = mergeWorkspaceThreeWay(base, local, base);

    expect(result.conflicts).toEqual([]);
    expect(result.workspace.state.unsavedContent.document).toBe("Local update");
  });

  it("merges duplicate pending actions by idempotency key", () => {
    const base = makeBase();
    const action = {
      id: "action-local",
      idempotencyKey: "publish-dashboard-once",
      type: "publish" as const,
      label: "Publish dashboard",
      payload: { dashboardId: workspaceId },
      status: "requires_confirmation" as const,
      createdAt: "2026-12-04T10:01:00.000Z",
      updatedAt: "2026-12-04T10:01:00.000Z",
    };
    const local = branch(base, deviceA, {
      state: { pendingActions: [action] },
    });
    const remote = branch(base, deviceB, {
      state: {
        pendingActions: [{ ...action, id: "action-remote" }],
      },
    });

    const result = mergeWorkspaceThreeWay(base, local, remote);

    expect(result.conflicts).toEqual([]);
    expect(result.workspace.state.pendingActions).toHaveLength(1);
    expect(result.workspace.state.pendingActions[0]?.id).toBe("action-local");
  });
});
