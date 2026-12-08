import { AppError } from "@/lib/errors";
import { createStableId } from "@/lib/ids";
import { nowIso } from "@/lib/utils";
import { STATE_SCHEMA_VERSION } from "@/types/state-schema";
import type { WorkspaceState } from "@/types/workspace";
import {
  workspaceOperationalStateSchema,
  workspaceStateSchema,
} from "@/lib/validation/schemas";
import { sanitizeRecord } from "@/utils/sanitize-state";

const MAX_SERIALIZED_STATE_LENGTH = 250_000;
const STATE_METADATA_FIELDS = new Set([
  "schemaVersion",
  "stateVersion",
  "capturedAt",
  "lastModifiedAt",
  "lastOperationId",
  "isDirty",
]);

function validationError(issues: { message: string }[]): never {
  throw new AppError("VALIDATION", issues.map((issue) => issue.message).join(" "));
}

function parseJsonInput(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new AppError("VALIDATION", "Workspace state is not valid JSON.", error);
  }
}

function migrateWorkflowProgress(workflowStage: string): WorkspaceState["workflowProgress"] {
  const currentStepId = workflowStage === "in_progress"
    ? "add_widgets"
    : workflowStage === "review"
      ? "review_analytics"
      : workflowStage === "complete"
        ? "save_publish"
        : "create_dashboard";
  const stepIndex = [
    "create_dashboard",
    "add_widgets",
    "configure_filters",
    "edit_notes",
    "review_analytics",
    "save_publish",
  ].indexOf(currentStepId);
  return {
    flowId: "analytics_dashboard",
    currentStepId,
    completedStepIds: [
      "create_dashboard",
      "add_widgets",
      "configure_filters",
      "edit_notes",
      "review_analytics",
      "save_publish",
    ].slice(0, stepIndex) as WorkspaceState["workflowProgress"]["completedStepIds"],
  };
}

function migratePendingActionType(kind: unknown): string {
  if (kind === "mutate") {
    return "edit_dashboard";
  }
  return typeof kind === "string" ? kind : "";
}

function isConfirmationRequiredType(type: unknown): boolean {
  return type === "publish" ||
    type === "delete" ||
    type === "payment" ||
    type === "external_submission";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseLegacyState(value: unknown, workspaceId: string): WorkspaceState {
  const parsed = workspaceOperationalStateSchema.safeParse(value);
  if (!parsed.success) {
    validationError(parsed.error.issues);
  }
  const timestamp = parsed.data.lastLocalSavedAt ?? nowIso();
  const migrated = {
    workspaceId,
    schemaVersion: STATE_SCHEMA_VERSION,
    stateVersion: 1,
    activeRoute: parsed.data.navigation.currentPath,
    activeTab: parsed.data.navigation.selectedPanel,
    activePanel: parsed.data.navigation.selectedPanel,
    activeComponentId: parsed.data.selectedComponentIds[0] ?? null,
    scrollPositions: parsed.data.navigation.scrollPositions,
    selectedComponents: parsed.data.selectedComponentIds,
    componentStates: {},
    filters: parsed.data.filters,
    searchQueries: parsed.data.filters.query
      ? { filter: parsed.data.filters.query }
      : {},
    unsavedContent: { document: parsed.data.unsavedWork },
    formValues: {},
    workflowStage: parsed.data.workflowStage,
    completedSteps: [],
    workflowProgress: migrateWorkflowProgress(parsed.data.workflowStage),
    pendingActions: parsed.data.pendingActions.map((action) => {
      const createdAt = action.createdAt;
      return {
        id: action.id,
        label: action.label,
        type: migratePendingActionType(action.kind),
        status: isConfirmationRequiredType(migratePendingActionType(action.kind))
          ? "requires_confirmation"
          : "pending",
        payload: action.payload as WorkspaceState["pendingActions"][number]["payload"],
        idempotencyKey: action.id,
        createdAt,
        updatedAt: createdAt,
      };
    }),
    temporaryCalculations: {},
    userPreferences: {},
    capturedAt: timestamp,
    lastModifiedAt: timestamp,
    lastOperationId: `migration:${workspaceId}:schema-1`,
    isDirty: false,
  };
  const validated = workspaceStateSchema.safeParse(migrated);
  if (!validated.success) {
    validationError(validated.error.issues);
  }
  return validated.data;
}

export function deserializeWorkspaceState(
  value: unknown,
  workspaceId: string,
): WorkspaceState {
  const parsedInput = parseJsonInput(value);
  const sanitized = sanitizeRecord(parsedInput);
  if (!isRecord(sanitized)) {
    throw new AppError("VALIDATION", "Workspace state must be a JSON object.");
  }

  const schemaVersion = sanitized.schemaVersion;
  if (schemaVersion === 1) {
    return parseLegacyState(sanitized, workspaceId);
  }
  if (schemaVersion !== STATE_SCHEMA_VERSION) {
    throw new AppError("VALIDATION", `Workspace state schema version "${String(schemaVersion)}" is not supported.`);
  }

  const parsedState = workspaceStateSchema.safeParse(normalizeCurrentState(sanitized));
  if (!parsedState.success) {
    validationError(parsedState.error.issues);
  }

  function normalizeCurrentState(value: Record<string, unknown>): Record<string, unknown> {
    const selectedComponents = Array.isArray(value.selectedComponents)
      ? value.selectedComponents.filter((item): item is string => typeof item === "string")
      : [];
    const pendingActions = Array.isArray(value.pendingActions)
      ? value.pendingActions.map((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            return item;
          }
          const action = item as Record<string, unknown>;
          const { kind, ...rest } = action;
          const isLegacyAction = typeof action.type !== "string" && typeof kind === "string";
          const type = typeof action.type === "string"
            ? action.type
            : migratePendingActionType(kind);
          const createdAt = action.createdAt;
          return {
            ...rest,
            type,
            status: action.status === "running"
              ? "in_progress"
              : action.status ?? (isLegacyAction
                ? isConfirmationRequiredType(type) ? "requires_confirmation" : "pending"
                : undefined),
            idempotencyKey: action.idempotencyKey ?? action.id,
            createdAt,
            updatedAt: action.updatedAt ?? createdAt,
          };
        })
      : value.pendingActions;
    return {
      ...value,
      activeComponentId: value.activeComponentId === undefined
        ? selectedComponents[0] ?? null
        : value.activeComponentId,
      workflowProgress: value.workflowProgress ?? migrateWorkflowProgress(
        typeof value.workflowStage === "string" ? value.workflowStage : "intake",
      ),
      pendingActions,
    };
  }

  if (parsedState.data.workspaceId !== workspaceId) {
    throw new AppError("VALIDATION", "Workspace state belongs to a different workspace.");
  }
  return parsedState.data;
}

export function serializeWorkspaceState(value: unknown, workspaceId: string): string {
  const state = deserializeWorkspaceState(value, workspaceId);
  const serialized = JSON.stringify(state);
  if (!serialized || serialized.length > MAX_SERIALIZED_STATE_LENGTH) {
    throw new AppError("VALIDATION", "Workspace state is too large to serialize.");
  }
  return serialized;
}

function comparableState(state: WorkspaceState): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(state).filter(([key]) => !STATE_METADATA_FIELDS.has(key)),
    ),
  );
}

export function captureWorkspaceState(
  current: WorkspaceState,
  patch: Partial<WorkspaceState>,
): WorkspaceState {
  const candidate = {
    ...current,
    ...patch,
    workspaceId: current.workspaceId,
    schemaVersion: STATE_SCHEMA_VERSION,
  };
  const normalized = deserializeWorkspaceState(candidate, current.workspaceId);
  if (comparableState(normalized) === comparableState(current)) {
    return current;
  }

  const timestamp = nowIso();
  return {
    ...normalized,
    stateVersion: current.stateVersion + 1,
    capturedAt: timestamp,
    lastModifiedAt: timestamp,
    lastOperationId: createStableId(),
    isDirty: true,
  };
}
