"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Activity, Laptop, MonitorSmartphone, RefreshCw, Smartphone, Trash2, Wifi, WifiOff } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingState } from "@/components/ui/loading";
import { Modal } from "@/components/ui/modal";
import { toErrorMessage } from "@/lib/errors";
import { isSupabaseConfigured } from "@/lib/env";
import { formatDateTime } from "@/lib/utils";
import { ensureCurrentDevice, listDevices, removeDevice, renameDevice } from "@/services/device-service";
import { listActivityHistory, activityEventLabel } from "@/services/activity-history";
import { listSnapshots } from "@/lib/recovery/local-recovery";
import { listWorkspaces } from "@/lib/persistence/workspace-repository";
import { localSynchronizationService } from "@/lib/synchronization/local-queue";
import { synchronizePendingOperations } from "@/services/sync-engine";
import { listCloudSyncOperationsAction } from "@/app/actions/cloud-data";
import { useSessionStore } from "@/stores/session-store";
import type { Device } from "@/types/device";
import type { ActivityTimelineItem } from "@/types/recovery";
import type { WorkspaceSnapshot } from "@/types/snapshot";
import type { Workspace } from "@/types/workspace";
import type { SyncOperation } from "@/types/sync";

export function DeviceList() {
  const user = useSessionStore((state) => state.user);
  const [devices, setDevices] = useState<Device[]>([]);
  const [connectionStates, setConnectionStates] = useState<Record<string, string>>({});
  const [snapshots, setSnapshots] = useState<WorkspaceSnapshot[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [localOperations, setLocalOperations] = useState<SyncOperation[]>([]);
  const [cloudOperations, setCloudOperations] = useState<SyncOperation[]>([]);
  const [activity, setActivity] = useState<ActivityTimelineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [removingDevice, setRemovingDevice] = useState<Device | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);
  const [syncingDeviceId, setSyncingDeviceId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    await ensureCurrentDevice(user?.id ?? null);
    const [rows, nextSnapshots, nextWorkspaces, queued, events] = await Promise.all([
      listDevices(user?.id ?? null),
      listSnapshots(undefined, user?.id ?? null),
      listWorkspaces(user?.id ?? null),
      localSynchronizationService.listQueued(),
      listActivityHistory(user?.id ?? null),
    ]);
    const nextCloudOperations = isSupabaseConfigured() && navigator.onLine
      ? await listCloudSyncOperationsAction()
      : [];
    setLoadError(null);
    setDevices(rows);
    setNames(Object.fromEntries(rows.map((device) => [device.id, device.name])));
    const now = Date.now();
    setConnectionStates(Object.fromEntries(rows.map((device) => {
      if (device.isCurrent) {
        return [device.id, typeof navigator !== "undefined" && navigator.onLine ? "Online on this device" : "Offline on this device"];
      }
      const age = now - Date.parse(device.lastSeenAt);
      return [device.id, age <= 5 * 60 * 1000 ? "Seen active recently" : "Not recently seen"];
    })));
    setSnapshots(nextSnapshots);
    setWorkspaces(nextWorkspaces);
    setLocalOperations(queued);
    setCloudOperations(nextCloudOperations);
    setActivity(events);
  }, [user?.id]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        await refresh();
      } catch (error) {
        if (!cancelled) {
          setLoadError(toErrorMessage(error));
          toast.error(toErrorMessage(error));
        }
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

  async function saveName(device: Device) {
    const name = names[device.id]?.trim();
    if (!name) {
      toast.error("Give this device a name before saving.");
      return;
    }
    setSavingId(device.id);
    try {
      await renameDevice(device.id, name);
      toast.success(isSupabaseConfigured() ? "Device name saved to your account." : "Device name saved locally.");
      await refresh();
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setSavingId(null);
    }
  }

  async function confirmRemove() {
    if (!removingDevice) {
      return;
    }
    setRemoving(true);
    try {
      await removeDevice(removingDevice.id, user?.id ?? null);
      toast.success("Device record removed.");
      setRemovingDevice(null);
      await refresh();
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setRemoving(false);
    }
  }

  async function syncDeviceWorkspaces(device: Device) {
    if (!isSupabaseConfigured()) {
      toast.error("Cloud synchronization is not available in local demo mode.");
      return;
    }
    if (!navigator.onLine) {
      toast.error("Reconnect before synchronizing shared workspaces.");
      return;
    }
    setSyncingDeviceId(device.id);
    try {
      const relatedWorkspaceIds = new Set([
        ...workspaces
          .filter((workspace) => workspace.originDeviceId === device.id)
          .map((workspace) => workspace.id),
        ...snapshots
          .filter((snapshot) => snapshot.createdByDeviceId === device.id)
          .map((snapshot) => snapshot.workspaceId),
        ...localOperations
          .filter((operation) =>
            operation.userId === (user?.id ?? null) &&
            operation.deviceId === device.id &&
            operation.workspaceId,
          )
          .flatMap((operation) => operation.workspaceId ? [operation.workspaceId] : []),
        ...cloudOperations
          .filter((operation) => operation.deviceId === device.id && operation.workspaceId)
          .flatMap((operation) => operation.workspaceId ? [operation.workspaceId] : []),
      ]);
      if (relatedWorkspaceIds.size === 0) {
        toast.message("No shared workspaces are associated with this device yet.");
        return;
      }
      let completed = 0;
      for (const workspaceId of relatedWorkspaceIds) {
        const result = await synchronizePendingOperations({ workspaceId, force: true });
        completed += result.completed;
      }
      toast.success(`Checked ${relatedWorkspaceIds.size} workspace${relatedWorkspaceIds.size === 1 ? "" : "s"}; ${completed} queued change${completed === 1 ? "" : "s"} synchronized.`);
      await refresh();
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setSyncingDeviceId(null);
    }
  }

  if (loading) {
    return <LoadingState label="Loading registered devices" />;
  }

  if (loadError) {
    return (
      <Card className="border-rose-400/20">
        <CardContent className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div><p className="font-medium">Device records could not be loaded</p><p className="mt-1 text-sm text-muted-foreground">{loadError}</p></div>
          <Button variant="outline" onClick={() => void refresh().catch((error) => toast.error(toErrorMessage(error)))}>Try again</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      {devices.length === 0 ? (
        <Card className="border-dashed border-slate-700 bg-white/[0.015]">
          <CardContent className="flex flex-col items-center px-6 py-10 text-center">
            <MonitorSmartphone className="h-6 w-6 text-slate-500" />
            <p className="mt-3 text-sm font-medium text-slate-200">No device records</p>
            <p className="mt-1 text-xs text-slate-500">A device record is created when the app initializes in this browser.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {devices.map((device) => {
            const DeviceIcon = device.platform === "mobile" ? Smartphone : Laptop;
            const currentNetworkOnline = typeof navigator !== "undefined" && navigator.onLine;
            const connectionLabel = device.isCurrent
              ? currentNetworkOnline ? "Online on this device" : "Offline on this device"
              : connectionStates[device.id] ?? "Status unavailable";
            const deviceOperations = [...localOperations, ...cloudOperations]
              .filter((operation) =>
                operation.userId === (user?.id ?? null) &&
                operation.deviceId === device.id &&
                operation.status !== "applied" &&
                operation.status !== "conflict",
              );
            const pendingCount = new Set(deviceOperations.map((operation) => operation.id)).size;
            const snapshotCount = snapshots.filter((snapshot) => snapshot.createdByDeviceId === device.id).length;
            return (
              <Card key={device.id} className="border-white/[0.08] bg-[#0b1626]/75">
                <CardHeader className="px-5 pb-3 pt-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-400/[0.09] text-blue-200"><DeviceIcon className="h-5 w-5" /></span><div><CardTitle className="text-sm">{names[device.id] ?? device.name}</CardTitle><CardDescription className="mt-1 capitalize">{device.platform} device</CardDescription></div></div>
                    <div className="flex flex-col items-end gap-1">
                      <Badge variant={device.isCurrent ? "success" : "outline"}>{device.isCurrent ? "This device" : isSupabaseConfigured() ? "Account device" : "Local record"}</Badge>
                      <Badge variant={device.isCurrent && !currentNetworkOnline ? "warning" : "secondary"}>
                        {device.isCurrent && !currentNetworkOnline ? <WifiOff className="mr-1 h-3 w-3" /> : <Wifi className="mr-1 h-3 w-3" />}
                        {connectionLabel}
                      </Badge>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4 px-5 pb-5">
                  <div className="space-y-2"><Label htmlFor={`device-name-${device.id}`}>Device name</Label><Input id={`device-name-${device.id}`} value={names[device.id] ?? ""} onChange={(event) => setNames((current) => ({ ...current, [device.id]: event.target.value }))} /></div>
                  <div className="grid gap-3 rounded-lg border border-white/[0.06] bg-white/[0.02] p-3 sm:grid-cols-2">
                    <div><p className="text-[10px] uppercase tracking-wide text-slate-500">Last active</p><p className="mt-1 text-xs text-slate-300">{formatDateTime(device.lastSeenAt)}</p></div>
                    <div><p className="text-[10px] uppercase tracking-wide text-slate-500">Last successful sync</p><p className="mt-1 text-xs text-slate-300">{device.lastSyncAt ? formatDateTime(device.lastSyncAt) : isSupabaseConfigured() ? "Not yet synchronized" : "Local demo"}</p></div>
                    <div><p className="text-[10px] uppercase tracking-wide text-slate-500">Pending changes</p><p className="mt-1 text-xs text-slate-300">{pendingCount}</p></div>
                    <div><p className="text-[10px] uppercase tracking-wide text-slate-500">Recovery snapshots</p><p className="mt-1 text-xs text-slate-300">{snapshotCount}</p></div>
                  </div>
                  <p className="truncate text-[10px] text-slate-600" title={device.userAgent}>Browser: {device.userAgent}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" disabled={savingId === device.id} onClick={() => void saveName(device)}>{savingId === device.id ? "Saving…" : "Save name"}</Button>
                    <Button size="sm" variant="outline" onClick={() => setSelectedDevice(device)}><Activity /> Activity</Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!isSupabaseConfigured() || typeof navigator === "undefined" || !navigator.onLine || syncingDeviceId !== null}
                      onClick={() => void syncDeviceWorkspaces(device)}
                    >
                      <RefreshCw className={syncingDeviceId === device.id ? "animate-spin" : ""} />
                      {syncingDeviceId === device.id ? "Syncing…" : "Sync workspaces"}
                    </Button>
                    {!device.isCurrent ? <Button size="sm" variant="destructive" onClick={() => setRemovingDevice(device)}><Trash2 /> Remove record</Button> : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {selectedDevice ? (
        <Card className="mt-5 border-cyan-300/10 bg-[#0b1626]/75">
          <CardHeader className="flex flex-row items-start justify-between gap-4 px-5 pb-3 pt-5">
            <div>
              <CardTitle className="text-sm">Activity for {names[selectedDevice.id] ?? selectedDevice.name}</CardTitle>
              <CardDescription className="mt-1">Snapshots and persisted synchronization or recovery events attributed to this device.</CardDescription>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setSelectedDevice(null)}>Close</Button>
          </CardHeader>
          <CardContent className="grid gap-5 px-5 pb-5 lg:grid-cols-2">
            <section>
              <h3 className="mb-2 text-xs font-medium text-slate-200">Device snapshots</h3>
              {snapshots.filter((snapshot) => snapshot.createdByDeviceId === selectedDevice.id).length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-700 p-3 text-xs text-slate-500">No snapshots were created by this device.</p>
              ) : (
                <ul className="space-y-2">
                  {snapshots.filter((snapshot) => snapshot.createdByDeviceId === selectedDevice.id).slice(0, 8).map((snapshot) => (
                    <li key={snapshot.id} className="rounded-lg border border-white/[0.06] p-3">
                      <p className="text-xs font-medium text-slate-200">{snapshot.label}</p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        {formatDateTime(snapshot.createdAt)} · v{snapshot.workspaceVersion ?? snapshot.envelope.state.stateVersion} · {snapshot.envelope.state.workflowProgress.currentStepId.replaceAll("_", " ")}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              <Button className="mt-3" size="sm" variant="outline" asChild><Link href="/recovery">Open recovery center</Link></Button>
            </section>
            <section>
              <h3 className="mb-2 text-xs font-medium text-slate-200">Recent events</h3>
              {activity.filter((event) => event.deviceId === selectedDevice.id).length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-700 p-3 text-xs text-slate-500">No activity events recorded for this device yet.</p>
              ) : (
                <ol className="space-y-2">
                  {activity.filter((event) => event.deviceId === selectedDevice.id).slice(0, 10).map((event) => (
                    <li key={event.id} className="flex justify-between gap-3 rounded-lg border border-white/[0.06] p-3">
                      <span className="text-xs text-slate-300">{activityEventLabel(event.eventType)}</span>
                      <time className="shrink-0 text-[11px] text-slate-500">{formatDateTime(event.createdAt)}</time>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <p className="text-[11px] leading-5 text-slate-500 lg:col-span-2">“Active recently” is based on the last recorded activity timestamp, not a live remote connection. Syncing here refreshes shared cloud versions and this browser’s queued changes; it cannot wake a closed device.</p>
          </CardContent>
        </Card>
      ) : null}
      <p className="mt-5 text-xs leading-5 text-slate-500">{isSupabaseConfigured() ? "Device records and synchronization timestamps are account-scoped. A recent last-active timestamp is not a live connection guarantee. Sync workspaces refreshes this browser and does not wake another device." : "Device records are local to this browser installation and are not shared across devices."}</p>

      <Modal open={Boolean(removingDevice)} onOpenChange={(open) => { if (!open && !removing) setRemovingDevice(null); }} title="Remove this device record?" description="This removes the device entry from its current storage mode. It does not erase workspaces or data on another device.">
        <div className="space-y-4">
          <p className="rounded-lg border border-rose-300/10 bg-rose-300/[0.04] p-3 text-sm text-slate-300">{removingDevice?.name}</p>
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setRemovingDevice(null)} disabled={removing}>Cancel</Button><Button variant="destructive" onClick={() => void confirmRemove()} disabled={removing}>{removing ? "Removing…" : "Remove record"}</Button></div>
        </div>
      </Modal>
    </>
  );
}
