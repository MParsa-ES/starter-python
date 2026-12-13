"""Real-PostgreSQL concurrency tests for S4-RSK critical sections (Session 10)."""

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from django.contrib.auth.models import Group, User
from django.db import connection
from rest_framework_simplejwt.tokens import AccessToken

from assessments.models import DecisionEvent, EventType, RiskAssessment, TransferType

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
