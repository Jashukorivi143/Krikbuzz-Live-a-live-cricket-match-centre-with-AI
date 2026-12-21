import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { ApiError } from "./errors";

export { ApiError };

export function json(data: unknown, status = 200, headers?: Record<string, string>): NextResponse {
  return NextResponse.json(data, { status, headers });
}

export function apiError(status: number, message: string, code = "error", extra?: Record<string, unknown>): NextResponse {
  return NextResponse.json({ error: message, code, ...extra }, { status });
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError(400, "Request body must be valid JSON.", "invalid_json");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "Request body must be a JSON object.", "invalid_body");
  }
  return body as Record<string, unknown>;
}

export function handleError(err: unknown): NextResponse {
  if (err instanceof ApiError) return apiError(err.status, err.message, err.code, err.extra);
  if (err instanceof ZodError) {
    const issues = err.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
    return apiError(400, issues[0]?.message || "Invalid request.", "validation_error", { details: issues });
  }
  console.error("[api] unhandled error", err);
  return apiError(500, "Something went wrong on the server.", "internal_error");
}

export function routeParam(req: Request): string {
  const url = new URL(req.url);
  return url.pathname;
}
