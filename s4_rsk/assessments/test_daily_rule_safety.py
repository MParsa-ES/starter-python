from uuid import uuid4

import pytest

from assessments.engine import EvaluationContext, evaluate_rules
from assessments.models import DecisionType, TransferType
from rules.models import RiskRule


def test_daily_limit_requires_complete_velocity_data():
    context = EvaluationContext(
        transaction_id=uuid4(),
        transfer_type=TransferType.INTERNAL,
        source_account_id=uuid4(),
        destination_account_id=uuid4(),
        destination_iban=None,
        amount=10,
        currency="IRR",
    )
    rule = RiskRule(name="Daily limit", type=RiskRule.Type.AMOUNT_LIMIT,
                    parameters={"max_amount": 100, "max_daily_count": 2})

    result = evaluate_rules(context, [rule])

    assert result.decision == DecisionType.REVIEW
    assert result.reasons[0].code == "VELOCITY_DATA_INCOMPLETE"
    assert result.reasons[0].rule_id == rule.id


@pytest.mark.parametrize("configured_decision", [None, "REJECT", "REVIEW"])
def test_daily_amount_threshold_always_requires_review(configured_decision):
    parameters = {"max_amount": 100, "max_daily_amount": 15}
    if configured_decision:
        parameters["decision"] = configured_decision
    rule = RiskRule(name="Daily risk", type=RiskRule.Type.AMOUNT_LIMIT, parameters=parameters)
    context = EvaluationContext(
        transaction_id=uuid4(), transfer_type=TransferType.INTERNAL, source_account_id=uuid4(),
        destination_account_id=uuid4(), destination_iban=None, amount=10, currency="IRR",
        velocity_data_complete=True, velocity_debit_amount=10,
    )

    result = evaluate_rules(context, [rule])

    assert result.decision == DecisionType.REVIEW
    assert [(reason.code, reason.decision) for reason in result.reasons] == [
        ("DAILY_AMOUNT_LIMIT_EXCEEDED", DecisionType.REVIEW)
    ]
