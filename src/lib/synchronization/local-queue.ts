"use client";

import { createStableId } from "@/lib/ids";
import { AppError } from "@/lib/errors";
import { openLocalDatabase } from "@/lib/persistence/db";
import { nowIso } from "@/lib/utils";
import type { SyncOperation, SynchronizationService } from "@/types/sync";

const PENDING_STATUSES = ["queued_local", "pending_remote", "failed"] as const;

export async function listPendingSyncOperations(workspaceId?: string): Promise<SyncOperation[]> {
  const database = await openLocalDatabase();
  const rows = await database.pendingOperations
    .where("status")
    .anyOf([...PENDING_STATUSES])
    .toArray();
  return rows
    .filter((operation) => !workspaceId || operation.workspaceId === workspaceId)
    .sort((left, right) =>
      left.createdAt.localeCompare(right.createdAt) ||
      getOperationStateVersion(left) - getOperationStateVersion(right) ||
      left.id.localeCompare(right.id),
    );
}

function getOperationStateVersion(operation: SyncOperation): number {
  const state = operation.payload.state;
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    return 0;
  }
  const version = (state as { stateVersion?: unknown }).stateVersion;
  return typeof version === "number" && Number.isFinite(version) ? version : 0;
}

export const localSynchronizationService: SynchronizationService = {
  async enqueue(operation) {
    const now = nowIso();
    const record: SyncOperation = {
      ...operation,
      id: operation.id || createStableId(),
      status: "queued_local",
      appliedAt: null,
      createdAt: operation.createdAt || now,
      attemptCount: operation.attemptCount ?? 0,
      nextAttemptAt: operation.nextAttemptAt ?? now,
      baseVersion: operation.baseVersion ?? null,
      lastError: operation.lastError ?? null,
    };
    const database = await openLocalDatabase();
    const existing = await database.pendingOperations.get(record.id);
    if (existing) {
      if (
        existing.workspaceId !== record.workspaceId ||
        existing.operationType !== record.operationType ||
        JSON.stringify(existing.payload) !== JSON.stringify(record.payload)
      ) {
        throw new AppError("VALIDATION", "This operation ID is already associated with different data.");
      }
      return existing;
    }
    await database.pendingOperations.add(record);
    return record;
  },

  listQueued: () => listPendingSyncOperations(),

  async pushPending(options) {
    const { synchronizePendingOperations } = await import("@/services/sync-engine");
    const result = await synchronizePendingOperations({ force: options?.force ?? false });
    return {
      started: result.started,
      completed: result.completed,
      pending: result.pending,
    };
  },
};
