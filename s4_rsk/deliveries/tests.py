import json
import uuid
from datetime import UTC, datetime

import httpx
import jwt
import pytest
from django.contrib.auth.models import Group
from django.core.management import call_command
from jwt.algorithms import RSAAlgorithm
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from assessments.models import DecisionType, RiskAssessment, TransferType
from deliveries.callback_auth import (
    CALLBACK_AUDIENCE,
    CALLBACK_ISSUER,
    CALLBACK_SUBJECT,
    CALLBACK_TOKEN_USE,
    mint_callback_jwt,
)
from deliveries.client import S3PayCallbackClient
from deliveries.models import Delivery, DeliveryStatus
from deliveries.services import dispatch_delivery
from reviews.models import ManualReviewItem, ReviewState
from reviews.services import claim_review_item, decide_review_item, enqueue_review_item

DELIVERIES_URL = "/api/v1/deliveries"
SOURCE_ACCOUNT_ID = "0192a7d1-0001-7000-8000-00000000a001"
DEST_ACCOUNT_ID = "0192a7d1-0002-7000-8000-00000000a002"

pytestmark = pytest.mark.django_db


def _auth_client(user) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")
    return client


def _user_with_group(django_user_model, username: str, group_name: str | None = None):
    user = django_user_model.objects.create_user(username)
    if group_name is not None:
        user.groups.add(Group.objects.get_or_create(name=group_name)[0])
    return user


def _seed_decided_review(operator) -> tuple[ManualReviewItem, Delivery]:
    assessment = RiskAssessment.objects.create(
        transaction_id=uuid.uuid4(),
        transfer_type=TransferType.INTERNAL,
        source_account_id=uuid.UUID(SOURCE_ACCOUNT_ID),
        destination_account_id=uuid.UUID(DEST_ACCOUNT_ID),
        destination_iban=None,
        amount=3_500_000,
        currency="IRR",
        occurred_at=datetime(2026, 12, 5, 9, 0, 0, tzinfo=UTC),
        input_fingerprint="a" * 64,
        decision=DecisionType.REVIEW,
        correlation_id="orig-cid-us07-001",
    )
    item = enqueue_review_item(assessment=assessment)
    claim_review_item(actor=operator, item_id=item.item_id)
    decided = decide_review_item(
        actor=operator,
        item_id=item.item_id,
        decision=DecisionType.APPROVE,
        reason="Operator verified transfer legitimacy",
    )
    delivery = Delivery.objects.get(assessment=assessment)
    assert decided.state == ReviewState.DECIDED
    return decided, delivery


def test_jwks_endpoint_verifies_minted_rs256_callback_token():
    client = APIClient()
    jwks_res = client.get("/.well-known/jwks.json")
    assert jwks_res.status_code == 200
    keys = jwks_res.data["keys"]
    assert len(keys) == 1
    assert keys[0]["kty"] == "RSA"
    assert keys[0]["alg"] == "RS256"
    assert keys[0]["use"] == "sig"

    token = mint_callback_jwt()
    unverified_header = jwt.get_unverified_header(token)
    assert unverified_header["alg"] == "RS256"
    assert unverified_header["kid"] == keys[0]["kid"]

    public_key = RSAAlgorithm.from_jwk(json.dumps(keys[0]))
    claims = jwt.decode(
        token,
        public_key,
        algorithms=["RS256"],
        issuer=CALLBACK_ISSUER,
        audience=CALLBACK_AUDIENCE,
    )
    assert claims["sub"] == CALLBACK_SUBJECT
    assert claims["token_use"] == CALLBACK_TOKEN_USE
    assert uuid.UUID(claims["jti"])
    assert 1 <= claims["exp"] - claims["iat"] <= 300


def test_manual_review_decision_creates_pending_outbox_delivery(django_user_model):
    operator = _user_with_group(django_user_model, "us07-op-1", "operator")
    item, delivery = _seed_decided_review(operator)

    assert delivery.status == DeliveryStatus.PENDING
    assert delivery.attempts == 0
    assert delivery.transaction_id == item.transaction_id
    assert delivery.correlation_id == "orig-cid-us07-001"
    assert delivery.payload["decision_id"] == str(item.assessment_id)
    assert delivery.payload["transaction_id"] == str(item.transaction_id)
    assert delivery.payload["decision"] == "APPROVE"
    assert delivery.payload["evaluated_at"].endswith("Z")
    assert delivery.payload["reasons"] == [
        {
            "code": "MANUAL_APPROVE",
            "message": "Operator verified transfer legitimacy",
        }
    ]


def test_dispatch_retries_503_with_same_delivery_id_and_fresh_jwt_then_succeeds(django_user_model):
    operator = _user_with_group(django_user_model, "us07-op-retry", "operator")
    _, delivery = _seed_decided_review(operator)

    seen_requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_requests.append(
            {
                "path": request.url.path,
                "auth": request.headers["Authorization"],
                "idempotency_key": request.headers["Idempotency-Key"],
                "correlation_id": request.headers["X-Correlation-ID"],
                "body": json.loads(request.content.decode("utf-8")),
            }
        )
        if len(seen_requests) < 3:
            return httpx.Response(503, json={"code": "SERVICE_UNAVAILABLE", "title": "Busy", "status": 503})
        return httpx.Response(200, json={"status": "RECORDED"})

    client = S3PayCallbackClient(
        base_url="http://payment:8083",
        max_retries=3,
        transport=httpx.MockTransport(handler),
        sleep_fn=lambda _: None,
    )
    updated = dispatch_delivery(delivery_id=delivery.delivery_id, client=client)

    assert updated is not None
    assert updated.status == DeliveryStatus.DELIVERED
    assert updated.attempts == 3
    assert updated.last_error is None
    assert updated.delivered_at is not None

    assert len(seen_requests) == 3
    assert all(req["path"] == f"/api/v1/transfers/{delivery.transaction_id}/risk-decision" for req in seen_requests)
    assert all(req["idempotency_key"] == str(delivery.delivery_id) for req in seen_requests)
    assert all(req["correlation_id"] == "orig-cid-us07-001" for req in seen_requests)
    assert seen_requests[0]["body"] == seen_requests[1]["body"] == seen_requests[2]["body"]

    # Every retry attempt mints a fresh JWT with a distinct jti
    jtis = [
        jwt.decode(req["auth"].removeprefix("Bearer "), options={"verify_signature": False})["jti"]
        for req in seen_requests
    ]
    assert len(set(jtis)) == 3


@pytest.mark.parametrize("status_code", [400, 401, 404, 409])
def test_dispatch_does_not_retry_non_retryable_client_errors(django_user_model, status_code):
    operator = _user_with_group(django_user_model, f"us07-op-{status_code}", "operator")
    _, delivery = _seed_decided_review(operator)

    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(status_code, json={"code": "ERROR", "title": "Rejected", "status": status_code})

    client = S3PayCallbackClient(
        base_url="http://payment:8083",
        max_retries=3,
        transport=httpx.MockTransport(handler),
        sleep_fn=lambda _: None,
    )
    updated = dispatch_delivery(delivery_id=delivery.delivery_id, client=client)

    assert calls == 1
    assert updated is not None
    assert updated.status == DeliveryStatus.FAILED
    assert updated.attempts == 1
    assert f"HTTP {status_code}" in (updated.last_error or "")


def test_list_and_manual_retry_api_rbac_idempotency_and_conflicts(django_user_model):
    operator = _user_with_group(django_user_model, "us07-api-op", "operator")
    manager = _user_with_group(django_user_model, "us07-api-mgr", "manager")
    analyst = _user_with_group(django_user_model, "us07-api-analyst", "analyst")

    _, delivery = _seed_decided_review(operator)
    delivery.status = DeliveryStatus.FAILED
    delivery.attempts = 3
    delivery.last_error = "S3-PAY returned HTTP 503"
    delivery.save(update_fields=["status", "attempts", "last_error"])

    # RBAC checks: anonymous -> 401, analyst -> 403, manager/operator -> 200
    assert APIClient().get(DELIVERIES_URL).status_code == 401
    assert _auth_client(analyst).get(DELIVERIES_URL).status_code == 403

    mgr_client = _auth_client(manager)
    listed = mgr_client.get(DELIVERIES_URL, {"status": "FAILED"})
    assert listed.status_code == 200
    assert len(listed.data["items"]) == 1
    assert listed.data["items"][0]["delivery_id"] == str(delivery.delivery_id)

    # Manual retry with Idempotency-Key -> 202 ACCEPTED, replayed cleanly on identical key
    retry_url = f"{DELIVERIES_URL}/{delivery.delivery_id}/retry"
    idem_key = str(uuid.uuid4())
    first_retry = mgr_client.post(retry_url, HTTP_IDEMPOTENCY_KEY=idem_key)
    assert first_retry.status_code == 202
    assert first_retry.data["status"] == DeliveryStatus.PENDING

    replay_retry = mgr_client.post(retry_url, HTTP_IDEMPOTENCY_KEY=idem_key)
    assert replay_retry.status_code == 202
    assert replay_retry.data == first_retry.data

    # Reusing key on a different delivery -> 409 IDEMPOTENCY_KEY_REUSED
    other_retry = mgr_client.post(f"{DELIVERIES_URL}/{uuid.uuid4()}/retry", HTTP_IDEMPOTENCY_KEY=idem_key)
    assert other_retry.status_code == 409
    assert other_retry.data["code"] == "IDEMPOTENCY_KEY_REUSED"

    # Once delivered, retrying again returns 409 CONFLICT
    delivery.status = DeliveryStatus.DELIVERED
    delivery.delivered_at = datetime.now(UTC)
    delivery.save(update_fields=["status", "delivered_at"])

    already_delivered = mgr_client.post(retry_url)
    assert already_delivered.status_code == 409
    assert already_delivered.data["code"] == "CONFLICT"


def test_deliver_decisions_management_command_processes_pending_once(django_user_model, monkeypatch):
    operator = _user_with_group(django_user_model, "us07-cmd-op", "operator")
    _, delivery = _seed_decided_review(operator)

    def fake_dispatch(*, delivery_id, client=None):
        row = Delivery.objects.get(pk=delivery_id)
        row.status = DeliveryStatus.DELIVERED
        row.attempts += 1
        row.delivered_at = datetime.now(UTC)
        row.save(update_fields=["status", "attempts", "delivered_at"])
        return row

    monkeypatch.setattr("deliveries.services.dispatch_delivery", fake_dispatch)
    call_command("deliver_decisions", "--once")

    delivery.refresh_from_db()
    assert delivery.status == DeliveryStatus.DELIVERED
    assert delivery.attempts == 1


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("code", [408, 429, 500, 502, 503, 504])
def test_worker_retries_transient_errors_outside_transaction(django_user_model, code):
    from django.db import connection
    from django.utils import timezone

    from deliveries.services import dispatch_pending_deliveries

    _, delivery = _seed_decided_review(_user_with_group(django_user_model, "relay", "operator"))
    calls = []

    def respond(request):
        calls.append((connection.in_atomic_block, request.headers["Idempotency-Key"]))
        return httpx.Response(code if len(calls) == 1 else 200)

    client = S3PayCallbackClient(transport=httpx.MockTransport(respond), max_retries=1)
    assert dispatch_pending_deliveries(client=client) == 1
    assert dispatch_pending_deliveries(client=client) == 0
    Delivery.objects.filter(pk=delivery.pk).update(next_attempt_at=timezone.now())
    assert dispatch_pending_deliveries(client=client) == 1
    delivery.refresh_from_db()
    assert delivery.status == DeliveryStatus.DELIVERED
    assert calls == [(False, str(delivery.pk))] * 2
