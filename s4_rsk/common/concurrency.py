"""Database concurrency helpers: PostgreSQL SQLSTATE inspection and bounded retries."""

from __future__ import annotations

import random
import time
from collections.abc import Callable
from typing import TypeVar

from rest_framework import status

from common.exceptions import LabBankAPIException

T = TypeVar("T")

SQLSTATE_UNIQUE_VIOLATION = "23505"
SQLSTATE_CHECK_VIOLATION = "23514"
SQLSTATE_SERIALIZATION_FAILURE = "40001"
SQLSTATE_DEADLOCK_DETECTED = "40P01"
SQLSTATE_LOCK_NOT_AVAILABLE = "55P03"

RETRYABLE_CONCURRENCY_SQLSTATES = frozenset({
    SQLSTATE_SERIALIZATION_FAILURE,
    SQLSTATE_DEADLOCK_DETECTED,
})


def pg_sqlstate(exc: BaseException | None) -> str | None:
    """Extract the PostgreSQL SQLSTATE (psycopg 3 / psycopg2) from a Django DB exception chain."""
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        code = getattr(current, "sqlstate", None) or getattr(current, "pgcode", None)
        if isinstance(code, str) and code:
            return code
        current = getattr(current, "orig", None) or current.__cause__ or current.__context__
    return None


def pg_constraint_name(exc: BaseException | None) -> str | None:
    """Extract the violated PostgreSQL constraint name if present on psycopg diag."""
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        diag = getattr(current, "diag", None)
        name = getattr(diag, "constraint_name", None) if diag is not None else None
        if isinstance(name, str) and name:
            return name
        current = getattr(current, "orig", None) or current.__cause__ or current.__context__
    return None


def with_db_retry(
    fn: Callable[[], T],
    *,
    attempts: int = 3,
    conflict_detail: str = "Concurrent database update conflicted; please retry the request.",
) -> T:
    """
    Retry a whole database transaction on PostgreSQL 40001 (serialization_failure)
    or 40P01 (deadlock_detected), up to `attempts` times, then raise 409 CONFLICT.
    """
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except Exception as exc:
            state = pg_sqlstate(exc)
            if state == SQLSTATE_LOCK_NOT_AVAILABLE:
                raise LabBankAPIException(
                    code="CONFLICT",
                    title="Conflict",
                    detail=conflict_detail,
                    status_code=status.HTTP_409_CONFLICT,
                    type_slug="conflict",
                ) from exc
            if state not in RETRYABLE_CONCURRENCY_SQLSTATES:
                raise
            if attempt == attempts:
                raise LabBankAPIException(
                    code="CONFLICT",
                    title="Conflict",
                    detail=conflict_detail,
                    status_code=status.HTTP_409_CONFLICT,
                    type_slug="conflict",
                ) from exc
            time.sleep(random.uniform(0.01, 0.04 * attempt))
    raise RuntimeError("Unreachable retry loop termination")
