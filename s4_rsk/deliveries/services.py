from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from django.conf import settings
from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import status

from assessments.models import DecisionType, RiskAssessment
from common.exceptions import LabBankAPIException
from common.middleware import get_correlation_id

from .client import DeliveryAttemptOutcome, S3PayCallbackClient
from .models import Delivery, DeliveryStatus

logger = logging.getLogger(__name__)


def _check_delivery_operator(actor) -> None:
    if (
        not actor
        or not actor.is_authenticated
        or not actor.is_active
        or not actor.groups.filter(name__in=("manager", "operator")).exists()
    ):
        raise PermissionDenied("An active manager or operator is required.")


def _format_utc_iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")


def build_manual_decision_payload(
    *,
    assessment: RiskAssessment,
    decision: str,
    reason: str,
    decided_at: datetime,
) -> dict:
    """Build the RiskAssessment callback payload with final decision and operator timestamp."""
    if decision not in (DecisionType.APPROVE, DecisionType.REJECT):
        raise ValueError("Manual callback decision must be APPROVE or REJECT.")
    return {
        "decision_id": str(assessment.decision_id),
        "transaction_id": str(assessment.transaction_id),
        "decision": decision,
        "evaluated_at": _format_utc_iso(decided_at),
        "reasons": [
            {
                "code": f"MANUAL_{decision}",
                "message": reason,
            }
        ],
    }


def schedule_manual_decision_delivery(
    *,
    assessment: RiskAssessment,
    decision: str,
    reason: str,
    decided_at: datetime,
) -> Delivery:
    """
    Create a PENDING outbox Delivery inside the caller's DB transaction and dispatch
    immediately after commit when S3_PAY_AUTO_DISPATCH is enabled.
    """
    correlation_id = assessment.correlation_id or get_correlation_id() or ""
    payload = build_manual_decision_payload(
        assessment=assessment,
        decision=decision,
        reason=reason,
        decided_at=decided_at,
    )
    delivery = Delivery.objects.create(
        assessment=assessment,
        transaction_id=assessment.transaction_id,
        payload=payload,
        correlation_id=correlation_id,
        status=DeliveryStatus.PENDING,
    )

    if getattr(settings, "S3_PAY_AUTO_DISPATCH", True):
        delivery_id = delivery.delivery_id
        transaction.on_commit(lambda: dispatch_delivery(delivery_id=delivery_id))

    return delivery


def _due():
    return Delivery.objects.filter(status=DeliveryStatus.PENDING).filter(
        Q(next_attempt_at__isnull=True) | Q(next_attempt_at__lte=timezone.now())
    )


def dispatch_delivery(
    *,
    delivery_id: UUID,
    client: S3PayCallbackClient | None = None,
) -> Delivery | None:
    """Atomically claim a PENDING delivery row, send it to S3-PAY, and persist the outcome."""
    with transaction.atomic():
        delivery = _due().select_for_update(skip_locked=True).filter(pk=delivery_id).first()
        if delivery is None:
            return Delivery.objects.filter(pk=delivery_id).first()
        # A crashed worker leaves a recoverable lease. A late response cannot overwrite a newer claim.
        lease = uuid4()
        delivery.lease_id = lease
        delivery.next_attempt_at = timezone.now() + timedelta(minutes=5)
        delivery.save(update_fields=["lease_id", "next_attempt_at", "updated_at"])

    try:
        callback_client = client if client is not None else S3PayCallbackClient()
        outcome = callback_client.send_decision(
            delivery_id=delivery.delivery_id, transaction_id=delivery.transaction_id,
            payload=delivery.payload, correlation_id=delivery.correlation_id or get_correlation_id(),
        )
    except Exception as exc:
        logger.exception("Unexpected error dispatching delivery_id=%s", delivery.delivery_id)
        outcome = DeliveryAttemptOutcome(False, 1, type(exc).__name__, retryable=True)

    now = timezone.now()
    attempts = delivery.attempts + outcome.attempts
    next_attempt = None
    if outcome.delivered:
        state = DeliveryStatus.DELIVERED
    elif outcome.retryable:
        state = DeliveryStatus.PENDING
        next_attempt = now + timedelta(seconds=min(3600, 5 * 2 ** min(attempts, 10)))
    else:
        state = DeliveryStatus.FAILED
    Delivery.objects.filter(pk=delivery_id, lease_id=lease).update(
        status=state, lease_id=None, next_attempt_at=next_attempt, attempts=attempts,
        last_error=outcome.last_error, delivered_at=now if outcome.delivered else None, updated_at=now,
    )
    delivery.refresh_from_db()
    return delivery


def dispatch_pending_deliveries(*, limit: int = 50, client: S3PayCallbackClient | None = None) -> int:
    """Process up to `limit` PENDING outbox deliveries."""
    pending_ids = list(
        _due()
        .order_by("created_at", "delivery_id")
        .values_list("delivery_id", flat=True)[:limit]
    )
    for delivery_id in pending_ids:
        dispatch_delivery(delivery_id=delivery_id, client=client)
    return len(pending_ids)


@transaction.atomic
def retry_delivery(*, actor, delivery_id: UUID) -> Delivery:
    """
    Re-queue a FAILED delivery while preserving its delivery_id and payload.
    Already DELIVERED rows are rejected with 409 CONFLICT.
    """
    _check_delivery_operator(actor)

    delivery = Delivery.objects.select_for_update().get(pk=delivery_id)
    if delivery.status != DeliveryStatus.FAILED:
        raise LabBankAPIException(
            code="CONFLICT",
            title="Resource conflict",
            detail="Only failed deliveries may be manually retried.",
            status_code=status.HTTP_409_CONFLICT,
            type_slug="conflict",
        )

    delivery.status = DeliveryStatus.PENDING
    delivery.last_error = None
    delivery.save(update_fields=["status", "last_error", "updated_at"])

    if getattr(settings, "S3_PAY_AUTO_DISPATCH", True):
        target_id = delivery.delivery_id
        transaction.on_commit(lambda: dispatch_delivery(delivery_id=target_id))

    return delivery
