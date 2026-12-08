// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { getSafeReturnPath } from "@/app/auth/callback/route";

describe("auth callback return path", () => {
  const requestUrl = "https://statesync.example/auth/callback";

  it("allows same-origin paths with query strings and fragments", () => {
    expect(getSafeReturnPath("/workspace/abc?tab=notes#editor", requestUrl))
      .toBe("/workspace/abc?tab=notes#editor");
  });

  it.each([
    "//attacker.example",
    "/%5C%5Cattacker.example",
    "/%255C%255Cattacker.example",
    "/%2525252525255C%2525252525255Cattacker.example",
    "/%2F%2Fattacker.example",
    "/% malformed",
  ])("falls back for unsafe return path %s", (value) => {
    expect(getSafeReturnPath(value, requestUrl)).toBe("/dashboard");
  });

  it("falls back for absolute external URLs", () => {
    expect(getSafeReturnPath("https://attacker.example", requestUrl)).toBe("/dashboard");
  });
});
