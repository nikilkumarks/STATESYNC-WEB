import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: {
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    getUser: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
  },
  user: {
    id: "c84ab5a4-0b27-44aa-84fa-781471c284bd",
    email: "person@example.test",
    created_at: "2026-01-01T00:00:00.000Z",
    user_metadata: { full_name: "Test User" },
  },
}));

vi.mock("@/lib/env", () => ({
  getPublicEnv: () => ({
    supabaseUrl: "https://statesync.example.test",
    supabaseAnonKey: "test-anon-key",
    appUrl: "http://localhost:3000",
  }),
  isSupabaseConfigured: () => true,
}));

vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => ({ auth: mocks.auth }),
}));

import {
  getCurrentUser,
  requestPasswordReset,
  signIn,
  signOut,
  signUp,
  updatePassword,
} from "@/services/auth-service";

describe("Supabase authentication service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.signInWithPassword.mockResolvedValue({
      data: { user: mocks.user },
      error: null,
    });
    mocks.auth.signUp.mockResolvedValue({
      data: { user: mocks.user, session: null },
      error: null,
    });
    mocks.auth.signOut.mockResolvedValue({ error: null });
    mocks.auth.getUser.mockResolvedValue({ data: { user: mocks.user }, error: null });
    mocks.auth.resetPasswordForEmail.mockResolvedValue({ error: null });
    mocks.auth.updateUser.mockResolvedValue({ data: { user: mocks.user }, error: null });
  });

  it("logs in, restores the verified user, and logs out", async () => {
    await expect(signIn({ email: "person@example.test", password: "passWord1" })).resolves.toMatchObject({
      id: mocks.user.id,
      email: mocks.user.email,
      displayName: "Test User",
    });
    await expect(getCurrentUser()).resolves.toMatchObject({ id: mocks.user.id });
    await expect(signOut()).resolves.toBeUndefined();
    expect(mocks.auth.signInWithPassword).toHaveBeenCalledOnce();
    expect(mocks.auth.getUser).toHaveBeenCalledOnce();
    expect(mocks.auth.signOut).toHaveBeenCalledOnce();
  });

  it("registers email/password users with callback metadata", async () => {
    await expect(signUp({
      displayName: "Test User",
      email: "person@example.test",
      password: "passWord1",
    })).resolves.toMatchObject({ needsEmailConfirmation: true });

    expect(mocks.auth.signUp).toHaveBeenCalledWith({
      email: "person@example.test",
      password: "passWord1",
      options: {
        data: { full_name: "Test User", display_name: "Test User" },
        emailRedirectTo: "http://localhost:3000/auth/callback?next=%2Fdashboard",
      },
    });
  });

  it("requests password recovery and updates a password", async () => {
    await requestPasswordReset("person@example.test");
    await updatePassword("newPassWord1");
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledWith(
      "person@example.test",
      { redirectTo: "http://localhost:3000/auth/callback?next=%2Freset-password" },
    );
    expect(mocks.auth.updateUser).toHaveBeenCalledWith({ password: "newPassWord1" });
  });

  it("does not turn session verification errors into an anonymous success", async () => {
    mocks.auth.getUser.mockResolvedValue({
      data: { user: null },
      error: new Error("Session verification failed."),
    });
    await expect(getCurrentUser()).rejects.toThrow("Session verification failed.");
  });
});
