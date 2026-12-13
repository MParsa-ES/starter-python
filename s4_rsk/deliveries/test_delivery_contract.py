import uuid
from datetime import UTC, datetime

import pytest
from django.contrib.auth.models import Group
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from assessments.models import DecisionType, RiskAssessment, TransferType
from common.openapi_contract import NEIGHBOR_SPEC, REPO_ROOT, assert_payload_matches, assert_response_matches
from deliveries.models import Delivery, DeliveryStatus
from deliveries.services import build_manual_decision_payload

S3_PAY_SPEC = REPO_ROOT / "openapi" / "neighbors" / "s3_pay.yaml"
DELIVERIES_URL = "/api/v1/deliveries"

pytestmark = [pytest.mark.django_db, pytest.mark.openapi]


def _client_for(user) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")
    return client


@pytest.fixture
def manager(django_user_model):
    user = django_user_model.objects.create_user("delivery-contract-manager")
    user.groups.add(Group.objects.get_or_create(name="manager")[0])
    return user


@pytest.fixture
def client(manager):
    return _client_for(manager)


def _seed_delivery(status: str = DeliveryStatus.FAILED) -> Delivery:
    assessment = RiskAssessment.objects.create(
        transaction_id=uuid.uuid4(),
        transfer_type=TransferType.INTERNAL,
        source_account_id=uuid.UUID("0192a7d1-0001-7000-8000-00000000a001"),
        destination_account_id=uuid.UUID("0192a7d1-0002-7000-8000-00000000a002"),
        destination_iban=None,
        amount=4_000_000,
        currency="IRR",
        occurred_at=datetime(2026, 12, 5, 10, 0, 0, tzinfo=UTC),
        input_fingerprint="b" * 64,
        decision=DecisionType.REVIEW,
        correlation_id="contract-cid-us07",
    )
    decided_at = datetime(2026, 12, 5, 10, 15, 0, tzinfo=UTC)
    payload = build_manual_decision_payload(
        assessment=assessment,
        decision=DecisionType.APPROVE,
        reason="Verified by operator",
        decided_at=decided_at,
    )
    return Delivery.objects.create(
        assessment=assessment,
        transaction_id=assessment.transaction_id,
        payload=payload,
        correlation_id="contract-cid-us07",
        status=status,
        attempts=3 if status == DeliveryStatus.FAILED else 1,
        last_error="S3-PAY returned HTTP 503" if status == DeliveryStatus.FAILED else None,
        delivered_at=decided_at if status == DeliveryStatus.DELIVERED else None,
    )


def test_outbound_callback_payload_matches_agreed_s3_pay_contract():
    assert NEIGHBOR_SPEC.exists()
    assert S3_PAY_SPEC.exists()
    delivery = _seed_delivery()
    assert_payload_matches("ManualRiskDecisionCallback", delivery.payload, spec_path=S3_PAY_SPEC)


def test_list_deliveries_200_and_400_match_contract(client):
    _seed_delivery(DeliveryStatus.FAILED)

    ok_res = client.get(DELIVERIES_URL, {"status": "FAILED"})
    assert ok_res.status_code == 200
    assert_response_matches(ok_res, path_template="/deliveries", method="get")

    bad_res = client.get(DELIVERIES_URL, {"status": "INVALID_STATUS"})
    assert bad_res.status_code == 400
    assert_response_matches(bad_res, path_template="/deliveries", method="get")


def test_retry_delivery_202_404_and_409_match_contract(client):
    failed = _seed_delivery(DeliveryStatus.FAILED)
    retry_res = client.post(f"{DELIVERIES_URL}/{failed.delivery_id}/retry")
    assert retry_res.status_code == 202
    assert_response_matches(retry_res, path_template="/deliveries/{delivery_id}/retry", method="post")

    missing_res = client.post(f"{DELIVERIES_URL}/{uuid.uuid4()}/retry")
    assert missing_res.status_code == 404
    assert_response_matches(missing_res, path_template="/deliveries/{delivery_id}/retry", method="post")

    delivered = _seed_delivery(DeliveryStatus.DELIVERED)
    conflict_res = client.post(f"{DELIVERIES_URL}/{delivered.delivery_id}/retry")
    assert conflict_res.status_code == 409
    assert_response_matches(conflict_res, path_template="/deliveries/{delivery_id}/retry", method="post")
