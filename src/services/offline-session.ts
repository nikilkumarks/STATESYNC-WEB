import { AppError } from "@/lib/errors";
import { getLocalDatabase } from "@/lib/persistence/db";
import { dispatchLocalPersistenceError } from "@/services/local-session";
import type { AppUser } from "@/types/user";

const LAST_VERIFIED_USER_KEY = "statesync.lastVerifiedUserId";

export function rememberVerifiedUser(userId: string | null): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (userId) {
      window.localStorage.setItem(LAST_VERIFIED_USER_KEY, userId);
    } else {
      window.localStorage.removeItem(LAST_VERIFIED_USER_KEY);
    }
  } catch (error) {
    dispatchLocalPersistenceError(new AppError(
      "PERSISTENCE",
      "The last signed-in account could not be cached for offline workspace access.",
      error,
    ));
  }
}

export async function restoreOfflineUser(): Promise<AppUser | null> {
  if (typeof window === "undefined") {
    return null;
  }
  let userId: string | null;
  try {
    userId = window.localStorage.getItem(LAST_VERIFIED_USER_KEY);
  } catch (error) {
    throw new AppError("PERSISTENCE", "Could not read the cached offline account.", error);
  }
  if (!userId) {
    return null;
  }

  const metadata = await getLocalDatabase().localDeviceMetadata
    .where("userId")
    .equals(userId)
    .first();
  if (!metadata) {
    return null;
  }
  return {
    id: metadata.userId ?? userId,
    email: null,
    displayName: null,
    avatarUrl: null,
    createdAt: metadata.createdAt,
  };
}
