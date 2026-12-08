import type { z } from "zod";
import { AppError } from "@/lib/errors";

export function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new AppError("VALIDATION", first?.message ?? "Invalid input.");
  }
  return result.data;
}
