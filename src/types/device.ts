import type { DeviceId, UserId } from "@/types/ids";

export type DevicePlatform = "web" | "desktop" | "mobile" | "unknown";

export interface Device {
  id: DeviceId;
  userId: UserId | null;
  name: string;
  platform: DevicePlatform;
  userAgent: string;
  lastSeenAt: string;
  createdAt: string;
  isCurrent: boolean;
  lastSyncAt?: string | null;
}
