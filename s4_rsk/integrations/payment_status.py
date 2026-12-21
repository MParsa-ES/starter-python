from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

import httpx


class PaymentStatusUnavailable(Exception):
    pass


@dataclass(frozen=True)
class PaymentStatus:
    transaction_id: UUID
    status: str
    amount: int
    currency: str
    is_internal: bool
    updated_at: datetime


def fetch_payment_status(transaction_id, *, base_url, timeout=5.0, transport=None, token=None):
    try:
        requested_id = UUID(str(transaction_id))
        headers = {"Accept": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        with httpx.Client(base_url=base_url, timeout=timeout, transport=transport) as client:
            response = client.get(f"/api/v1/transfers/{requested_id}/status", headers=headers)
            response.raise_for_status()
            body = response.json()
        returned_id = UUID(str(body["id"]))
        amount = body["amount"]
        updated_at = datetime.fromisoformat(body["updated_at"].replace("Z", "+00:00"))
        if (
            returned_id != requested_id
            or isinstance(amount, bool)
            or not isinstance(amount, int)
            or amount <= 0
            or body["currency"] != "IRR"
            or not isinstance(body["is_internal"], bool)
            or not isinstance(body["status"], str)
            or not body["status"]
            or updated_at.utcoffset() is None
        ):
            raise ValueError("Invalid transfer status response")
        return PaymentStatus(returned_id, body["status"], amount, body["currency"], body["is_internal"], updated_at)
    except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError) as exc:
        raise PaymentStatusUnavailable("Could not verify payment status") from exc
