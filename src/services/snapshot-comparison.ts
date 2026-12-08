import { AppError } from "@/lib/errors";
import type { WorkspaceSnapshot } from "@/types/snapshot";
import type { WorkspaceJsonObject } from "@/types/workspace";

export interface SnapshotDifference {
  path: string;
  leftValue: string;
  rightValue: string;
  change: "added" | "removed" | "changed";
}

const STATE_METADATA = new Set([
  "capturedAt",
  "isDirty",
  "lastModifiedAt",
  "lastOperationId",
  "schemaVersion",
  "stateVersion",
  "workspaceId",
]);

function flatten(value: unknown, prefix = "", output = new Map<string, string>()): Map<string, string> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as WorkspaceJsonObject)
      .filter(([key]) => !(prefix === "" && STATE_METADATA.has(key)))
      .sort(([left], [right]) => left.localeCompare(right));
    if (entries.length === 0 && prefix) {
      output.set(prefix, "{}");
    }
    for (const [key, nested] of entries) {
      flatten(nested, prefix ? `${prefix}.${key}` : key, output);
    }
  } else {
    output.set(prefix || "$", JSON.stringify(value) ?? String(value));
  }
  return output;
}

export function compareWorkspaceSnapshots(
  left: WorkspaceSnapshot,
  right: WorkspaceSnapshot,
): SnapshotDifference[] {
  if (left.workspaceId !== right.workspaceId) {
    throw new AppError("VALIDATION", "Only snapshots from the same workspace can be compared.");
  }
  const leftValues = flatten(left.envelope.state);
  const rightValues = flatten(right.envelope.state);
  const paths = [...new Set([...leftValues.keys(), ...rightValues.keys()])].sort();
  return paths.flatMap((path) => {
    const leftValue = leftValues.get(path);
    const rightValue = rightValues.get(path);
    if (leftValue === rightValue) {
      return [];
    }
    return [{
      path,
      leftValue: leftValue ?? "(not present)",
      rightValue: rightValue ?? "(not present)",
      change: leftValue === undefined ? "added" : rightValue === undefined ? "removed" : "changed",
    }];
  });
}
