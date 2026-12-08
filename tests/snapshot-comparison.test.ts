import { describe, expect, it } from "vitest";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { compareWorkspaceSnapshots } from "@/services/snapshot-comparison";
import type { WorkspaceSnapshot } from "@/types/snapshot";

const workspaceId = "00000000-0000-4000-8000-000000000701";

function snapshot(id: string, patch: Record<string, unknown> = {}): WorkspaceSnapshot {
  const timestamp = "2026-12-04T10:00:00.000Z";
  const state = {
    ...createDefaultWorkspaceState(workspaceId),
    capturedAt: timestamp,
    stateVersion: 1,
    ...patch,
  };
  return {
    id,
    workspaceId,
    ownerId: null,
    label: id,
    createdAt: timestamp,
    createdByDeviceId: null,
    snapshotType: "manual",
    workspaceVersion: 1,
    envelope: { schemaVersion: 2, capturedAt: timestamp, state },
  };
}

describe("workspace snapshot comparison", () => {
  it("reports changed working-state fields while ignoring version metadata", () => {
    const left = snapshot("snapshot-a", {
      stateVersion: 1,
      unsavedContent: { document: "draft A" },
      selectedComponents: ["revenue"],
    });
    const right = snapshot("snapshot-b", {
      stateVersion: 9,
      capturedAt: "2026-12-04T11:00:00.000Z",
      unsavedContent: { document: "draft B" },
      selectedComponents: ["revenue", "engagement"],
    });

    const differences = compareWorkspaceSnapshots(left, right);

    expect(differences.map((difference) => difference.path)).toEqual([
      "selectedComponents",
      "unsavedContent.document",
    ]);
    expect(differences.every((difference) => difference.change === "changed")).toBe(true);
  });

  it("rejects comparisons across different workspaces", () => {
    const left = snapshot("snapshot-a");
    const right = {
      ...snapshot("snapshot-b"),
      workspaceId: "00000000-0000-4000-8000-000000000702",
    };

    expect(() => compareWorkspaceSnapshots(left, right)).toThrow(/same workspace/i);
  });
});
