import hashlib
import json
import os
from datetime import UTC
from uuid import UUID

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import status

from assessments.engine import (
    DEFAULT_APPROVE_CODE,
    DEFAULT_APPROVE_MESSAGE,
    EvaluationContext,
    evaluate_rules,
)
from assessments.ledger_events import velocity_data_is_complete
from assessments.models import (
    DecisionEvent,
    DecisionReason,
    DecisionType,
    EventType,
    RiskAssessment,
)
from assessments.quota import lock_account, quota_totals, reserve_quota
from blocklist.selectors import matches_registry
from common.concurrency import SQLSTATE_UNIQUE_VIOLATION, pg_constraint_name, pg_sqlstate, with_db_retry
from common.exceptions import LabBankAPIException
from common.middleware import get_correlation_id
from integrations.ledger_client import LedgerClient, LedgerHistory, assess_ledger_history
from reviews.services import enqueue_review_item
from rules.selectors import list_active_rules

__all__ = [
    "DEFAULT_APPROVE_CODE",
    "DEFAULT_APPROVE_MESSAGE",
    "compute_input_fingerprint",
    "evaluate_and_persist_assessment",
    "fetch_ledger_history_for_assessment",
]


def _build_ledger_client() -> LedgerClient | None:
    base_url = os.environ.get("NEIGHBOR_BASE_URL") or os.environ.get("S2_LDG_BASE_URL")
    if not base_url:
        return None
    token = os.environ.get("S2_LDG_TOKEN") or None
    return LedgerClient(base_url=base_url, token=token)


def fetch_ledger_history_for_assessment(
    *,
    source_account_id: UUID,
    evaluated_at=None,
    correlation_id: str | None = None,
    ledger_client: LedgerClient | None = None,
) -> LedgerHistory:
    """
    Fetch recent debit history from S2-LDG BEFORE opening any database transaction,
    so network I/O never holds PostgreSQL row/index locks.
    """
    client = ledger_client if ledger_client is not None else _build_ledger_client()
    if client is None:
        return LedgerHistory("LEDGER_UNAVAILABLE", forced_decision=DecisionType.REVIEW)
    now = evaluated_at or timezone.now()
    tehran_now = now.astimezone(settings.BUSINESS_TIMEZONE)
    tehran_day_start = tehran_now.replace(hour=0, minute=0, second=0, microsecond=0)
    since_utc = tehran_day_start.astimezone(UTC)
    return assess_ledger_history(
        client,
        source_account_id,
        since_utc,
        correlation_id=correlation_id if correlation_id is not None else (get_correlation_id() or ""),
    )


def compute_input_fingerprint(payload: dict) -> str:
    """
    Computes a deterministic SHA-256 hash of the canonical request payload (Section 5).
    """
    canonical_dict = {
        "transaction_id": str(payload["transaction_id"]),
        "transfer_type": str(payload["transfer_type"]),
        "source_account_id": str(payload["source_account_id"]),
        "destination_account_id": (
            str(payload["destination_account_id"])
            if payload.get("destination_account_id") is not None
            else None
        ),
        "destination_iban": payload.get("destination_iban"),
        "amount": int(payload["amount"]),
        "currency": str(payload["currency"]),
        "occurred_at": payload["occurred_at"].isoformat(),
    }
    canonical_json = json.dumps(canonical_dict, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical_json.encode("utf-8")).hexdigest()


def evaluate_and_persist_assessment(
    *,
    transaction_id: UUID,
    transfer_type: str,
    source_account_id: UUID,
    destination_account_id: UUID | None = None,
    destination_iban: str | None = None,
    amount: int,
    currency: str,
    occurred_at,
    ledger_client: LedgerClient | None = None,
    ledger_history: LedgerHistory | None = None,
    ledger_history_prefetched: bool = False,
) -> RiskAssessment:
    """
    US-01B Risk Assessment Service:
    Queries S2-LDG debit history outside the DB transaction (when configured),
    evaluates active RiskRules, and atomically persists RiskAssessment,
    DecisionReasons, and DecisionEvent while enforcing RSK-BR-03 uniqueness.
    """
    payload = {
        "transaction_id": transaction_id,
        "transfer_type": transfer_type,
        "source_account_id": source_account_id,
        "destination_account_id": destination_account_id,
        "destination_iban": destination_iban,
        "amount": amount,
        "currency": currency,
        "occurred_at": occurred_at,
    }
    fingerprint = compute_input_fingerprint(payload)
    correlation_id = get_correlation_id() or ""
    evaluated_at = timezone.now()

    if not ledger_history_prefetched or ledger_history is None:
        ledger_history = fetch_ledger_history_for_assessment(
            source_account_id=source_account_id,
            evaluated_at=evaluated_at,
            correlation_id=correlation_id,
            ledger_client=ledger_client,
        )

    def _persist() -> RiskAssessment:
        with transaction.atomic():
            lock_account(source_account_id)
            evaluated_at = timezone.now()
            velocity_complete = velocity_data_is_complete(now=evaluated_at)
            velocity_count, velocity_amount = (0, 0)
            if velocity_complete:
                velocity_count, velocity_amount = quota_totals(source_account_id, evaluated_at)

            ctx = EvaluationContext(
                registry_match=matches_registry(source_account_id, destination_account_id, destination_iban),
                transaction_id=transaction_id,
                transfer_type=transfer_type,
                source_account_id=source_account_id,
                destination_account_id=destination_account_id,
                destination_iban=destination_iban,
                amount=amount,
                currency=currency,
                ledger_history=ledger_history,
                velocity_data_complete=velocity_complete,
                velocity_debit_count=velocity_count,
                velocity_debit_amount=velocity_amount,
            )
            active_rules = list_active_rules(as_of=evaluated_at)
            result = evaluate_rules(ctx, active_rules)
            primary = result.primary_reason
            try:
                assessment = RiskAssessment.objects.create(
                    transaction_id=transaction_id,
                    transfer_type=transfer_type,
                    source_account_id=source_account_id,
                    destination_account_id=destination_account_id,
                    destination_iban=destination_iban,
                    amount=amount,
                    currency=currency,
                    occurred_at=occurred_at,
                    input_fingerprint=fingerprint,
                    decision=result.decision,
                    correlation_id=correlation_id,
                )
            except IntegrityError as exc:
                constraint = pg_constraint_name(exc)
                if pg_sqlstate(exc) == SQLSTATE_UNIQUE_VIOLATION and (
                    constraint in (None, "uq_rsk_assessment_transaction_id")
                ):
                    raise LabBankAPIException(
                        code="CONFLICT",
                        title="Conflict",
                        detail="An initial risk assessment for this transaction already exists.",
                        status_code=status.HTTP_409_CONFLICT,
                        type_slug="conflict",
                    ) from exc
                raise

            if result.decision == DecisionType.APPROVE:
                reserve_quota(transaction_id=transaction_id, account_id=source_account_id,
                              amount=amount, now=evaluated_at)

            reasons = DecisionReason.objects.bulk_create(
                [
                    DecisionReason(
                        assessment=assessment,
                        code=reason.code,
                        message=reason.message,
                        rule_id=reason.rule_id,
                        rule_revision=reason.rule_revision,
                        rule_snapshot=reason.rule_snapshot,
                    )
                    for reason in result.reasons
                ]
            )

            DecisionEvent.objects.create(
                assessment=assessment,
                transaction_id=transaction_id,
                event_type=EventType.INITIAL_EVALUATION,
                decision=result.decision,
                actor="SYSTEM",
                reason_code=primary.code,
                reason_message=primary.message,
                rule_snapshot=primary.rule_snapshot,
                correlation_id=correlation_id,
            )
            if result.decision == DecisionType.REVIEW:
                enqueue_review_item(assessment=assessment)

            # Reuse instances created in this transaction instead of re-reading them
            # with an extra RiskAssessment SELECT + DecisionReason prefetch SELECT.
            assessment._prefetched_objects_cache = {"reasons": reasons}
            return assessment

    if transaction.get_connection().in_atomic_block:
        return _persist()
    return with_db_retry(_persist)
