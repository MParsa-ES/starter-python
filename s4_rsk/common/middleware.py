import contextvars
import logging
import os

from django.core.exceptions import RequestDataTooBig
from django.http import JsonResponse
from uuid6 import uuid7

if os.getenv("S4_TRACING") == "true":
    from opentelemetry import trace
else:
    trace = None

# Context variable to hold correlation_id across the request lifecycle
_correlation_id_ctx: contextvars.ContextVar[str] = contextvars.ContextVar(
    "correlation_id", default=""
)


def get_correlation_id() -> str:
    """Retrieve the current request's X-Correlation-ID for logs and outbound HTTP calls."""
    cid = _correlation_id_ctx.get()
    if not cid:
        cid = str(uuid7())
        _correlation_id_ctx.set(cid)
    return cid


class CorrelationIdMiddleware:
    """
    GEN-08: Reads X-Correlation-ID from incoming request headers (or generates a UUIDv7),
    attaches it to request.correlation_id, and returns it in the response header.
    """

    HEADER_NAME = "HTTP_X_CORRELATION_ID"
    RESPONSE_HEADER = "X-Correlation-ID"

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        incoming_cid = request.META.get(self.HEADER_NAME)
        correlation_id = incoming_cid.strip() if incoming_cid else str(uuid7())

        token = _correlation_id_ctx.set(correlation_id)
        request.correlation_id = correlation_id

        try:
            response = self.get_response(request)
            response[self.RESPONSE_HEADER] = correlation_id
            if trace:
                logging.getLogger(__name__).info("request completed status=%s", response.status_code)
            return response
        finally:
            _correlation_id_ctx.reset(token)


class RequestBodyLimitMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        try:
            request.body
        except RequestDataTooBig:
            return JsonResponse(
                {
                    "type": "https://errors.labbank.example/payload-too-large",
                    "title": "Request body too large",
                    "status": 413,
                    "code": "PAYLOAD_TOO_LARGE",
                    "detail": "The request body exceeds the allowed size.",
                    "correlation_id": get_correlation_id(),
                },
                status=413,
                content_type="application/problem+json",
            )
        return self.get_response(request)


class CorrelationIdLogFilter(logging.Filter):
    """
    GEN-11: Injects correlation_id and service name into every structured JSON log record.
    """

    def filter(self, record):
        record.correlation_id = _correlation_id_ctx.get() or None
        context = trace.get_current_span().get_span_context() if trace else None
        record.trace_id = f"{context.trace_id:032x}" if context and context.is_valid else None
        record.service = "s4-rsk"
        return True
