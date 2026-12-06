# Session 09 — S4-RSK (incomplete)

The current communication policy and known gaps are in [resilience.md](../resilience.md).

The existing assessment endpoint stores an idempotency key, caller, request
fingerprint and response in `rsk_assessment_create_requests` in the same
database transaction as the assessment. There is currently no cleanup, so the
records are retained indefinitely. A unique key and `get_or_create`, followed by
`select_for_update` for an existing record, serialize concurrent uses; identical
requests replay the response and different bodies receive 409
`IDEMPOTENCY_KEY_REUSED`. Existing tests cover first request, replay, conflict,
and concurrent requests; all five passed against a separate PostgreSQL test
container during this session.

The ledger client's retry behavior has focused automated tests: a 503 response
is attempted three times and a 400 response is attempted once. The current
assessment path treats unavailable ledger history as unknown and persists a
`REVIEW` decision instead of assuming approval. Manual review can resolve that
decision; there is currently no automatic reconciliation of ledger history.

The two required Compose fault scenarios and the manual RabbitMQ duplicate
delivery exercise have not been run. No real event JSON or observed HTTP/log
output is available yet. `EntryPosted` consumption, its idempotent counter,
the assessment form, the end-to-end timeout budget and the platform release
remain to be completed. Do not submit this report as a completed exercise.
