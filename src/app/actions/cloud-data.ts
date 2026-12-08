"use server";

import { AppError } from "@/lib/errors";
import { requireAuthenticatedServerContext } from "@/lib/supabase/auth";
import { createStableId } from "@/lib/ids";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { STATE_SCHEMA_VERSION } from "@/types/state-schema";
import { workspaceDescriptionSchema, workspaceNameSchema, displayNameSchema } from "@/lib/validation/schemas";
import { assertNoSensitiveKeys } from "@/utils/sanitize-state";
import type { Device, DevicePlatform } from "@/types/device";
import type { RecoveryEvent, RecoveryEventType } from "@/types/recovery";
import type { WorkspaceSnapshot } from "@/types/snapshot";
import type {
  SyncOperation,
  WorkspaceConflictDecision,
  WorkspaceConflictRecord,
} from "@/types/sync";
import type { Workspace, WorkspaceState } from "@/types/workspace";
import type { Database, Json } from "@/lib/supabase/database.types";
import { z } from "zod";
import { deserializeWorkspaceState } from "@/services/workspace-state";

const uuidSchema = z.string().uuid();
const deviceNameSchema = z.string().trim().min(1).max(100);
const devicePlatformSchema = z.enum(["web", "desktop", "mobile", "unknown"]);
const recoveryEventTypeSchema = z.enum([
  "snapshot_created",
  "snapshot_restored",
  "state_sanitized",
  "conflict_detected",
  "conflict_resolved",
  "state_captured",
  "device_connected",
  "device_disconnected",
  "device_renamed",
]);
const MAX_STATE_JSON_LENGTH = 250_000;
const MAX_RECOVERY_METADATA_LENGTH = 10_000;
const MAX_RECOVERY_METADATA_KEYS = 50;
const recoveryMetadataSchema = z.record(z.string().max(100), z.unknown());
const syncOperationStatusSchema = z.enum([
  "queued_local",
  "pending_remote",
  "applied",
  "failed",
  "conflict",
]);
const syncOperationTypeSchema = z.enum([
  "upsert_workspace",
  "delete_workspace",
  "create_snapshot",
  "register_device",
  "record_recovery",
]);
const workspaceConflictDecisionSchema = z.enum([
  "keep_local",
  "accept_remote",
  "merge",
  "manual",
]);
type JsonObject = { [key: string]: Json | undefined };

type CloudWorkspaceRow = Database["public"]["Tables"]["workspaces"]["Row"];
type CloudSnapshotRow = Database["public"]["Tables"]["workspace_snapshots"]["Row"];
type CloudDeviceRow = Database["public"]["Tables"]["devices"]["Row"];
type CloudRecoveryEventRow = Database["public"]["Tables"]["recovery_events"]["Row"];

function validationError(issues: { message: string }[]): never {
  throw new AppError("VALIDATION", issues.map((issue) => issue.message).join(" "));
}

function parseWorkspaceState(value: unknown, workspaceId: string): WorkspaceState {
  const parsed = deserializeWorkspaceState(value, workspaceId);
  const serialized = JSON.stringify(parsed);
  if (!serialized || serialized.length > MAX_STATE_JSON_LENGTH) {
    throw new AppError("VALIDATION", "Workspace state is too large to save.");
  }
  return parsed;
}

function parseRecoveryMetadata(value: unknown): JsonObject {
  const parsed = recoveryMetadataSchema.safeParse(value);
  if (!parsed.success) {
    validationError(parsed.error.issues);
  }
  if (Object.keys(parsed.data).length > MAX_RECOVERY_METADATA_KEYS) {
    throw new AppError("VALIDATION", "Recovery event metadata has too many fields.");
  }
  assertNoSensitiveKeys(parsed.data);
  const json = toJson(parsed.data);
  if (!json || Array.isArray(json) || typeof json !== "object") {
    throw new AppError("VALIDATION", "Recovery event metadata must be a JSON object.");
  }
  const serialized = JSON.stringify(json);
  if (!serialized || serialized.length > MAX_RECOVERY_METADATA_LENGTH) {
    throw new AppError("VALIDATION", "Recovery event metadata is too large.");
  }
  return json;
}

function toJson(value: unknown): Json {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(toJson);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, toJson(nested)]),
    );
  }
  throw new AppError("VALIDATION", "Workspace data must contain only JSON values.");
}

function parseWorkspaceName(value: unknown): string {
  const parsed = workspaceNameSchema.safeParse(value);
  return parsed.success ? parsed.data : validationError(parsed.error.issues);
}

function parseWorkspaceDescription(value: unknown): string {
  const parsed = workspaceDescriptionSchema.safeParse(value);
  return parsed.success ? parsed.data : validationError(parsed.error.issues);
}

function parseUuid(value: unknown, label: string): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("VALIDATION", `${label} must be a valid ID.`);
  }
  return parsed.data;
}

function ensureNoDatabaseError(error: { message: string } | null): void {
  if (error) {
    throw new AppError("PERSISTENCE", error.message);
  }
}

function requireData<T>(data: T | null, message: string): T {
  if (data === null) {
    throw new AppError("PERSISTENCE", message);
  }
  return data;
}

function mapWorkspace(row: CloudWorkspaceRow): Workspace {
  const state = { ...parseWorkspaceState(row.state_json, row.id), isDirty: false };
  return {
    id: row.id,
    ownerId: row.user_id,
    name: row.title,
    description: row.description,
    schemaVersion: STATE_SCHEMA_VERSION,
    state,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    originDeviceId: row.origin_device_id,
    cloudVersion: row.current_version,
    cloudRevisionId: row.current_revision_id,
    parentRevisionId: row.parent_revision_id,
    baseRevisionId: row.current_revision_id,
    baseName: row.title,
    baseDescription: row.description,
    baseDeletedAt: row.deleted_at,
    baseState: state,
    deletedAt: row.deleted_at,
  };
}

function mapSnapshot(row: CloudSnapshotRow): WorkspaceSnapshot {
  if (row.schema_version < 1 || row.schema_version > STATE_SCHEMA_VERSION) {
    throw new AppError("VALIDATION", `Snapshot schema version ${row.schema_version} is not supported.`);
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    ownerId: row.user_id,
    label: row.label,
    createdAt: row.created_at,
    createdByDeviceId: row.device_id,
    snapshotType: row.snapshot_type,
    workspaceVersion: row.version,
    envelope: {
      schemaVersion: STATE_SCHEMA_VERSION,
      capturedAt: row.created_at,
      state: { ...parseWorkspaceState(row.state_json, row.workspace_id), isDirty: false },
    },
  };
}

function mapDevice(row: CloudDeviceRow, currentDeviceId: string | null): Device {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.device_name,
    platform: row.device_type,
    userAgent: row.user_agent,
    lastSeenAt: row.last_active_at,
    createdAt: row.created_at,
    isCurrent: row.id === currentDeviceId,
    lastSyncAt: row.last_sync_at,
  };
}

function mapRecoveryEvent(row: CloudRecoveryEventRow): RecoveryEvent {
  const eventType = recoveryEventTypeSchema.safeParse(row.recovery_type);
  if (!eventType.success) {
    throw new AppError("VALIDATION", `Recovery event type "${row.recovery_type}" is not supported.`);
  }
  const metadata = parseRecoveryMetadata(row.metadata);
  return {
    id: row.id,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    snapshotId: row.snapshot_id,
    eventType: eventType.data,
    metadata,
    createdAt: row.created_at,
  };
}

async function requireOwnedDeviceId(
  supabase: Awaited<ReturnType<typeof requireAuthenticatedServerContext>>["supabase"],
  userId: string,
  value: unknown,
): Promise<string | null> {
  if (value === null || value === undefined) {
    return null;
  }
  const deviceId = parseUuid(value, "Device ID");
  const { data, error } = await supabase
    .from("devices")
    .select("id")
    .eq("id", deviceId)
    .eq("user_id", userId)
    .maybeSingle();
  ensureNoDatabaseError(error);
  if (!data) {
    throw new AppError("NOT_FOUND", "This device is not registered to your account.");
  }
  return deviceId;
}

export async function listCloudWorkspacesAction(): Promise<Workspace[]> {
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase
    .from("workspaces")
    .select("*")
    .eq("user_id", user.id)
    .order("updated_at", { ascending: false });
  ensureNoDatabaseError(error);
  return requireData(data, "Could not read workspaces.").map(mapWorkspace);
}

export async function checkCloudAvailabilityAction(): Promise<void> {
  const { supabase } = await requireAuthenticatedServerContext();
  const { error } = await supabase
    .from("workspaces")
    .select("id", { head: true })
    .limit(1);
  ensureNoDatabaseError(error);
}

export async function getCloudWorkspaceAction(id: string): Promise<Workspace | null> {
  const workspaceId = parseUuid(id, "Workspace ID");
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase
    .from("workspaces")
    .select("*")
    .eq("id", workspaceId)
    .eq("user_id", user.id)
    .maybeSingle();
  ensureNoDatabaseError(error);
  return data ? mapWorkspace(data) : null;
}

export async function createCloudWorkspaceAction(input: {
  name: string;
  description: string;
  deviceId: string | null;
}): Promise<Workspace> {
  const name = parseWorkspaceName(input.name);
  const description = parseWorkspaceDescription(input.description);
  const { supabase, user } = await requireAuthenticatedServerContext();
  const deviceId = await requireOwnedDeviceId(supabase, user.id, input.deviceId);
  const id = createStableId();
  const initialState = createDefaultWorkspaceState(id);
  const state: WorkspaceState = {
    ...initialState,
    formValues: {
      ...initialState.formValues,
      workspace: { name, description },
    },
  };
  const { data, error } = await supabase
    .from("workspaces")
    .insert({
      id,
      user_id: user.id,
      title: name,
      description,
      current_state: toJson(state),
      state_json: toJson(state),
      schema_version: STATE_SCHEMA_VERSION,
      origin_device_id: deviceId,
    })
    .select("*")
    .single();
  ensureNoDatabaseError(error);
  return mapWorkspace(requireData(data, "Workspace creation returned no record."));
}

export async function applyCloudSyncOperationAction(input: {
  operationId: string;
  workspaceId: string;
  deviceId: string | null;
  baseVersion: number | null;
  baseRevisionId: string | null;
  operationType: "upsert_workspace" | "delete_workspace";
  name: string;
  description: string;
  state: unknown;
  deletedAt: string | null;
  resolution: { conflictId: string; choice: WorkspaceConflictDecision } | null;
}): Promise<{
  status: "applied" | "conflict";
  operationId: string;
  operationVersion: number | null;
  workspace: Workspace;
}> {
  const operationId = parseUuid(input.operationId, "Operation ID");
  const workspaceId = parseUuid(input.workspaceId, "Workspace ID");
  const baseVersion = input.baseVersion === null
    ? null
    : z.number().int().nonnegative().safeParse(input.baseVersion);
  if (baseVersion !== null && !baseVersion.success) {
    throw new AppError("VALIDATION", "Base workspace version must be a non-negative integer.");
  }
  const baseRevisionId = input.baseRevisionId === null
    ? null
    : parseUuid(input.baseRevisionId, "Base revision ID");
  const deletedAt = input.deletedAt === null
    ? null
    : z.string().datetime().parse(input.deletedAt);
  const resolution = input.resolution
    ? {
        conflictId: parseUuid(input.resolution.conflictId, "Conflict ID"),
        choice: workspaceConflictDecisionSchema.parse(input.resolution.choice),
      }
    : null;
  const name = parseWorkspaceName(input.name);
  const description = parseWorkspaceDescription(input.description);
  const state = { ...parseWorkspaceState(input.state, workspaceId), isDirty: false };
  const { supabase, user } = await requireAuthenticatedServerContext();
  const deviceId = await requireOwnedDeviceId(supabase, user.id, input.deviceId);
  const { data, error } = await supabase.rpc("apply_workspace_sync_operation", {
    p_operation_id: operationId,
    p_workspace_id: workspaceId,
    p_device_id: deviceId,
    p_base_version: baseVersion === null ? null : baseVersion.data,
    p_base_revision_id: baseRevisionId,
    p_operation_type: input.operationType,
    p_title: name,
    p_description: description,
    p_schema_version: STATE_SCHEMA_VERSION,
    p_state_json: toJson(state),
    p_deleted_at: deletedAt,
    p_resolution: resolution
      ? toJson({ conflict_id: resolution.conflictId, choice: resolution.choice })
      : null,
  });
  ensureNoDatabaseError(error);
  const row = requireData(data?.[0] ?? null, "Sync operation returned no result.");
  if (row.outcome !== "applied" && row.outcome !== "conflict") {
    throw new AppError("PERSISTENCE", "The server returned an invalid sync operation result.");
  }
  const workspace: Workspace = {
    id: row.workspace_id,
    ownerId: row.user_id,
    name: row.title,
    description: row.description,
    schemaVersion: STATE_SCHEMA_VERSION,
    state: { ...parseWorkspaceState(row.state_json, row.workspace_id), isDirty: false },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    originDeviceId: row.origin_device_id,
    cloudVersion: row.current_version,
    cloudRevisionId: row.current_revision_id,
    parentRevisionId: row.parent_revision_id,
    baseRevisionId: row.current_revision_id,
    baseName: row.title,
    baseDescription: row.description,
    baseDeletedAt: row.deleted_at,
    baseState: { ...parseWorkspaceState(row.state_json, row.workspace_id), isDirty: false },
    deletedAt: row.deleted_at,
  };
  return {
    status: row.outcome,
    operationId: row.operation_id,
    operationVersion: row.operation_version,
    workspace,
  };
}

export async function listCloudSyncOperationsAction(): Promise<SyncOperation[]> {
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase
    .from("sync_operations")
    .select("operation_id,workspace_id,device_id,operation_type,status,payload,error_message,created_at,completed_at,applied_at,base_version,base_revision_id,resolution_of,resolution_choice")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(50);
  ensureNoDatabaseError(error);
  return requireData(data, "Could not read synchronization history.").map((row) => {
    const status = syncOperationStatusSchema.safeParse(row.status);
    const operationType = syncOperationTypeSchema.safeParse(row.operation_type);
    if (!status.success || !operationType.success) {
      throw new AppError("VALIDATION", "Synchronization history contains an unsupported operation.");
    }
    return {
      id: row.operation_id,
      userId: user.id,
      workspaceId: row.workspace_id,
      deviceId: row.device_id,
      operationType: operationType.data,
      status: status.data,
      payload: row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
        ? row.payload as Record<string, unknown>
        : {},
      errorMessage: row.error_message,
      createdAt: row.created_at,
      appliedAt: row.completed_at ?? row.applied_at,
      baseVersion: row.base_version,
      baseRevisionId: row.base_revision_id,
      resolutionOf: row.resolution_of,
      resolutionChoice: row.resolution_choice
        ? workspaceConflictDecisionSchema.parse(row.resolution_choice)
        : null,
    };
  });
}

function conflictWorkspaceSnapshot(workspace: Workspace): Json {
  const state = parseWorkspaceState(workspace.state, workspace.id);
  const snapshot = {
    id: workspace.id,
    ownerId: workspace.ownerId,
    name: workspace.name,
    description: workspace.description,
    schemaVersion: workspace.schemaVersion,
    state,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    originDeviceId: workspace.originDeviceId,
    cloudVersion: workspace.cloudVersion ?? null,
    cloudRevisionId: workspace.cloudRevisionId ?? null,
    parentRevisionId: workspace.parentRevisionId ?? null,
    deletedAt: workspace.deletedAt ?? null,
  };
  const json = toJson(snapshot);
  if (new TextEncoder().encode(JSON.stringify(json)).byteLength > MAX_STATE_JSON_LENGTH) {
    throw new AppError("VALIDATION", "A conflict branch is too large to preserve in cloud history.");
  }
  return json;
}

export async function recordWorkspaceConflictAction(
  conflict: WorkspaceConflictRecord,
): Promise<void> {
  const id = parseUuid(conflict.id, "Conflict ID");
  const workspaceId = parseUuid(conflict.workspaceId, "Workspace ID");
  const baseSnapshot = conflict.baseWorkspace
    ? conflictWorkspaceSnapshot(conflict.baseWorkspace)
    : null;
  const localSnapshot = conflictWorkspaceSnapshot(conflict.localWorkspace);
  const remoteSnapshot = conflictWorkspaceSnapshot(conflict.remoteWorkspace);
  const operationIds = conflict.operationIds.map((operationId) =>
    parseUuid(operationId, "Synchronization operation ID"),
  );
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { error } = await supabase.rpc("record_workspace_conflict", {
    p_conflict_id: id,
    p_workspace_id: workspaceId,
    p_base_version: conflict.baseVersion,
    p_base_revision_id: conflict.baseRevisionId,
    p_local_version: conflict.localVersion,
    p_local_revision_id: conflict.localRevisionId,
    p_remote_version: conflict.remoteVersion,
    p_remote_revision_id: conflict.remoteRevisionId,
    p_base_snapshot: baseSnapshot,
    p_local_snapshot: localSnapshot,
    p_remote_snapshot: remoteSnapshot,
    p_changed_fields: toJson(conflict.changes),
    p_local_device_id: conflict.localDeviceId,
    p_remote_device_id: conflict.remoteDeviceId,
    p_operation_ids: operationIds,
  });
  ensureNoDatabaseError(error);
  const { data: existingEvent, error: eventReadError } = await supabase
    .from("recovery_events")
    .select("id")
    .eq("user_id", user.id)
    .eq("workspace_id", workspaceId)
    .eq("recovery_type", "conflict_detected")
    .contains("metadata", { conflictId: id })
    .maybeSingle();
  ensureNoDatabaseError(eventReadError);
  if (!existingEvent) {
    const metadata = parseRecoveryMetadata({
        conflictId: id,
        localDeviceId: conflict.localDeviceId,
        remoteDeviceId: conflict.remoteDeviceId,
        localVersion: conflict.localVersion,
        remoteVersion: conflict.remoteVersion,
      });
    const { error: eventInsertError } = await supabase.from("recovery_events").insert({
      id: createStableId(),
      user_id: user.id,
      workspace_id: workspaceId,
      snapshot_id: null,
      recovery_type: "conflict_detected",
      metadata: toJson(metadata),
    });
    if (eventInsertError?.code === "23505") {
      return;
    }
    ensureNoDatabaseError(eventInsertError);
  }
}

export async function recordCloudDeviceSyncAction(deviceId: string): Promise<void> {
  const id = parseUuid(deviceId, "Device ID");
  const { supabase, user } = await requireAuthenticatedServerContext();
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("devices")
    .update({ last_active_at: now, last_sync_at: now })
    .eq("id", id)
    .eq("user_id", user.id)
    .select("id")
    .maybeSingle();
  ensureNoDatabaseError(error);
  if (!data) {
    throw new AppError("NOT_FOUND", "This device is not registered to your account.");
  }
}

export async function deleteCloudWorkspaceAction(id: string): Promise<void> {
  const workspaceId = parseUuid(id, "Workspace ID");
  const workspace = await getCloudWorkspaceAction(workspaceId);
  if (!workspace) {
    throw new AppError("NOT_FOUND", "This workspace is not available in your account.");
  }
  const deletedAt = new Date().toISOString();
  const operationId = createStableId();
  const result = await applyCloudSyncOperationAction({
    operationId,
    workspaceId,
    deviceId: null,
    baseVersion: workspace.cloudVersion ?? null,
    baseRevisionId: workspace.cloudRevisionId ?? null,
    operationType: "delete_workspace",
    name: workspace.name,
    description: workspace.description,
    state: {
      ...workspace.state,
      stateVersion: workspace.state.stateVersion + 1,
      capturedAt: deletedAt,
      lastModifiedAt: deletedAt,
      lastOperationId: operationId,
    },
    deletedAt,
    resolution: null,
  });
  if (result.status === "conflict") {
    throw new AppError("CONFLICT", "The workspace changed before it could be deleted. Refresh and review the new version.");
  }
}

export async function createCloudSnapshotAction(input: {
  workspaceId: string;
  label: string;
  deviceId: string | null;
  snapshotType?: "automatic" | "manual";
  state: unknown;
}): Promise<WorkspaceSnapshot> {
  const workspaceId = parseUuid(input.workspaceId, "Workspace ID");
  const label = input.label.trim();
  if (!label || label.length > 120) {
    throw new AppError("VALIDATION", "Snapshot label must be between 1 and 120 characters.");
  }
  const snapshotType = z.enum(["automatic", "manual"]).safeParse(input.snapshotType ?? "manual");
  if (!snapshotType.success) {
    validationError(snapshotType.error.issues);
  }
  const state = { ...parseWorkspaceState(input.state, workspaceId), isDirty: false };
  const { supabase, user } = await requireAuthenticatedServerContext();
  const deviceId = await requireOwnedDeviceId(supabase, user.id, input.deviceId);
  const { data: workspace, error: workspaceError } = await supabase
    .from("workspaces")
    .select("current_version")
    .eq("id", workspaceId)
    .eq("user_id", user.id)
    .maybeSingle();
  ensureNoDatabaseError(workspaceError);
  if (!workspace) {
    throw new AppError("NOT_FOUND", "This workspace is not available in your account.");
  }
  const { data, error } = await supabase
    .from("workspace_snapshots")
    .insert({
      id: createStableId(),
      workspace_id: workspaceId,
      user_id: user.id,
      version: workspace.current_version,
      schema_version: STATE_SCHEMA_VERSION,
      state_json: toJson(state),
      device_id: deviceId,
      label,
      snapshot_type: snapshotType.data,
    })
    .select("*")
    .single();
  ensureNoDatabaseError(error);
  return mapSnapshot(requireData(data, "Snapshot creation returned no record."));
}

export async function listCloudSnapshotsAction(workspaceId?: string): Promise<WorkspaceSnapshot[]> {
  const validatedWorkspaceId = workspaceId ? parseUuid(workspaceId, "Workspace ID") : null;
  const { supabase, user } = await requireAuthenticatedServerContext();
  let query = supabase
    .from("workspace_snapshots")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });
  if (validatedWorkspaceId) {
    query = query.eq("workspace_id", validatedWorkspaceId);
  }
  const { data, error } = await query;
  ensureNoDatabaseError(error);
  return requireData(data, "Could not read snapshots.").map(mapSnapshot);
}

export async function listCloudRecoveryEventsAction(workspaceId?: string): Promise<RecoveryEvent[]> {
  const validatedWorkspaceId = workspaceId ? parseUuid(workspaceId, "Workspace ID") : null;
  const { supabase, user } = await requireAuthenticatedServerContext();
  let query = supabase
    .from("recovery_events")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });
  if (validatedWorkspaceId) {
    query = query.eq("workspace_id", validatedWorkspaceId);
  }
  const { data, error } = await query;
  ensureNoDatabaseError(error);
  return requireData(data, "Could not read recovery events.").map(mapRecoveryEvent);
}

export async function recordCloudRecoveryEventAction(input: {
  workspaceId: string | null;
  snapshotId: string | null;
  eventType: RecoveryEventType;
  metadata: Record<string, unknown>;
}): Promise<RecoveryEvent> {
  const workspaceId = input.workspaceId ? parseUuid(input.workspaceId, "Workspace ID") : null;
  const snapshotId = input.snapshotId ? parseUuid(input.snapshotId, "Snapshot ID") : null;
  const parsedEventType = recoveryEventTypeSchema.safeParse(input.eventType);
  if (!parsedEventType.success) {
    validationError(parsedEventType.error.issues);
  }
  if (parsedEventType.data !== "state_sanitized") {
    throw new AppError("VALIDATION", "This activity event is recorded by a trusted server workflow.");
  }
  const metadata = parseRecoveryMetadata(input.metadata);
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase
    .from("recovery_events")
    .insert({
      id: createStableId(),
      user_id: user.id,
      workspace_id: workspaceId,
      snapshot_id: snapshotId,
      recovery_type: parsedEventType.data,
      metadata: toJson(metadata),
    })
    .select("*")
    .single();
  ensureNoDatabaseError(error);
  return mapRecoveryEvent(requireData(data, "Recovery event creation returned no record."));
}

export async function restoreCloudSnapshotAction(
  snapshotId: string,
  expectedCurrentVersion: number,
): Promise<Workspace> {
  const validatedSnapshotId = parseUuid(snapshotId, "Snapshot ID");
  if (!Number.isInteger(expectedCurrentVersion) || expectedCurrentVersion < 1) {
    throw new AppError("VALIDATION", "Expected cloud workspace version must be a positive integer.");
  }
  const { supabase } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase.rpc("restore_workspace_snapshot", {
    p_snapshot_id: validatedSnapshotId,
    p_expected_current_version: expectedCurrentVersion,
  });
  ensureNoDatabaseError(error);
  return mapWorkspace(requireData(data, "Snapshot restore returned no workspace."));
}

export async function cleanupCloudSnapshotsAction(retentionDays: number): Promise<number> {
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new AppError("VALIDATION", "Snapshot retention must be between 1 and 3650 days.");
  }
  const { supabase } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase.rpc("cleanup_workspace_snapshots", {
    p_retention_days: retentionDays,
  });
  ensureNoDatabaseError(error);
  if (typeof data !== "number" || data < 0) {
    throw new AppError("PERSISTENCE", "Snapshot cleanup returned an invalid result.");
  }
  return data;
}

export async function upsertCloudDeviceAction(input: {
  id: string;
  name: string;
  platform: DevicePlatform;
  userAgent: string;
}): Promise<Device> {
  const id = parseUuid(input.id, "Device ID");
  const name = deviceNameSchema.safeParse(input.name);
  if (!name.success) {
    validationError(name.error.issues);
  }
  const platform = devicePlatformSchema.safeParse(input.platform);
  if (!platform.success) {
    validationError(platform.error.issues);
  }
  const userAgent = z.string().max(1_000).safeParse(input.userAgent);
  if (!userAgent.success) {
    validationError(userAgent.error.issues);
  }
  const { supabase, user } = await requireAuthenticatedServerContext();
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("devices")
    .upsert({
      id,
      user_id: user.id,
      device_name: name.data,
      device_type: platform.data,
      user_agent: userAgent.data,
      last_active_at: now,
    }, { onConflict: "id" })
    .select("*")
    .single();
  ensureNoDatabaseError(error);
  return mapDevice(requireData(data, "Device registration returned no record."), id);
}

export async function listCloudDevicesAction(currentDeviceId: string | null): Promise<Device[]> {
  const validatedDeviceId = currentDeviceId ? parseUuid(currentDeviceId, "Device ID") : null;
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase
    .from("devices")
    .select("*")
    .eq("user_id", user.id)
    .order("last_active_at", { ascending: false });
  ensureNoDatabaseError(error);
  return requireData(data, "Could not read device records.").map((row) => mapDevice(row, validatedDeviceId));
}

export async function renameCloudDeviceAction(input: { id: string; name: string }): Promise<void> {
  const id = parseUuid(input.id, "Device ID");
  const name = deviceNameSchema.safeParse(input.name);
  if (!name.success) {
    validationError(name.error.issues);
  }
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase
    .from("devices")
    .update({ device_name: name.data, last_active_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", user.id)
    .select("id")
    .maybeSingle();
  ensureNoDatabaseError(error);
  if (!data) {
    throw new AppError("NOT_FOUND", "This device is not registered to your account.");
  }
}

export async function removeCloudDeviceAction(id: string): Promise<void> {
  const deviceId = parseUuid(id, "Device ID");
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { data, error } = await supabase
    .from("devices")
    .delete()
    .eq("id", deviceId)
    .eq("user_id", user.id)
    .select("id")
    .maybeSingle();
  ensureNoDatabaseError(error);
  if (!data) {
    throw new AppError("NOT_FOUND", "This device is not registered to your account.");
  }
}

export async function updateOwnProfileAction(input: { fullName: string }): Promise<{ fullName: string }> {
  const fullName = displayNameSchema.safeParse(input.fullName);
  if (!fullName.success) {
    validationError(fullName.error.issues);
  }
  const { supabase, user } = await requireAuthenticatedServerContext();
  const { error: authError } = await supabase.auth.updateUser({
    data: { full_name: fullName.data, display_name: fullName.data },
  });
  ensureNoDatabaseError(authError);
  const { error: profileError } = await supabase
    .from("profiles")
    .update({ full_name: fullName.data })
    .eq("id", user.id);
  ensureNoDatabaseError(profileError);
  return { fullName: fullName.data };
}
