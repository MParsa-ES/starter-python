from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

import pytest
from django.conf import settings
from django.core.management import call_command
from django.db import close_old_connections
from django.utils import timezone

from assessments.ledger_events import process_entry_posted
from assessments.models import DailyQuotaReservation
from assessments.quota import quota_totals, reserve_quota
from assessments.services import evaluate_and_persist_assessment
from integrations.ledger_client import STATUS_OK, LedgerHistory
from integrations.payment_status import PaymentStatus, PaymentStatusUnavailable
from rules.models import RiskRule


@pytest.mark.django_db(transaction=True)
def test_concurrent_transfers_cannot_both_reserve_last_daily_slot():
    account_id = uuid4()
    RiskRule.objects.create(name="Daily", type="AMOUNT_LIMIT", enabled=True,
                            parameters={"max_amount": 100, "max_daily_count": 1})
    barrier = Barrier(2)

    def assess(_index):
        close_old_connections()
        try:
            barrier.wait(timeout=10)
            return evaluate_and_persist_assessment(
                transaction_id=uuid4(), transfer_type="INTERNAL", source_account_id=account_id,
                destination_account_id=uuid4(), amount=10, currency="IRR", occurred_at=timezone.now(),
                ledger_history_prefetched=True, ledger_history=LedgerHistory(STATUS_OK),
            ).decision
        finally:
            close_old_connections()

    with patch("assessments.services.velocity_data_is_complete", return_value=True):
        with ThreadPoolExecutor(max_workers=2) as pool:
            decisions = list(pool.map(assess, range(2)))
    assert sorted(decisions) == ["APPROVE", "REJECT"]
    assert DailyQuotaReservation.objects.count() == 1


@pytest.mark.django_db
def test_reconciliation_preserves_unknown_and_updates_final_status():
    now = timezone.now()
    first = reserve_quota(transaction_id=uuid4(), account_id=uuid4(), amount=10, now=now)
    second = reserve_quota(transaction_id=uuid4(), account_id=uuid4(), amount=20, now=now)

    def status_for(identifier, **_kwargs):
        if identifier == first.pk:
            return PaymentStatus(identifier, "SETTLED", 10, "IRR", True, now)
        raise PaymentStatusUnavailable("Unavailable")

    with patch("assessments.management.commands.reconcile_quota.fetch_payment_status", side_effect=status_for):
        call_command("reconcile_quota")
    first.refresh_from_db()
    second.refresh_from_db()
    assert first.state == DailyQuotaReservation.State.SETTLED
    assert second.state == DailyQuotaReservation.State.RESERVED


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("status", "amount", "expected"),
    [
        ("FAILED", 10, DailyQuotaReservation.State.RELEASED),
        ("RISK_REJECTED", 10, DailyQuotaReservation.State.RELEASED),
        ("HOLD_FAILED", 10, DailyQuotaReservation.State.RELEASED),
        ("REVERSED", 10, DailyQuotaReservation.State.RESERVED),
        ("UNKNOWN", 10, DailyQuotaReservation.State.RESERVED),
        ("SETTLED", 11, DailyQuotaReservation.State.RESERVED),
    ],
)
def test_reconciliation_only_accepts_agreed_final_statuses(status, amount, expected):
    now = timezone.now()
    reservation = reserve_quota(transaction_id=uuid4(), account_id=uuid4(), amount=10, now=now)
    result = PaymentStatus(reservation.pk, status, amount, "IRR", True, now)
    with patch("assessments.management.commands.reconcile_quota.fetch_payment_status", return_value=result):
        call_command("reconcile_quota")
    reservation.refresh_from_db()
    assert reservation.state == expected


@pytest.mark.django_db
def test_unsettled_reservation_does_not_carry_over_to_next_day():
    now = timezone.now()
    account_id = uuid4()
    reserve_quota(transaction_id=uuid4(), account_id=account_id, amount=10, now=now - timedelta(days=1))
    assert quota_totals(account_id, now) == (0, 0)


@pytest.mark.django_db
def test_settled_reservation_keeps_original_business_day():
    original = timezone.now() - timedelta(days=1)
    status_time = timezone.now()
    reservation = reserve_quota(transaction_id=uuid4(), account_id=uuid4(), amount=10, now=original)
    result = PaymentStatus(reservation.pk, "SETTLED", 10, "IRR", True, status_time)
    with patch("assessments.management.commands.reconcile_quota.fetch_payment_status", return_value=result):
        call_command("reconcile_quota")
    reservation.refresh_from_db()
    assert reservation.business_day == original.astimezone(settings.BUSINESS_TIMEZONE).date()


@pytest.mark.django_db
def test_posted_event_for_reserved_transfer_is_not_counted_twice():
    now = timezone.now() - timedelta(seconds=1)
    account_id, transfer_id, entry_id = uuid4(), uuid4(), uuid4()
    reserve_quota(transaction_id=transfer_id, account_id=account_id, amount=10, now=now)
    process_entry_posted({
        "event_id": str(uuid4()), "event_type": "EntryPosted", "event_version": 1,
        "occurred_at": now.isoformat(), "producer": "ledger", "correlation_id": "test",
        "aggregate_id": str(entry_id), "data": {
            "entry_id": str(entry_id), "entry_number": 1, "entry_type": "TRANSFER_INTERNAL",
            "reference_id": str(transfer_id), "posted_at": now.isoformat(), "reverses_entry_id": None,
            "currency": "IRR", "lines": [{"account_id": str(account_id), "direction": "DEBIT", "amount": 10}],
        },
    })
    assert quota_totals(account_id, timezone.now()) == (1, 10)
