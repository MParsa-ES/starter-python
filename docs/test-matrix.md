# Risk dashboard test matrix (US-03)

| Test ID | Scenario | Path | Category | Coverage | Corresponding test / reason for missing coverage |
|---|---|---|---|---|---|
| `TC-001` | Retrieve statistics for a valid range (`start` < `end`) and calculate decisions correctly | Happy path | Backend (unit) | Covered | `test_valid_range_returns_statistics`, `test_valid_range_is_accepted` |
| `TC-002` | Fill decision types missing from database results with zero | Happy path | Backend (unit) | Covered | `test_missing_decision_types_are_filled_with_zero` |
| `TC-003` | Request a reversed range (`start` > `end`); return 400 | Edge case | Backend (unit) | Covered | `test_reversed_range_returns_400_problem_details`, `test_reversed_range_is_rejected` |
| `TC-004` | Request statistics with missing required parameters or malformed values; return 400 | Edge case | Backend (unit) | Covered | `test_missing_parameters_return_400`, `test_missing_or_malformed_values_are_rejected` |
| `TC-005` | Request an empty range (`start` == `end`); return zeros | Edge case | Backend (unit) | Covered | `test_empty_range_gives_all_zeros`, `test_start_equal_to_end_is_an_empty_but_valid_range` |
| `TC-006` | Include `X-Correlation-ID` in a successful response | Happy path | Backend (unit) | Covered | `test_response_carries_the_correlation_header` |
| `TC-007` | Count decisions and filter by time range in PostgreSQL | Happy path | Backend (integration) | Covered | `test_count_decisions_by_type_groups_correctly`, `test_count_decisions_by_type_respects_time_range` |
| `TC-008` | Count only OPEN items even when the decision range is empty | Edge case | Backend (integration) | Covered | `test_empty_range_still_counts_only_open_reviews` |
| `TC-009` | Display the dashboard and automatically call the API when the date filter changes | Happy path | Frontend | Partial | `DashboardPage.test.tsx` covers initial load; valid filter changes still need a test. |
| `TC-010` | Clearly display backend validation errors (Problem Details) in the UI | Edge case | Frontend | Partial | `DashboardPage.test.tsx` covers a 403 response and client-side validation, not a backend 400. |
| `TC-011` | Include start and exclude end across adjacent ranges | Edge case | Backend (integration) | Covered | `test_decision_range_includes_start_and_excludes_end` |
| `TC-012` | Require manager membership and verify 401 and 403 response contracts | Access control | Backend (API) | Covered | `test_anonymous_request_returns_401`, `test_non_manager_returns_403` |
| `TC-013` | Verify manager responses against OpenAPI (200 and 400) | Contract | Backend (API) | Covered | `test_valid_range_returns_statistics`, `test_reversed_range_returns_400_problem_details` |
