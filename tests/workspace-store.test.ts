import { describe, expect, it } from "vitest";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { STATE_SCHEMA_VERSION } from "@/types/state-schema";
import type { Workspace } from "@/types/workspace";

const workspaceAId = "00000000-0000-4000-8000-000000000001";
const workspaceBId = "00000000-0000-4000-8000-000000000002";

function createWorkspace(id: string): Workspace {
  const timestamp = "2026-12-04T00:00:00.000Z";
  return {
    id,
    ownerId: null,
    name: id,
    description: "",
    schemaVersion: STATE_SCHEMA_VERSION,
    state: createDefaultWorkspaceState(id),
    createdAt: timestamp,
    updatedAt: timestamp,
    originDeviceId: null,
  };
}

describe("workspace store", () => {
  it("keeps operational state isolated per workspace", () => {
    const store = useWorkspaceStore.getState();
    store.setWorkspaces([]);
    store.setActiveWorkspace(createWorkspace(workspaceAId));
    store.updateWorkspaceState(workspaceAId, {
      unsavedContent: { document: "Workspace A notes" },
    });
    store.setActiveWorkspace(createWorkspace(workspaceBId));
    store.updateWorkspaceState(workspaceBId, {
      unsavedContent: { document: "Workspace B notes" },
    });

    const workspaces = useWorkspaceStore.getState().workspaces;
    expect(workspaces.find((workspace) => workspace.id === workspaceAId)?.state.unsavedContent.document)
      .toBe("Workspace A notes");
    expect(workspaces.find((workspace) => workspace.id === workspaceBId)?.state.unsavedContent.document)
      .toBe("Workspace B notes");
  });
});
