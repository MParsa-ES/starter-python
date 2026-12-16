import type { ProblemDetailsBody } from "./problem";

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function toProblemDetails(
  error: unknown,
  status: number,
  fallbackTitle = "Request failed",
): ProblemDetailsBody {
  const body = error as Record<string, unknown> | null;
  return {
    type: text(body?.type),
    title: text(body?.title) ?? fallbackTitle,
    status,
    code: text(body?.code),
    detail: text(body?.detail),
    correlation_id: text(body?.correlation_id),
  };
}
