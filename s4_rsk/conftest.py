import hashlib

import pytest

from common.testing import TEST_S3_SERVICE_KEY


@pytest.fixture(autouse=True)
def _isolate_neighbor_urls(monkeypatch, settings):
    """Prevent local .env neighbor URLs from triggering live HTTP calls during tests."""
    monkeypatch.delenv("NEIGHBOR_BASE_URL", raising=False)
    monkeypatch.delenv("S2_LDG_BASE_URL", raising=False)
    monkeypatch.delenv("S3_PAY_BASE_URL", raising=False)
    settings.S3_PAY_AUTO_DISPATCH = False
    settings.S3_TO_S4_SERVICE_KEY_SHA256 = hashlib.sha256(TEST_S3_SERVICE_KEY.encode()).hexdigest()


def pytest_addoption(parser):
    parser.addoption(
        "--run-neighbor-contract",
        action="store_true",
        default=False,
        help="Run contract tests against the explicitly configured neighbour or stub.",
    )


def pytest_collection_modifyitems(config, items):
    if config.getoption("--run-neighbor-contract"):
        return
    skip = pytest.mark.skip(reason="Pass --run-neighbor-contract to contact a running neighbour or stub")
    for item in items:
        if item.get_closest_marker("contract"):
            item.add_marker(skip)


@pytest.fixture
def healthy_ledger(monkeypatch):
    from unittest.mock import Mock

    monkeypatch.setattr("assessments.services._build_ledger_client", lambda: Mock(recent_debits=lambda *a, **k: []))


@pytest.fixture
def approval_policy(db, healthy_ledger):
    from rules.models import RiskRule

    return RiskRule.objects.create(name="Standard limit", type="AMOUNT_LIMIT", enabled=True,
                                   parameters={"max_amount": 10000000})
