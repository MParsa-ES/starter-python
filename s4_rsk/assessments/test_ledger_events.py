from datetime import timedelta
from uuid import uuid4

import pytest
from django.utils import timezone

from assessments.ledger_events import (
    CONSUMER_NAME,
    InvalidLedgerEvent,
    daily_velocity_for_account,
    process_entry_posted,
    velocity_data_is_complete,
)
from assessments.models import VelocityConsumerState


def make_event(*, entry_id, entry_type, occurred_at, lines, reverses_entry_id=None):
    return {
        "event_id": str(uuid4()),
        "event_type": "EntryPosted",
        "event_version": 1,
        "occurred_at": occurred_at.isoformat(),
        "producer": "ledger",
        "correlation_id": "velocity-test",
        "aggregate_id": str(entry_id),
        "data": {
            "entry_id": str(entry_id),
            "entry_number": 1,
            "entry_type": entry_type,
            "reference_id": str(uuid4()),
            "posted_at": occurred_at.isoformat(),
            "reverses_entry_id": str(reverses_entry_id) if reverses_entry_id else None,
            "currency": "IRR",
            "lines": lines,
        },
    }


@pytest.mark.django_db
def test_duplicate_entryposted_is_idempotent_for_daily_velocity():
    now = timezone.now().replace(microsecond=0)
    account_id = uuid4()
    event = make_event(
        entry_id=uuid4(),
        entry_type="TRANSFER_INTERNAL",
        occurred_at=now,
        lines=[{"account_id": str(account_id), "direction": "DEBIT", "amount": 1250}],
    )

    assert process_entry_posted(event) is True
    assert process_entry_posted(event) is False
    assert daily_velocity_for_account(
        account_id,
        since=now - timedelta(minutes=1),
        until=now + timedelta(minutes=1),
    ) == (1, 1250)


@pytest.mark.django_db
def test_reversal_received_before_original_removes_original_from_its_day():
    now = timezone.now().replace(microsecond=0)
    account_id = uuid4()
    original_id = uuid4()
    reversal_id = uuid4()
    reversal_lines = [
        {"account_id": str(account_id), "direction": "CREDIT", "amount": 3000},
        {"account_id": str(uuid4()), "direction": "DEBIT", "amount": 3000},
    ]
    original_lines = [
        {"account_id": str(account_id), "direction": "DEBIT", "amount": 3000},
        {"account_id": str(uuid4()), "direction": "CREDIT", "amount": 3000},
    ]

    process_entry_posted(
        make_event(
            entry_id=reversal_id,
            entry_type="REVERSAL",
            occurred_at=now + timedelta(minutes=2),
            lines=reversal_lines,
            reverses_entry_id=original_id,
        )
    )
    process_entry_posted(
        make_event(
            entry_id=original_id,
            entry_type="TRANSFER_INTERNAL",
            occurred_at=now,
            lines=original_lines,
        )
    )

    assert daily_velocity_for_account(
        account_id, since=now - timedelta(minutes=1), until=now + timedelta(days=1)
    ) == (0, 0)


@pytest.mark.django_db
def test_velocity_data_requires_warm_queue_no_backlog_and_live_broker():
    now = timezone.now()
    state = VelocityConsumerState.objects.create(
        consumer=CONSUMER_NAME,
        queue_created_at=now - timedelta(minutes=11),
        pending_messages=0,
        dead_letter_messages=0,
        broker_connected=True,
        last_heartbeat_at=now,
    )
    assert velocity_data_is_complete(now=now)

    state.pending_messages = 1
    state.save(update_fields=["pending_messages"])
    assert not velocity_data_is_complete(now=now)

    state.pending_messages = 0
    state.dead_letter_messages = 1
    state.save(update_fields=["pending_messages", "dead_letter_messages"])
    assert not velocity_data_is_complete(now=now)

    state.dead_letter_messages = 0
    state.last_heartbeat_at = now - timedelta(seconds=31)
    state.save(update_fields=["dead_letter_messages", "last_heartbeat_at"])
    assert not velocity_data_is_complete(now=now)


@pytest.mark.django_db
def test_nullable_opening_balance_reference_does_not_count_as_transfer():
    now = timezone.now()
    account = uuid4()
    event = make_event(
        entry_id=uuid4(), entry_type="OPENING_BALANCE", occurred_at=now,
        lines=[{"account_id": str(account), "direction": "DEBIT", "amount": 1000}],
    )
    event["data"]["reference_id"] = None
    assert process_entry_posted(event) is True
    assert process_entry_posted(event) is False
    assert daily_velocity_for_account(
        account, since=now - timedelta(minutes=1), until=now + timedelta(minutes=1)
    ) == (0, 0)
    event["data"]["entry_type"] = "TRANSFER_INTERNAL"
    with pytest.raises(InvalidLedgerEvent, match="reference_id"):
        process_entry_posted(event)
