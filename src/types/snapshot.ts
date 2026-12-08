import type { DeviceId, SnapshotId, UserId, WorkspaceId } from "@/types/ids";
import type { VersionedStateEnvelope } from "@/types/state-schema";
import type { WorkspaceState } from "@/types/workspace";

export interface WorkspaceSnapshot {
  id: SnapshotId;
  workspaceId: WorkspaceId;
  ownerId: UserId | null;
  label: string;
  createdAt: string;
  createdByDeviceId: DeviceId | null;
  snapshotType?: "automatic" | "manual";
  workspaceVersion?: number;
  envelope: VersionedStateEnvelope<WorkspaceState>;
}
