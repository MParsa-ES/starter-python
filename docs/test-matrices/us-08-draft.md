# Draft US-08 test matrix: decision explainability

The US-08 decision explanation contract is implemented by the reason and summary endpoints. The current `DecisionReason` model includes code, message, rule_id, rule_revision, and an immutable rule snapshot. The API deliberately omits rule parameters and snapshots from operator responses.

## RSK-37: initial work

The tests in `assessments/test_explanation_serialization.py` cover the existing representation of a reason with its rule ID, revision, and snapshot, as well as a default reason without a rule. These tests were the starting point; the API and limitations of the newer implementation are described below.

## Proposed RSK-37 implementation

`GET /api/v1/risk-assessments/{decision_id}/explanation` exposes the recorded
initial decision, transaction ID and evaluation time to the same roles. The
explanations page links to that transaction's timeline. The timeline can compare
two events from the same transaction, showing their recorded decision, actor,
reason and rule revision when available. Rule parameters remain private; a
manual event without a recorded revision displays that fact explicitly. The
comparison never fetches the current rule.

`GET /api/v1/risk-assessments/{decision_id}/reasons` returns recorded reasons in creation order with `limit` and `cursor` for active `manager`, `operator`, and `analyst` roles. Each reason includes `code`, `message`, `rule_id`, and `rule_revision`. This endpoint does not expose rule parameters or snapshots. Messages are server-generated, bounded to the model's 255-character field, and contain only the recorded explanation needed by an authorized operator. An unknown ID returns 404; unauthorized access returns 401 or 403. The `/explanations` page uses this API. Use the US-06 API for manual decision history; this endpoint shows initial assessment reasons.

| ID | Proposed scenario | Input / conditions | Proposed result; requires agreement | Proposed level |
|---|---|---|---|---|
| R08-01 | Decision reason from a matching rule | Decision with one matching rule | Display code, message, and associated rule ID and revision | Integration |
| R08-02 | Multiple reasons | More than one matching rule | Return all reasons in the agreed order | Integration |
| R08-03 | No matching rule | Decision without a match | Defined contractual reason or message without fabricated data | Unit and integration |
| R08-04 | Preserve history after rule changes | Change parameters after a decision | Snapshot and revision of the previous decision remain unchanged | Integration |
| R08-05 | Missing decision | Valid but unknown UUID | Contractual 404 response | API |
| R08-06 | Read permission | No JWT, unauthorized role, authorized role | 401, 403, and successful response respectively | API |
| R08-07 | Missing or boundary data | Empty message, maximum length, over-limit message, and null rule_id | Persisted reasons remain bounded and nullable rule references are represented explicitly | Unit |
| R08-08 | Sensitive data | Payment information in details | Output only data permitted by the agreed policy | Security / API |
| R08-09 | Pagination | Zero, one, and many reasons | Results and ordering follow the pagination contract | Integration, if supported |
