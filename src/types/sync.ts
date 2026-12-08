import type {
  DeviceId,
  SyncOperationId,
  UserId,
  WorkspaceId,
} from "@/types/ids";

export type SyncOperationType =
  | "upsert_workspace"
  | "delete_workspace"
  | "create_snapshot"
  | "register_device"
  | "record_recovery";

export type SyncOperationStatus =
  | "queued_local"
  | "pending_remote"
  | "applied"
  | "failed"
  | "conflict";

export interface SyncOperation {
  id: SyncOperationId;
  userId: UserId | null;
  workspaceId: WorkspaceId | null;
  deviceId: DeviceId | null;
  operationType: SyncOperationType;
  status: SyncOperationStatus;
  payload: Record<string, unknown>;
  errorMessage: string | null;
  createdAt: string;
  appliedAt: string | null;
  baseVersion?: number | null;
  baseRevisionId?: string | null;
  resolutionOf?: string | null;
  resolutionChoice?: WorkspaceConflictDecision | null;
  attemptCount?: number;
  nextAttemptAt?: string | null;
  lastError?: string | null;
}

export type SyncStatus =
  | "synced"
  | "syncing"
  | "pending"
  | "offline"
  | "conflict"
  | "error";

export type WorkspaceConflictDecision =
  | "keep_local"
  | "accept_remote"
  | "merge"
  | "manual";

export interface WorkspaceConflictRecord {
  id: string;
  workspaceId: WorkspaceId;
  userId: UserId;
  baseVersion: number | null;
  baseRevisionId: string | null;
  localVersion: number;
  localRevisionId: string | null;
  remoteVersion: number;
  remoteRevisionId: string | null;
  baseWorkspace: import("@/types/workspace").Workspace | null;
  localWorkspace: import("@/types/workspace").Workspace;
  remoteWorkspace: import("@/types/workspace").Workspace;
  changes: import("@/services/workspace-merge").WorkspaceFieldChange[];
  localDeviceId: DeviceId | null;
  remoteDeviceId: DeviceId | null;
  operationIds: SyncOperationId[];
  status: "unresolved" | "resolution_pending" | "resolved" | "superseded";
  resolutionChoice: WorkspaceConflictDecision | null;
  resolutionOperationId: SyncOperationId | null;
  cloudRecordedAt?: string | null;
  cloudRecordError?: string | null;
  detectedAt: string;
  resolvedAt: string | null;
}

export interface SynchronizationService {
  enqueue(operation: Omit<SyncOperation, "appliedAt" | "status">): Promise<SyncOperation>;
  listQueued(): Promise<SyncOperation[]>;
  pushPending(options?: { force?: boolean }): Promise<{ started: boolean; completed: number; pending: number }>;
}
