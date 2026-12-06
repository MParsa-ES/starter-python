# Session 09 report — S4-RSK (implementation status)

## 1. Communication policy

See [the S4 resilience policy](../resilience.md). S4 reads recent debit history from S2-LDG with a 500 ms per-attempt default timeout and up to three attempts per page. If the call remains unavailable, the assessment can still succeed with `REVIEW` / `LEDGER_UNAVAILABLE`; an independent DENY takes precedence. This is distinct from HTTP 503/504, which describes S4 being unable to decide or persist its own result (or a caller deadline expiring).

## 2. Idempotency

The assessment endpoint accepts `Idempotency-Key`. S4 stores the key, caller, request fingerprint, and response in `rsk_assessment_create_requests` in the same database transaction as the assessment. The database uniqueness constraint and locking prevent a repeated key from creating a second assessment. The same caller and same payload replay the stored response; reuse by a different caller or with a different payload returns 409 `IDEMPOTENCY_KEY_REUSED`. The current implementation has no retention cleanup, so records are kept indefinitely. The codebase has tests for initial creation, replay, conflict, and concurrent use; no new test run is claimed in this report.

## 3. Timeout and retry

S2-LDG history is a read-only GET. `LEDGER_TIMEOUT_MS` defaults to 500 ms per attempt. Timeout, network errors, 429, 502, 503, and 504 receive up to three attempts with exponential jitter; other 4xx responses are not retried. Focused tests cover retry exhaustion for 503 and single-attempt handling for 400. The timeout applies to each page request, and there is not yet an overall deadline for the whole paginated call.

## 4. `EntryPosted` event

The required durable consumer, processed-event deduplication, and database-backed velocity counter are not implemented. The sample event suggests that debit lines carry `account_id`, `direction`, `amount.amount`, and `amount.currency`; S2 must confirm the exact contract fields before implementation. The proposed completeness rule is REVIEW for the first 10 minutes after the durable queue is initially created and whenever it has pending messages. Counters must be keyed by the Tehran business-day window using `occurred_at`, not message arrival time. The consumer must commit the event ID and counter update before acknowledging the message. While data is incomplete, return successful `REVIEW` / `VELOCITY_DATA_INCOMPLETE` unless an independent rule yields DENY.

## 5. Fault-injection scenarios and observations

These scenarios remain to be executed. Do not fill the observation fields with expected results; capture actual responses and logs, including `X-Correlation-ID`, when running them.

### Scenario 1: S2-LDG unavailable

- **Run:** Start S4 and its database, point `NEIGHBOR_BASE_URL` to a stopped S2 service or closed test port, and submit a valid assessment that uses daily-history rules.
- **Expected:** The ledger client makes at most three attempts per page. If S4's database remains available, it persists a successful `REVIEW` / `LEDGER_UNAVAILABLE`; an independent DENY still wins.
- **Observed HTTP response and correlation-ID logs:** Not run yet.
- **Correction:** Not applicable until the scenario is run.

### Scenario 2: S4 unavailable

- **Run:** Stop the S4 service and submit the same valid assessment request.
- **Expected:** The caller cannot receive a decision from S4; the service or gateway returns an availability error. No successful assessment should be reported as persisted.
- **Observed HTTP response and correlation-ID logs:** Not run yet.
- **Correction:** Not applicable until the scenario is run.

## 6. Delivery status

This is a truthful progress report, not evidence that the full exercise is complete. Remaining implementation and evidence: durable RabbitMQ consumer and counter, queue completeness state, S2 agreement on `EntryPosted` fields, end-to-end deadline, outage/duplicate-delivery scenarios, and deployment/release verification. No real event payload from S2 is available because the producer is not implemented yet.
