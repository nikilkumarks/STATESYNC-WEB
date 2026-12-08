"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3,
  Check,
  Clock3,
  FileText,
  Filter,
  LayoutGrid,
  LoaderCircle,
  Plus,
  RotateCcw,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingState } from "@/components/ui/loading";
import { Modal } from "@/components/ui/modal";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  getAppPreferencesSnapshot,
  getDefaultPreferencesSnapshot,
  parseAppPreferencesSnapshot,
  subscribeAppPreferences,
} from "@/lib/preferences";
import { toErrorMessage } from "@/lib/errors";
import { createStableId } from "@/lib/ids";
import { deleteWorkspace, getWorkspace, saveWorkspace } from "@/lib/persistence/workspace-repository";
import { createWorkspaceSnapshot, listSnapshots, recoveryService } from "@/lib/recovery/local-recovery";
import { parseOrThrow } from "@/lib/validation/parse";
import { workspaceDraftSchema } from "@/lib/validation/schemas";
import { nowIso } from "@/lib/utils";
import { isSupabaseConfigured } from "@/lib/env";
import { getStoredDeviceId } from "@/services/device-service";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useWorkspaceSyncStore } from "@/stores/sync-store";
import { synchronizePendingOperations } from "@/services/sync-engine";
import { flushPendingWorkspacePersistence } from "@/services/workspace-persistence";
import {
  ANALYTICS_WORKFLOW_STEPS,
  WORKFLOW_STAGES,
  type AnalyticsWorkflowStepId,
  type PendingAction,
  type PendingActionType,
  type Workspace,
} from "@/types/workspace";
import type { WorkspaceSnapshot } from "@/types/snapshot";
import type { WorkflowReconstructionSummary } from "@/types/recovery";
import { WorkspaceStateInspector } from "@/components/workspace/workspace-state-inspector";
import {
  isConfirmationRequiredAction,
  summarizeWorkspaceReconstruction,
  transitionPendingAction,
} from "@/services/workflow-reconstruction";

const ANALYTICS_WIDGETS = [
  { id: "revenue", title: "Revenue trend", metric: "$84,290", change: "+18.4%", tag: "finance", values: [28, 38, 35, 54, 48, 69, 82] },
  { id: "engagement", title: "User engagement", metric: "68.2%", change: "+6.1%", tag: "engagement", values: [42, 48, 44, 58, 55, 66, 72] },
  { id: "pipeline", title: "Pipeline velocity", metric: "12.6 days", change: "-2.3 days", tag: "sales", values: [76, 64, 66, 55, 51, 42, 37] },
  { id: "conversion", title: "Conversion rate", metric: "4.8%", change: "+0.7%", tag: "sales", values: [34, 39, 43, 42, 51, 57, 64] },
  { id: "retention", title: "Customer retention", metric: "92.4%", change: "+2.2%", tag: "engagement", values: [74, 73, 78, 80, 83, 87, 91] },
];
const TABS = [
  { id: "canvas", label: "Canvas", icon: LayoutGrid },
  { id: "inspector", label: "Inspector", icon: FileText },
  { id: "timeline", label: "Timeline", icon: BarChart3 },
] as const;
const ACTION_TYPES: Array<{ value: PendingActionType; label: string }> = [
  { value: "edit_dashboard", label: "Update dashboard" },
  { value: "export", label: "Export report" },
  { value: "notify", label: "Send notification" },
  { value: "publish", label: "Publish dashboard · confirmation required" },
  { value: "delete", label: "Delete data · confirmation required" },
  { value: "payment", label: "Make payment · confirmation required" },
  { value: "external_submission", label: "Submit externally · confirmation required" },
];

function stageForWorkflowStep(step: AnalyticsWorkflowStepId): (typeof WORKFLOW_STAGES)[number] {
  if (step === "create_dashboard") return "intake";
  if (step === "add_widgets" || step === "configure_filters") return "in_progress";
  if (step === "edit_notes" || step === "review_analytics") return "review";
  return "complete";
}

function draftKey(workspace: Workspace): string {
  return JSON.stringify({
    name: workspace.name,
    description: workspace.description,
    state: workspace.state,
  });
}

export function WorkspaceEditor({ workspaceId }: { workspaceId: string }) {
  const router = useRouter();
  const activeRoute = usePathname();
  const user = useSessionStore((state) => state.user);
  const setActiveWorkspace = useWorkspaceStore((state) => state.setActiveWorkspace);
  const setWorkspace = setActiveWorkspace;
  const setWorkspaces = useWorkspaceStore((state) => state.setWorkspaces);
  const updateWorkspace = useWorkspaceStore((state) => state.updateWorkspace);
  const updateWorkspaceState = useWorkspaceStore((state) => state.updateWorkspaceState);
  const workspace = useWorkspaceStore((state) => state.activeWorkspace?.id === workspaceId
    ? state.activeWorkspace
    : null);
  const savedScrollPosition = workspace?.state.scrollPositions[activeRoute] ?? 0;
  const [savedDraftKey, setSavedDraftKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingLabel, setPendingLabel] = useState("");
  const [pendingActionType, setPendingActionType] = useState<PendingActionType>("edit_dashboard");
  const [snapshotLabel, setSnapshotLabel] = useState("Manual snapshot");
  const [syncing, setSyncing] = useState(false);
  const syncStatus = useWorkspaceSyncStore((state) => state.status);
  const pendingSyncCount = useWorkspaceSyncStore((state) => state.pendingCount);
  const lastSuccessfulSyncAt = useWorkspaceSyncStore((state) => state.lastSuccessfulAt);
  const [saving, setSaving] = useState(false);
  const [snapshotPreview, setSnapshotPreview] = useState<WorkspaceSnapshot | null>(null);
  const [snapshotExpected, setSnapshotExpected] = useState<{
    stateVersion: number;
    lastOperationId: string;
    cloudVersion?: number | null;
    ownerId?: string | null;
  } | null>(null);
  const [recoverySummary, setRecoverySummary] = useState<WorkflowReconstructionSummary | null>(null);
  const [restoring, setRestoring] = useState(false);
  const preferencesSnapshot = useSyncExternalStore(
    subscribeAppPreferences,
    getAppPreferencesSnapshot,
    getDefaultPreferencesSnapshot,
  );
  const { preferences, error: preferencesError } = parseAppPreferencesSnapshot(preferencesSnapshot);
  const isDirty = Boolean(workspace && (workspace.state.isDirty || savedDraftKey !== draftKey(workspace)));

  useEffect(() => {
    let cancelled = false;
    void getWorkspace(workspaceId, user?.id ?? null)
      .then((row) => {
        if (cancelled) {
          return;
        }
        if (!row) {
          setLoadError("This workspace is not available in your account.");
          return;
        }
        const locallyEdited = useWorkspaceStore.getState().workspaces.find(
          (item) => item.id === workspaceId,
        );
        const preferLocal = Boolean(
          locallyEdited?.state.isDirty &&
          (locallyEdited.state.stateVersion > row.state.stateVersion ||
            (locallyEdited.state.stateVersion === row.state.stateVersion &&
              locallyEdited.state.lastModifiedAt > row.state.lastModifiedAt)),
        );
        const selected = preferLocal && locallyEdited ? locallyEdited : row;
        setSavedDraftKey(draftKey(selected));
        setActiveWorkspace(selected);
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadError(toErrorMessage(error));
          toast.error(toErrorMessage(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [setActiveWorkspace, user?.id, workspaceId]);

  useEffect(() => {
    const current = useWorkspaceStore.getState().activeWorkspace;
    if (current?.id === workspaceId && current.state.activeRoute !== activeRoute) {
      updateWorkspaceState(workspaceId, { activeRoute });
    }
  }, [activeRoute, updateWorkspaceState, workspace?.id, workspaceId]);

  useEffect(() => {
    const current = useWorkspaceStore.getState().activeWorkspace;
    if (!current || current.id !== workspaceId) {
      return;
    }
    const preferenceValues = parseAppPreferencesSnapshot(preferencesSnapshot).preferences;
    const currentPreferences = current.state.userPreferences;
    if (Object.entries(preferenceValues).every(([key, value]) => currentPreferences[key] === value)) {
      return;
    }
    updateWorkspaceState(workspaceId, {
      userPreferences: { ...currentPreferences, ...preferenceValues },
    });
  }, [preferencesSnapshot, updateWorkspaceState, workspace?.id, workspaceId]);

  useEffect(() => {
    const initialWorkspace = useWorkspaceStore.getState().activeWorkspace;
    if (!initialWorkspace || initialWorkspace.id !== workspaceId) {
      return;
    }
    let timer: number | undefined;
    const captureScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const current = useWorkspaceStore.getState().activeWorkspace;
        const route = window.location.pathname;
        if (!current || current.id !== workspaceId) {
          return;
        }
        const scrollY = window.scrollY;
        if (current.state.scrollPositions[route] === scrollY) {
          return;
        }
        useWorkspaceStore.getState().updateWorkspaceState(workspaceId, {
          scrollPositions: { ...current.state.scrollPositions, [route]: scrollY },
        });
      }, 180);
    };
    const restoreScroll = window.requestAnimationFrame(() => {
      const current = useWorkspaceStore.getState().activeWorkspace;
      if (current?.id === workspaceId) {
        window.scrollTo(0, savedScrollPosition);
      }
    });
    window.addEventListener("scroll", captureScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(restoreScroll);
      window.removeEventListener("scroll", captureScroll);
    };
  }, [activeRoute, savedScrollPosition, workspace?.id, workspaceId]);

  useEffect(() => {
    if (!preferences.autoSave || !workspace || !isDirty) {
      return;
    }
    const timeout = window.setTimeout(() => {
      try {
        parseOrThrow(workspaceDraftSchema, {
          name: workspace.name,
          description: workspace.description,
          unsavedContent: workspace.state.unsavedContent.document ?? "",
          selectedComponents: workspace.state.selectedComponents,
          workflowStage: workspace.state.workflowStage,
          filterQuery: workspace.state.filters.query,
          filterTags: workspace.state.filters.tags,
        });
        void saveWorkspace(workspace)
          .then((saved) => {
            setWorkspace(saved);
            setSavedDraftKey(draftKey(saved));
          })
          .catch((error) => toast.error(toErrorMessage(error)));
      } catch (error) {
        toast.error(toErrorMessage(error));
      }
    }, 850);
    return () => window.clearTimeout(timeout);
  }, [isDirty, preferences.autoSave, savedDraftKey, setWorkspace, workspace]);

  function updateState(partial: Partial<Workspace["state"]>) {
    if (workspace) {
      updateWorkspaceState(workspace.id, partial);
    }
  }

  function updateWorkspaceDetails(patch: Partial<Pick<Workspace, "name" | "description">>) {
    if (!workspace) {
      return;
    }
    updateWorkspace(workspace.id, patch, {
      formValues: {
        ...workspace.state.formValues,
        workspace: {
          name: patch.name ?? workspace.name,
          description: patch.description ?? workspace.description,
        },
      },
    });
  }

  function setWorkflowStep(step: AnalyticsWorkflowStepId, completeCurrent = false) {
    const stage = stageForWorkflowStep(step);
    const stageIndex = WORKFLOW_STAGES.indexOf(stage);
    const currentStep = workspace?.state.workflowProgress.currentStepId;
    const completedStepIds = new Set(workspace?.state.workflowProgress.completedStepIds ?? []);
    if (completeCurrent && currentStep) {
      completedStepIds.add(currentStep);
    }
    updateState({
      workflowStage: stage,
      completedSteps: WORKFLOW_STAGES.slice(0, stageIndex),
      workflowProgress: {
        flowId: "analytics_dashboard",
        currentStepId: step,
        completedStepIds: [...completedStepIds] as AnalyticsWorkflowStepId[],
      },
    });
  }

  function continueWorkflow() {
    if (!workspace) return;
    const stepIndex = ANALYTICS_WORKFLOW_STEPS.findIndex(
      ({ id }) => id === workspace.state.workflowProgress.currentStepId,
    );
    const nextStep = ANALYTICS_WORKFLOW_STEPS[Math.min(stepIndex + 1, ANALYTICS_WORKFLOW_STEPS.length - 1)];
    if (!nextStep) return;
    setWorkflowStep(nextStep.id, true);
  }

  async function saveDraft(createSnapshot = false): Promise<Workspace | null> {
    if (!workspace) {
      return null;
    }
    setSaving(true);
    try {
      parseOrThrow(workspaceDraftSchema, {
        name: workspace.name,
        description: workspace.description,
        unsavedContent: workspace.state.unsavedContent.document ?? "",
        selectedComponents: workspace.state.selectedComponents,
        workflowStage: workspace.state.workflowStage,
        filterQuery: workspace.state.filters.query,
        filterTags: workspace.state.filters.tags,
      });
      const saved = await saveWorkspace(workspace);
      setWorkspace(saved);
      setSavedDraftKey(draftKey(saved));
      const workspaceSaveMessage = !isSupabaseConfigured()
        ? "Workspace saved on this device."
        : saved.state.isDirty
          ? "Workspace saved locally and queued for synchronization."
          : "Workspace synchronized to your account.";
      if (createSnapshot) {
        try {
          await createWorkspaceSnapshot({
            workspaceId: saved.id,
            ownerId: user?.id ?? saved.ownerId,
            label: snapshotLabel.trim() || "Snapshot on save",
            deviceId: getStoredDeviceId(user?.id ?? null),
            state: saved.state,
          });
          toast.success(isSupabaseConfigured()
            ? saved.state.isDirty
              ? navigator.onLine
                ? "Workspace queued locally; recovery snapshot saved to your account."
                : "Workspace and recovery snapshot saved on this device; sync will resume online."
              : "Workspace and recovery snapshot saved to your account."
            : "Workspace and recovery snapshot saved locally.");
        } catch (error) {
          toast.error(`${workspaceSaveMessage} Recovery snapshot failed: ${toErrorMessage(error)}`);
        }
      } else {
        toast.success(workspaceSaveMessage);
      }
      return saved;
    } catch (error) {
      toast.error(toErrorMessage(error));
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function removeWorkspace() {
    const confirmation = isSupabaseConfigured()
      ? "Delete this workspace? The deletion is versioned and can conflict with edits on other devices. Unsaved work will be flushed and both branches will remain available for review."
      : "Delete this local demo workspace from this browser? This cannot be undone.";
    if (!workspace || !window.confirm(confirmation)) {
      return;
    }
    setSaving(true);
    try {
      await flushPendingWorkspacePersistence();
      const current = await saveWorkspace(workspace);
      await deleteWorkspace(current.id);
      setWorkspaces(useWorkspaceStore.getState().workspaces.filter((item) => item.id !== current.id));
      setWorkspace(null);
      toast.success("Workspace deletion queued. Any conflicting edits will remain recoverable.");
      router.push("/dashboard");
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function createSnapshot() {
    const saved = await saveDraft();
    if (!saved) {
      return;
    }
    try {
      await createWorkspaceSnapshot({
        workspaceId: saved.id,
        ownerId: user?.id ?? saved.ownerId,
        label: snapshotLabel.trim() || "Untitled snapshot",
        deviceId: getStoredDeviceId(user?.id ?? null),
        state: saved.state,
      });
      toast.success(isSupabaseConfigured()
        ? navigator.onLine
          ? "Recovery snapshot saved to your account. Sensitive fields are excluded."
          : "Recovery snapshot saved on this device. Sensitive fields are excluded."
        : "Snapshot stored locally. Passwords and tokens are stripped.");
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }

  async function syncNow() {
    if (!workspace) {
      return;
    }
    setSyncing(true);
    try {
      await flushPendingWorkspacePersistence();
      const result = await synchronizePendingOperations({ force: true, workspaceId: workspace.id });
      if (result.status === "conflict") {
        toast.warning("Sync finished with a conflict. Resolve it in Settings.");
      } else if (result.status === "error" || result.status === "offline") {
        toast.error(useWorkspaceSyncStore.getState().lastError ?? "Synchronization could not complete.");
      } else if (result.pending > 0) {
        toast.message("Workspace changes remain queued and will retry.");
      } else {
        toast.success("Workspace synchronized.");
      }
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setSyncing(false);
    }
  }

  async function openLatestSnapshot() {
    try {
      const snapshots = await listSnapshots(workspaceId, user?.id ?? null);
      const [latestSnapshot] = snapshots;
      if (!latestSnapshot) {
        toast.message("No recovery snapshots for this workspace yet.");
        return;
      }
      if (workspace) {
        setSnapshotExpected({
          stateVersion: workspace.state.stateVersion,
          lastOperationId: workspace.state.lastOperationId,
          cloudVersion: workspace.cloudVersion,
          ownerId: workspace.ownerId,
        });
      }
      setSnapshotPreview(latestSnapshot);
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }

  async function restoreSnapshot() {
    if (!snapshotPreview || !snapshotExpected) {
      return;
    }
    setRestoring(true);
    try {
      const result = await recoveryService.restoreSnapshot(snapshotPreview.id, snapshotExpected);
      const restored = result.workspace;
      if (!restored) {
        throw new Error("The restored workspace could not be loaded.");
      }
      setWorkspace(restored);
      setSavedDraftKey(draftKey(restored));
      setSnapshotPreview(null);
      setSnapshotExpected(null);
      setRecoverySummary(result.summary);
      toast.success(isSupabaseConfigured()
        ? navigator.onLine
          ? "Workspace restored from its account snapshot."
          : "Snapshot restored locally; the change is queued for synchronization."
        : "Workspace restored from its local snapshot.");
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setRestoring(false);
    }
  }

  function toggleComponent(id: string) {
    if (!workspace) {
      return;
    }
    const selected = workspace.state.selectedComponents.includes(id)
      ? workspace.state.selectedComponents.filter((item) => item !== id)
      : [...workspace.state.selectedComponents, id];
    updateState({
      selectedComponents: selected,
      activeComponentId: selected.includes(id)
        ? id
        : selected[0] ?? null,
    });
  }

  function addPendingAction() {
    const label = pendingLabel.trim();
    if (!label || !workspace) {
      return;
    }
    enqueuePendingAction(label, pendingActionType);
    setPendingLabel("");
  }

  function enqueuePendingAction(label: string, type: PendingActionType) {
    if (!workspace || workspace.state.pendingActions.length >= 200) return;
    const timestamp = nowIso();
    const action: PendingAction = {
      id: createStableId(),
      label,
      type,
      status: isConfirmationRequiredAction({ type }) ? "requires_confirmation" : "pending",
      payload: {},
      idempotencyKey: createStableId(),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    updateState({ pendingActions: [...workspace.state.pendingActions, action] });
  }

  async function saveAndQueuePublish() {
    const saved = await saveDraft();
    if (saved) {
      enqueuePendingAction("Publish analytics dashboard", "publish");
      toast.message("Dashboard saved. Publishing is queued for explicit review and will not run automatically.");
    }
  }

  function updatePendingAction(actionId: string, nextStatus: PendingAction["status"], confirmed = false) {
    if (!workspace) return;
    try {
      updateState({
        pendingActions: workspace.state.pendingActions.map((action) =>
          action.id === actionId
            ? transitionPendingAction(action, nextStatus, confirmed)
            : action,
        ),
      });
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }

  function confirmPendingActionManually(action: PendingAction) {
    const confirmed = window.confirm(
      `${action.label}\n\nStateSync will not execute this action. Revalidate it outside the app, then confirm that you want to continue it manually.`,
    );
    if (confirmed) {
      updatePendingAction(action.id, "in_progress", true);
    }
  }

  if (loading) {
    return <LoadingState label="Opening workspace" />;
  }

  if (loadError || !workspace) {
    return (
      <Card className="border-rose-400/20">
        <CardContent className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div><p className="font-medium text-slate-100">Workspace unavailable</p><p className="mt-1 text-sm text-muted-foreground">{loadError ?? "This workspace could not be loaded."}</p></div>
          <Button variant="outline" onClick={() => router.push("/dashboard")}>Back to dashboard</Button>
        </CardContent>
      </Card>
    );
  }

  const selectedTab = workspace.state.activeTab;
  const searchTerm = workspace.state.filters.query.trim().toLowerCase();
  const filterTags = workspace.state.filters.tags.map((tag) => tag.toLowerCase());
  const visibleWidgets = ANALYTICS_WIDGETS.filter((widget) =>
    (!searchTerm || `${widget.title} ${widget.id} ${widget.tag}`.toLowerCase().includes(searchTerm)) &&
    (filterTags.length === 0 || filterTags.includes(widget.tag)),
  );
  const currentWorkflowStepIndex = ANALYTICS_WORKFLOW_STEPS.findIndex(
    ({ id }) => id === workspace.state.workflowProgress.currentStepId,
  );
  const revenueForecast = typeof workspace.state.temporaryCalculations.revenueForecast === "number"
    ? workspace.state.temporaryCalculations.revenueForecast
    : 125_000;
  const snapshotSummary = snapshotPreview
    ? summarizeWorkspaceReconstruction(workspace, snapshotPreview.envelope.state)
    : null;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-white/[0.08] bg-gradient-to-br from-blue-500/[0.09] via-[#0d1a2a] to-[#0b1626] p-5 sm:p-7">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="border-blue-300/15 bg-blue-300/[0.06] text-blue-200">
                {isSupabaseConfigured() && workspace.ownerId ? "Account workspace" : "Local demo workspace"}
              </Badge>
              {isDirty ? <Badge variant="warning">Unsaved changes</Badge> : <Badge variant="success"><Check className="mr-1 h-3 w-3" /> All changes saved</Badge>}
            </div>
            <Input aria-label="Workspace title" value={workspace.name} onChange={(event) => updateWorkspaceDetails({ name: event.target.value })} className="h-auto border-0 bg-transparent px-0 py-1 text-2xl font-semibold tracking-tight text-white shadow-none focus-visible:ring-0 sm:text-3xl" />
            <Input aria-label="Workspace description" value={workspace.description} onChange={(event) => updateWorkspaceDetails({ description: event.target.value })} placeholder="Add a short description…" className="mt-1 h-auto max-w-2xl border-0 bg-transparent px-0 py-1 text-sm text-slate-400 shadow-none focus-visible:ring-0" />
            <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1.5"><Clock3 className="h-3.5 w-3.5" />Last captured {new Date(workspace.state.capturedAt).toLocaleString()}</span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5" />
                Last synchronized: {lastSuccessfulSyncAt
                  ? new Date(lastSuccessfulSyncAt).toLocaleString()
                  : isSupabaseConfigured()
                    ? "Not yet synchronized"
                    : "Local demo only"}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void openLatestSnapshot()}><RotateCcw /> Restore</Button>
            <Button variant="outline" onClick={() => void createSnapshot()}><Sparkles /> Snapshot</Button>
            <Button variant="destructive" onClick={() => void removeWorkspace()} disabled={saving}><Trash2 /> Delete</Button>
            <Button onClick={() => void saveDraft(preferences.snapshotOnSave)} disabled={saving || (!isDirty && !preferences.snapshotOnSave)}>
              {saving ? <LoaderCircle className="animate-spin" /> : <Save />}
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      </section>

      {recoverySummary ? (
        <Card aria-label="Recovery summary" className="border-emerald-300/20 bg-emerald-300/[0.035]">
          <CardHeader className="px-5 pb-3 pt-5">
            <CardTitle className="text-sm">Workflow reconstructed</CardTitle>
            <CardDescription>
              Snapshot state v{recoverySummary.snapshotStateVersion} restored as state v{recoverySummary.restoredStateVersion}. Review the exact recovered elements below.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {recoverySummary.restoredElements.map((element) => (
              <div key={element.id} className="rounded-lg border border-white/[0.06] bg-black/10 p-3">
                <p className="text-[11px] font-medium text-slate-400">{element.label}</p>
                <p className="mt-1 break-words text-xs text-slate-200">{element.value}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card className="border-white/[0.08] bg-[#0b1626]/75">
        <CardHeader className="flex flex-col gap-3 px-5 pb-4 pt-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <CardTitle className="text-sm">Project analytics dashboard</CardTitle>
            <CardDescription className="mt-1">
              Illustrative sample metrics · widget selection, ranges, and filters are part of the saved workspace state.
            </CardDescription>
          </div>
          <Badge variant="outline">{workspace.state.selectedComponents.length} widgets selected</Badge>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visibleWidgets.map((widget) => {
            const selected = workspace.state.selectedComponents.includes(widget.id);
            const widgetState = workspace.state.componentStates[widget.id] ?? {};
            const range = typeof widgetState.range === "string" ? widgetState.range : "30d";
            const max = Math.max(...widget.values);
            return (
              <article
                key={widget.id}
                className={`rounded-xl border p-4 transition-colors ${selected ? "border-cyan-300/20 bg-cyan-300/[0.035]" : "border-white/[0.07] bg-white/[0.015]"}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleComponent(widget.id)}
                    className="min-w-0 text-left"
                  >
                    <span className="block truncate text-xs font-medium text-slate-200">{widget.title}</span>
                    <span className="mt-1 block text-[10px] text-slate-500">{widget.tag}</span>
                  </button>
                  <select
                    aria-label={`${widget.title} date range`}
                    value={range}
                    onChange={(event) => updateState({
                      componentStates: {
                        ...workspace.state.componentStates,
                        [widget.id]: { ...widgetState, range: event.target.value },
                      },
                    })}
                    className="rounded-md border border-white/[0.08] bg-[#08111e] px-2 py-1 text-[10px] text-slate-300"
                  >
                    <option value="7d">7 days</option>
                    <option value="30d">30 days</option>
                    <option value="90d">90 days</option>
                  </select>
                </div>
                <div className="mt-4 flex items-end justify-between gap-2">
                  <p className="text-xl font-semibold tracking-tight text-white">{widget.metric}</p>
                  <Badge variant="success">{widget.change}</Badge>
                </div>
                <svg
                  viewBox="0 0 140 48"
                  role="img"
                  aria-label={`${widget.title} illustrative trend`}
                  className="mt-3 h-12 w-full"
                  preserveAspectRatio="none"
                >
                  {widget.values.map((value, index) => (
                    <rect
                      key={`${widget.id}-${index}`}
                      x={index * 20 + 2}
                      y={46 - (value / max) * 40}
                      width="12"
                      height={(value / max) * 40}
                      rx="3"
                      fill={selected ? "#67e8f9" : "#64748b"}
                      opacity={0.3 + index * 0.09}
                    />
                  ))}
                </svg>
                <p className="mt-2 text-[10px] text-slate-500">
                  {selected ? "Selected for this dashboard" : "Not included"} · {range}
                </p>
              </article>
            );
          })}
          {visibleWidgets.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-700 p-5 text-xs text-slate-400">
              No chart widgets match the current search and tag filters.
            </p>
          ) : null}
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.015] p-4">
            <Label htmlFor="revenue-forecast">Temporary revenue forecast</Label>
            <div className="mt-2 flex items-center gap-2">
              <span className="text-sm text-slate-400">$</span>
              <Input
                id="revenue-forecast"
                type="number"
                min={0}
                step={1000}
                value={revenueForecast}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value) && value >= 0) {
                    updateState({
                      temporaryCalculations: {
                        ...workspace.state.temporaryCalculations,
                        revenueForecast: value,
                      },
                    });
                  }
                }}
              />
            </div>
            <p className="mt-2 text-[10px] text-slate-500">Saved as a working calculation; it is not published or sent externally.</p>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0 space-y-5">
          <Card className="overflow-hidden border-white/[0.08] bg-[#0b1626]/75">
            <div className="flex flex-col gap-3 border-b border-white/[0.06] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="flex gap-1" role="tablist" aria-label="Workspace panels">
                {TABS.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={selectedTab === id}
                    onClick={() => updateState({ activeTab: id, activePanel: id })}
                    className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${selectedTab === id ? "bg-blue-400/10 text-blue-200" : "text-slate-500 hover:bg-white/[0.04] hover:text-slate-300"}`}
                  ><Icon className="h-3.5 w-3.5" />{label}</button>
                ))}
              </div>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500"><span className="h-1.5 w-1.5 rounded-full bg-cyan-300" /> Saved in this browser</span>
            </div>
            <div role="tabpanel" className="p-4 sm:p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div><h2 className="text-sm font-semibold text-slate-100">{selectedTab === "canvas" ? "Working document" : selectedTab === "inspector" ? "Workspace inspector" : "Activity timeline"}</h2><p className="mt-1 text-xs text-slate-500">{selectedTab === "canvas" ? "Drafts and notes captured as part of this workspace." : selectedTab === "inspector" ? "Choose which dashboard panels are part of your working state." : "Workflow status and local save history."}</p></div>
                {selectedTab !== "timeline" ? <Badge variant="outline" className="text-[10px]">Draft</Badge> : null}
              </div>
              {selectedTab === "canvas" ? (
                <Textarea
                  aria-label="Workspace notes and document"
                  value={workspace.state.unsavedContent.document ?? ""}
                  maxLength={50_000}
                  onChange={(event) => updateState({ unsavedContent: { ...workspace.state.unsavedContent, document: event.target.value } })}
                  placeholder="Start writing… Notes, incomplete forms, and in-progress copy stay with this workspace."
                  className="min-h-56 resize-y border-white/[0.07] bg-[#08111e] text-sm leading-7 text-slate-200 placeholder:text-slate-600"
                />
              ) : selectedTab === "inspector" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  {ANALYTICS_WIDGETS.map((widget) => {
                    const active = workspace.state.selectedComponents.includes(widget.id);
                    return <button key={widget.id} type="button" aria-pressed={active} onClick={() => toggleComponent(widget.id)} className={`flex items-center justify-between rounded-xl border p-4 text-left transition-colors ${active ? "border-blue-300/25 bg-blue-400/[0.07]" : "border-white/[0.07] bg-white/[0.02] hover:border-white/[0.15]"}`}><span className="flex items-center gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/[0.04] text-blue-200"><LayoutGrid className="h-4 w-4" /></span><span className="text-sm text-slate-200">{widget.title}</span></span><span className={`h-4 w-4 rounded-full border ${active ? "border-blue-300 bg-blue-300 text-[#08111e]" : "border-slate-600"}`}>{active ? <Check className="h-3 w-3" /> : null}</span></button>;
                  })}
                </div>
              ) : (
                <div className="space-y-3">
                  {ANALYTICS_WORKFLOW_STEPS.map(({ id, label }, index) => {
                    const active = workspace.state.workflowProgress.currentStepId === id;
                    const completed = workspace.state.workflowProgress.completedStepIds.includes(id);
                    return <button key={id} type="button" aria-current={active ? "step" : undefined} onClick={() => setWorkflowStep(id)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-white/[0.03]"><span className={`flex h-7 w-7 items-center justify-center rounded-full border text-[11px] ${active || completed ? "border-blue-300/40 bg-blue-300/10 text-blue-200" : "border-slate-700 text-slate-500"}`}>{completed ? <Check className="h-3 w-3" /> : index + 1}</span><span className={`text-sm ${active ? "font-medium text-slate-100" : "text-slate-500"}`}>{label}</span>{active ? <Badge className="ml-auto" variant="outline">Current step</Badge> : null}</button>;
                  })}
                </div>
              )}
            </div>
          </Card>

          <section aria-labelledby="widgets-title" className="space-y-3">
            <div className="flex items-center justify-between"><div><h2 id="widgets-title" className="text-sm font-semibold text-slate-100">Dashboard panels</h2><p className="mt-1 text-xs text-slate-500">Select the context you want this workspace to remember.</p></div><Button size="sm" variant="ghost" onClick={() => updateState({ activeTab: "inspector", activePanel: "inspector" })}>Configure <Filter /></Button></div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {ANALYTICS_WIDGETS.slice(0, 3).map((widget) => {
                const active = workspace.state.selectedComponents.includes(widget.id);
                return <button key={widget.id} type="button" aria-pressed={active} onClick={() => toggleComponent(widget.id)} className={`rounded-xl border p-4 text-left transition-all ${active ? "border-blue-300/20 bg-blue-400/[0.05]" : "border-white/[0.07] bg-[#0b1626]/60 hover:border-white/[0.15]"}`}><div className="flex items-center justify-between"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/[0.04] text-cyan-200"><BarChart3 className="h-4 w-4" /></span><span className={`h-2 w-2 rounded-full ${active ? "bg-cyan-300" : "bg-slate-700"}`} /></div><p className="mt-4 text-xs font-medium text-slate-200">{widget.title}</p><p className="mt-1 text-[11px] text-slate-500">{active ? "Included in workspace" : "Not selected"}</p></button>;
              })}
            </div>
          </section>

          <Card className="border-white/[0.08] bg-[#0b1626]/75">
            <CardHeader className="px-5 pb-3 pt-5">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Workflow className="h-4 w-4 text-cyan-300" /> Dashboard workflow
              </CardTitle>
              <CardDescription>Continue from the exact step and completion state restored with this workspace.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 px-5 pb-5">
              <ol className="space-y-2">
                {ANALYTICS_WORKFLOW_STEPS.map(({ id, label }, index) => {
                  const current = workspace.state.workflowProgress.currentStepId === id;
                  const completed = workspace.state.workflowProgress.completedStepIds.includes(id);
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        aria-current={current ? "step" : undefined}
                        onClick={() => setWorkflowStep(id)}
                        className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-xs transition-colors ${current ? "border-cyan-300/20 bg-cyan-300/[0.06] text-cyan-100" : "border-white/[0.05] text-slate-400 hover:bg-white/[0.025]"}`}
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-current text-[10px]">
                          {completed ? <Check className="h-3 w-3" /> : `0${index + 1}`}
                        </span>
                        <span className="flex-1">{label}</span>
                        {current ? <Badge variant="outline">Current</Badge> : null}
                      </button>
                    </li>
                  );
                })}
              </ol>
              {currentWorkflowStepIndex === ANALYTICS_WORKFLOW_STEPS.length - 1 ? (
                <Button className="w-full" onClick={() => void saveAndQueuePublish()} disabled={saving}>
                  <Save /> Save dashboard and queue publish for review
                </Button>
              ) : (
                <Button className="w-full" variant="outline" onClick={continueWorkflow}>
                  Complete step and continue
                </Button>
              )}
              <p className="text-[10px] leading-4 text-slate-500">
                Publishing, deletion, payment, and external submission actions are never replayed automatically.
              </p>
            </CardContent>
          </Card>

          <Card className="border-white/[0.08] bg-[#0b1626]/75">
            <CardHeader className="px-5 pb-3 pt-5"><CardTitle className="flex items-center gap-2 text-sm"><Filter className="h-4 w-4 text-cyan-300" /> Filters & context</CardTitle></CardHeader>
            <CardContent className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
              <div className="space-y-2"><Label htmlFor="filter-query">Filter query</Label><Input id="filter-query" maxLength={200} value={workspace.state.filters.query} onChange={(event) => updateState({ filters: { ...workspace.state.filters, query: event.target.value }, searchQueries: { ...workspace.state.searchQueries, filter: event.target.value } })} placeholder="Search term" /></div>
              <div className="space-y-2"><Label htmlFor="filter-tags">Tags</Label><Input id="filter-tags" maxLength={800} value={workspace.state.filters.tags.join(", ")} onChange={(event) => updateState({ filters: { ...workspace.state.filters, tags: event.target.value.split(",").map((tag) => tag.trim().slice(0, 40)).filter(Boolean).slice(0, 20) } })} placeholder="Design, launch" /></div>
              <div className="flex items-center justify-between rounded-lg border border-white/[0.07] px-3 py-2"><Label htmlFor="archived">Include archived</Label><Switch id="archived" checked={workspace.state.filters.includeArchived} onCheckedChange={(checked) => updateState({ filters: { ...workspace.state.filters, includeArchived: checked } })} /></div>
              <div className="space-y-2"><Label htmlFor="nav-path">Navigation path</Label><Input id="nav-path" maxLength={2_000} value={workspace.state.activeRoute} onChange={(event) => updateState({ activeRoute: event.target.value })} /></div>
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-5">
          <Card className="border-white/[0.08] bg-[#0b1626]/75">
            <CardHeader className="px-5 pb-3 pt-5"><CardTitle className="text-sm">Recovery & sync</CardTitle><CardDescription>{isSupabaseConfigured() ? "Workspace saves and snapshots are persisted to Supabase." : "Local persistence is available without a network."}</CardDescription></CardHeader>
            <CardContent className="space-y-3 px-5 pb-5">
              {preferencesError ? <p role="alert" className="rounded-lg border border-rose-300/10 bg-rose-300/[0.04] p-3 text-xs leading-5 text-rose-200">Local preferences could not be read: {preferencesError}. Review Settings to reset them.</p> : null}
              <div className="flex items-center justify-between rounded-lg border border-white/[0.07] px-3 py-2.5"><span className="text-xs text-slate-400">Auto-save</span><Badge variant={preferences.autoSave ? "success" : "outline"}>{preferences.autoSave ? "On" : "Off"}</Badge></div>
              <div className="flex items-center justify-between rounded-lg border border-white/[0.07] px-3 py-2.5"><span className="text-xs text-slate-400">Sync status · {pendingSyncCount} pending</span><Badge variant={syncStatus === "synced" ? "success" : syncStatus === "conflict" || syncStatus === "error" ? "warning" : "outline"}>{syncStatus}</Badge></div>
              {lastSuccessfulSyncAt ? <p className="text-[11px] text-slate-500">Last successful sync: {new Date(lastSuccessfulSyncAt).toLocaleString()}</p> : null}
              <div className="flex items-center justify-between rounded-lg border border-white/[0.07] px-3 py-2.5"><span className="text-xs text-slate-400">{isSupabaseConfigured() ? "Cloud workspace" : "Workspace data"}</span><Badge variant={isSupabaseConfigured() ? "success" : "warning"}>{isSupabaseConfigured() ? "Account data" : "Local demo"}</Badge></div>
              <div className="space-y-2"><Label htmlFor="snapshot-label">Snapshot label</Label><Input id="snapshot-label" value={snapshotLabel} onChange={(event) => setSnapshotLabel(event.target.value)} /></div>
              <Button className="w-full" variant="secondary" onClick={() => void createSnapshot()}><Sparkles /> Create recovery snapshot</Button>
              <Button className="w-full" variant="outline" onClick={() => void openLatestSnapshot()}><RotateCcw /> Restore latest snapshot</Button>
              <div className="border-t border-white/[0.06] pt-3">
                <Button className="w-full" variant="outline" onClick={() => void syncNow()} disabled={!isSupabaseConfigured() || syncing}>
                  {syncing ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
                  {syncing ? "Syncing…" : "Sync now"}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card className="border-white/[0.08] bg-[#0b1626]/75">
            <CardHeader className="px-5 pb-3 pt-5"><CardTitle className="text-sm">Pending actions</CardTitle><CardDescription>Actions captured for a future resume.</CardDescription></CardHeader>
            <CardContent className="space-y-3 px-5 pb-5">
              <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); addPendingAction(); }}>
                <div className="min-w-0 flex-1 space-y-2">
                  <Input aria-label="Action label" maxLength={200} value={pendingLabel} onChange={(event) => setPendingLabel(event.target.value)} placeholder="Add an action…" />
                  <select
                    aria-label="Pending action type"
                    value={pendingActionType}
                    onChange={(event) => {
                      const selected = ACTION_TYPES.find((action) => action.value === event.target.value);
                      if (selected) setPendingActionType(selected.value);
                    }}
                    className="w-full rounded-md border border-white/[0.08] bg-[#08111e] px-3 py-2 text-xs text-slate-300"
                  >
                    {ACTION_TYPES.map((action) => (
                      <option key={action.value} value={action.value}>{action.label}</option>
                    ))}
                  </select>
                </div>
                <Button type="submit" variant="secondary" size="icon" aria-label="Add pending action" disabled={!pendingLabel.trim() || workspace.state.pendingActions.length >= 200}><Plus /></Button>
              </form>
              {workspace.state.pendingActions.length === 0 ? <p className="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-xs text-slate-500">No actions queued.</p> : (
                <ul className="space-y-2">
                  {workspace.state.pendingActions.map((action) => (
                    <li key={action.idempotencyKey} className="rounded-lg border border-white/[0.06] px-3 py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 text-xs text-slate-300">{action.label}</span>
                        <Badge variant={action.status === "requires_confirmation" ? "warning" : "secondary"} className="shrink-0 text-[10px]">
                          {action.status.replaceAll("_", " ")}
                        </Badge>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <Badge variant="outline" className="text-[10px]">{action.type.replaceAll("_", " ")}</Badge>
                        {action.status === "requires_confirmation" ? (
                          <Button size="sm" variant="outline" onClick={() => confirmPendingActionManually(action)}>
                            Review & continue manually
                          </Button>
                        ) : action.status === "pending" ? (
                          <Button size="sm" variant="ghost" onClick={() => updatePendingAction(action.id, "in_progress")}>
                            Start manually
                          </Button>
                        ) : action.status === "in_progress" ? (
                          <Button size="sm" variant="ghost" onClick={() => updatePendingAction(action.id, "completed")}>
                            Mark complete
                          </Button>
                        ) : null}
                      </div>
                      {isConfirmationRequiredAction(action) ? (
                        <p className="mt-2 text-[10px] leading-4 text-amber-200/80">
                          This operation will not be replayed. Revalidate it outside StateSync before confirming.
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </aside>
      </div>

      <Modal open={Boolean(snapshotPreview)} onOpenChange={(open) => { if (!open && !restoring) { setSnapshotPreview(null); setSnapshotExpected(null); } }} title="Restore recovery point?" description="This replaces the current workspace state with the selected snapshot.">
        {snapshotPreview ? <div className="space-y-4">
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-4"><p className="text-sm font-medium text-slate-100">{snapshotPreview.label}</p><p className="mt-1 text-xs text-slate-500">Created {new Date(snapshotPreview.createdAt).toLocaleString()} · schema v{snapshotPreview.envelope.schemaVersion} · snapshot state v{snapshotPreview.envelope.state.stateVersion}</p><p className="mt-3 line-clamp-4 whitespace-pre-wrap text-xs leading-5 text-slate-400">{snapshotPreview.envelope.state.unsavedContent.document || "No document content in this snapshot."}</p></div>
          {snapshotSummary ? (
            <section aria-label="State elements to restore" className="max-h-64 space-y-2 overflow-auto rounded-xl border border-white/[0.07] p-3">
              <p className="text-xs font-medium text-slate-200">Exactly what will be reconstructed</p>
              {snapshotSummary.restoredElements.map((element) => (
                <div key={element.id} className="grid gap-1 border-b border-white/[0.04] pb-2 last:border-0 sm:grid-cols-[9rem_1fr]">
                  <span className="text-[11px] text-slate-500">{element.label}</span>
                  <span className="break-words text-[11px] text-slate-300">{element.value}</span>
                </div>
              ))}
            </section>
          ) : null}
          {snapshotSummary?.confirmationRequiredActionCount ? (
            <p role="alert" className="rounded-lg border border-amber-300/15 bg-amber-300/[0.05] p-3 text-xs leading-5 text-amber-100/80">
              {snapshotSummary.confirmationRequiredActionCount} irreversible action(s) will be held for confirmation and will not be replayed.
            </p>
          ) : null}
          {isDirty ? <p role="alert" className="rounded-lg border border-amber-300/15 bg-amber-300/[0.05] p-3 text-xs leading-5 text-amber-100/80">You have unsaved edits. Restoring will replace them. Save a snapshot first if you need to keep them.</p> : null}
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setSnapshotPreview(null)} disabled={restoring}>Cancel</Button><Button variant="destructive" onClick={() => void restoreSnapshot()} disabled={restoring}>{restoring ? "Restoring…" : "Restore snapshot"}</Button></div>
        </div> : null}
      </Modal>
      <WorkspaceStateInspector state={workspace.state} />
    </div>
  );
}
