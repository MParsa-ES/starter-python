from datetime import UTC, datetime

import httpx
import pytest

from integrations.ledger_client import LedgerClient, LedgerError, LedgerUnavailable


def test_transient_failure_retries_at_most_three_times(monkeypatch):
    attempts = []
    monkeypatch.setattr("integrations.ledger_client.time.sleep", lambda delay: None)

    def handler(request):
        attempts.append(request)
        return httpx.Response(503)

    client = LedgerClient("http://ledger.test", transport=httpx.MockTransport(handler))
    with pytest.raises(LedgerUnavailable):
        client.recent_debits("account", datetime.now(UTC), correlation_id="trace-123")
    assert len(attempts) == 3
    assert all(request.headers["X-Correlation-ID"] == "trace-123" for request in attempts)


def test_non_transient_client_error_is_not_retried():
    attempts = []

    def handler(request):
        attempts.append(request)
        return httpx.Response(400)

    client = LedgerClient("http://ledger.test", transport=httpx.MockTransport(handler))
    with pytest.raises(LedgerError):
        client.recent_debits("account", datetime.now(UTC))
    assert len(attempts) == 1
