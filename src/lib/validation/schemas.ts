import { z } from "zod";
import type { WorkspaceJsonValue } from "@/types/workspace";
import { STATE_SCHEMA_VERSION } from "@/types/state-schema";

export const emailSchema = z.string().trim().email("Enter a valid email address.");

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters.")
  .max(72, "Password must be at most 72 characters.");

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required.")
  .max(80, "Name must be at most 80 characters.");

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, "Workspace name is required.")
  .max(120, "Workspace name must be at most 120 characters.");

export const workspaceDescriptionSchema = z
  .string()
  .max(2000, "Description must be at most 2000 characters.");

export const workflowStageSchema = z.enum([
  "intake",
  "in_progress",
  "review",
  "blocked",
  "complete",
]);

const analyticsWorkflowStepSchema = z.enum([
  "create_dashboard",
  "add_widgets",
  "configure_filters",
  "edit_notes",
  "review_analytics",
  "save_publish",
]);
const pendingActionTypeSchema = z.enum([
  "navigate",
  "edit_dashboard",
  "export",
  "notify",
  "publish",
  "delete",
  "payment",
  "external_submission",
]);
const pendingActionStatusSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
  "failed",
  "requires_confirmation",
]);

function isWorkspaceJsonValue(
  value: unknown,
  ancestors = new WeakSet<object>(),
  depth = 0,
  budget = { nodes: 0 },
): value is WorkspaceJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return true;
  }
  if (!value || typeof value !== "object" || depth > 32 || ++budget.nodes > 20_000) {
    return false;
  }
  if (ancestors.has(value)) {
    return false;
  }
  if (!Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }
  }

  ancestors.add(value);
  const valid = Array.isArray(value)
    ? value.every((nested) => isWorkspaceJsonValue(nested, ancestors, depth + 1, budget))
    : Object.values(value).every((nested) => isWorkspaceJsonValue(nested, ancestors, depth + 1, budget));
  ancestors.delete(value);
  return valid;
}

const workspaceJsonValueSchema = z.custom<WorkspaceJsonValue>(isWorkspaceJsonValue, {
  message: "Value must be safe JSON data.",
});
const workspaceJsonObjectSchema = z.record(z.string().max(200), workspaceJsonValueSchema);

export const workspaceOperationalStateSchema = z.object({
  schemaVersion: z.literal(1),
  unsavedWork: z.string().max(50_000),
  selectedComponentIds: z.array(z.string().min(1).max(200)).max(200),
  workflowStage: workflowStageSchema,
  filters: z.object({
    query: z.string().max(200),
    tags: z.array(z.string().min(1).max(40)).max(20),
    assigneeIds: z.array(z.string().uuid()).max(200),
    includeArchived: z.boolean(),
  }).strict(),
  navigation: z.object({
    currentPath: z.string().max(2_000),
    selectedPanel: z.enum(["canvas", "inspector", "timeline"]),
    scrollPositions: z.record(z.string(), z.number().finite().nonnegative()),
  }).strict(),
  pendingActions: z.array(z.object({
    id: z.string().uuid(),
    label: z.string().min(1).max(200),
    kind: z.enum(["navigate", "mutate", "export", "notify"]),
    payload: z.record(z.string(), z.unknown()),
    createdAt: z.string().datetime(),
  }).strict()).max(200),
  lastLocalSavedAt: z.string().datetime().nullable(),
}).strict();

export const workspaceStateSchema = z.object({
  workspaceId: z.string().uuid(),
  schemaVersion: z.literal(STATE_SCHEMA_VERSION),
  stateVersion: z.number().int().positive(),
  activeRoute: z.string().max(2_000),
  activeTab: z.string().min(1).max(120),
  activePanel: z.enum(["canvas", "inspector", "timeline"]),
  activeComponentId: z.string().min(1).max(200).nullable(),
  scrollPositions: z.record(z.string().max(2_000), z.number().finite().nonnegative()),
  selectedComponents: z.array(z.string().min(1).max(200)).max(200),
  componentStates: z.record(z.string().max(200), workspaceJsonObjectSchema),
  filters: z.object({
    query: z.string().max(200),
    tags: z.array(z.string().min(1).max(40)).max(20),
    assigneeIds: z.array(z.string().uuid()).max(200),
    includeArchived: z.boolean(),
  }).strict(),
  searchQueries: z.record(z.string().max(120), z.string().max(500)),
  unsavedContent: z.record(z.string().max(120), z.string().max(50_000)),
  formValues: z.record(z.string().max(120), workspaceJsonObjectSchema),
  workflowStage: workflowStageSchema,
  completedSteps: z.array(z.string().min(1).max(120)).max(200),
  workflowProgress: z.object({
    flowId: z.literal("analytics_dashboard"),
    currentStepId: analyticsWorkflowStepSchema,
    completedStepIds: z.array(analyticsWorkflowStepSchema).max(6),
  }).strict(),
  pendingActions: z.array(z.object({
    id: z.string().uuid(),
    label: z.string().min(1).max(200),
    type: pendingActionTypeSchema,
    status: pendingActionStatusSchema,
    payload: workspaceJsonObjectSchema,
    idempotencyKey: z.string().min(1).max(200),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  }).strict()).max(200),
  temporaryCalculations: z.record(z.string().max(120), workspaceJsonValueSchema),
  userPreferences: z.record(z.string().max(120), workspaceJsonValueSchema),
  capturedAt: z.string().datetime(),
  lastModifiedAt: z.string().datetime(),
  lastOperationId: z.string().min(1).max(200),
  isDirty: z.boolean(),
}).strict();

export const loginSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

export const registerSchema = z.object({
  displayName: displayNameSchema,
  email: emailSchema,
  password: passwordSchema,
});

export const workspaceDraftSchema = z.object({
  name: workspaceNameSchema,
  description: workspaceDescriptionSchema,
  unsavedContent: z.string().max(50_000, "Unsaved work exceeds the 50k character limit."),
  selectedComponents: z.array(z.string().min(1)).max(200),
  workflowStage: workflowStageSchema,
  filterQuery: z.string().max(200),
  filterTags: z.array(z.string().min(1).max(40)).max(20),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type WorkspaceDraftInput = z.infer<typeof workspaceDraftSchema>;
