import type {
  RecoveryEventId,
  SnapshotId,
  UserId,
  WorkspaceId,
} from "@/types/ids";
import type { Workspace } from "@/types/workspace";

export type RecoveryEventType =
  | "snapshot_created"
  | "snapshot_restored"
  | "state_sanitized"
  | "conflict_detected"
  | "conflict_resolved"
  | "state_captured"
  | "device_connected"
  | "device_disconnected"
  | "device_renamed";

export interface RecoveryEvent {
  id: RecoveryEventId;
  userId: UserId | null;
  workspaceId: WorkspaceId | null;
  snapshotId: SnapshotId | null;
  eventType: RecoveryEventType;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ActivityTimelineItem {
  id: string;
  eventType: RecoveryEventType | "state_synchronized" | "sync_failed" | "sync_pending";
  userId: UserId | null;
  workspaceId: WorkspaceId | null;
  deviceId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WorkflowReconstructionSummary {
  snapshotStateVersion: number;
  restoredStateVersion: number;
  currentStepId: string;
  completedStepIds: string[];
  restoredElements: Array<{
    id: string;
    label: string;
    value: string;
  }>;
  pendingActionCount: number;
  confirmationRequiredActionCount: number;
}

export interface RecoveryService {
  record(event: Omit<RecoveryEvent, "id" | "createdAt"> & { id?: string }): Promise<RecoveryEvent>;
  listForWorkspace(workspaceId: WorkspaceId): Promise<RecoveryEvent[]>;
  restoreSnapshot(
    snapshotId: SnapshotId,
    expected?: {
      stateVersion: number;
      lastOperationId: string;
      cloudVersion?: number | null;
      ownerId?: UserId | null;
    },
  ): Promise<{
    restored: true;
    workspaceId: WorkspaceId;
    workspace: Workspace;
    summary: WorkflowReconstructionSummary;
  }>;
}
