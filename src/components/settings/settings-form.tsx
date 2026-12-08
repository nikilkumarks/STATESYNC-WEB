"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Copy, HardDrive, RefreshCw, ShieldCheck, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  getAppPreferencesSnapshot,
  getDefaultPreferencesSnapshot,
  parseAppPreferencesSnapshot,
  saveAppPreferences,
  subscribeAppPreferences,
  type AppPreferences,
} from "@/lib/preferences";
import { isSupabaseConfigured } from "@/lib/env";
import { getStoredDeviceId } from "@/services/device-service";
import { useSessionStore } from "@/stores/session-store";
import { cleanupCloudSnapshotsAction, updateOwnProfileAction } from "@/app/actions/cloud-data";
import { cleanupLocalSnapshots, getLocalStorageUsage } from "@/services/local-workspace-persistence";
import { SynchronizationPanel } from "@/components/sync/synchronization-panel";

function formatBytes(bytes: number | null): string {
  if (bytes === null) {
    return "Not available in this browser";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

function subscribeToDeviceId() {
  return () => undefined;
}

export function SettingsForm() {
  const user = useSessionStore((state) => state.user);
  const setUser = useSessionStore((state) => state.setUser);
  const hydrated = useSessionStore((state) => state.hydrated);
  const deviceId = useSyncExternalStore(
    subscribeToDeviceId,
    () => getStoredDeviceId(user?.id ?? null),
    () => null,
  );
  const [profileName, setProfileName] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [storageUsage, setStorageUsage] = useState<{
    usage: number | null;
    quota: number | null;
    usagePercent: number | null;
  } | null>(null);
  const preferencesSnapshot = useSyncExternalStore(
    subscribeAppPreferences,
    getAppPreferencesSnapshot,
    getDefaultPreferencesSnapshot,
  );
  const { preferences, error: preferencesError } = parseAppPreferencesSnapshot(preferencesSnapshot);

  useEffect(() => {
    let active = true;
    void getLocalStorageUsage()
      .then((usage) => {
        if (active) {
          setStorageUsage(usage);
        }
      })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "Could not read browser storage usage."));
    return () => {
      active = false;
    };
  }, []);

  function updatePreference<Key extends keyof AppPreferences>(key: Key, value: AppPreferences[Key]) {
    try {
      saveAppPreferences({ ...preferences, [key]: value });
      toast.success("Preference saved on this browser.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save this preference.");
    }
  }

  async function copyDeviceId() {
    if (!deviceId) {
      return;
    }
    try {
      await navigator.clipboard.writeText(deviceId);
      toast.success("Device ID copied.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not copy the device ID.");
    }
  }

  async function saveProfileName() {
    const fullName = (profileName ?? user?.displayName ?? "").trim();
    if (!user || !fullName) {
      toast.error("Enter a name before saving.");
      return;
    }
    setSavingProfile(true);
    try {
      const updated = await updateOwnProfileAction({ fullName });
      setProfileName(updated.fullName);
      setUser({ ...user, displayName: updated.fullName });
      toast.success("Profile updated.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update your profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function updateSnapshotRetention(days: number) {
    try {
      const cloudRemoved = isSupabaseConfigured() && user
        ? await cleanupCloudSnapshotsAction(days)
        : 0;
      const localRemoved = await cleanupLocalSnapshots({ retentionDays: days });
      saveAppPreferences({ ...preferences, snapshotRetentionDays: days });
      const removed = localRemoved + cloudRemoved;
      toast.success(`Snapshot retention updated. Removed ${removed} expired recovery point${removed === 1 ? "" : "s"}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update snapshot retention.");
    }
  }

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card className="border-white/[0.08] bg-[#0b1626]/75">
        <CardHeader className="px-5 pb-4 pt-5 sm:px-6">
          <div className="flex items-center gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-400/10 text-blue-300"><UserRound className="h-4 w-4" /></span><div><CardTitle className="text-sm">Profile</CardTitle><CardDescription className="mt-1">Account details for this session</CardDescription></div></div>
        </CardHeader>
        <CardContent className="space-y-4 px-5 pb-5 sm:px-6">
          <div className="space-y-2"><Label htmlFor="profile-email">Email</Label><Input id="profile-email" readOnly value={hydrated ? (user?.email ?? "Not signed in") : "Checking session…"} /></div>
          <div className="space-y-2">
            <Label htmlFor="profile-name">Full name</Label>
            <div className="flex gap-2">
              <Input
                id="profile-name"
                autoComplete="name"
                value={profileName ?? user?.displayName ?? ""}
                onChange={(event) => setProfileName(event.target.value)}
                disabled={!user || !isSupabaseConfigured()}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => void saveProfileName()}
                disabled={!user || !isSupabaseConfigured() || savingProfile || !(profileName ?? user?.displayName)?.trim()}
              >
                {savingProfile ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-white/[0.07] px-3 py-2.5">
            <div className="flex items-center gap-2 text-sm text-slate-400"><ShieldCheck className="h-4 w-4" /> Supabase authentication</div>
            <Badge variant={isSupabaseConfigured() ? "success" : "warning"}>{isSupabaseConfigured() ? "Configured" : "Not configured"}</Badge>
          </div>
          <p className="text-xs leading-5 text-slate-500">Profile changes are saved to your authenticated Supabase account. Demo mode does not create a sample profile.</p>
        </CardContent>
      </Card>

      <Card className="border-white/[0.08] bg-[#0b1626]/75">
        <CardHeader className="px-5 pb-4 pt-5 sm:px-6">
          <div className="flex items-center gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-400/10 text-cyan-300"><HardDrive className="h-4 w-4" /></span><div><CardTitle className="text-sm">This device</CardTitle><CardDescription className="mt-1">Local browser registration</CardDescription></div></div>
        </CardHeader>
        <CardContent className="space-y-4 px-5 pb-5 sm:px-6">
          <div className="space-y-2"><Label htmlFor="device-id">Device ID</Label><div className="flex gap-2"><Input id="device-id" readOnly value={deviceId ?? "Not registered"} /><Button type="button" variant="outline" size="icon" aria-label="Copy device ID" onClick={() => void copyDeviceId()} disabled={!deviceId}><Copy /></Button></div></div>
          <div className="flex items-center justify-between rounded-lg border border-white/[0.07] px-3 py-2.5">
          <div className="flex items-center gap-2 text-sm text-slate-400"><RefreshCw className="h-4 w-4" /> Workspace persistence</div>
          <Badge variant={user && isSupabaseConfigured() ? "success" : "warning"}>{user && isSupabaseConfigured() ? "Cloud saves" : "Local demo"}</Badge>
          </div>
          <p className="text-xs leading-5 text-slate-500">Workspace changes synchronize across your signed-in devices when Supabase is configured. Service-role keys are never shipped to the browser.</p>
        </CardContent>
      </Card>

      <Card className="border-white/[0.08] bg-[#0b1626]/75">
        <CardHeader className="px-5 pb-4 pt-5 sm:px-6"><CardTitle className="text-sm">Saving preferences</CardTitle><CardDescription>Control how workspace changes are kept locally.</CardDescription></CardHeader>
        <CardContent className="space-y-1 px-5 pb-5 sm:px-6">
          <PreferenceRow
            id="auto-save"
            title="Auto-save workspace edits"
            description="Save editor changes to this device after a short pause."
            checked={preferences.autoSave}
            disabled={Boolean(preferencesError)}
            onCheckedChange={(checked) => updatePreference("autoSave", checked)}
          />
          <PreferenceRow
            id="snapshot-on-save"
            title="Create a snapshot when saving"
            description="Keep a recovery point alongside each manual save."
            checked={preferences.snapshotOnSave}
            disabled={Boolean(preferencesError)}
            onCheckedChange={(checked) => updatePreference("snapshotOnSave", checked)}
          />
          <div className="flex items-center justify-between gap-5 rounded-lg px-1 py-3">
            <div className="space-y-1">
              <Label htmlFor="snapshot-retention" className="text-sm text-slate-200">Keep recovery snapshots</Label>
              <p className="text-xs leading-5 text-slate-500">Older local and account recovery snapshots are removed after the selected period; the newest snapshot for each workspace is always kept.</p>
            </div>
            <select
              id="snapshot-retention"
              className="h-9 rounded-md border border-white/10 bg-[#0b1626] px-2 text-sm text-slate-200"
              value={preferences.snapshotRetentionDays}
              disabled={Boolean(preferencesError)}
              onChange={(event) => void updateSnapshotRetention(Number(event.target.value))}
            >
              <option value={7}>7 days</option>
              <option value={14}>14 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={365}>1 year</option>
            </select>
          </div>
          {preferencesError ? <p role="alert" className="pt-2 text-xs text-rose-300">Preferences could not be read: {preferencesError}</p> : null}
          {preferencesError ? <Button className="mt-2" size="sm" variant="outline" onClick={() => { try { saveAppPreferences({ autoSave: false, snapshotOnSave: false, allowLocalSyncQueue: true, snapshotRetentionDays: 30, autoSync: true }); toast.success("Preferences reset."); } catch (error) { toast.error(error instanceof Error ? error.message : "Could not reset preferences."); } }}>Reset preferences</Button> : null}
        </CardContent>
      </Card>

      <div className="space-y-5">
        <SynchronizationPanel
          autoSync={preferences.autoSync}
          onAutoSyncChange={(checked) => updatePreference("autoSync", checked)}
        />
        <Card className="border-white/[0.08] bg-[#0b1626]/75">
          <CardHeader className="px-5 pb-4 pt-5 sm:px-6"><CardTitle className="text-sm">Additional local operations</CardTitle><CardDescription>Workspace changes are always queued durably; this preference applies to other local actions.</CardDescription></CardHeader>
          <CardContent className="px-5 pb-5 sm:px-6">
            <PreferenceRow
              id="local-sync-queue"
              title="Allow local sync queueing"
              description="Allow non-workspace actions to be added to the pending local queue."
              checked={preferences.allowLocalSyncQueue}
              disabled={Boolean(preferencesError)}
              onCheckedChange={(checked) => updatePreference("allowLocalSyncQueue", checked)}
            />
          </CardContent>
        </Card>
      </div>

      <Card className="border-white/[0.08] bg-[#0b1626]/75">
        <CardHeader className="px-5 pb-4 pt-5 sm:px-6"><CardTitle className="text-sm">Browser storage</CardTitle><CardDescription>Local workspace cache and recovery snapshots on this device.</CardDescription></CardHeader>
        <CardContent className="space-y-2 px-5 pb-5 sm:px-6 text-xs text-slate-400">
          <p>Used: {formatBytes(storageUsage?.usage ?? null)}</p>
          <p>Available quota: {formatBytes(storageUsage?.quota ?? null)}</p>
          {storageUsage?.usagePercent !== null && storageUsage?.usagePercent !== undefined
            ? <p>{storageUsage.usagePercent.toFixed(1)}% of estimated browser storage is in use.</p>
            : null}
        </CardContent>
      </Card>
    </div>
  );
}

function PreferenceRow({
  id,
  title,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-5 rounded-lg px-1 py-3">
      <div className="space-y-1"><Label htmlFor={id} className="cursor-pointer text-sm text-slate-200">{title}</Label><p className="text-xs leading-5 text-slate-500">{description}</p></div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
    </div>
  );
}
