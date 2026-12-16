from datetime import datetime, timedelta, timezone

import pytest

from assessments.models import DecisionType, RiskAssessment, TransferType
from dashboard.selectors import count_decisions_by_type
from dashboard.services import build_statistics
from reviews.models import ManualReviewItem, ReviewState

SOURCE_ACCOUNT_ID = "0192a7d1-0001-7000-8000-00000000a001"
DEST_ACCOUNT_ID = "0192a7d1-0002-7000-8000-00000000a002"


def create_assessment(tx_id: str, decision: str) -> RiskAssessment:
    now = datetime.now(timezone.utc)
    return RiskAssessment.objects.create(
        transaction_id=tx_id,
        transfer_type=TransferType.INTERNAL,
        source_account_id=SOURCE_ACCOUNT_ID,
        destination_account_id=DEST_ACCOUNT_ID,
        destination_iban=None,
        amount=2_500_000,
        currency="IRR",
        occurred_at=now,
        input_fingerprint=f"dummy_hash_{tx_id}",
        decision=decision,
    )


@pytest.mark.django_db
def test_count_decisions_by_type_groups_correctly():
    # Insert real records into PostgreSQL
    create_assessment("0192a7e4-6b1d-7c3e-9a41-2f5d8e0b7c11", DecisionType.APPROVE)
    create_assessment("0192a7e4-6b1d-7c3e-9a41-2f5d8e0b7c12", DecisionType.APPROVE)
    create_assessment("0192a7e4-6b1d-7c3e-9a41-2f5d8e0b7c13", DecisionType.REJECT)

    now = datetime.now(timezone.utc)
    start = now - timedelta(days=1)
    end = now + timedelta(days=1)

    counts = count_decisions_by_type(start, end)

    assert counts.get("APPROVE") == 2
    assert counts.get("REJECT") == 1
    assert counts.get("REVIEW", 0) == 0


@pytest.mark.django_db
def test_count_decisions_by_type_respects_time_range():
    ra = create_assessment("0192a7e4-6b1d-7c3e-9a41-2f5d8e0b7c14", DecisionType.REVIEW)
    now = datetime.now(timezone.utc)

    ra.evaluated_at = now - timedelta(days=5)
    ra.save(update_fields=["evaluated_at"])

    counts_out = count_decisions_by_type(now - timedelta(days=2), now)
    assert counts_out.get("REVIEW", 0) == 0

    counts_in = count_decisions_by_type(now - timedelta(days=6), now)
    assert counts_in.get("REVIEW") == 1


@pytest.mark.django_db
def test_decision_range_includes_start_and_excludes_end():
    start = datetime(2026, 10, 24, tzinfo=timezone.utc)
    end = start + timedelta(days=1)
    first = create_assessment("0192a7e4-6b1d-7c3e-9a41-2f5d8e0b7c15", DecisionType.APPROVE)
    last = create_assessment("0192a7e4-6b1d-7c3e-9a41-2f5d8e0b7c16", DecisionType.REJECT)
    RiskAssessment.objects.filter(pk=first.pk).update(evaluated_at=start)
    RiskAssessment.objects.filter(pk=last.pk).update(evaluated_at=end)

    assert count_decisions_by_type(start, end) == {"APPROVE": 1}
    assert count_decisions_by_type(end, end + timedelta(days=1)) == {"REJECT": 1}


@pytest.mark.django_db
def test_empty_range_still_counts_only_open_reviews(django_user_model):
    actor = django_user_model.objects.create_user(username="reviewer")
    now = datetime.now(timezone.utc)
    for index, state in enumerate((ReviewState.OPEN, ReviewState.CLAIMED, ReviewState.DECIDED)):
        assessment = create_assessment(f"0192a7e4-6b1d-7c3e-9a41-2f5d8e0b7c2{index}", DecisionType.REVIEW)
        ManualReviewItem.objects.create(
            assessment=assessment,
            transaction_id=assessment.transaction_id,
            state=state,
            claimed_by=None if state == ReviewState.OPEN else actor,
            claimed_at=None if state == ReviewState.OPEN else now,
            decided_at=now if state == ReviewState.DECIDED else None,
        )

    stats = build_statistics(now, now)
    assert stats["decisions"] == {"APPROVE": 0, "REVIEW": 0, "REJECT": 0}
    assert stats["queue_size_now"] == 1
