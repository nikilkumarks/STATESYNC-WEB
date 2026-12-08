"use client";

import { z } from "zod";

const preferencesSchema = z.object({
  autoSave: z.boolean(),
  snapshotOnSave: z.boolean(),
  allowLocalSyncQueue: z.boolean(),
  snapshotRetentionDays: z.number().int().min(1).max(3650).default(30),
  autoSync: z.boolean().default(true),
});

export type AppPreferences = z.infer<typeof preferencesSchema>;

const STORAGE_KEY = "statesync.preferences";

export const DEFAULT_PREFERENCES: AppPreferences = {
  autoSave: false,
  snapshotOnSave: false,
  allowLocalSyncQueue: true,
  snapshotRetentionDays: 30,
  autoSync: true,
};

const defaultSnapshot = JSON.stringify(DEFAULT_PREFERENCES);
const listeners = new Set<() => void>();

export function getAppPreferences(): AppPreferences {
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return stored ? preferencesSchema.parse(JSON.parse(stored)) : DEFAULT_PREFERENCES;
}

export function getAppPreferencesSnapshot(): string {
  return window.localStorage.getItem(STORAGE_KEY) ?? defaultSnapshot;
}

export function getDefaultPreferencesSnapshot(): string {
  return defaultSnapshot;
}

export function subscribeAppPreferences(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function parseAppPreferencesSnapshot(snapshot: string): {
  preferences: AppPreferences;
  error: string | null;
} {
  try {
    return {
      preferences: preferencesSchema.parse(JSON.parse(snapshot)),
      error: null,
    };
  } catch (error) {
    return {
      preferences: DEFAULT_PREFERENCES,
      error: error instanceof Error ? error.message : "Local preferences are invalid.",
    };
  }
}

export function saveAppPreferences(preferences: AppPreferences): AppPreferences {
  const validated = preferencesSchema.parse(preferences);
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(validated));
  listeners.forEach((listener) => listener());
  return validated;
}
