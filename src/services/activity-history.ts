"use client";

import { listCloudRecoveryEventsAction, listCloudSyncOperationsAction } from "@/app/actions/cloud-data";
import { isNetworkFailure } from "@/lib/errors";
import { getLocalDatabase } from "@/lib/persistence/db";
import { isSupabaseConfigured } from "@/lib/env";
import type { ActivityTimelineItem, RecoveryEvent } from "@/types/recovery";
import type { SyncOperation } from "@/types/sync";

export function activityEventLabel(eventType: ActivityTimelineItem["eventType"]): string {
  const labels: Record<ActivityTimelineItem["eventType"], string> = {
    snapshot_created: "Snapshot created",
    snapshot_restored: "Workspace recovered",
    state_sanitized: "State sanitized",
    conflict_detected: "Conflict detected",
    conflict_resolved: "Conflict resolved",
    state_captured: "State captured",
    device_connected: "Device connected",
    device_disconnected: "Device removed",
    device_renamed: "Device renamed",
    state_synchronized: "State synchronized",
    sync_failed: "Synchronization failed",
    sync_pending: "Synchronization pending",
  };
  return labels[eventType];
}

function isOfflineFailure(error: unknown): boolean {
  return (typeof navigator !== "undefined" && !navigator.onLine) || isNetworkFailure(error);
}

function toTimelineEvent(event: RecoveryEvent): ActivityTimelineItem {
  const deviceId = event.metadata.deviceId;
  return {
    ...event,
    deviceId: typeof deviceId === "string" ? deviceId : null,
  };
}

function operationTimelineEvent(operation: SyncOperation): ActivityTimelineItem {
  const eventType: ActivityTimelineItem["eventType"] = operation.status === "applied"
    ? operation.resolutionOf
      ? "conflict_resolved"
      : "state_synchronized"
    : operation.status === "conflict"
      ? "conflict_detected"
      : operation.status === "failed"
        ? "sync_failed"
        : "sync_pending";
  return {
    id: `sync:${operation.id}`,
    eventType,
    userId: operation.userId,
    workspaceId: operation.workspaceId,
    deviceId: operation.deviceId,
    metadata: {
      operationId: operation.id,
      operationType: operation.operationType,
      status: operation.status,
      errorMessage: operation.errorMessage ?? operation.lastError ?? null,
      resolutionChoice: operation.resolutionChoice ?? null,
    },
    createdAt: operation.appliedAt ?? operation.createdAt,
  };
}

export async function listActivityHistory(
  userId: string | null,
  filters: { workspaceId?: string; deviceId?: string; limit?: number } = {},
): Promise<ActivityTimelineItem[]> {
  const database = getLocalDatabase();
  const [localEvents, localOperations, localConflicts] = await Promise.all([
    database.recoveryEvents.toArray(),
    database.pendingOperations.toArray(),
    database.workspaceConflicts.toArray(),
  ]);
  const events = localEvents
    .filter((event) => event.userId === userId)
    .map(toTimelineEvent);
  const operations = localOperations.filter((operation) => operation.userId === userId);

  if (userId && isSupabaseConfigured() && (typeof navigator === "undefined" || navigator.onLine)) {
    try {
      const [cloudEvents, cloudOperations] = await Promise.all([
        listCloudRecoveryEventsAction(),
        listCloudSyncOperationsAction(),
      ]);
      const eventIds = new Set(events.map((event) => event.id));
      for (const event of cloudEvents) {
        if (!eventIds.has(event.id)) {
          events.push(toTimelineEvent(event));
          eventIds.add(event.id);
        }
      }
      const operationIds = new Set(operations.map((operation) => operation.id));
      for (const operation of cloudOperations) {
        if (!operationIds.has(operation.id)) {
          operations.push(operation);
          operationIds.add(operation.id);
        }
      }
    } catch (error) {
      if (!isOfflineFailure(error)) {
        throw error;
      }
    }
  }

  const conflictEvents: ActivityTimelineItem[] = localConflicts
    .filter((conflict) => conflict.userId === userId)
    .flatMap((conflict) => {
      const detected: ActivityTimelineItem = {
        id: `conflict:${conflict.id}:detected`,
        eventType: "conflict_detected",
        userId: conflict.userId,
        workspaceId: conflict.workspaceId,
        deviceId: conflict.localDeviceId,
        metadata: { conflictId: conflict.id, status: conflict.status },
        createdAt: conflict.detectedAt,
      };
      if (conflict.status !== "resolved" || !conflict.resolvedAt) {
        return [detected];
      }
      return [
        detected,
        {
          ...detected,
          id: `conflict:${conflict.id}:resolved`,
          eventType: "conflict_resolved",
          metadata: {
            conflictId: conflict.id,
            resolutionChoice: conflict.resolutionChoice,
          },
          createdAt: conflict.resolvedAt,
        },
      ];
    });

  const conflictSignatures = new Set(
    events
      .filter((event) => event.eventType === "conflict_detected" || event.eventType === "conflict_resolved")
      .map((event) => `${event.eventType}:${event.workspaceId}:${String(event.metadata.conflictId ?? "")}`),
  );
  const combined = [
    ...events,
    ...operations.map(operationTimelineEvent),
    ...conflictEvents.filter((event) => {
      const signature = `${event.eventType}:${event.workspaceId}:${String(event.metadata.conflictId ?? "")}`;
      if (conflictSignatures.has(signature)) {
        return false;
      }
      conflictSignatures.add(signature);
      return true;
    }),
  ];

  return combined
    .filter((event) =>
      (!filters.workspaceId || event.workspaceId === filters.workspaceId) &&
      (!filters.deviceId || event.deviceId === filters.deviceId),
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, filters.limit ?? 100);
}
