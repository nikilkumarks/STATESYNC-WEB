import { AppError } from "@/lib/errors";
import { nowIso } from "@/lib/utils";
import type { WorkflowReconstructionSummary } from "@/types/recovery";
import type { PendingAction, Workspace, WorkspaceState } from "@/types/workspace";

type RestoredStateElement = WorkflowReconstructionSummary["restoredElements"][number];

const CONFIRMATION_REQUIRED_TYPES = new Set([
  "publish",
  "delete",
  "payment",
  "external_submission",
]);

const ACTION_STATUS_PRIORITY: Record<PendingAction["status"], number> = {
  pending: 0,
  in_progress: 1,
  failed: 2,
  requires_confirmation: 3,
  completed: 4,
};

export function isConfirmationRequiredAction(action: Pick<PendingAction, "type">): boolean {
  return CONFIRMATION_REQUIRED_TYPES.has(action.type);
}

export function preparePendingActionsForRecovery(
  actions: PendingAction[],
): PendingAction[] {
  const actionsByKey = new Map<string, PendingAction>();
  const recovered: PendingAction[] = [];

  for (const action of actions) {
    const previous = actionsByKey.get(action.idempotencyKey);
    if (previous) {
      if (
        previous.type !== action.type ||
        previous.label !== action.label ||
        JSON.stringify(previous.payload) !== JSON.stringify(action.payload)
      ) {
        throw new AppError(
          "VALIDATION",
          `Pending actions share idempotency key "${action.idempotencyKey}" but have different payloads.`,
        );
      }
      if (ACTION_STATUS_PRIORITY[action.status] > ACTION_STATUS_PRIORITY[previous.status]) {
        actionsByKey.set(action.idempotencyKey, action);
      }
      continue;
    }
    actionsByKey.set(action.idempotencyKey, action);
  }

  const now = nowIso();
  for (const action of actionsByKey.values()) {
    const status = isConfirmationRequiredAction(action) &&
      (action.status === "pending" || action.status === "in_progress")
      ? "requires_confirmation"
      : action.status === "in_progress"
        ? "pending"
        : action.status;
    recovered.push(status === action.status ? action : { ...action, status, updatedAt: now });
  }
  return recovered;
}

export function transitionPendingAction(
  action: PendingAction,
  nextStatus: PendingAction["status"],
  explicitlyConfirmed = false,
): PendingAction {
  if (
    action.status === "requires_confirmation" &&
    nextStatus === "in_progress" &&
    !explicitlyConfirmed
  ) {
    throw new AppError("VALIDATION", "Review and confirm this action before continuing it.");
  }
  if (
    isConfirmationRequiredAction(action) &&
    nextStatus === "in_progress" &&
    !explicitlyConfirmed
  ) {
    throw new AppError("VALIDATION", "This action requires explicit confirmation before continuing.");
  }
  if (action.status === "completed" || action.status === "failed") {
    throw new AppError("VALIDATION", "A finished action cannot be resumed.");
  }
  return { ...action, status: nextStatus, updatedAt: nowIso() };
}

export function summarizeWorkspaceReconstruction(
  workspace: Workspace,
  state: WorkspaceState,
  snapshotStateVersion = state.stateVersion,
): WorkflowReconstructionSummary {
  const stepLabels = new Map<string, string>([
    ["create_dashboard", "Create a dashboard"],
    ["add_widgets", "Add and select widgets"],
    ["configure_filters", "Configure filters"],
    ["edit_notes", "Edit notes"],
    ["review_analytics", "Review analytics"],
    ["save_publish", "Save and publish"],
  ]);
  const selectedComponent = state.activeComponentId
    ?? state.selectedComponents[0]
    ?? "None selected";
  const searchQueries = Object.entries(state.searchQueries)
    .filter(([, query]) => query.length > 0)
    .map(([name, query]) => `${name}: ${query}`);
  const filters = [
    state.filters.query ? `Filter query: ${state.filters.query}` : null,
    state.filters.tags.length ? `Tags: ${state.filters.tags.join(", ")}` : null,
    state.filters.assigneeIds.length ? `Assignees: ${state.filters.assigneeIds.join(", ")}` : null,
    state.filters.includeArchived ? "Archived included" : null,
    searchQueries.length ? `Searches: ${searchQueries.join(", ")}` : null,
  ].filter(Boolean);
  const widgetIds = Object.keys(state.componentStates);
  const selectedWidgets = state.selectedComponents.join(", ") || "None";
  const calculations = Object.entries(state.temporaryCalculations)
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  const dashboardForm = state.formValues.workspace;
  const dashboardTitle = typeof dashboardForm?.name === "string" ? dashboardForm.name : workspace.name;
  const dashboardDescription = typeof dashboardForm?.description === "string"
    ? dashboardForm.description
    : workspace.description;
  const confirmationRequiredActionCount = state.pendingActions.filter(
    (action) => action.status === "requires_confirmation",
  ).length;
  const visibleScroll = state.scrollPositions[state.activeRoute] ?? 0;
  const restoredElements: RestoredStateElement[] = [
    {
      id: "workflow",
      label: "Current workflow step",
      value: stepLabels.get(state.workflowProgress.currentStepId) ?? state.workflowProgress.currentStepId,
    },
    {
      id: "completed-steps",
      label: "Completed workflow steps",
      value: state.workflowProgress.completedStepIds.map((id) => stepLabels.get(id) ?? id).join(", ") || "None",
    },
    { id: "dashboard", label: "Dashboard title and description", value: `${dashboardTitle} — ${dashboardDescription || "No description"}` },
    { id: "widgets", label: "Dashboard configuration", value: `${widgetIds.join(", ") || "No widget configurations"}; selected: ${selectedWidgets}` },
    { id: "selection", label: "Current selected component", value: selectedComponent },
    { id: "navigation", label: "Navigation and open tab", value: `${state.activeRoute} · ${state.activeTab}` },
    { id: "filters", label: "Active filters and search", value: filters.join(" · ") || "No filters" },
    { id: "scroll", label: "Scroll position", value: `${visibleScroll}px on the active route` },
    { id: "notes", label: "Unsaved notes", value: `${(state.unsavedContent.document ?? "").length} characters restored` },
    { id: "calculations", label: "Temporary calculations", value: calculations.join("; ") || "None" },
    {
      id: "actions",
      label: "Pending actions",
      value: state.pendingActions.map((action) => `${action.label} (${action.status})`).join("; ")
        || "None",
    },
  ];

  return {
    snapshotStateVersion,
    restoredStateVersion: state.stateVersion,
    currentStepId: state.workflowProgress.currentStepId,
    completedStepIds: [...state.workflowProgress.completedStepIds],
    restoredElements,
    pendingActionCount: state.pendingActions.length,
    confirmationRequiredActionCount,
  };
}
