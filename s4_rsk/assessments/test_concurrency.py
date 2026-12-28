"""Real-PostgreSQL concurrency tests for S4-RSK critical sections (Session 10)."""

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import httpx
import pytest
from django.contrib.auth.models import Group, User
from django.db import connection
from django.utils import timezone
from rest_framework_simplejwt.tokens import AccessToken

from assessments.ledger_events import (
    CONSUMER_NAME,
    InvalidLedgerEvent,
    daily_velocity_for_account,
    process_entry_posted,
)
from assessments.models import (
    AssessmentCreateRequest,
    DecisionEvent,
    EventType,
    ProcessedLedgerEvent,
    RiskAssessment,
    TransferType,
    VelocityConsumerState,
    VelocityDebitLine,
    VelocityLedgerEntry,
)
from common.testing import TEST_S3_SERVICE_KEY

VALID_SOURCE_ACCOUNT_ID = "0192a7d1-0001-7000-8000-00000000a001"
VALID_DEST_ACCOUNT_ID = "0192a7d1-0002-7000-8000-00000000a002"


def _create_payment_service_token() -> str:
    username = f"s3-pay-conc-{uuid.uuid4().hex[:10]}"
    user = User.objects.create_user(username=username, password="test-password", is_staff=True)
    group, _ = Group.objects.get_or_create(name="payment_service")
    user.groups.add(group)
    return str(AccessToken.for_user(user))


def _assessment_payload(transaction_id: uuid.UUID) -> dict:
    return {
        "transaction_id": str(transaction_id),
        "transfer_type": TransferType.INTERNAL,
        "source_account_id": VALID_SOURCE_ACCOUNT_ID,
        "destination_account_id": VALID_DEST_ACCOUNT_ID,
        "amount": 2_500_000,
        "currency": "IRR",
        "occurred_at": "2026-10-24T08:00:00Z",
    }


@pytest.mark.concurrency
@pytest.mark.django_db(transaction=True)
def test_ten_concurrent_assessments_same_transaction_id_persist_single_decision(live_server):
    """
    Critical Section 2 (RSK-BR-03):
    10 concurrent POST /api/v1/risk-assessments requests for the SAME transaction_id
    with 10 DISTINCT Idempotency-Keys must persist strictly ONE RiskAssessment row.
    Every response must either be the single 201 decision or a 409 Problem Details conflict.
    """
    assert connection.vendor == "postgresql"

    token = _create_payment_service_token()
    transaction_id = uuid.uuid4()
    payload = _assessment_payload(transaction_id)
    url = f"{live_server.url}/api/v1/risk-assessments"
    n = 10
    barrier = threading.Barrier(n)

    def send_one(_: int) -> tuple[int, dict, str]:
        headers = {
            "Authorization": f"Bearer {token}",
            "X-Service-Key": TEST_S3_SERVICE_KEY,
            "Idempotency-Key": str(uuid.uuid4()),
            "X-Correlation-ID": f"cs2-conc-{uuid.uuid4().hex[:8]}",
        }
        barrier.wait(timeout=15)
        response = httpx.post(url, json=payload, headers=headers, timeout=30.0)
        return response.status_code, response.json(), response.headers.get("content-type", "")

    with ThreadPoolExecutor(max_workers=n) as pool:
        results = list(pool.map(send_one, range(n)))

    statuses = [status_code for status_code, _, _ in results]
    assert all(code in (201, 409) for code in statuses), f"Unexpected HTTP statuses: {statuses}"
    assert statuses.count(201) == 1, f"Expected exactly one 201 Created, got statuses={statuses}"
    assert statuses.count(409) == n - 1, f"Expected {n - 1} conflicts, got statuses={statuses}"

    for status_code, body, content_type in results:
        if status_code == 409:
            assert content_type.startswith("application/problem+json"), content_type
            assert body.get("code") == "CONFLICT", body
            assert body.get("detail"), body

    # Verify the invariant directly in PostgreSQL, not just HTTP responses.
    connection.close()
    assert RiskAssessment.objects.filter(transaction_id=transaction_id).count() == 1
    assert (
        DecisionEvent.objects.filter(
            transaction_id=transaction_id,
            event_type=EventType.INITIAL_EVALUATION,
        ).count()
        == 1
    )


def _make_entry_posted_event(
    *,
    account_id: uuid.UUID,
    amount: int,
    occurred_at,
    event_id: uuid.UUID | None = None,
    entry_id: uuid.UUID | None = None,
    entry_number: int = 1,
) -> dict:
    resolved_entry_id = entry_id or uuid.uuid4()
    return {
        "event_id": str(event_id or uuid.uuid4()),
        "event_type": "EntryPosted",
        "event_version": 1,
        "occurred_at": occurred_at.isoformat(),
        "producer": "ledger",
        "correlation_id": f"cs1-conc-{uuid.uuid4().hex[:8]}",
        "aggregate_id": str(resolved_entry_id),
        "data": {
            "entry_id": str(resolved_entry_id),
            "entry_number": entry_number,
            "entry_type": "TRANSFER_INTERNAL",
            "reference_id": str(uuid.uuid4()),
            "posted_at": occurred_at.isoformat(),
            "reverses_entry_id": None,
            "currency": "IRR",
            "lines": [
                {"account_id": str(account_id), "direction": "DEBIT", "amount": amount},
                {"account_id": str(uuid.uuid4()), "direction": "CREDIT", "amount": amount},
            ],
        },
    }


def _seed_warm_velocity_consumer_state(now) -> None:
    VelocityConsumerState.objects.update_or_create(
        consumer=CONSUMER_NAME,
        defaults={
            "queue_created_at": now - timedelta(minutes=15),
            "pending_messages": 20,
            "dead_letter_messages": 0,
            "broker_connected": True,
            "last_heartbeat_at": now,
        },
    )


@pytest.mark.concurrency
@pytest.mark.django_db(transaction=True)
def test_twenty_concurrent_entry_posted_events_yield_exact_velocity_count():
    """
    Critical Section 1 (RSK-FR-04):
    20 distinct concurrent EntryPosted events for the same account must produce
    an exact velocity count of 20 and exact cumulative debit amount in PostgreSQL.
    """
    assert connection.vendor == "postgresql"

    now = timezone.now().replace(microsecond=0)
    _seed_warm_velocity_consumer_state(now)
    account_id = uuid.uuid4()
    amount = 100_000
    n = 20
    events = [
        _make_entry_posted_event(
            account_id=account_id,
            amount=amount,
            occurred_at=now,
            entry_number=i + 1,
        )
        for i in range(n)
    ]
    barrier = threading.Barrier(n)

    def ingest_one(event: dict) -> bool:
        try:
            barrier.wait(timeout=15)
            return process_entry_posted(event)
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=n) as pool:
        results = list(pool.map(ingest_one, events))

    assert results == [True] * n

    connection.close()
    since = now - timedelta(minutes=1)
    until = now + timedelta(minutes=1)
    assert daily_velocity_for_account(account_id, since=since, until=until) == (n, n * amount)
    assert ProcessedLedgerEvent.objects.filter(event_id__in=[e["event_id"] for e in events]).count() == n
    assert VelocityLedgerEntry.objects.filter(entry_id__in=[e["data"]["entry_id"] for e in events]).count() == n
    assert VelocityDebitLine.objects.filter(account_id=account_id).count() == n


@pytest.mark.concurrency
@pytest.mark.django_db(transaction=True)
def test_concurrent_duplicate_event_id_counted_once():
    """
    Critical Section 1 (RSK-FR-04):
    10 concurrent redeliveries of the same EntryPosted event_id must be deduplicated
    atomically in PostgreSQL and increment the account velocity counter strictly once.
    """
    assert connection.vendor == "postgresql"

    now = timezone.now().replace(microsecond=0)
    _seed_warm_velocity_consumer_state(now)
    account_id = uuid.uuid4()
    amount = 150_000
    event = _make_entry_posted_event(account_id=account_id, amount=amount, occurred_at=now)
    n = 10
    barrier = threading.Barrier(n)

    def ingest_one(_: int) -> bool:
        try:
            barrier.wait(timeout=15)
            return process_entry_posted(event)
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=n) as pool:
        results = list(pool.map(ingest_one, range(n)))

    assert results.count(True) == 1
    assert results.count(False) == n - 1

    connection.close()
    assert daily_velocity_for_account(
        account_id, since=now - timedelta(minutes=1), until=now + timedelta(minutes=1)
    ) == (1, amount)


@pytest.mark.concurrency
@pytest.mark.django_db(transaction=True)
def test_concurrent_conflicting_entry_id_raises_invalid_ledger_event():
    """
    Critical Section 1 (RSK-FR-04):
    10 concurrent EntryPosted events with DISTINCT event_ids but the SAME entry_id
    must accept strictly 1 and reject the other 9 with InvalidLedgerEvent (for DLQ),
    never leaking raw PostgreSQL IntegrityError (23505) from a Check-then-Act race.
    """
    assert connection.vendor == "postgresql"

    now = timezone.now().replace(microsecond=0)
    _seed_warm_velocity_consumer_state(now)
    account_id = uuid.uuid4()
    shared_entry_id = uuid.uuid4()
    amount = 100_000
    n = 10
    events = [
        _make_entry_posted_event(
            account_id=account_id,
            amount=amount,
            occurred_at=now,
            entry_id=shared_entry_id,
            entry_number=1,
        )
        for _ in range(n)
    ]
    barrier = threading.Barrier(n)

    def ingest_one(event: dict) -> str:
        try:
            barrier.wait(timeout=15)
            created = process_entry_posted(event)
            return "created" if created else "duplicate"
        except InvalidLedgerEvent:
            return "invalid"
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=n) as pool:
        outcomes = list(pool.map(ingest_one, events))

    assert outcomes.count("created") == 1, outcomes
    assert outcomes.count("invalid") == n - 1, outcomes

    connection.close()
    assert VelocityLedgerEntry.objects.filter(entry_id=shared_entry_id).count() == 1
    assert daily_velocity_for_account(
        account_id, since=now - timedelta(minutes=1), until=now + timedelta(minutes=1)
    ) == (1, amount)


@pytest.mark.concurrency
@pytest.mark.django_db(transaction=True)
def test_ten_concurrent_same_idempotency_key_creates_single_assessment(live_server):
    """
    Section 5 (GEN-07 Concurrent Idempotency-Key):
    10 concurrent POST /api/v1/risk-assessments requests with the SAME Idempotency-Key
    and the SAME body must produce strictly ONE persisted RiskAssessment. Every response
    must either replay the first 201 response (identical decision_id) or return 409 CONFLICT.
    """
    assert connection.vendor == "postgresql"

    token = _create_payment_service_token()
    transaction_id = uuid.uuid4()
    idempotency_key = uuid.uuid4()
    payload = _assessment_payload(transaction_id)
    url = f"{live_server.url}/api/v1/risk-assessments"
    n = 10
    barrier = threading.Barrier(n)

    def send_one(_: int) -> tuple[int, dict, str]:
        headers = {
            "Authorization": f"Bearer {token}",
            "X-Service-Key": TEST_S3_SERVICE_KEY,
            "Idempotency-Key": str(idempotency_key),
            "X-Correlation-ID": f"idem-conc-{uuid.uuid4().hex[:8]}",
        }
        barrier.wait(timeout=15)
        response = httpx.post(url, json=payload, headers=headers, timeout=30.0)
        return response.status_code, response.json(), response.headers.get("content-type", "")

    with ThreadPoolExecutor(max_workers=n) as pool:
        results = list(pool.map(send_one, range(n)))

    statuses = [status_code for status_code, _, _ in results]
    assert all(code in (201, 409) for code in statuses), f"Unexpected HTTP statuses: {statuses}"

    created_bodies = [body for code, body, _ in results if code == 201]
    assert len(created_bodies) >= 1, f"Expected at least one 201 Created, got statuses={statuses}"
    decision_ids = {body["decision_id"] for body in created_bodies}
    assert len(decision_ids) == 1, f"Multiple decision_ids returned for same key: {decision_ids}"

    for status_code, body, content_type in results:
        if status_code == 409:
            assert content_type.startswith("application/problem+json"), content_type
            assert body.get("code") == "CONFLICT", body

    # Verify the invariant directly in PostgreSQL.
    connection.close()
    assessments = list(RiskAssessment.objects.filter(transaction_id=transaction_id))
    assert len(assessments) == 1
    assert str(assessments[0].decision_id) == next(iter(decision_ids))
    assert AssessmentCreateRequest.objects.filter(key=idempotency_key).count() == 1
    assert (
        DecisionEvent.objects.filter(
            transaction_id=transaction_id,
            event_type=EventType.INITIAL_EVALUATION,
        ).count()
        == 1
    )

