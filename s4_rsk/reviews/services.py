from uuid import UUID

from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.utils import timezone
from rest_framework import status

from assessments.models import DecisionEvent, DecisionType, EventType, RiskAssessment
from blocklist.selectors import matches_registry
from common.exceptions import LabBankAPIException
from common.middleware import get_correlation_id
from deliveries.services import schedule_manual_decision_delivery

from .models import ManualReviewItem, ReviewState


def _check_operator(actor) -> None:
    if (
        not actor
        or not actor.is_authenticated
        or not actor.is_active
        or not actor.groups.filter(name="operator").exists()
    ):
        raise PermissionDenied("An active operator is required.")


def enqueue_review_item(*, assessment: RiskAssessment) -> ManualReviewItem:
    """Create an OPEN manual review queue item for a REVIEW assessment."""
    return ManualReviewItem.objects.create(
        assessment=assessment,
        transaction_id=assessment.transaction_id,
        state=ReviewState.OPEN,
    )


@transaction.atomic
def claim_review_item(*, actor, item_id: UUID) -> ManualReviewItem:
    """Atomically claim an open item or take over a stale claim."""
    _check_operator(actor)

    item = ManualReviewItem.objects.select_for_update().get(pk=item_id)
    if item.state != ReviewState.OPEN and not item.reclaimable:
        raise LabBankAPIException(
            code="CONFLICT",
            title="Resource conflict",
            detail=f"Review item cannot be claimed from state '{item.state}'.",
            status_code=status.HTTP_409_CONFLICT,
            type_slug="conflict",
        )

    item.state = ReviewState.CLAIMED
    item.claimed_by = actor
    item.claimed_at = timezone.now()
    item.save(update_fields=["state", "claimed_by", "claimed_at"])
    return item


@transaction.atomic
def decide_review_item(*, actor, item_id: UUID, decision: str, reason: str) -> ManualReviewItem:
    """Record a final APPROVE/REJECT decision on a claimed item, append history, and enqueue S3 delivery."""
    _check_operator(actor)

    if decision not in (DecisionType.APPROVE, DecisionType.REJECT):
        raise LabBankAPIException(
            code="VALIDATION_ERROR",
            title="Invalid or incomplete input",
            detail="Manual decision must be APPROVE or REJECT.",
            status_code=status.HTTP_400_BAD_REQUEST,
            type_slug="validation-error",
        )

    item = (
        ManualReviewItem.objects.select_for_update(of=("self",))
        .select_related("assessment", "claimed_by")
        .get(pk=item_id)
    )
    if item.state == ReviewState.OPEN:
        raise LabBankAPIException(
            code="CONFLICT",
            title="Resource conflict",
            detail="Review item must be claimed before a decision can be recorded.",
            status_code=status.HTTP_409_CONFLICT,
            type_slug="conflict",
        )
    if item.state == ReviewState.DECIDED:
        raise LabBankAPIException(
            code="CONFLICT",
            title="Resource conflict",
            detail="Review item has already been decided.",
            status_code=status.HTTP_409_CONFLICT,
            type_slug="conflict",
        )
    if item.claimed_by_id != actor.pk:
        raise LabBankAPIException(
            code="FORBIDDEN",
            title="Access to resource is forbidden",
            detail="Only the operator who claimed this item may record a decision.",
            status_code=status.HTTP_403_FORBIDDEN,
            type_slug="forbidden",
        )

    decided_at = timezone.now()
    reason_code = f"MANUAL_{decision}"
    if decision == DecisionType.APPROVE:
        from assessments.engine import EvaluationContext, evaluate_rules
        from assessments.ledger_events import velocity_data_is_complete
        from assessments.quota import lock_account, quota_totals, reserve_quota
        from rules.selectors import list_active_rules

        assessment = item.assessment
        lock_account(assessment.source_account_id)
        decided_at = timezone.now()
        if matches_registry(
            assessment.source_account_id, assessment.destination_account_id, assessment.destination_iban
        ):
            raise LabBankAPIException(
                code="BLOCKLIST_MATCH", title="Blocked identifier", detail="An identifier is on the active blocklist.",
                status_code=status.HTTP_409_CONFLICT, type_slug="conflict",
            )
        rules = [rule for rule in list_active_rules(as_of=decided_at)
                 if any(key in rule.parameters for key in ("max_daily_amount", "max_daily_count"))]
        if rules and not velocity_data_is_complete(now=decided_at):
            # Keep the override visible in history and enforce all known debits and reservations.
            reason_code = "MANUAL_APPROVE_INCOMPLETE_VELOCITY"
        count, total = quota_totals(assessment.source_account_id, decided_at)
        context = EvaluationContext(
            transaction_id=assessment.transaction_id, transfer_type=assessment.transfer_type,
            source_account_id=assessment.source_account_id, destination_account_id=assessment.destination_account_id,
            destination_iban=assessment.destination_iban, amount=assessment.amount, currency=assessment.currency,
            velocity_data_complete=True, velocity_debit_count=count, velocity_debit_amount=total,
        )
        result = evaluate_rules(context, rules)
        daily_failure = next((match for match in result.reasons if match.code in (
            "DAILY_AMOUNT_LIMIT_EXCEEDED", "DAILY_VELOCITY_LIMIT_EXCEEDED"
        )), None)
        if daily_failure:
            raise LabBankAPIException(
                code=daily_failure.code, title="Daily quota exceeded", detail=daily_failure.message,
                status_code=status.HTTP_409_CONFLICT, type_slug="conflict",
            )
        reserve_quota(transaction_id=assessment.transaction_id, account_id=assessment.source_account_id,
                      amount=assessment.amount, now=decided_at)
    item.state = ReviewState.DECIDED
    item.decided_at = decided_at
    item.save(update_fields=["state", "decided_at"])

    DecisionEvent.objects.create(
        assessment=item.assessment,
        transaction_id=item.transaction_id,
        event_type=EventType.MANUAL_DECISION,
        decision=decision,
        actor=actor.username,
        reason_code=reason_code,
        reason_message=reason,
        rule_snapshot=None,
        correlation_id=get_correlation_id() or "",
    )

    schedule_manual_decision_delivery(
        assessment=item.assessment,
        decision=decision,
        reason=reason,
        decided_at=decided_at,
    )
    return item
