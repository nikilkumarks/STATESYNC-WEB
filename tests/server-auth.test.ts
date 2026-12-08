// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`REDIRECT:${path}`);
  }),
  user: { id: "c84ab5a4-0b27-44aa-84fa-781471c284bd" },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { AppError } from "@/lib/errors";
import {
  requireAuthenticatedServerContext,
  requireProtectedPage,
} from "@/lib/supabase/auth";

describe("server authentication guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({
      data: { user: mocks.user },
      error: null,
    });
  });

  it("verifies the Supabase session for protected server data access", async () => {
    const context = await requireAuthenticatedServerContext();
    expect(context.user.id).toBe(mocks.user.id);
    expect(mocks.getUser).toHaveBeenCalledOnce();
  });

  it("redirects unauthenticated requests to login with a safe return path", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(requireProtectedPage("/workspace/abc")).rejects.toThrow(
      "REDIRECT:/login?next=%2Fworkspace%2Fabc",
    );
  });

  it("rejects a missing session before any protected operation runs", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(requireAuthenticatedServerContext()).rejects.toMatchObject({
      code: "AUTH",
    } satisfies Partial<AppError>);
  });

  it("does not allow an external return URL", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(requireProtectedPage("//attacker.example")).rejects.toThrow(
      "REDIRECT:/login?next=%2Fdashboard",
    );
  });
});
