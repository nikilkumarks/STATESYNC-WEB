import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import { parseOrThrow } from "@/lib/validation/parse";
import {
  loginSchema,
  workspaceNameSchema,
  workspaceStateSchema,
} from "@/lib/validation/schemas";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";
import { assertNoSensitiveKeys } from "@/utils/sanitize-state";

const workspaceId = "00000000-0000-4000-8000-000000000001";

describe("validation", () => {
  it("rejects invalid emails", () => {
    expect(() => parseOrThrow(loginSchema, { email: "not-an-email", password: "password1" })).toThrow(
      AppError,
    );
  });

  it("accepts a workspace name", () => {
    expect(parseOrThrow(workspaceNameSchema, " Launch pad ")).toBe("Launch pad");
  });

  it("accepts the current workspace state model and rejects unknown fields", () => {
    const state = createDefaultWorkspaceState(workspaceId);
    expect(workspaceStateSchema.parse(state)).toEqual(state);
    expect(workspaceStateSchema.safeParse({
      ...state,
      unexpected: "client-only data",
    }).success).toBe(false);
  });

  it("rejects sensitive keys in persisted data", () => {
    expect(() => assertNoSensitiveKeys({ nested: { access_token: "secret" } })).toThrow(AppError);
  });

  it("rejects circular persisted data", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => assertNoSensitiveKeys(circular)).toThrow(AppError);
  });
});
