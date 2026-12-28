from uuid import UUID

from django.core.exceptions import ValidationError

from common.validators import IBAN_REGEX


def _valid_target(field, value):
    if not isinstance(value, str):
        return False
    if field != "blocked_account_ids" and IBAN_REGEX.fullmatch(value):
        return True
    if field == "blocked_ibans":
        return False
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def validate_rule_parameters(rule_type, parameters):
    """Validate the currently agreed parameter structure for a new rule revision."""
    if not isinstance(parameters, dict):
        raise ValidationError({"parameters": "Parameters must be a JSON object."})
    block_fields = {"blocked_ibans", "blocked_account_ids", "blocked_targets"}
    allowed = {"max_amount", "max_daily_count", "max_daily_amount"} if rule_type == "AMOUNT_LIMIT" else block_fields
    unknown = set(parameters) - allowed - {"decision"}
    if unknown:
        raise ValidationError({"parameters": f"Unknown parameter: {sorted(unknown)[0]}"})
    if rule_type == "BLOCKLIST":
        for field in block_fields.intersection(parameters):
            values = parameters[field]
            if not isinstance(values, list) or not all(_valid_target(field, value) for value in values):
                raise ValidationError({"parameters": f"Invalid identifier list for {field}."})
    if rule_type == "AMOUNT_LIMIT":
        amount = parameters.get("max_amount")
        if isinstance(amount, bool) or not isinstance(amount, int) or not 1 <= amount <= 2**63 - 1:
            raise ValidationError({"parameters": "max_amount must be a positive signed 64-bit integer."})
        for field in ("max_daily_amount", "max_daily_count"):
            if field in parameters:
                value = parameters[field]
                if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 2**63 - 1:
                    raise ValidationError({"parameters": f"{field} must be a positive signed 64-bit integer."})
    if "decision" in parameters and parameters["decision"] not in ("REVIEW", "REJECT"):
        raise ValidationError({"parameters": "decision must be REVIEW or REJECT."})
