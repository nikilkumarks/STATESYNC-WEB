"use client";

import { createStableId } from "@/lib/ids";
import { AppError } from "@/lib/errors";
import { isNetworkFailure } from "@/lib/errors";
import { getLocalDatabase } from "@/lib/persistence/db";
import { nowIso } from "@/lib/utils";
import type { Device, DevicePlatform } from "@/types/device";
import type { RecoveryEvent, RecoveryEventType } from "@/types/recovery";
import { isSupabaseConfigured } from "@/lib/env";
import {
  listCloudDevicesAction,
  removeCloudDeviceAction,
  renameCloudDeviceAction,
  upsertCloudDeviceAction,
} from "@/app/actions/cloud-data";

const CURRENT_DEVICE_KEY = "statesync.currentDeviceId";

async function recordLocalDeviceEvent(
  userId: string | null,
  device: Device,
  eventType: Extract<RecoveryEventType, "device_connected" | "device_disconnected" | "device_renamed">,
): Promise<void> {
  const event: RecoveryEvent = {
    id: createStableId(),
    userId,
    workspaceId: null,
    snapshotId: null,
    eventType,
    metadata: {
      deviceId: device.id,
      deviceName: device.name,
      deviceType: device.platform,
    },
    createdAt: nowIso(),
  };
  await getLocalDatabase().recoveryEvents.add(event);
}

function getDeviceStorageKey(userId: string | null): string {
  return userId ? `${CURRENT_DEVICE_KEY}.${userId}` : CURRENT_DEVICE_KEY;
}

function detectPlatform(): DevicePlatform {
  if (typeof navigator === "undefined") {
    return "unknown";
  }
  const ua = navigator.userAgent;
  if (/Mobi|Android/i.test(ua)) {
    return "mobile";
  }
  if (/Electron/i.test(ua)) {
    return "desktop";
  }
  return "web";
}

export function getStoredDeviceId(userId: string | null = null): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  return window.localStorage.getItem(getDeviceStorageKey(userId));
}

export async function ensureCurrentDevice(userId: string | null): Promise<Device> {
  const db = getLocalDatabase();
  let id = getStoredDeviceId(userId);
  if (!id) {
    id = createStableId();
    window.localStorage.setItem(getDeviceStorageKey(userId), id);
  }
  const existing = await db.devices.get(id);
  const device: Device = {
    id,
    userId,
    name: existing?.name ?? `${detectPlatform()} browser`,
    platform: detectPlatform(),
    userAgent: navigator.userAgent,
    lastSeenAt: nowIso(),
    createdAt: existing?.createdAt ?? nowIso(),
    isCurrent: true,
    lastSyncAt: existing?.lastSyncAt ?? null,
  };
  const metadataId = `${id}:${userId ?? "local"}`;
  await db.transaction("rw", db.devices, db.localDeviceMetadata, db.recoveryEvents, async () => {
    const metadata = await db.localDeviceMetadata.get(metadataId);
    await db.devices.put(device);
    await db.localDeviceMetadata.put({
      id: metadataId,
      deviceId: id,
      userId,
      deviceName: device.name,
      deviceType: device.platform,
      userAgent: device.userAgent,
      createdAt: device.createdAt,
      lastActiveAt: device.lastSeenAt,
      lastSyncAt: metadata?.lastSyncAt ?? device.lastSyncAt ?? null,
    });
    if (!existing && (!isSupabaseConfigured() || !navigator.onLine)) {
      await db.recoveryEvents.add({
        id: createStableId(),
        userId,
        workspaceId: null,
        snapshotId: null,
        eventType: "device_connected",
        metadata: { deviceId: id, deviceName: device.name, deviceType: device.platform },
        createdAt: device.lastSeenAt,
      } satisfies RecoveryEvent);
    }
  });
  if (userId && isSupabaseConfigured()) {
    try {
      return await upsertCloudDeviceAction({
        id,
        name: device.name,
        platform: device.platform,
        userAgent: device.userAgent,
      });
    } catch (error) {
      if (!isOfflineFailure(error)) {
        throw error;
      }
    }
  }
  return device;
}

export async function listDevices(userId: string | null = null): Promise<Device[]> {
  const currentId = getStoredDeviceId(userId);
  if (isSupabaseConfigured()) {
    try {
      return await listCloudDevicesAction(currentId);
    } catch (error) {
      if (!isOfflineFailure(error)) {
        throw error;
      }
      return listLocalDevices(userId, currentId);
    }
  }
  return listLocalDevices(userId, currentId);
}

async function listLocalDevices(userId: string | null, currentId: string | null): Promise<Device[]> {
  const rows = await getLocalDatabase().devices.toArray();
  return rows
    .filter((device) => device.userId === userId)
    .map((device) => ({ ...device, isCurrent: device.id === currentId }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

function isOfflineFailure(error: unknown): boolean {
  return (typeof navigator !== "undefined" && !navigator.onLine) || isNetworkFailure(error);
}

export async function renameDevice(id: string, name: string): Promise<void> {
  const normalizedName = name.trim();
  if (!normalizedName || normalizedName.length > 100) {
    throw new AppError("VALIDATION", "Device name must be between 1 and 100 characters.");
  }
  if (isSupabaseConfigured()) {
    await renameCloudDeviceAction({ id, name: normalizedName });
    return;
  }
  const db = getLocalDatabase();
  const existing = await db.devices.get(id);
  if (!existing) {
    throw new Error("Device record was not found.");
  }
  const renamed = { ...existing, name: normalizedName };
  await db.transaction("rw", db.devices, db.localDeviceMetadata, db.recoveryEvents, async () => {
    await db.devices.put(renamed);
    const metadataId = `${id}:${existing.userId ?? "local"}`;
    const metadata = await db.localDeviceMetadata.get(metadataId);
    if (metadata) {
      await db.localDeviceMetadata.put({ ...metadata, deviceName: normalizedName });
    }
    await recordLocalDeviceEvent(existing.userId, renamed, "device_renamed");
  });
}

export async function removeDevice(id: string, userId: string | null = null): Promise<void> {
  if (id === getStoredDeviceId(userId)) {
    throw new Error("The current device cannot be removed from this browser.");
  }
  if (isSupabaseConfigured()) {
    await removeCloudDeviceAction(id);
    return;
  }
  const db = getLocalDatabase();
  const device = await db.devices.get(id);
  if (!device || device.userId !== userId) {
    throw new Error("Device record was not found.");
  }
  await db.transaction("rw", db.devices, db.localDeviceMetadata, db.recoveryEvents, async () => {
    await recordLocalDeviceEvent(device.userId, device, "device_disconnected");
    await db.devices.delete(id);
    await db.localDeviceMetadata.where("deviceId").equals(id).delete();
  });
}
