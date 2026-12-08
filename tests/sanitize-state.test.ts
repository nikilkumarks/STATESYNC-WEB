import { describe, expect, it } from "vitest";
import { assertNoSensitiveKeys, sanitizeRecord } from "@/utils/sanitize-state";

describe("sanitizeRecord", () => {
  it("strips password and token fields at any depth", () => {
    const sanitized = sanitizeRecord({
      unsavedWork: "draft",
      password: "secret",
      nested: { access_token: "abc", note: "ok" },
    }) as Record<string, unknown>;

    expect(sanitized.unsavedWork).toBe("draft");
    expect(sanitized.password).toBeUndefined();
    expect((sanitized.nested as Record<string, unknown>).note).toBe("ok");
    expect((sanitized.nested as Record<string, unknown>).access_token).toBeUndefined();
  });
});

describe("assertNoSensitiveKeys", () => {
  it("throws when a snapshot payload still contains secrets", () => {
    expect(() => assertNoSensitiveKeys({ refresh_token: "nope" })).toThrow(/Sensitive key/);
  });
});
