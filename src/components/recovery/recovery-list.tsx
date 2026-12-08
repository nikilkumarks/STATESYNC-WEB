"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Clock3, HardDrive, GitCompare, RotateCcw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/loading";
import { Modal } from "@/components/ui/modal";
import { getWorkspace, listWorkspaces } from "@/lib/persistence/workspace-repository";
import { listSnapshots, recoveryService } from "@/lib/recovery/local-recovery";
import { toErrorMessage } from "@/lib/errors";
import { formatDateTime } from "@/lib/utils";
import { listDevices } from "@/services/device-service";
import type { Device } from "@/types/device";
import type { ActivityTimelineItem } from "@/types/recovery";
import type { WorkspaceSnapshot } from "@/types/snapshot";
import type { Workspace } from "@/types/workspace";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { isSupabaseConfigured } from "@/lib/env";
import { summarizeWorkspaceReconstruction } from "@/services/workflow-reconstruction";
import { listActivityHistory, activityEventLabel } from "@/services/activity-history";
import { compareWorkspaceSnapshots, type SnapshotDifference } from "@/services/snapshot-comparison";

export function RecoveryList() {
  const user = useSessionStore((state) => state.user);
  const setActiveWorkspace = useWorkspaceStore((state) => state.setActiveWorkspace);
  const [snapshots, setSnapshots] = useState<WorkspaceSnapshot[]>([]);
  const [events, setEvents] = useState<ActivityTimelineItem[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedSnapshot, setSelectedSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [currentWorkspace, setCurrentWorkspace] = useState<Workspace | null>(null);
  const [restoreExpectation, setRestoreExpectation] = useState<{
    stateVersion: number;
    lastOperationId: string;
    cloudVersion?: number | null;
    ownerId?: string | null;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [compareSelection, setCompareSelection] = useState<string[]>([]);
  const [comparison, setComparison] = useState<{
    snapshots: [WorkspaceSnapshot, WorkspaceSnapshot];
    differences: SnapshotDifference[];
  } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [nextSnapshots, nextWorkspaces, nextDevices, nextEvents] = await Promise.all([
        listSnapshots(undefined, user?.id ?? null),
        listWorkspaces(user?.id ?? null),
        listDevices(user?.id ?? null),
        listActivityHistory(user?.id ?? null),
      ]);
      setLoadError(null);
      setSnapshots(nextSnapshots);
      setWorkspaces(nextWorkspaces);
      setDevices(nextDevices);
      setEvents(nextEvents);
    } catch (error) {
      const message = toErrorMessage(error);
      setLoadError(message);
      throw error;
    }
  }, [user]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        await refresh();
      } catch (error) {
        toast.error(toErrorMessage(error));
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

  const workspaceNames = useMemo(() => new Map(workspaces.map((workspace) => [workspace.id, workspace.name])), [workspaces]);
  const deviceNames = useMemo(() => new Map(devices.map((device) => [device.id, device.name])), [devices]);

  async function previewSnapshot(snapshot: WorkspaceSnapshot) {
    try {
      const workspace = await getWorkspace(snapshot.workspaceId, user?.id ?? null);
      setCurrentWorkspace(workspace ?? null);
      setRestoreExpectation(workspace ? {
        stateVersion: workspace.state.stateVersion,
        lastOperationId: workspace.state.lastOperationId,
        cloudVersion: workspace.cloudVersion,
        ownerId: workspace.ownerId,
      } : null);
      setSelectedSnapshot(snapshot);
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }

  function toggleCompareSnapshot(snapshot: WorkspaceSnapshot) {
    if (!compareSelection.includes(snapshot.id) && compareSelection.length > 0) {
      const first = snapshots.find((item) => item.id === compareSelection[0]);
      if (first?.workspaceId !== snapshot.workspaceId) {
        toast.error("Choose two snapshots from the same workspace to compare them.");
        return;
      }
    }
    setCompareSelection((current) => {
      if (current.includes(snapshot.id)) {
        return current.filter((id) => id !== snapshot.id);
      }
      if (current.length >= 2) {
        const previous = current[current.length - 1];
        return previous ? [previous, snapshot.id] : [snapshot.id];
      }
      return [...current, snapshot.id];
    });
  }

  function openSnapshotComparison() {
    const [leftId, rightId] = compareSelection;
    const left = snapshots.find((snapshot) => snapshot.id === leftId);
    const right = snapshots.find((snapshot) => snapshot.id === rightId);
    if (!left || !right) {
      toast.error("The selected snapshots are no longer available.");
      return;
    }
    try {
      setComparison({
        snapshots: [left, right],
        differences: compareWorkspaceSnapshots(left, right),
      });
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }

  async function restoreSnapshot() {
    if (!selectedSnapshot || !restoreExpectation) {
      return;
    }
    setRestoring(true);
    try {
      const restored = await recoveryService.restoreSnapshot(selectedSnapshot.id, restoreExpectation);
      setActiveWorkspace(restored.workspace);
      toast.success(isSupabaseConfigured()
        ? `Restored ${workspaceNames.get(selectedSnapshot.workspaceId) ?? "workspace"} to your account.`
        : `Restored ${workspaceNames.get(selectedSnapshot.workspaceId) ?? "workspace"} on this device.`);
      setSelectedSnapshot(null);
      setRestoreExpectation(null);
      await refresh();
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setRestoring(false);
    }
  }

  if (loading) {
    return <LoadingState label="Loading recovery records" />;
  }

  if (loadError) {
    return (
      <Card className="border-rose-400/20">
        <CardContent className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div><p className="font-medium">Recovery records could not be loaded</p><p className="mt-1 text-sm text-muted-foreground">{loadError}</p></div>
          <Button variant="outline" onClick={() => void refresh().catch((error) => toast.error(toErrorMessage(error)))}>Try again</Button>
        </CardContent>
      </Card>
    );
  }

  const hasConflict = Boolean(
    selectedSnapshot &&
    currentWorkspace &&
    JSON.stringify(currentWorkspace.state) !== JSON.stringify(selectedSnapshot.envelope.state),
  );
  const reconstructionSummary = selectedSnapshot && currentWorkspace
    ? summarizeWorkspaceReconstruction(currentWorkspace, selectedSnapshot.envelope.state)
    : null;
  const unsavedContentEntries = selectedSnapshot
    ? Object.entries(selectedSnapshot.envelope.state.unsavedContent)
      .filter(([, content]) => content.trim().length > 0)
    : [];

  return (
    <>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(18rem,0.85fr)]">
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div><h2 className="text-sm font-semibold text-slate-100">Snapshot timeline</h2><p className="mt-1 text-xs text-slate-500">Versioned recovery points for your workspace data.</p></div>
            <Button size="sm" variant="outline" disabled={compareSelection.length !== 2} onClick={openSnapshotComparison}>
              <GitCompare /> Compare snapshots ({compareSelection.length}/2)
            </Button>
          </div>
          {snapshots.length === 0 ? (
            <Card className="border-dashed border-slate-700 bg-white/[0.015]">
              <CardContent className="flex flex-col items-center px-6 py-10 text-center">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-cyan-400/[0.08] text-cyan-300"><RotateCcw className="h-5 w-5" /></span>
                <p className="mt-3 text-sm font-medium text-slate-200">No snapshots yet</p>
                <p className="mt-1 max-w-sm text-xs leading-5 text-slate-500">Create a recovery point from a workspace before making a change you may want to undo.</p>
                <Button className="mt-4" size="sm" asChild><Link href="/dashboard">Open workspaces</Link></Button>
              </CardContent>
            </Card>
          ) : (
            <div className="relative space-y-3 before:absolute before:bottom-5 before:left-[18px] before:top-5 before:w-px before:bg-slate-800">
              {snapshots.map((snapshot, index) => (
                <article key={snapshot.id} className="relative flex gap-3">
                  <span className={`relative z-10 mt-4 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border ${index === 0 ? "border-cyan-300/20 bg-cyan-300/10 text-cyan-200" : "border-slate-700 bg-[#0b1626] text-slate-400"}`}><RotateCcw className="h-4 w-4" /></span>
                  <Card className="min-w-0 flex-1 border-white/[0.08] bg-[#0b1626]/75">
                    <CardContent className="p-4 sm:p-5">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate text-sm font-medium text-slate-100">{snapshot.label}</h3>
                            <Badge variant={snapshot.snapshotType === "automatic" ? "secondary" : "outline"}>{snapshot.snapshotType ?? "manual"}</Badge>
                            {index === 0 ? <Badge variant="success">Latest</Badge> : null}
                          </div>
                          <p className="mt-1 text-xs text-slate-500">{workspaceNames.get(snapshot.workspaceId) ?? "Workspace unavailable"}</p>
                          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-[11px] text-slate-500">
                            <span className="inline-flex items-center gap-1.5"><Clock3 className="h-3 w-3" />{formatDateTime(snapshot.createdAt)}</span>
                            <span className="inline-flex items-center gap-1.5"><HardDrive className="h-3 w-3" />{snapshot.createdByDeviceId ? deviceNames.get(snapshot.createdByDeviceId) ?? "This device" : "Unknown device"}</span>
                            <span>Workspace version {snapshot.workspaceVersion ?? snapshot.envelope.state.stateVersion}</span>
                            <span>{Object.keys(snapshot.envelope.state.componentStates).length} configured components</span>
                            <span>{snapshot.envelope.state.pendingActions.length} pending actions</span>
                          </div>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          <Button
                            size="sm"
                            variant={compareSelection.includes(snapshot.id) ? "secondary" : "outline"}
                            aria-pressed={compareSelection.includes(snapshot.id)}
                            onClick={() => toggleCompareSnapshot(snapshot)}
                          >
                            {compareSelection.includes(snapshot.id) ? "Selected" : "Compare"}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => void previewSnapshot(snapshot)}>Preview restore</Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </article>
              ))}
            </div>
          )}
        </section>

        <div className="space-y-5">
          <Card className="border-white/[0.08] bg-[#0b1626]/75">
            <CardHeader className="px-5 pb-3 pt-5"><CardTitle className="text-sm">Activity history</CardTitle><CardDescription>Snapshots, devices, sync, conflicts, and restore actions.</CardDescription></CardHeader>
            <CardContent className="px-5 pb-5">
              {events.length === 0 ? <p className="rounded-lg border border-dashed border-slate-700 px-4 py-6 text-center text-xs text-slate-500">No recovery events recorded.</p> : (
                <ol className="space-y-0">
                  {events.slice(0, 12).map((event, index) => <li key={event.id} className="flex gap-3 py-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.04] text-slate-400">{event.eventType === "snapshot_restored" || event.eventType === "conflict_resolved" ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />}</span><div className={`min-w-0 flex-1 ${index < events.length - 1 ? "border-b border-white/[0.05] pb-3" : ""}`}><p className="text-xs font-medium text-slate-300">{activityEventLabel(event.eventType)}</p><p className="mt-1 truncate text-[11px] text-slate-500">{workspaceNames.get(event.workspaceId ?? "") ?? (event.deviceId ? deviceNames.get(event.deviceId) : null) ?? "Account activity"} · {formatDateTime(event.createdAt)}</p></div></li>)}
                </ol>
              )}
            </CardContent>
          </Card>
          <Card className="border-cyan-300/10 bg-cyan-300/[0.025]">
            <CardContent className="flex gap-3 p-4"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-cyan-200" /><p className="text-xs leading-5 text-slate-400">Snapshots use the same storage mode as workspaces. Sensitive keys are stripped before capture. Restore updates the workspace in that mode.</p></CardContent>
          </Card>
        </div>
      </div>

      <Modal open={Boolean(selectedSnapshot)} onOpenChange={(open) => { if (!open && !restoring) setSelectedSnapshot(null); }} title="Restore preview" description="Review this snapshot before replacing the current workspace state.">
        {selectedSnapshot ? <div className="space-y-4">
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-slate-100">{selectedSnapshot.label}</p>
              <div className="flex gap-2">
                <Badge variant={selectedSnapshot.snapshotType === "automatic" ? "secondary" : "outline"}>{selectedSnapshot.snapshotType ?? "manual"}</Badge>
                <Badge variant="outline">Schema v{selectedSnapshot.envelope.schemaVersion}</Badge>
              </div>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {workspaceNames.get(selectedSnapshot.workspaceId) ?? "Workspace"}
              {" · "}{formatDateTime(selectedSnapshot.createdAt)}
              {" · "}version {selectedSnapshot.workspaceVersion ?? selectedSnapshot.envelope.state.stateVersion}
              {" · "}{selectedSnapshot.createdByDeviceId ? deviceNames.get(selectedSnapshot.createdByDeviceId) ?? "Device" : "Unknown device"}
            </p>
            <p className="mt-4 max-h-36 overflow-auto whitespace-pre-wrap text-xs leading-5 text-slate-300">{unsavedContentEntries.map(([key, content]) => `${key}: ${content}`).join("\n\n") || "No unsaved content was captured in this snapshot."}</p>
            <div className="mt-4 flex flex-wrap gap-2 text-[11px] text-slate-500">
              <Badge variant="secondary">{selectedSnapshot.envelope.state.workflowProgress.currentStepId.replaceAll("_", " ")}</Badge>
              <span>{unsavedContentEntries.length ? `Unsaved content captured (${unsavedContentEntries.length} ${unsavedContentEntries.length === 1 ? "field" : "fields"})` : "No unsaved content"}</span>
              <span>Configured components: {Object.keys(selectedSnapshot.envelope.state.componentStates).join(", ") || "none"}</span>
              <span>Selected: {selectedSnapshot.envelope.state.selectedComponents.join(", ") || "none"}</span>
              <span>Pending operations: {selectedSnapshot.envelope.state.pendingActions.map((action) => `${action.label} (${action.status})`).join("; ") || "none"}</span>
            </div>
          </div>
          {reconstructionSummary ? (
            <section aria-label="State elements to restore" className="max-h-64 space-y-2 overflow-auto rounded-xl border border-white/[0.07] p-3">
              <p className="text-xs font-medium text-slate-200">Exactly what this snapshot restores</p>
              {reconstructionSummary.restoredElements.map((element) => (
                <div key={element.id} className="grid gap-1 border-b border-white/[0.04] pb-2 last:border-0 sm:grid-cols-[9rem_1fr]">
                  <span className="text-[11px] text-slate-500">{element.label}</span>
                  <span className="break-words text-[11px] text-slate-300">{element.value}</span>
                </div>
              ))}
            </section>
          ) : null}
          {hasConflict ? <div role="alert" className="rounded-lg border border-amber-300/15 bg-amber-300/[0.05] p-3 text-xs leading-5 text-amber-100/80">This snapshot differs from the current workspace. Restoring will replace its current state.</div> : null}
          {!currentWorkspace ? <div role="alert" className="rounded-lg border border-rose-300/15 bg-rose-300/[0.05] p-3 text-xs leading-5 text-rose-100/80">The original workspace is no longer available, so this snapshot cannot be restored.</div> : null}
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setSelectedSnapshot(null)} disabled={restoring}>Cancel</Button><Button variant="destructive" onClick={() => void restoreSnapshot()} disabled={restoring || !currentWorkspace}>{restoring ? "Restoring…" : "Restore this snapshot"}</Button></div>
        </div> : null}
      </Modal>
      <Modal
        open={Boolean(comparison)}
        onOpenChange={(open) => { if (!open) setComparison(null); }}
        title="Snapshot comparison"
        description="Field-level differences between two recovery points. State-version timestamps are excluded."
      >
        {comparison ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {comparison.snapshots.map((snapshot) => (
                <div key={snapshot.id} className="rounded-lg border border-white/[0.08] p-3">
                  <p className="truncate text-xs font-medium text-slate-200">{snapshot.label}</p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {formatDateTime(snapshot.createdAt)} · version {snapshot.workspaceVersion ?? snapshot.envelope.state.stateVersion}
                  </p>
                </div>
              ))}
            </div>
            {comparison.differences.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-700 p-4 text-center text-xs text-slate-500">The snapshots contain the same working state.</p>
            ) : (
              <ol className="max-h-80 space-y-2 overflow-auto">
                {comparison.differences.map((difference) => (
                  <li key={difference.path} className="rounded-lg border border-white/[0.06] p-3">
                    <div className="flex items-center justify-between gap-3">
                      <code className="break-all text-[11px] text-cyan-200">{difference.path}</code>
                      <Badge variant={difference.change === "changed" ? "warning" : "outline"}>{difference.change}</Badge>
                    </div>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <pre className="overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-2 text-[10px] text-slate-400">{difference.leftValue}</pre>
                      <pre className="overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-2 text-[10px] text-slate-300">{difference.rightValue}</pre>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            <div className="flex justify-end"><Button variant="outline" onClick={() => setComparison(null)}>Close</Button></div>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
