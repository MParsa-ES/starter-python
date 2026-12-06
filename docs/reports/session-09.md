# Session 09 report — S4-RSK

## 1. Communication policy

See [the S4 resilience policy](../resilience.md). S4 reads recent debit history from S2-LDG with a 500 ms per-attempt default timeout and up to three attempts per page. If the call remains unavailable, the assessment can still succeed with `REVIEW` / `LEDGER_UNAVAILABLE`; an independent DENY takes precedence. This is distinct from HTTP 503/504, which describes S4 being unable to decide or persist its own result (or a caller deadline expiring).

## 2. Idempotency

The assessment endpoint accepts `Idempotency-Key`. S4 stores the key, caller, request fingerprint, and response in `rsk_assessment_create_requests` in the same database transaction as the assessment. The database uniqueness constraint and locking prevent a repeated key from creating a second assessment. The same caller and same payload replay the stored response; reuse by a different caller or with a different payload returns 409 `IDEMPOTENCY_KEY_REUSED`. The current implementation has no retention cleanup, so records are kept indefinitely.

## 3. Timeout and retry

S2-LDG history is a read-only GET. `LEDGER_TIMEOUT_MS` defaults to 500 ms per attempt. Timeout, network errors, 429, 502, 503, and 504 receive up to three attempts with exponential jitter; other 4xx responses are not retried. Focused tests cover retry exhaustion for 503 and single-attempt handling for 400. The timeout applies to each page request, and there is not yet an overall deadline for the whole paginated call.

## 4. `EntryPosted` event

S4 implements a RabbitMQ consumer bound to durable topic exchange `labbank.events`, routing key `ledger.EntryPosted`, and durable queue `risk.velocity-counters`. It reads connection settings from `RABBITMQ_URL`. A migration adds a durable inbox keyed by `event_id`, persisted entry/debit facts, and consumer completeness state. The event ID and entry facts commit in one database transaction; RabbitMQ is ACKed only after commit. Repeated delivery with the same `event_id` is ignored. Invalid messages go to `risk.velocity-counters.dlq`.

S4 accepts S2's proposed `data` fields: `entry_id`, `entry_number`, `entry_type`, `reference_id`, `posted_at`, `reverses_entry_id`, `currency`, and `lines[]` containing scalar `amount`. Velocity uses the envelope `occurred_at` in the Tehran business-day window. S4 currently counts `TRANSFER_INTERNAL` and `TRANSFER_EXTERNAL`. Its proposed full-reversal policy excludes the original entry from count and amount and does not count the reversal document. S2 must confirm full-reversal semantics and exact transfer `entry_type` values. S2's Outbox producer and the shared broker URL are not yet available, so joint delivery has not been verified.

Velocity data is incomplete for the first 10 minutes after S4 first declares the durable queue and whenever the queue has pending messages, the dead-letter queue contains rejected events, or the broker heartbeat has been missing for over 30 seconds. In that state a daily velocity rule yields successful `REVIEW` / `VELOCITY_DATA_INCOMPLETE`, unless an independent rule yields DENY.

## 5. Fault-injection scenarios and observations

The scenarios below remain to be executed. Capture actual responses and logs, including `X-Correlation-ID`; the expected results are not observations.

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

### Scenario 3: duplicate delivery and RabbitMQ outage

- **Run:** Point S2 and S4 to the same RabbitMQ broker, post a ledger entry, replay its event, then stop RabbitMQ, post another entry, and restart RabbitMQ.
- **Expected:** The first event changes S4 velocity history once; its duplicate has no additional effect. While RabbitMQ is stopped, S2 commits its entry and Outbox row; after restart, the publisher delivers the event and S4 processes it once.
- **Observed response, database state, and correlation-ID logs:** Not run; S2's Outbox producer and shared broker are pending.
- **Correction:** Not applicable until the shared scenario is run.

## 6. Delivery status

S4's consumer implementation and report are prepared, but the full exercise is not verified. Remaining items are S2 confirmation of full versus partial reversal semantics and exact transfer type values, the shared broker URL, S2 Outbox implementation, the joint broker outage/duplicate-delivery scenario, dependency outage scenarios, and an end-to-end timeout budget. Django is not installed in the current environment, so migration generation and application tests could not run; the migration is included but must be verified in the project environment. No actual event from S2 has been observed.
