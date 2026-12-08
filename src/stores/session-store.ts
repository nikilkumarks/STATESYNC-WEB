"use client";

import { create } from "zustand";
import type { AppUser } from "@/types/user";

interface SessionState {
  user: AppUser | null;
  hydrated: boolean;
  setUser: (user: AppUser | null) => void;
  setHydrated: (hydrated: boolean) => void;
}

export const useSessionStore = create<SessionState>((set) => ({
  user: null,
  hydrated: false,
  setUser: (user) => set({ user }),
  setHydrated: (hydrated) => set({ hydrated }),
}));
