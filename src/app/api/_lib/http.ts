import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateToken, extractBearerToken, type AuthContext } from "../../../core/auth";
import { AppError, errorToResponseBody } from "../../../core/errors";
import { consume, type Rule } from "../../../core/rate-limit";
import { getDb, type Db } from "../../../db/index";

export function getClientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export function jsonOk(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export function jsonError(err: unknown) {
  const mapped = errorToResponseBody(err);
  const headers: HeadersInit = {};
  if (mapped.retryAfterSeconds !== undefined) {
    headers["Retry-After"] = String(mapped.retryAfterSeconds);
  }
  return NextResponse.json(mapped.body, { status: mapped.status, headers });
}

export async function enforceRateLimit(db: Db, rules: Rule[]): Promise<void> {
  const res = await consume(db, rules);
  if (!res.ok) {
    throw new AppError(
      "RATE_LIMITED",
      `Too many requests. Retry after ${res.retryAfterSeconds} seconds.`,
      429,
      { retryAfterSeconds: res.retryAfterSeconds },
      res.retryAfterSeconds,
    );
  }
}

export async function requireAuth(req: NextRequest, db: Db = getDb().db): Promise<AuthContext> {
  const token = extractBearerToken(req.headers.get("authorization"));
  if (!token) {
    throw new AppError("UNAUTHORIZED", "Missing Authorization: Bearer <token> header", 401);
  }
  return authenticateToken(db, token);
}

export async function parseJson<T extends z.ZodType>(req: NextRequest, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError("INVALID_JSON", "Request body must be valid JSON", 400);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid request payload", 400, {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}

export function withApiHandler(handler: (req: NextRequest) => Promise<NextResponse>) {
  return async (req: NextRequest): Promise<NextResponse> => {
    try {
      return await handler(req);
    } catch (err) {
      return jsonError(err);
    }
  };
}
