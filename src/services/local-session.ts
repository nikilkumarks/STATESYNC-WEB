import { AppError } from "@/lib/errors";
import { createStableId } from "@/lib/ids";
import { openLocalDatabase, toLocalPersistenceError } from "@/lib/persistence/db";
import { nowIso } from "@/lib/utils";
import type { LocalRecoveryMetadata } from "@/types/local-persistence";

const STALE_SESSION_MS = 60_000;
const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const SESSION_STORAGE_KEY = "statesync.localSessionId";

let sessionId: string | null = null;
let sessionInitialization: Promise<string> | null = null;
let pagehideListener: (() => void) | null = null;
let pageshowListener: (() => void) | null = null;
let visibilityListener: (() => void) | null = null;

export function initializeLocalSession(): Promise<string> {
  if (typeof window === "undefined") {
    return Promise.reject(new AppError("CONFIGURATION", "Local sessions are only available in a browser."));
  }
  if (!sessionInitialization) {
    sessionInitialization = startLocalSession().catch((error: unknown) => {
      sessionInitialization = null;
      throw error;
    });
  }
  return sessionInitialization;
}

async function startLocalSession(): Promise<string> {
  const db = await openLocalDatabase();
  const now = nowIso();
  const nowTimestamp = Date.now();
  const previousSessionId = readPreviousSessionId();
  const activeSessions = await db.recoveryMetadata.where("status").equals("active").toArray();
  const expiredSessions = activeSessions.filter((record) =>
    !Number.isFinite(new Date(record.lastActiveAt).getTime()) ||
    nowTimestamp - new Date(record.lastActiveAt).getTime() > STALE_SESSION_MS ||
    record.sessionId === previousSessionId,
  );
  const nextSessionId = createStableId();

  try {
    await db.transaction("rw", db.recoveryMetadata, async () => {
      for (const expired of expiredSessions) {
        await db.recoveryMetadata.put({
          ...expired,
          status: "interrupted",
          endedAt: expired.endedAt ?? now,
        });
      }
      const current: LocalRecoveryMetadata = {
        id: nextSessionId,
        sessionId: nextSessionId,
        workspaceId: null,
        stateVersion: null,
        lastOperationId: null,
        status: "active",
        startedAt: now,
        lastActiveAt: now,
        endedAt: null,
      };
      await db.recoveryMetadata.put(current);
      const expiredBefore = new Date(nowTimestamp - SESSION_RETENTION_MS).toISOString();
      await db.recoveryMetadata.where("lastActiveAt").below(expiredBefore).delete();
    });
  } catch (error) {
    throw toLocalPersistenceError(error, "start a local recovery session");
  }

  sessionId = nextSessionId;
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, nextSessionId);
  } catch (error) {
    dispatchLocalPersistenceError(new AppError(
      "CONFIGURATION",
      "This browser blocks tab-session markers; local state will still persist, but recovery detection may be delayed.",
      error,
    ));
  }
  registerLifecycleListeners();
  return nextSessionId;
}

function readPreviousSessionId(): string | null {
  try {
    return window.sessionStorage.getItem(SESSION_STORAGE_KEY);
  } catch (error) {
    dispatchLocalPersistenceError(new AppError(
      "CONFIGURATION",
      "This browser blocks tab-session markers; local state will still persist, but recovery detection may be delayed.",
      error,
    ));
    return null;
  }
}

function registerLifecycleListeners(): void {
  if (typeof window === "undefined" || pagehideListener) {
    return;
  }
  pagehideListener = () => {
    void finishLocalSession("interrupted");
  };
  visibilityListener = () => {
    if (document.visibilityState === "visible") {
      void resumeLocalSession();
    }
  };
  pageshowListener = () => {
    void resumeLocalSession();
  };
  window.addEventListener("pagehide", pagehideListener);
  window.addEventListener("pageshow", pageshowListener);
  document.addEventListener("visibilitychange", visibilityListener);
  window.setInterval(() => {
    void touchLocalSession();
  }, 20_000);
}

async function touchLocalSession(): Promise<void> {
  if (!sessionId) {
    return;
  }
  try {
    const db = await openLocalDatabase();
    const records = await db.recoveryMetadata.where("sessionId").equals(sessionId).toArray();
    const timestamp = nowIso();
    await db.recoveryMetadata.bulkPut(
      records
        .filter((record) => record.status === "active")
        .map((record) => ({ ...record, lastActiveAt: timestamp })),
    );
  } catch (error) {
    dispatchLocalPersistenceError(toLocalPersistenceError(error, "update local session activity"));
  }
}

async function resumeLocalSession(): Promise<void> {
  if (!sessionId) {
    return;
  }
  try {
    const db = await openLocalDatabase();
    const records = await db.recoveryMetadata.where("sessionId").equals(sessionId).toArray();
    const timestamp = nowIso();
    await db.recoveryMetadata.bulkPut(
      records.map((record) => ({
        ...record,
        status: record.status === "interrupted" ? "active" : record.status,
        endedAt: record.status === "interrupted" ? null : record.endedAt,
        lastActiveAt: timestamp,
      })),
    );
  } catch (error) {
    dispatchLocalPersistenceError(toLocalPersistenceError(error, "resume the local session"));
  }
}

async function finishLocalSession(status: "interrupted"): Promise<void> {
  if (!sessionId) {
    return;
  }
  try {
    const db = await openLocalDatabase();
    const now = nowIso();
    const records = await db.recoveryMetadata.where("sessionId").equals(sessionId).toArray();
    await db.recoveryMetadata.bulkPut(
      records
        .filter((record) => record.status === "active")
        .map((record) => ({ ...record, status, endedAt: now, lastActiveAt: now })),
    );
  } catch (error) {
    dispatchLocalPersistenceError(toLocalPersistenceError(error, "mark the local session interrupted"));
  }
}

export function getCurrentLocalSessionId(): string | null {
  return sessionId;
}

export async function markLocalSessionRecovered(
  sessionIdToUpdate: string,
  workspaceId?: string,
): Promise<void> {
  await updateSessionStatus(sessionIdToUpdate, "recovered", workspaceId);
}

export async function markLocalSessionDismissed(
  sessionIdToUpdate: string,
  workspaceId?: string,
): Promise<void> {
  await updateSessionStatus(sessionIdToUpdate, "dismissed", workspaceId);
}

export async function markLocalSessionCorrupted(
  sessionIdToUpdate: string,
  workspaceId?: string,
): Promise<void> {
  await updateSessionStatus(sessionIdToUpdate, "corrupted", workspaceId);
}

async function updateSessionStatus(
  sessionIdToUpdate: string,
  status: LocalRecoveryMetadata["status"],
  workspaceId?: string,
): Promise<void> {
  const db = await openLocalDatabase();
  try {
    await db.transaction("rw", db.recoveryMetadata, async () => {
      const current = await db.recoveryMetadata
        .where("sessionId")
        .equals(sessionIdToUpdate)
        .filter((record) => workspaceId === undefined || record.workspaceId === workspaceId)
        .toArray();
      if (current.length === 0) {
        throw new AppError("NOT_FOUND", "The local recovery session no longer exists.");
      }
      await db.recoveryMetadata.bulkPut(
        current.map((record) => ({ ...record, status })),
      );
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw toLocalPersistenceError(error, "update local recovery status");
  }
}

export function dispatchLocalPersistenceError(error: AppError): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("statesync:persistence-error", {
      detail: { message: error.message },
    }));
  }
}
