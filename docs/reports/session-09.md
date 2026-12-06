# Session 09 report — S4-RSK

## 1. Communication policy

See [the S4 resilience policy](../resilience.md). S4 reads recent debit history from S2-LDG with a 500 ms per-attempt default timeout and up to three attempts per page. If the call remains unavailable, the assessment can still succeed with `REVIEW` / `LEDGER_UNAVAILABLE`; an independent DENY takes precedence. This is distinct from HTTP 503/504, which describes S4 being unable to decide or persist its own result (or a caller deadline expiring).

## 2. Idempotency

The assessment endpoint accepts `Idempotency-Key`. S4 stores the key, caller, request fingerprint, and response in `rsk_assessment_create_requests` in the same database transaction as the assessment. The database uniqueness constraint and locking prevent a repeated key from creating a second assessment. The same caller and same payload replay the stored response; reuse by a different caller or with a different payload returns 409 `IDEMPOTENCY_KEY_REUSED`. The current implementation has no retention cleanup, so records are kept indefinitely.

## 3. Timeout and retry

S2-LDG history is a read-only GET. `LEDGER_TIMEOUT_MS` defaults to 500 ms per attempt. Timeout, network errors, 429, 502, 503, and 504 receive up to three attempts with exponential jitter; other 4xx responses are not retried. Focused tests cover retry exhaustion for 503 and single-attempt handling for 400. The timeout applies to each page request, and there is not yet an overall deadline for the whole paginated call.

## 4. `EntryPosted` event

S4 implements a RabbitMQ consumer bound to durable topic exchange `labbank.events`, routing key `ledger.EntryPosted`, and durable queue `risk.velocity-counters`. It reads connection settings from `RABBITMQ_URL`. A migration adds a durable inbox keyed by `event_id`, persisted entry/debit facts, and consumer completeness state. The event ID and entry facts commit in one database transaction; RabbitMQ is ACKed only after commit. Repeated delivery with the same `event_id` is ignored. Invalid messages go to `risk.velocity-counters.dlq`.

S2 confirmed the `data` fields `entry_id`, `entry_number`, `entry_type`, `reference_id`, `posted_at`, `reverses_entry_id`, `currency`, and `lines[]` with scalar `amount`. S2 also confirmed `aggregate_id = entry_id`, `occurred_at = posted_at` in UTC, and the entry types to count: only `DEBIT` lines of `TRANSFER_INTERNAL` and `TRANSFER_EXTERNAL`. `OPENING_BALANCE`, `ADJUSTMENT`, and `REVERSAL` are not counted independently.

For a full `REVERSAL`, S4 removes the original entry's debit amount and count from the original event's `occurred_at` day. The reversal document itself is not counted. A reversal received before its original is stored and applied when the original arrives. S2 confirmed partial reversals are not supported in this contract. S2's Outbox producer and the shared broker URL are not yet available, so joint delivery has not been verified.

Velocity data is incomplete for the first 10 minutes after S4 first declares the durable queue and whenever the queue has pending messages, the dead-letter queue contains rejected events, or the broker heartbeat has been missing for over 30 seconds. In that state a daily velocity rule yields successful `REVIEW` / `VELOCITY_DATA_INCOMPLETE`, unless an independent rule yields DENY.

## 5. Fault-injection scenarios and observations

The scenarios below remain to be executed. Capture actual responses and logs, including `X-Correlation-ID`; the expected results are not observations.

### Scenario 1: S2-LDG unavailable

- **Run:** In Docker, set `NEIGHBOR_BASE_URL=http://127.0.0.1:65534` for the request and POST a valid assessment with a daily-velocity rule.
- **Expected:** The ledger client makes at most three attempts. If S4's database remains available, it persists successful `REVIEW`; an independent DENY still wins.
- **Observed:** The automated Docker API test with a fresh PostgreSQL test database returned HTTP 201, decision `REVIEW`, with `LEDGER_UNAVAILABLE` and `VELOCITY_DATA_INCOMPLETE`. A separate probe logged three `ConnectError` attempts with correlation ID `session09-db-schema-mismatch`; its save failed because the pre-existing Compose database has an old schema, and S4 returned 503 `SERVICE_UNAVAILABLE` after the database-error mapping was added.
- **Correction:** S4 now returns the specified RFC 9457 503 when its database error prevents persisting an assessment. The closed-S2 path with a current schema is covered by an automated Docker test.

### Scenario 2: S4 unavailable

- **Run:** Stop the S4 container and request `http://localhost:8084/health`, then start S4 again.
- **Expected:** The caller cannot receive a decision from S4; the service or gateway returns an availability error. No successful assessment should be reported as persisted.
- **Observed:** The health request failed with a connection-refused error while S4 was stopped. The S4 container restarted and returned to healthy status.
- **Correction:** Not applicable; the observed behavior matched the expectation.

### Scenario 3: duplicate delivery and RabbitMQ outage

- **Run:** Point S2 and S4 to the same RabbitMQ broker, post a ledger entry, replay its event, then stop RabbitMQ, post another entry, and restart RabbitMQ.
- **Expected:** The first event changes S4 velocity history once; its duplicate has no additional effect. While RabbitMQ is stopped, S2 commits its entry and Outbox row; after restart, the publisher delivers the event and S4 processes it once.
- **Observed response, database state, and correlation-ID logs:** Not run; S2's Outbox producer and shared broker are pending.
- **Correction:** Not applicable until the shared scenario is run.

## 6. Delivery status

The backend suite passed in Docker: **251 passed, 3 skipped**. The skipped tests are optional live-neighbour contract checks; `NEIGHBOR_BASE_URL` was not set. `manage.py check` reported no issues, `makemigrations --check --dry-run` reported no model changes, and Ruff passed on the changed Python files. The test suite used a fresh PostgreSQL test database and applied migration `0004_ledger_event_velocity`.

The full cross-service exercise is not verified yet. The remaining items are the shared broker URL, S2 Outbox implementation, a real `EntryPosted` delivery, the joint duplicate-delivery/RabbitMQ outage test, and the end-to-end timeout budget.

**Local database note:** The pre-existing Compose database volume has a legacy `risk_assessments` schema (`source_iban`/`destination_iban`, without current account fields), even though Django records migrations `0001` through `0004` as applied. The fresh test database matches the current models, but the persistent local database does not. It was not reset or rewritten because it may contain existing data. Use a backed-up, correctly migrated database before demonstrating assessment persistence from that existing volume; S4 now returns 503 if a database error prevents saving a decision.
