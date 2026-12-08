import type { DeviceId, PendingActionId, UserId, WorkspaceId } from "@/types/ids";
import type { StateSchemaVersion } from "@/types/state-schema";

export type WorkspaceJsonValue =
  | string
  | number
  | boolean
  | null
  | WorkspaceJsonObject
  | WorkspaceJsonValue[];

export interface WorkspaceJsonObject {
  [key: string]: WorkspaceJsonValue;
}

export type WorkflowStage =
  | "intake"
  | "in_progress"
  | "review"
  | "blocked"
  | "complete";

export const ANALYTICS_WORKFLOW_STEPS = [
  { id: "create_dashboard", label: "Create a dashboard" },
  { id: "add_widgets", label: "Add and select widgets" },
  { id: "configure_filters", label: "Configure filters" },
  { id: "edit_notes", label: "Edit notes" },
  { id: "review_analytics", label: "Review analytics" },
  { id: "save_publish", label: "Save and publish" },
] as const;

export type AnalyticsWorkflowStepId = (typeof ANALYTICS_WORKFLOW_STEPS)[number]["id"];

export type PendingActionType =
  | "navigate"
  | "edit_dashboard"
  | "export"
  | "notify"
  | "publish"
  | "delete"
  | "payment"
  | "external_submission";

export type PendingActionStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "failed"
  | "requires_confirmation";

export interface WorkspaceFilters {
  query: string;
  tags: string[];
  assigneeIds: UserId[];
  includeArchived: boolean;
}

export interface PendingAction {
  id: PendingActionId;
  label: string;
  type: PendingActionType;
  status: PendingActionStatus;
  payload: WorkspaceJsonObject;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceState {
  workspaceId: WorkspaceId;
  schemaVersion: StateSchemaVersion;
  stateVersion: number;
  activeRoute: string;
  activeTab: string;
  activePanel: "canvas" | "inspector" | "timeline";
  activeComponentId: string | null;
  scrollPositions: Record<string, number>;
  selectedComponents: string[];
  componentStates: Record<string, WorkspaceJsonObject>;
  searchQueries: Record<string, string>;
  unsavedContent: Record<string, string>;
  formValues: Record<string, WorkspaceJsonObject>;
  workflowStage: WorkflowStage;
  completedSteps: string[];
  workflowProgress: {
    flowId: "analytics_dashboard";
    currentStepId: AnalyticsWorkflowStepId;
    completedStepIds: AnalyticsWorkflowStepId[];
  };
  filters: WorkspaceFilters;
  pendingActions: PendingAction[];
  temporaryCalculations: Record<string, WorkspaceJsonValue>;
  userPreferences: Record<string, WorkspaceJsonValue>;
  capturedAt: string;
  lastModifiedAt: string;
  lastOperationId: string;
  isDirty: boolean;
}

export interface Workspace {
  id: WorkspaceId;
  ownerId: UserId | null;
  name: string;
  description: string;
  schemaVersion: StateSchemaVersion;
  state: WorkspaceState;
  updatedAt: string;
  createdAt: string;
  originDeviceId: DeviceId | null;
  cloudVersion?: number | null;
  cloudRevisionId?: string | null;
  parentRevisionId?: string | null;
  baseRevisionId?: string | null;
  baseName?: string;
  baseDescription?: string;
  baseDeletedAt?: string | null;
  baseState?: WorkspaceState;
  deletedAt?: string | null;
}

export const WORKFLOW_STAGES: readonly WorkflowStage[] = [
  "intake",
  "in_progress",
  "review",
  "blocked",
  "complete",
] as const;
