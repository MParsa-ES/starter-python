import type { ProblemDetailsBody } from "../problem";

export function toProblemDetails(
  error: unknown,
  status: number,
  fallbackTitle = "Request failed",
): ProblemDetailsBody {
  const body = error as Partial<ProblemDetailsBody> | undefined;
  return {
    type: body?.type,
    title: body?.title ?? fallbackTitle,
    status: body?.status ?? status,
    code: body?.code,
    detail: body?.detail,
    correlation_id: body?.correlation_id,
  };
}