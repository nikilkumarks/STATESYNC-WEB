export type ErrorCode =
  | "VALIDATION"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CONFIGURATION"
  | "AUTH"
  | "PERSISTENCE"
  | "NOT_IMPLEMENTED"
  | "UNKNOWN";

export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "AppError";
    this.code = code;
  }
}

export function toErrorMessage(error: unknown): string {
  if (error instanceof AppError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "An unexpected error occurred.";
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function isNetworkFailure(error: unknown): boolean {
  const causes: unknown[] = [error];
  if (error instanceof AppError && error.cause !== undefined) {
    causes.push(error.cause);
  } else if (error instanceof Error && "cause" in error) {
    causes.push(error.cause);
  }
  return causes.some((cause) => {
    if (!(cause instanceof Error)) {
      return false;
    }
    return cause.name === "AuthRetryableFetchError" ||
      /failed to fetch|fetch failed|network error|network request failed|load failed|connection (?:timed out|refused|reset)/i
        .test(cause.message);
  });
}
