"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownRight,
  ArrowRight,
  Clock3,
  Cloud,
  HardDrive,
  Layers3,
  Plus,
  RotateCcw,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { WorkspaceCard } from "@/components/dashboard/workspace-card";
import { WorkspaceEditor } from "@/components/workspace/workspace-editor";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { createWorkspace, listWorkspaces, saveWorkspace } from "@/lib/persistence/workspace-repository";
import { getLocalDatabase } from "@/lib/persistence/db";
import { localSynchronizationService } from "@/lib/synchronization/local-queue";
import { listActivityHistory, activityEventLabel } from "@/services/activity-history";
import { parseOrThrow } from "@/lib/validation/parse";
import { workspaceDescriptionSchema, workspaceNameSchema } from "@/lib/validation/schemas";
import { formatDateTime, nowIso } from "@/lib/utils";
import { createStableId } from "@/lib/ids";
import { captureWorkspaceState } from "@/services/workspace-state";
import { ensureCurrentDevice, listDevices } from "@/services/device-service";
import { isSupabaseConfigured } from "@/lib/env";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useWorkspaceSyncStore } from "@/stores/sync-store";
import type { Device } from "@/types/device";
import type { ActivityTimelineItem } from "@/types/recovery";
import type { PendingAction } from "@/types/workspace";

const OFFLINE_EDITOR_KEY = "statesync.offlineEditorWorkspaceId";

export function WorkspaceList() {
  const router = useRouter();
  const user = useSessionStore((state) => state.user);
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const setWorkspaces = useWorkspaceStore((state) => state.setWorkspaces);
  const setActiveWorkspace = useWorkspaceStore((state) => state.setActiveWorkspace);
  const lastSuccessfulSyncAt = useWorkspaceSyncStore((state) => state.lastSuccessfulAt);
  const syncStatus = useWorkspaceSyncStore((state) => state.status);
  const [devices, setDevices] = useState<Device[]>([]);
  const [activeDeviceCount, setActiveDeviceCount] = useState(0);
  const [events, setEvents] = useState<ActivityTimelineItem[]>([]);
  const [pendingOperations, setPendingOperations] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [offlineWorkspaceId, setOfflineWorkspaceId] = useState<string | null>(null);
  const lastRecovery = events.find((event) => event.eventType === "snapshot_restored");

  const refresh = useCallback(async () => {
    try {
      const [rows, registeredDevices, queued, recentEvents] = await Promise.all([
        listWorkspaces(user?.id ?? null),
        listDevices(user?.id ?? null),
        localSynchronizationService.listQueued(),
        listActivityHistory(user?.id ?? null, { limit: 12 }),
      ]);
      setLoadError(null);
      setWorkspaces(rows);
      setDevices(registeredDevices);
      const currentTime = Date.now();
      setActiveDeviceCount(registeredDevices.filter((device) =>
        device.isCurrent
          ? typeof navigator !== "undefined" && navigator.onLine
          : currentTime - Date.parse(device.lastSeenAt) <= 5 * 60 * 1000,
      ).length);
      setEvents(recentEvents);
      setPendingOperations(queued.length);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load workspace data.";
      setLoadError(message);
      throw error;
    }
  }, [setWorkspaces, user]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        await refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not load local data.");
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  useEffect(() => {
    if (!user || !isSupabaseConfigured()) {
      return;
    }
    let workspaceId: string | null;
    try {
      workspaceId = window.localStorage.getItem(OFFLINE_EDITOR_KEY);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not restore the offline workspace.");
      return;
    }
    if (!workspaceId) {
      return;
    }
    let cancelled = false;
    void getLocalDatabase().workspaces.get(workspaceId)
      .then((workspace) => {
        if (cancelled) {
          return;
        }
        if (workspace?.ownerId === user.id && !workspace.deletedAt) {
          setActiveWorkspace(workspace);
          setOfflineWorkspaceId(workspace.id);
        } else {
          window.localStorage.removeItem(OFFLINE_EDITOR_KEY);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          toast.error(error instanceof Error ? error.message : "Could not restore the offline workspace.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [setActiveWorkspace, user]);

  async function handleCreate(sample = false) {
    setSubmitting(true);
    try {
      const currentDevice = await ensureCurrentDevice(user?.id ?? null);
      const workspace = await createWorkspace({
        name: parseOrThrow(workspaceNameSchema, sample ? "Analytics workflow demonstration" : name),
        description: parseOrThrow(
          workspaceDescriptionSchema,
          sample
            ? "Development preview with an unfinished analytics workflow, sample charts, notes, filters, and safely held actions."
            : description,
        ),
        ownerId: user?.id ?? null,
        originDeviceId: isSupabaseConfigured() && !user ? null : currentDevice.id,
      });
      let createdWorkspace = workspace;
      if (sample) {
        const timestamp = nowIso();
        const workflowSteps = [
          "create_dashboard",
          "add_widgets",
          "configure_filters",
          "edit_notes",
        ] as const;
        const pendingActions: PendingAction[] = [
          {
            id: createStableId(),
            label: "Export the reviewed revenue chart",
            type: "export" as const,
            status: "in_progress" as const,
            payload: { format: "csv", widgetId: "revenue" },
            idempotencyKey: createStableId(),
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          {
            id: createStableId(),
            label: "Publish the analytics dashboard",
            type: "publish" as const,
            status: "requires_confirmation" as const,
            payload: { destination: "team dashboard" },
            idempotencyKey: createStableId(),
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ];
        const state = captureWorkspaceState(workspace.state, {
          activeRoute: `/workspace/${workspace.id}`,
          activeTab: "canvas",
          activePanel: "canvas",
          activeComponentId: "revenue",
          selectedComponents: ["revenue", "engagement", "pipeline"],
          componentStates: {
            revenue: { visible: true, range: "30d" },
            engagement: { visible: true, range: "90d" },
            pipeline: { visible: true, range: "30d" },
          },
          unsavedContent: {
            document: "Q4 review: revenue is trending above plan. Confirm the conversion assumptions before sharing the dashboard.",
          },
          formValues: {
            ...workspace.state.formValues,
            workspace: { name: workspace.name, description: workspace.description },
            analytics: { reportingPeriod: "Q4", currency: "USD" },
          },
          workflowStage: "review",
          completedSteps: ["intake", "in_progress"],
          workflowProgress: {
            flowId: "analytics_dashboard",
            currentStepId: "review_analytics",
            completedStepIds: [...workflowSteps],
          },
          filters: { ...workspace.state.filters, query: "", tags: ["finance"] },
          searchQueries: { dashboard: "", filter: "" },
          temporaryCalculations: {
            revenueForecast: 128_500,
            conversionRate: 5.2,
          },
          pendingActions,
          scrollPositions: { [`/workspace/${workspace.id}`]: 320 },
        });
        createdWorkspace = await saveWorkspace({ ...workspace, state });
      }
      setWorkspaces([createdWorkspace, ...workspaces.filter((item) => item.id !== createdWorkspace.id)]);
      setOpen(false);
      setName("");
      setDescription("");
      const offlineAccountWorkspace = isSupabaseConfigured() && !navigator.onLine;
      if (offlineAccountWorkspace) {
        setActiveWorkspace(workspace);
        setOfflineWorkspaceId(workspace.id);
        try {
          window.localStorage.setItem(OFFLINE_EDITOR_KEY, workspace.id);
        } catch (error) {
          toast.error(error instanceof Error
            ? `Workspace saved locally, but its editor could not be pinned for refresh: ${error.message}`
            : "Workspace saved locally, but its editor could not be pinned for refresh.");
        }
      }
      toast.success(sample
        ? "Development sample created on this device."
        : offlineAccountWorkspace
          ? "Workspace saved locally and queued for synchronization."
          : isSupabaseConfigured() ? "Workspace saved to your account." : "Workspace saved on this device.");
      if (!offlineAccountWorkspace) {
        router.push(`/workspace/${workspace.id}`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create workspace.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-7" aria-label="Loading dashboard">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-28 rounded-xl" />)}
        </div>
        <Skeleton className="h-48 rounded-xl" />
      </div>
    );
  }

  if (loadError) {
    return (
      <Card className="border-rose-400/20">
        <CardContent className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div><p className="font-medium text-slate-100">Your local dashboard could not be loaded</p><p className="mt-1 text-sm text-muted-foreground">{loadError}</p></div>
          <Button variant="outline" onClick={() => void refresh().catch((error) => toast.error(error instanceof Error ? error.message : "Could not load local data."))}>Try again</Button>
        </CardContent>
      </Card>
    );
  }

  if (offlineWorkspaceId) {
    return (
      <div className="space-y-4">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setOfflineWorkspaceId(null);
            try {
              window.localStorage.removeItem(OFFLINE_EDITOR_KEY);
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not clear the offline editor marker.");
            }
          }}
        >
          Return to workspace list
        </Button>
        <WorkspaceEditor workspaceId={offlineWorkspaceId} />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-gradient-to-br from-blue-500/[0.11] via-[#0d1b2b] to-cyan-500/[0.045] p-6 sm:p-8">
        <div className="pointer-events-none absolute -right-20 -top-32 h-72 w-72 rounded-full bg-blue-400/[0.08] blur-3xl" />
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.16em] text-cyan-300">Your workspace</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">Welcome back{user?.displayName ? `, ${user.displayName.split(" ")[0]}` : ""}.</h2>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-400">{isSupabaseConfigured() ? "Your account workspaces are ready to resume." : "This demo saves work only in this browser; it is not account data."}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {process.env.NODE_ENV === "development" && !user && !isSupabaseConfigured() ? (
              <Button variant="outline" disabled={submitting} onClick={() => void handleCreate(true)}>
                <Workflow /> Create analytics demo
              </Button>
            ) : null}
            <Button onClick={() => setOpen(true)} className="shrink-0"><Plus /> New workspace</Button>
          </div>
        </div>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5" aria-label="Workspace overview">
        <MetricCard icon={Layers3} label="Total workspaces" value={String(workspaces.length)} detail={isSupabaseConfigured() ? "Saved to your account" : "Saved in this browser"} />
        <MetricCard icon={HardDrive} label="Active devices" value={String(activeDeviceCount)} detail="Current or seen active in the last five minutes" />
        <MetricCard icon={RotateCcw} label="Last recovery" value={lastRecovery ? formatDateTime(lastRecovery.createdAt) : "Not yet"} detail={lastRecovery ? "Most recent restored workspace" : "No workspace has been restored"} compact />
        <MetricCard icon={Cloud} label="Last successful sync" value={lastSuccessfulSyncAt ? formatDateTime(lastSuccessfulSyncAt) : "Not yet"} detail={isSupabaseConfigured() ? `Status: ${syncStatus}` : "Demo mode is local only"} compact />
        <MetricCard icon={ArrowDownRight} label="Pending operations" value={String(pendingOperations)} detail={isSupabaseConfigured() ? "Durable local queue" : "No cloud operations in demo"} />
      </section>

      <section className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(18rem,0.8fr)]">
        <div className="space-y-4">
          <div className="flex items-end justify-between gap-4">
            <div><h2 className="text-lg font-semibold tracking-tight text-white">Your workspaces</h2><p className="mt-1 text-xs text-slate-500">{isSupabaseConfigured() ? "Private to your signed-in account" : "Demo data stored locally in this browser"}</p></div>
            {workspaces.length > 0 ? <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>New workspace <Plus /></Button> : null}
          </div>
          {workspaces.length === 0 ? (
            <Card className="border-dashed border-slate-700 bg-white/[0.015]">
              <CardContent className="flex flex-col items-center px-6 py-10 text-center">
                <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-400/10 text-blue-300"><Workflow className="h-5 w-5" /></span>
                <h3 className="text-sm font-semibold text-slate-100">A fresh start, with a way back</h3>
                <p className="mt-2 max-w-sm text-sm leading-6 text-slate-400">Create a workspace to capture drafts, selected tools, filters, and workflow progress {isSupabaseConfigured() ? "in your account." : "in this browser demo."}</p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button onClick={() => setOpen(true)}>Create a workspace <Plus /></Button>
                  {process.env.NODE_ENV === "development" && !user && !isSupabaseConfigured() ? (
                    <Button variant="outline" disabled={submitting} onClick={() => void handleCreate(true)}>Create analytics demo</Button>
                  ) : null}
                </div>
                {process.env.NODE_ENV === "development" && !user && !isSupabaseConfigured() ? <p className="mt-3 text-[11px] text-slate-500">Development preview only · sample is saved locally and is not account data.</p> : null}
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {workspaces.slice(0, 4).map((workspace) => <WorkspaceCard key={workspace.id} workspace={workspace} />)}
              {workspaces.length > 4 ? (
                <Link href="/dashboard" className="flex min-h-32 items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 text-sm text-slate-400 transition-colors hover:border-blue-300/30 hover:text-blue-200">
                  View all {workspaces.length} workspaces <ArrowRight className="h-4 w-4" />
                </Link>
              ) : null}
            </div>
          )}
        </div>

        <div className="space-y-5">
          <Card className="border-white/[0.08] bg-white/[0.025]">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 px-5 pb-3 pt-5">
              <CardTitle className="text-sm">Recent workspace activity</CardTitle>
              <Link href="/recovery" className="text-xs text-blue-300 hover:text-blue-200">View all</Link>
            </CardHeader>
            <CardContent className="px-5 pb-5">
              {events.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-700/80 px-4 py-5 text-center">
                  <RotateCcw className="mx-auto h-4 w-4 text-slate-500" />
                  <p className="mt-2 text-xs text-slate-400">No activity events yet</p>
                  <p className="mt-1 text-[11px] text-slate-600">Workspace saves, snapshots, and synchronization will appear here.</p>
                </div>
              ) : (
                <ul className="space-y-1">
                  {events.slice(0, 4).map((event) => (
                    <li key={event.id} className="flex items-start gap-3 rounded-lg px-2 py-2.5">
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cyan-400/[0.08] text-cyan-300"><RotateCcw className="h-3.5 w-3.5" /></span>
                      <div className="min-w-0 flex-1"><p className="truncate text-xs font-medium text-slate-300">{activityEventLabel(event.eventType)}</p><p className="mt-1 text-[11px] text-slate-500">{workspaces.find((workspace) => workspace.id === event.workspaceId)?.name ?? "Account activity"} · {formatDateTime(event.createdAt)}</p></div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card className="border-white/[0.08] bg-white/[0.025]">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 px-5 pb-3 pt-5">
              <CardTitle className="text-sm">Device activity</CardTitle>
              <Link href="/devices" className="text-xs text-blue-300 hover:text-blue-200">Manage</Link>
            </CardHeader>
            <CardContent className="px-5 pb-5">
              {devices.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-700/80 px-4 py-5 text-center text-xs text-slate-500">No local device records yet.</p>
              ) : (
                <ul className="space-y-3">
                  {devices.slice(0, 3).map((device) => (
                    <li key={device.id} className="flex items-center gap-3">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-slate-300"><HardDrive className="h-4 w-4" /></span>
                      <div className="min-w-0 flex-1"><p className="truncate text-xs font-medium text-slate-300">{device.name}{device.isCurrent ? " · This device" : ""}</p><p className="mt-1 text-[11px] text-slate-500">Seen {formatDateTime(device.lastSeenAt)}</p></div>
                      <span className={`h-1.5 w-1.5 rounded-full ${device.isCurrent ? "bg-cyan-300" : "bg-slate-500"}`} aria-label={device.isCurrent ? "Current device" : "Registered device"} />
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-4 flex items-center gap-2 border-t border-white/[0.06] pt-3 text-[11px] text-slate-500"><Clock3 className="h-3.5 w-3.5" /> {isSupabaseConfigured() ? "Shared workspace versions synchronize through Supabase; device presence is based on last-seen time." : "Demo device activity is local only"}</div>
            </CardContent>
          </Card>
        </div>
      </section>

      <Modal open={open} onOpenChange={setOpen} title="Create workspace" description={isSupabaseConfigured() ? "Saved to your authenticated account." : "Saved only in this browser's demo storage."}>
        <div className="space-y-4">
          <div className="space-y-2"><Label htmlFor="workspace-name">Name</Label><Input id="workspace-name" autoFocus value={name} onChange={(event) => setName(event.target.value)} /></div>
          <div className="space-y-2"><Label htmlFor="workspace-description">Description</Label><Textarea id="workspace-description" value={description} onChange={(event) => setDescription(event.target.value)} /></div>
          <Button className="w-full" onClick={() => void handleCreate()} disabled={submitting}>{submitting ? "Creating…" : isSupabaseConfigured() ? "Create workspace" : "Create locally"}</Button>
        </div>
      </Modal>
    </div>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
  compact = false,
}: {
  icon: typeof Layers3;
  label: string;
  value: string;
  detail: string;
  compact?: boolean;
}) {
  return (
    <Card className="border-white/[0.08] bg-[#0b1626]/75">
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2"><span className="text-xs text-slate-400">{label}</span><Icon className="h-4 w-4 text-blue-300" /></div>
        <p className={`mt-4 font-semibold tracking-tight text-slate-100 ${compact ? "text-base" : "text-2xl"}`}>{value}</p>
        <p className="mt-1 text-[11px] text-slate-500">{detail}</p>
      </CardContent>
    </Card>
  );
}
