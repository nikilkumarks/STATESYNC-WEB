import type { DevicePlatform } from "@/types/device";

export interface WorkspaceStateRecord {
  workspaceId: string;
  schemaVersion: number;
  stateVersion: number;
  stateJson: string;
  capturedAt: string;
  lastModifiedAt: string;
  lastOperationId: string;
  sessionId: string | null;
  updatedAt: string;
}

export interface LocalDeviceMetadata {
  id: string;
  deviceId: string;
  userId: string | null;
  deviceName: string;
  deviceType: DevicePlatform;
  userAgent: string;
  createdAt: string;
  lastActiveAt: string;
  lastSyncAt?: string | null;
}

export type LocalRecoveryStatus =
  | "active"
  | "interrupted"
  | "recovered"
  | "dismissed"
  | "corrupted";

export interface LocalRecoveryMetadata {
  id: string;
  sessionId: string;
  workspaceId: string | null;
  stateVersion: number | null;
  lastOperationId: string | null;
  status: LocalRecoveryStatus;
  startedAt: string;
  lastActiveAt: string;
  endedAt: string | null;
}
