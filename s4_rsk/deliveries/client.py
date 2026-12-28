"""HTTP callback client for delivering final manual-review decisions to S3-PAY (US-07)."""

from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable
from dataclasses import dataclass
from urllib.parse import quote
from uuid import UUID

import httpx
from django.conf import settings

from .callback_auth import mint_callback_jwt

CALLBACK_PATH = "/api/v1/transfers/{transaction_id}/risk-decision"
logger = logging.getLogger(__name__)


class DeliveryClientError(Exception):
    """Base error for outbound S3-PAY callback delivery."""

    def __init__(self, message: str, *, attempts: int = 1, retryable: bool = False):
        super().__init__(message)
        self.attempts = attempts
        self.retryable = retryable


class NonRetryableDeliveryError(DeliveryClientError):
    """S3-PAY answered 400, 401, 404, 409, or another permanent failure; do not retry."""

    def __init__(self, message: str, *, status_code: int, attempts: int = 1):
        super().__init__(message, attempts=attempts, retryable=False)
        self.status_code = status_code


class RetryableDeliveryError(DeliveryClientError):
    """S3-PAY answered 503 or encountered a timeout/network failure after exhausting retries."""


@dataclass(frozen=True)
class DeliveryAttemptOutcome:
    delivered: bool
    attempts: int
    last_error: str | None = None
    retryable: bool = False


class S3PayCallbackClient:
    """Delivers final manual APPROVE/REJECT decisions to S3-PAY with fresh RS256 JWTs per attempt."""

    def __init__(
        self,
        base_url: str | None = None,
        *,
        timeout: float | None = None,
        max_retries: int | None = None,
        transport: httpx.BaseTransport | None = None,
        token_factory: Callable[[], str] = mint_callback_jwt,
        sleep_fn: Callable[[float], None] = time.sleep,
    ):
        raw_url = base_url or getattr(settings, "S3_PAY_BASE_URL", "http://s3-pay:8083")
        if not raw_url:
            raise ValueError("S3_PAY_BASE_URL is not configured.")
        self._base_url = raw_url.rstrip("/")
        self._timeout = (
            timeout
            if timeout is not None
            else float(getattr(settings, "S3_PAY_WEBHOOK_TIMEOUT_SECONDS", 5))
        )
        self._max_attempts = max(
            1,
            max_retries if max_retries is not None else int(getattr(settings, "S3_PAY_WEBHOOK_MAX_RETRIES", 3)),
        )
        self._transport = transport
        self._token_factory = token_factory
        self._sleep = sleep_fn

    def send_decision(
        self,
        *,
        delivery_id: UUID,
        transaction_id: UUID,
        payload: dict,
        correlation_id: str,
    ) -> DeliveryAttemptOutcome:
        url = CALLBACK_PATH.format(transaction_id=quote(str(transaction_id), safe=""))
        last_error = "Delivery failed"

        with httpx.Client(base_url=self._base_url, timeout=self._timeout, transport=self._transport) as http:
            for attempt in range(1, self._max_attempts + 1):
                token = self._token_factory()
                headers = {
                    "Authorization": f"Bearer {token}",
                    "Idempotency-Key": str(delivery_id),
                    "X-Correlation-ID": correlation_id,
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                }
                try:
                    response = http.post(url, json=payload, headers=headers)
                except (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError) as exc:
                    last_error = f"{type(exc).__name__}: {exc}"
                    logger.warning(
                        "s3_callback attempt=%s/%s delivery_id=%s result=%s correlation_id=%s",
                        attempt,
                        self._max_attempts,
                        delivery_id,
                        type(exc).__name__,
                        correlation_id,
                    )
                    if attempt == self._max_attempts:
                        return DeliveryAttemptOutcome(False, attempt, last_error, retryable=True)
                except httpx.HTTPError as exc:
                    last_error = f"{type(exc).__name__}: {exc}"
                    logger.error(
                        "s3_callback non_retryable delivery_id=%s error=%s correlation_id=%s",
                        delivery_id,
                        last_error,
                        correlation_id,
                    )
                    return DeliveryAttemptOutcome(delivered=False, attempts=attempt, last_error=last_error)
                else:
                    logger.info(
                        "s3_callback attempt=%s/%s delivery_id=%s status=%s correlation_id=%s",
                        attempt,
                        self._max_attempts,
                        delivery_id,
                        response.status_code,
                        correlation_id,
                    )
                    if response.status_code == 200:
                        return DeliveryAttemptOutcome(delivered=True, attempts=attempt, last_error=None)

                    last_error = f"S3-PAY returned HTTP {response.status_code}"
                    if response.status_code not in (408, 429) and not 500 <= response.status_code < 600:
                        return DeliveryAttemptOutcome(delivered=False, attempts=attempt, last_error=last_error)

                    if attempt == self._max_attempts:
                        return DeliveryAttemptOutcome(False, attempt, last_error, retryable=True)

                self._sleep(random.uniform(0, 0.1 * (2 ** (attempt - 1))))

        return DeliveryAttemptOutcome(delivered=False, attempts=self._max_attempts, last_error=last_error)
