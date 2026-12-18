from uuid import uuid4

import httpx
import pytest

from integrations.payment_status import PaymentStatusUnavailable, fetch_payment_status


def test_payment_status_validates_transfer_identity():
    transfer_id = uuid4()
    body = {"id": str(transfer_id), "status": "SETTLED", "amount": 10, "currency": "IRR",
            "is_internal": True, "updated_at": "2026-12-18T00:00:00Z"}
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=body))
    result = fetch_payment_status(transfer_id, base_url="http://payment", transport=transport)
    assert result.transaction_id == transfer_id
    assert result.status == "SETTLED"
    body["id"] = str(uuid4())
    with pytest.raises(PaymentStatusUnavailable):
        fetch_payment_status(transfer_id, base_url="http://payment", transport=transport)


@pytest.mark.parametrize("status_code", [401, 404, 500])
def test_payment_status_failure_is_never_a_final_status(status_code):
    transport = httpx.MockTransport(lambda request: httpx.Response(status_code))
    with pytest.raises(PaymentStatusUnavailable):
        fetch_payment_status(uuid4(), base_url="http://payment", transport=transport)
