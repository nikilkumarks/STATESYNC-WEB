import { AppError } from "@/lib/errors";

const SENSITIVE_KEY =
  /password|passwd|credential|secret|token|apikey|api_key|authorization|cookie|private_key|session/i;

export function sanitizeRecord(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  return sanitizeValue(value, seen, { nodes: 0 }, 0);
}

function sanitizeValue(
  value: unknown,
  seen: WeakSet<object>,
  budget: { nodes: number },
  depth: number,
): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (!value || typeof value !== "object") {
    return undefined;
  }
  if (depth > 32 || ++budget.nodes > 20_000) {
    return undefined;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return undefined;
    }
    seen.add(value);
    const result = value.map((item) => sanitizeValue(item, seen, budget, depth + 1) ?? null);
    seen.delete(value);
    return result;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return undefined;
  }
  if (seen.has(value)) {
    return undefined;
  }
  seen.add(value);
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) {
      continue;
    }
    const sanitized = sanitizeValue(nested, seen, budget, depth + 1);
    if (sanitized !== undefined) {
      result[key] = sanitized;
    }
  }
  seen.delete(value);
  return result;
}

export function assertNoSensitiveKeys(
  value: unknown,
  path = "$",
  ancestors = new WeakSet<object>(),
  budget = { nodes: 0 },
  depth = 0,
): void {
  if (!value || typeof value !== "object") {
    return;
  }
  if (depth > 32 || ++budget.nodes > 20_000) {
    throw new AppError("VALIDATION", "Saved data is too deeply nested or too large.");
  }
  if (ancestors.has(value)) {
    throw new AppError("VALIDATION", "Saved data must not contain circular references.");
  }

  ancestors.add(value);
  const entries = Array.isArray(value)
    ? value.map((nested, index) => [String(index), nested] as const)
    : Object.entries(value as Record<string, unknown>);
  for (const [key, nested] of entries) {
    if (SENSITIVE_KEY.test(key)) {
      throw new AppError("VALIDATION", `Sensitive key "${key}" is not allowed in saved data at ${path}.`);
    }
    assertNoSensitiveKeys(nested, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`, ancestors, budget, depth + 1);
  }
  ancestors.delete(value);
}
