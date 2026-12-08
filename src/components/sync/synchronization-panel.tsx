"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Cloud, RefreshCw, ShieldAlert } from "lucide-react";
import { listCloudSyncOperationsAction } from "@/app/actions/cloud-data";
import { isNetworkFailure } from "@/lib/errors";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { formatDateTime } from "@/lib/utils";
import { listPendingSyncOperations } from "@/lib/synchronization/local-queue";
import {
  listLocalWorkspaceConflicts,
  refreshLocalSyncStatus,
  resolveWorkspaceConflict,
  synchronizePendingOperations,
} from "@/services/sync-engine";
import { mergeWorkspaceThreeWay } from "@/services/workspace-merge";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceSyncStore } from "@/stores/sync-store";
import { isSupabaseConfigured } from "@/lib/env";
import type { SyncOperation, WorkspaceConflictRecord } from "@/types/sync";

function statusBadgeVariant(status: string): "success" | "warning" | "outline" | "secondary" {
  if (status === "applied" || status === "synced" || status === "connected") {
    return "success";
  }
  if (status === "conflict" || status === "error" || status === "offline") {
    return "warning";
  }
  return "secondary";
}

function statusLabel(status: string): string {
  return status.replaceAll("_", " ");
}

function displayMergeValue(value: unknown): string {
  const text = value && typeof value === "object" && "deleted" in value
    ? "Deleted"
    : typeof value === "string"
      ? value
      : JSON.stringify(value);
  return text && text.length > 180 ? `${text.slice(0, 177)}...` : text ?? "—";
}

function isOfflineFailure(error: unknown): boolean {
  return (typeof navigator !== "undefined" && !navigator.onLine) || isNetworkFailure(error);
}

export function SynchronizationPanel({
  autoSync,
  onAutoSyncChange,
}: {
  autoSync: boolean;
  onAutoSyncChange: (enabled: boolean) => void;
}) {
  const user = useSessionStore((state) => state.user);
  const syncStatus = useWorkspaceSyncStore((state) => state.status);
  const realtimeStatus = useWorkspaceSyncStore((state) => state.realtimeStatus);
  const pendingCount = useWorkspaceSyncStore((state) => state.pendingCount);
  const lastSuccessfulAt = useWorkspaceSyncStore((state) => state.lastSuccessfulAt);
  const lastError = useWorkspaceSyncStore((state) => state.lastError);
  const remoteUpdatesAvailable = useWorkspaceSyncStore((state) => state.remoteUpdatesAvailable);
  const [operations, setOperations] = useState<SyncOperation[]>([]);
  const [conflicts, setConflicts] = useState<WorkspaceConflictRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [manualConflictId, setManualConflictId] = useState<string | null>(null);
  const [manualState, setManualState] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualDescription, setManualDescription] = useState("");
  const [manualDeletedAt, setManualDeletedAt] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [localOperations, localConflicts] = await Promise.all([
        listPendingSyncOperations(),
        listLocalWorkspaceConflicts(),
      ]);
      let cloudOperations: SyncOperation[] = [];
      let cloudHistoryUnavailable = false;
      if (user && isSupabaseConfigured()) {
        try {
          cloudOperations = await listCloudSyncOperationsAction();
        } catch (error) {
          if (!isOfflineFailure(error)) {
            throw error;
          }
          cloudHistoryUnavailable = true;
        }
      }
      const merged = new Map<string, SyncOperation>();
      for (const operation of localOperations) {
        merged.set(operation.id, operation);
      }
      for (const operation of cloudOperations) {
        merged.set(operation.id, operation);
      }
      setOperations([...merged.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt)).slice(0, 12));
      setConflicts(localConflicts);
      setLoadError(cloudHistoryUnavailable
        ? "Cloud history is unavailable; showing the durable local queue."
        : null);
      await refreshLocalSyncStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load synchronization history.";
      setLoadError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh, pendingCount, syncStatus]);

  async function syncNow() {
    setSyncing(true);
    try {
      const result = await synchronizePendingOperations({ force: true });
      if (result.status === "error" || result.status === "offline") {
        toast.error(useWorkspaceSyncStore.getState().lastError ?? "Synchronization could not complete.");
      } else if (result.status === "conflict") {
        toast.warning("Sync finished with conflicts. Resolve them before continuing.");
      } else if (result.pending > 0) {
        toast.message("Some operations remain pending and will retry automatically.");
      } else {
        toast.success("Synchronization completed.");
      }
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Synchronization failed.");
    } finally {
      setSyncing(false);
    }
  }

  async function resolveConflict(
    conflict: WorkspaceConflictRecord,
    choice: "keep_local" | "accept_remote" | "merge",
  ) {
    if (
      choice !== "merge" &&
      !window.confirm(
        choice === "keep_local"
          ? "Keep the local branch and queue it against the current cloud revision? The cloud branch remains in conflict history."
          : "Use the cloud branch and queue that decision? Local work remains preserved in conflict history.",
      )
    ) {
      return;
    }
    setResolvingConflict(conflict.id);
    try {
      await resolveWorkspaceConflict(conflict.id, choice);
      toast.success(choice === "merge"
        ? "Merged workspace queued; conflict history is retained until sync confirms."
        : "Resolution queued. Both branches remain preserved until sync confirms.");
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not resolve this conflict.");
    } finally {
      setResolvingConflict(null);
    }
  }

  function openManualResolution(conflict: WorkspaceConflictRecord) {
    const merged = conflict.baseWorkspace
      ? mergeWorkspaceThreeWay(
          conflict.baseWorkspace,
          conflict.localWorkspace,
          conflict.remoteWorkspace,
        ).workspace
      : conflict.localWorkspace;
    setManualConflictId(conflict.id);
    setManualState(JSON.stringify(merged.state, null, 2));
    setManualName(merged.name);
    setManualDescription(merged.description);
    setManualDeletedAt(merged.deletedAt ?? "");
  }

  async function submitManualResolution(conflict: WorkspaceConflictRecord) {
    setResolvingConflict(conflict.id);
    try {
      const state: unknown = JSON.parse(manualState);
      await resolveWorkspaceConflict(conflict.id, {
        choice: "manual",
        workspace: {
          name: manualName,
          description: manualDescription,
          state,
          deletedAt: manualDeletedAt || null,
        },
      });
      setManualConflictId(null);
      toast.success("Manual resolution queued. The original branches remain in conflict history.");
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not apply the manual resolution.");
    } finally {
      setResolvingConflict(null);
    }
  }

  const cloudConfigured = isSupabaseConfigured() && Boolean(user);

  return (
    <Card className="border-white/[0.08] bg-[#0b1626]/75">
      <CardHeader className="px-5 pb-4 pt-5 sm:px-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm"><Cloud className="h-4 w-4 text-cyan-300" /> Cross-device synchronization</CardTitle>
            <CardDescription className="mt-1">Browser storage remains the offline source of truth; cloud updates are version-checked.</CardDescription>
          </div>
          <Badge variant={statusBadgeVariant(syncStatus)}>{statusLabel(syncStatus)}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-5 px-5 pb-5 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.07] px-3 py-3">
          <div>
            <p className="text-sm text-slate-200">Automatic synchronization</p>
            <p className="mt-1 text-xs text-slate-500">{autoSync ? "Changes sync when online." : "Paused; local edits remain queued."}</p>
          </div>
          <div className="flex items-center gap-3">
            <Switch
              id="automatic-sync"
              checked={autoSync}
              disabled={!cloudConfigured}
              onCheckedChange={onAutoSyncChange}
            />
            <Button type="button" size="sm" variant="outline" onClick={() => void syncNow()} disabled={!cloudConfigured || syncing}>
              <RefreshCw className={syncing ? "animate-spin" : ""} /> Sync now
            </Button>
          </div>
        </div>

        <div className="grid gap-2 text-xs sm:grid-cols-3">
          <div className="rounded-lg border border-white/[0.06] px-3 py-2.5">
            <p className="text-slate-500">Pending operations</p>
            <p className="mt-1 font-medium text-slate-200">{pendingCount}</p>
          </div>
          <div className="rounded-lg border border-white/[0.06] px-3 py-2.5">
            <p className="text-slate-500">Realtime connection</p>
            <Badge className="mt-1" variant={statusBadgeVariant(realtimeStatus)}>{statusLabel(realtimeStatus)}</Badge>
          </div>
          <div className="rounded-lg border border-white/[0.06] px-3 py-2.5">
            <p className="text-slate-500">Last successful sync</p>
            <p className="mt-1 font-medium text-slate-200">{lastSuccessfulAt ? formatDateTime(lastSuccessfulAt) : "Not yet synchronized"}</p>
          </div>
        </div>

        {!cloudConfigured ? (
          <p className="rounded-lg border border-amber-300/10 bg-amber-300/[0.04] p-3 text-xs leading-5 text-amber-100/70">
            Demo/local mode is active. Work is saved in this browser and is not uploaded or shared between devices.
          </p>
        ) : null}
        {remoteUpdatesAvailable ? (
          <p role="status" className="rounded-lg border border-cyan-300/10 bg-cyan-300/[0.04] p-3 text-xs text-cyan-100/80">
            A remote workspace update is available. Resume sync or choose Sync now to retrieve it.
          </p>
        ) : null}
        {lastError ? <p role="alert" className="rounded-lg border border-rose-300/10 bg-rose-300/[0.04] p-3 text-xs leading-5 text-rose-200">{lastError}</p> : null}
        {loadError ? <p role="alert" className="text-xs text-rose-200">{loadError}</p> : null}

        {conflicts.length > 0 ? (
          <section aria-label="Workspace conflicts" role="alert" className="space-y-2">
            <h3 className="flex items-center gap-2 text-xs font-medium text-amber-100"><ShieldAlert className="h-4 w-4" /> Resolve conflicting versions</h3>
            {conflicts.map((conflict) => (
              <div key={conflict.id} className="rounded-lg border border-amber-300/10 bg-amber-300/[0.035] p-3">
                <p className="text-xs font-medium text-slate-200">{conflict.localWorkspace.name}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  Base version {conflict.baseVersion ?? "unknown"} ({conflict.baseRevisionId?.slice(0, 8) ?? "no revision"}) ·
                  Local version {conflict.localVersion} ({conflict.localRevisionId?.slice(0, 8) ?? "no revision"}) ·
                  Cloud version {conflict.remoteVersion} ({conflict.remoteRevisionId?.slice(0, 8) ?? "no revision"}).
                </p>
                <p className="mt-1 text-[10px] leading-5 text-slate-500">
                  Local: {conflict.localDeviceId?.slice(0, 8) ?? "unknown device"} · {formatDateTime(conflict.localWorkspace.state.lastModifiedAt)}
                  {" | "}
                  Cloud: {conflict.remoteDeviceId?.slice(0, 8) ?? "unknown device"} · {formatDateTime(conflict.remoteWorkspace.state.lastModifiedAt)}
                </p>
                {conflict.status === "resolution_pending" ? (
                  <p role="status" className="mt-2 text-xs text-cyan-100/80">
                    {conflict.resolutionChoice?.replaceAll("_", " ")} resolution is queued. Both branches remain preserved until the cloud confirms it.
                  </p>
                ) : null}
                <details className="mt-3 rounded-md border border-white/[0.06] bg-black/10 p-2">
                  <summary className="cursor-pointer text-xs text-slate-300">Compare changed fields ({conflict.changes.length})</summary>
                  {conflict.changes.length === 0 ? (
                    <p className="mt-2 text-[11px] text-slate-500">
                      The shared base revision is unavailable on this device; use the branch snapshots below or resolve manually.
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {conflict.changes.map((change) => (
                        <li key={`${conflict.id}:${change.path}`} className="rounded border border-white/[0.05] p-2">
                          <p className={`text-[11px] font-medium ${change.conflictKind ? "text-rose-200" : "text-cyan-100"}`}>
                            {change.path}{change.conflictKind ? ` · ${change.conflictKind.replaceAll("_", " ")}` : " · merged independently"}
                          </p>
                          <div className="mt-1 grid gap-1 text-[10px] text-slate-400 sm:grid-cols-3">
                            <p><span className="text-slate-600">Base:</span> {displayMergeValue(change.base)}</p>
                            <p><span className="text-slate-600">Local:</span> {displayMergeValue(change.local)}</p>
                            <p><span className="text-slate-600">Cloud:</span> {displayMergeValue(change.remote)}</p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <pre className="max-h-40 overflow-auto rounded bg-black/20 p-2 text-[10px] text-slate-400">
                      Local branch{conflict.localWorkspace.deletedAt ? " · deleted" : ""}{"\n"}{JSON.stringify(conflict.localWorkspace.state, null, 2)}
                    </pre>
                    <pre className="max-h-40 overflow-auto rounded bg-black/20 p-2 text-[10px] text-slate-400">
                      Cloud branch{conflict.remoteWorkspace.deletedAt ? " · deleted" : ""}{"\n"}{JSON.stringify(conflict.remoteWorkspace.state, null, 2)}
                    </pre>
                  </div>
                </details>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={resolvingConflict === conflict.id || conflict.status !== "unresolved"} onClick={() => void resolveConflict(conflict, "keep_local")}>Keep local</Button>
                  <Button size="sm" variant="secondary" disabled={resolvingConflict === conflict.id || conflict.status !== "unresolved"} onClick={() => void resolveConflict(conflict, "accept_remote")}>Use cloud</Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={resolvingConflict === conflict.id || conflict.status !== "unresolved" || !conflict.baseWorkspace || conflict.changes.some((change) => change.conflictKind)}
                    onClick={() => void resolveConflict(conflict, "merge")}
                  >
                    Merge both
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={resolvingConflict === conflict.id || conflict.status !== "unresolved"}
                    onClick={() => openManualResolution(conflict)}
                  >
                    Resolve manually
                  </Button>
                </div>
                {manualConflictId === conflict.id ? (
                  <div className="mt-3 space-y-2 rounded-lg border border-cyan-300/10 p-3">
                    <p className="text-xs text-slate-300">Edit the merged state JSON. Invalid state is rejected; the original branches are kept.</p>
                    <label className="block text-[11px] text-slate-400">
                      Workspace name
                      <input className="mt-1 w-full rounded-md border border-white/10 bg-black/20 px-2 py-1.5 text-xs text-white" value={manualName} onChange={(event) => setManualName(event.target.value)} />
                    </label>
                    <label className="block text-[11px] text-slate-400">
                      Description
                      <input className="mt-1 w-full rounded-md border border-white/10 bg-black/20 px-2 py-1.5 text-xs text-white" value={manualDescription} onChange={(event) => setManualDescription(event.target.value)} />
                    </label>
                    <label className="block text-[11px] text-slate-400">
                      Deleted at (leave empty to keep active)
                      <input className="mt-1 w-full rounded-md border border-white/10 bg-black/20 px-2 py-1.5 text-xs text-white" value={manualDeletedAt} onChange={(event) => setManualDeletedAt(event.target.value)} />
                    </label>
                    <label className="block text-[11px] text-slate-400">
                      Workspace state JSON
                      <textarea
                        aria-label={`Manual merged state for ${conflict.localWorkspace.name}`}
                        className="mt-1 min-h-48 w-full rounded-md border border-white/10 bg-black/20 p-2 font-mono text-[10px] text-slate-200"
                        value={manualState}
                        onChange={(event) => setManualState(event.target.value)}
                      />
                    </label>
                    <div className="flex gap-2">
                      <Button size="sm" disabled={resolvingConflict === conflict.id} onClick={() => void submitManualResolution(conflict)}>Queue manual resolution</Button>
                      <Button size="sm" variant="ghost" onClick={() => setManualConflictId(null)}>Cancel</Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </section>
        ) : null}

        <section aria-label="Synchronization operation history" className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-slate-300">Recent operations</h3>
            <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()} disabled={loading}>Refresh</Button>
          </div>
          {operations.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-xs text-slate-500">No synchronization operations yet.</p>
          ) : (
            <ul className="space-y-1">
              {operations.map((operation) => (
                <li key={operation.id} className="flex items-center gap-3 rounded-lg border border-white/[0.05] px-3 py-2">
                  <Badge variant={statusBadgeVariant(operation.status)}>{statusLabel(operation.status)}</Badge>
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-400">{operation.workspaceId ?? operation.operationType}</span>
                  {operation.resolutionChoice ? <span className="text-[10px] text-cyan-200">{operation.resolutionChoice.replaceAll("_", " ")}</span> : null}
                  <time className="shrink-0 text-[10px] text-slate-600" dateTime={operation.createdAt}>{formatDateTime(operation.createdAt)}</time>
                </li>
              ))}
            </ul>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
