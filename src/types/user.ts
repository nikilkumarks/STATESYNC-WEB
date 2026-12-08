import type { UserId } from "@/types/ids";

export interface AppUser {
  id: UserId;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: string;
}

export interface UserProfile {
  id: UserId;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
}
