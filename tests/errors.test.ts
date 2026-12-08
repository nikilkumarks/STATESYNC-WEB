import { describe, expect, it } from "vitest";
import { AppError, toErrorMessage } from "@/lib/errors";

describe("toErrorMessage", () => {
  it("reads AppError messages", () => {
    expect(toErrorMessage(new AppError("VALIDATION", "Name is required."))).toBe("Name is required.");
  });
});
