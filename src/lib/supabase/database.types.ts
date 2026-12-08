export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

type Table<Row> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

type ProfileRow = {
  id: string;
  full_name: string;
  email: string | null;
  display_name: string | null;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
};

type WorkspaceRow = {
  id: string;
  user_id: string;
  title: string;
  description: string;
  current_version: number;
  state_json: Json;
  created_at: string;
  updated_at: string;
  schema_version: number;
  current_state: Json;
  origin_device_id: string | null;
  current_revision_id: string;
  parent_revision_id: string | null;
  deleted_at: string | null;
};

type WorkspaceSnapshotRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  version: number;
  schema_version: number;
  state_json: Json;
  device_id: string | null;
  label: string;
  snapshot_type: "automatic" | "manual";
  created_at: string;
};

type DeviceRow = {
  id: string;
  user_id: string;
  device_name: string;
  device_type: "web" | "desktop" | "mobile" | "unknown";
  last_active_at: string;
  last_sync_at: string | null;
  user_agent: string;
  created_at: string;
};

type SyncOperationRow = {
  id: string;
  workspace_id: string | null;
  user_id: string;
  operation_id: string;
  operation_type: string;
  status: string;
  payload: Json;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
  device_id: string | null;
  applied_at: string | null;
  result_version: number | null;
  base_version: number | null;
  base_revision_id: string | null;
  result_revision_id: string | null;
  resolution_of: string | null;
  resolution_choice: string | null;
};

type WorkspaceConflictRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  base_version: number | null;
  base_revision_id: string | null;
  local_version: number;
  local_revision_id: string | null;
  remote_version: number;
  remote_revision_id: string | null;
  base_snapshot: Json | null;
  local_snapshot: Json;
  remote_snapshot: Json;
  changed_fields: Json;
  local_device_id: string | null;
  remote_device_id: string | null;
  operation_ids: string[];
  status: string;
  resolution_choice: string | null;
  resolution_operation_id: string | null;
  resolution_revision_id: string | null;
  detected_at: string;
  resolved_at: string | null;
};

type RecoveryEventRow = {
  id: string;
  workspace_id: string | null;
  user_id: string;
  snapshot_id: string | null;
  recovery_type: string;
  metadata: Json;
  created_at: string;
};

export interface Database {
  public: {
    Tables: {
      profiles: Table<ProfileRow>;
      workspaces: Table<WorkspaceRow>;
      workspace_snapshots: Table<WorkspaceSnapshotRow>;
      devices: Table<DeviceRow>;
      sync_operations: Table<SyncOperationRow>;
      recovery_events: Table<RecoveryEventRow>;
      workspace_conflicts: Table<WorkspaceConflictRow>;
    };
    Views: Record<string, never>;
    Functions: {
      apply_workspace_sync_operation: {
        Args: {
          p_operation_id: string;
          p_workspace_id: string;
          p_device_id: string | null;
          p_base_version: number | null;
          p_base_revision_id: string | null;
          p_operation_type: string;
          p_title: string;
          p_description: string;
          p_schema_version: number;
          p_state_json: Json;
          p_deleted_at: string | null;
          p_resolution: Json | null;
        };
        Returns: Array<{
          outcome: string;
          operation_id: string;
          workspace_id: string;
          current_version: number;
          operation_version: number | null;
          current_revision_id: string;
          parent_revision_id: string | null;
          deleted_at: string | null;
          title: string;
          description: string;
          schema_version: number;
          state_json: Json;
          created_at: string;
          updated_at: string;
          user_id: string;
          origin_device_id: string | null;
        }>;
      };
      record_workspace_conflict: {
        Args: {
          p_conflict_id: string;
          p_workspace_id: string;
          p_base_version: number | null;
          p_base_revision_id: string | null;
          p_local_version: number;
          p_local_revision_id: string | null;
          p_remote_version: number;
          p_remote_revision_id: string | null;
          p_base_snapshot: Json | null;
          p_local_snapshot: Json;
          p_remote_snapshot: Json;
          p_changed_fields: Json;
          p_local_device_id: string | null;
          p_remote_device_id: string | null;
          p_operation_ids: string[];
        };
        Returns: string;
      };
      restore_workspace_snapshot: {
        Args: { p_snapshot_id: string; p_expected_current_version: number };
        Returns: WorkspaceRow;
      };
      cleanup_workspace_snapshots: {
        Args: { p_retention_days: number };
        Returns: number;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
