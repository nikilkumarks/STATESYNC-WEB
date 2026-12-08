import { STATE_SCHEMA_VERSION } from "@/types/state-schema";
import type { WorkspaceState } from "@/types/workspace";
import { nowIso } from "@/lib/utils";
import { createStableId } from "@/lib/ids";

export function createDefaultWorkspaceState(workspaceId: string): WorkspaceState {
  const timestamp = nowIso();
  return {
    workspaceId,
    schemaVersion: STATE_SCHEMA_VERSION,
    stateVersion: 1,
    activeRoute: `/workspace/${workspaceId}`,
    activeTab: "canvas",
    activePanel: "canvas",
    activeComponentId: "revenue",
    scrollPositions: {},
    selectedComponents: ["revenue", "engagement", "pipeline"],
    componentStates: {
      revenue: { visible: true, range: "30d" },
      engagement: { visible: true, range: "30d" },
      pipeline: { visible: true, range: "30d" },
    },
    searchQueries: {},
    unsavedContent: { document: "" },
    formValues: {},
    workflowStage: "intake",
    completedSteps: [],
    workflowProgress: {
      flowId: "analytics_dashboard",
      currentStepId: "create_dashboard",
      completedStepIds: [],
    },
    filters: {
      query: "",
      tags: [],
      assigneeIds: [],
      includeArchived: false,
    },
    pendingActions: [],
    temporaryCalculations: {
      revenueForecast: 125_000,
      conversionRate: 4.8,
    },
    userPreferences: {},
    capturedAt: timestamp,
    lastModifiedAt: timestamp,
    lastOperationId: createStableId(),
    isDirty: false,
  };
}
