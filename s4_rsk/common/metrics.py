"""Prometheus RED metrics middleware and /metrics endpoint (Session 11)."""

from __future__ import annotations

import os
import re
import time

from django.http import HttpResponse
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, Histogram, generate_latest, multiprocess

EXCLUDED_PATHS = frozenset({"/metrics", "/health", "/ready"})
_CONVERTER_RE = re.compile(r"<(?:\w+:)?(\w+)>")

# Explicit 0.2s bucket matches RSK-NFR-01 (p95 < 200 ms); upper buckets go to 10s
# so saturated requests do not clamp prematurely at 5s.
HTTP_REQUEST_DURATION_SECONDS = Histogram(
    "http_request_duration_seconds",
    "HTTP request duration in seconds",
    ["method", "route", "status"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 0.8, 1.0, 2.0, 5.0, 10.0),
)


def _route_label(request) -> str:
    match = getattr(request, "resolver_match", None)
    if match is None or not match.route:
        return "unmatched"
    normalized = _CONVERTER_RE.sub(r"{\1}", match.route)
    return normalized if normalized.startswith("/") else f"/{normalized}"


class RedMetricsMiddleware:
    """Measure latency, rate, and status code per URL route template (never raw UUIDs)."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path in EXCLUDED_PATHS:
            return self.get_response(request)

        start = time.perf_counter()
        status_code = 500
        try:
            response = self.get_response(request)
            status_code = response.status_code
            return response
        finally:
            duration = time.perf_counter() - start
            HTTP_REQUEST_DURATION_SECONDS.labels(
                method=request.method,
                route=_route_label(request),
                status=str(status_code),
            ).observe(duration)


def metrics_view(request) -> HttpResponse:
    """Expose Prometheus scrape endpoint; aggregates workers when PROMETHEUS_MULTIPROC_DIR is set."""
    if os.environ.get("PROMETHEUS_MULTIPROC_DIR"):
        registry = CollectorRegistry()
        multiprocess.MultiProcessCollector(registry)
        payload = generate_latest(registry)
    else:
        payload = generate_latest()
    return HttpResponse(payload, content_type=CONTENT_TYPE_LATEST)
