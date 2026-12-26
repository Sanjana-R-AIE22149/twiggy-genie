export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  readonly retryAfterSeconds?: number;

  constructor(
    code: string,
    message: string,
    status = 400,
    details?: Record<string, unknown>,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

export function errorToResponseBody(err: unknown) {
  if (isAppError(err)) {
    return {
      status: err.status,
      retryAfterSeconds: err.retryAfterSeconds,
      body: {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
    };
  }
  const message = err instanceof Error ? err.message : "Internal server error";
  return {
    status: 500,
    retryAfterSeconds: undefined,
    body: {
      error: {
        code: "INTERNAL_ERROR",
        message,
      },
    },
  };
}
