import type { Workspace, WorkspaceState } from "@/types/workspace";

type Missing = typeof MISSING;
type MergeValue = unknown | Missing;

const MISSING = Symbol("missing");
const STATE_METADATA = new Set([
  "capturedAt",
  "isDirty",
  "lastModifiedAt",
  "lastOperationId",
  "stateVersion",
]);
const SET_ARRAY_PATHS = new Set([
  "state.filters.assigneeIds",
  "state.filters.tags",
  "state.selectedComponents",
]);
const KEYED_ARRAY_PATHS = new Set(["state.pendingActions"]);

export type WorkspaceMergeConflictKind = "same_field" | "deleted_vs_modified";

export interface WorkspaceFieldChange {
  path: string;
  base: unknown;
  local: unknown;
  remote: unknown;
  localChanged: boolean;
  remoteChanged: boolean;
  conflictKind?: WorkspaceMergeConflictKind;
}

export interface WorkspaceMergeResult {
  workspace: Workspace;
  changes: WorkspaceFieldChange[];
  conflicts: WorkspaceFieldChange[];
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, nested]) => `${JSON.stringify(key)}:${stableJson(nested)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? String(value);
}

function equal(left: MergeValue, right: MergeValue): boolean {
  if (left === MISSING || right === MISSING) {
    return left === right;
  }
  return stableJson(left) === stableJson(right);
}

function isRecord(value: MergeValue): value is Record<string, unknown> {
  return value !== MISSING && value !== null && typeof value === "object" && !Array.isArray(value);
}

function publicValue(value: MergeValue): unknown {
  return value === MISSING ? { deleted: true } : value;
}

function addChange(
  path: string,
  base: MergeValue,
  local: MergeValue,
  remote: MergeValue,
  changes: WorkspaceFieldChange[],
  conflictKind?: WorkspaceMergeConflictKind,
): void {
  const localChanged = !equal(base, local);
  const remoteChanged = !equal(base, remote);
  if (!localChanged && !remoteChanged) {
    return;
  }
  changes.push({
    path,
    base: publicValue(base),
    local: publicValue(local),
    remote: publicValue(remote),
    localChanged,
    remoteChanged,
    ...(conflictKind ? { conflictKind } : {}),
  });
}

function mergeSetArray(
  base: unknown[],
  local: unknown[],
  remote: unknown[],
): unknown[] {
  const baseItems = new Map(base.map((item) => [stableJson(item), item]));
  const localItems = new Map(local.map((item) => [stableJson(item), item]));
  const remoteItems = new Map(remote.map((item) => [stableJson(item), item]));
  const keys = new Set([...baseItems.keys(), ...localItems.keys(), ...remoteItems.keys()]);
  return [...keys]
    .filter((key) => {
      const baseHas = baseItems.has(key);
      const localHas = localItems.has(key);
      const remoteHas = remoteItems.has(key);
      if (localHas === remoteHas) {
        return localHas;
      }
      if (localHas === baseHas) {
        return remoteHas;
      }
      if (remoteHas === baseHas) {
        return localHas;
      }
      return localHas;
    })
    .sort()
    .map((key) => localItems.get(key) ?? remoteItems.get(key) ?? baseItems.get(key));
}

function keyedArrayValues(
  value: unknown[],
  keyField: "id" | "idempotencyKey",
): Map<string, Record<string, unknown>> | null {
  const entries = new Map<string, Record<string, unknown>>();
  for (const item of value) {
    if (!isRecord(item)) {
      return null;
    }
    const key = item[keyField];
    if (typeof key !== "string") {
      return null;
    }
    entries.set(key, item);
  }
  return entries;
}

function mergeKeyedArray(
  base: unknown[],
  local: unknown[],
  remote: unknown[],
  path: string,
  changes: WorkspaceFieldChange[],
): unknown[] | null {
  const keyField = path === "state.pendingActions" ? "idempotencyKey" : "id";
  const baseItems = keyedArrayValues(base, keyField);
  const localItems = keyedArrayValues(local, keyField);
  const remoteItems = keyedArrayValues(remote, keyField);
  if (!baseItems || !localItems || !remoteItems) {
    return null;
  }
  const keys = new Set([...baseItems.keys(), ...localItems.keys(), ...remoteItems.keys()]);
  const merged: unknown[] = [];
  for (const key of [...keys].sort()) {
    const baseItem = baseItems.get(key);
    const localItem = localItems.get(key);
    const remoteItem = remoteItems.get(key);
    const actionIds = path === "state.pendingActions"
      ? [baseItem, localItem, remoteItem]
          .flatMap((action) => action && typeof action.id === "string" ? [action.id] : [])
          .sort()
      : [];
    const [canonicalActionId] = actionIds;
    const normalizeActionId = (action: Record<string, unknown> | undefined) =>
      action && canonicalActionId ? { ...action, id: canonicalActionId } : action;
    const item = mergeValue(
      normalizeActionId(baseItem) ?? MISSING,
      normalizeActionId(localItem) ?? MISSING,
      normalizeActionId(remoteItem) ?? MISSING,
      `${path}.${key}`,
      changes,
    );
    if (item !== MISSING) {
      merged.push(item);
    }
  }
  return merged;
}

function mergeValue(
  base: MergeValue,
  local: MergeValue,
  remote: MergeValue,
  path: string,
  changes: WorkspaceFieldChange[],
): MergeValue {
  if (equal(local, remote)) {
    addChange(path, base, local, remote, changes);
    return local;
  }
  if (equal(local, base)) {
    addChange(path, base, local, remote, changes);
    return remote;
  }
  if (equal(remote, base)) {
    addChange(path, base, local, remote, changes);
    return local;
  }

  if (
    SET_ARRAY_PATHS.has(path) &&
    Array.isArray(base) &&
    Array.isArray(local) &&
    Array.isArray(remote)
  ) {
    const merged = mergeSetArray(base, local, remote);
    addChange(path, base, local, remote, changes);
    return merged;
  }

  if (
    KEYED_ARRAY_PATHS.has(path) &&
    Array.isArray(base) &&
    Array.isArray(local) &&
    Array.isArray(remote)
  ) {
    const merged = mergeKeyedArray(base, local, remote, path, changes);
    if (merged) {
      addChange(path, base, local, remote, changes);
      return merged;
    }
  }

  if (
    (isRecord(base) || base === MISSING) &&
    isRecord(local) &&
    isRecord(remote)
  ) {
    const baseRecord = isRecord(base) ? base : {};
    const merged: Record<string, unknown> = {};
    const keys = new Set([...Object.keys(baseRecord), ...Object.keys(local), ...Object.keys(remote)]);
    for (const key of [...keys].sort()) {
      const mergedValue = mergeValue(
        Object.hasOwn(baseRecord, key) ? baseRecord[key] : MISSING,
        Object.hasOwn(local, key) ? local[key] : MISSING,
        Object.hasOwn(remote, key) ? remote[key] : MISSING,
        path ? `${path}.${key}` : key,
        changes,
      );
      if (mergedValue !== MISSING) {
        merged[key] = mergedValue;
      }
    }
    return merged;
  }

  const conflictKind = local === MISSING || remote === MISSING
    ? "deleted_vs_modified"
    : "same_field";
  addChange(path, base, local, remote, changes, conflictKind);
  return local;
}

function comparableState(state: WorkspaceState): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(state).filter(([key]) => !STATE_METADATA.has(key)),
  );
}

export function mergeWorkspaceThreeWay(
  base: Workspace,
  local: Workspace,
  remote: Workspace,
): WorkspaceMergeResult {
  if (base.id !== local.id || base.id !== remote.id) {
    throw new Error("Cannot merge different workspaces.");
  }

  const changes: WorkspaceFieldChange[] = [];
  const baseDeleted = base.deletedAt ?? null;
  const localDeleted = local.deletedAt ?? null;
  const remoteDeleted = remote.deletedAt ?? null;
  const localContentChanged = !equal(comparableWorkspace(base), comparableWorkspace(local));
  const remoteContentChanged = !equal(comparableWorkspace(base), comparableWorkspace(remote));
  const localDeletionChanged = localDeleted !== baseDeleted;
  const remoteDeletionChanged = remoteDeleted !== baseDeleted;
  const deletedVersusModified =
    (localDeletionChanged && remoteContentChanged && !remoteDeletionChanged) ||
    (remoteDeletionChanged && localContentChanged && !localDeletionChanged);

  const name = mergeValue(base.name, local.name, remote.name, "name", changes);
  const description = mergeValue(base.description, local.description, remote.description, "description", changes);
  const deletedAt = mergeValue(baseDeleted, localDeleted, remoteDeleted, "deletedAt", changes);
  const state = mergeValue(
    comparableState(base.state),
    comparableState(local.state),
    comparableState(remote.state),
    "state",
    changes,
  ) as WorkspaceState;

  if (deletedVersusModified) {
    addChange("workspace", baseDeleted, localDeleted, remoteDeleted, changes, "deleted_vs_modified");
  }

  const conflicts = changes.filter((change) => change.conflictKind);
  const mergedTimestamp = [
    local.state.lastModifiedAt,
    remote.state.lastModifiedAt,
  ].sort().at(-1) ?? local.state.lastModifiedAt;
  const mergedState: WorkspaceState = {
    ...state,
    workspaceId: local.id,
    schemaVersion: local.state.schemaVersion,
    stateVersion: Math.max(local.state.stateVersion, remote.state.stateVersion) + 1,
    capturedAt: mergedTimestamp,
    lastModifiedAt: mergedTimestamp,
    lastOperationId: local.state.lastOperationId,
    isDirty: true,
  } as WorkspaceState;

  const workspace: Workspace = {
    ...remote,
    name: typeof name === "string" ? name : local.name,
    description: typeof description === "string" ? description : local.description,
    deletedAt: deletedAt === MISSING ? null : typeof deletedAt === "string" ? deletedAt : null,
    state: mergedState,
    cloudVersion: remote.cloudVersion,
    cloudRevisionId: remote.cloudRevisionId ?? null,
    parentRevisionId: remote.cloudRevisionId ?? null,
    baseRevisionId: remote.cloudRevisionId ?? null,
    baseName: remote.name,
    baseDescription: remote.description,
    baseDeletedAt: remote.deletedAt ?? null,
    baseState: remote.state,
  };
  return { workspace, changes, conflicts };
}

function comparableWorkspace(workspace: Workspace): Record<string, unknown> {
  return {
    name: workspace.name,
    description: workspace.description,
    state: comparableState(workspace.state),
  };
}
