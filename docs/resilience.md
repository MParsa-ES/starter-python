# S4-RSK communication and resilience (session 09)

## Synchronous calls (HTTP)

| # | Destination and operation | Timeout | Retry | Idempotency | Final failure behavior | Implementation and tests |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | S2-LDG `GET /api/v1/accounts/{account_id}/entries` (recent DEBIT history) | `LEDGER_TIMEOUT_MS`, default 500 ms per HTTP attempt | Up to 3 attempts per page for timeout, network failure, 429, 502, 503, or 504. Exponential jitter: 0-100 ms then 0-200 ms. Other HTTP errors are not retried. | Read-only GET; retry does not create a ledger entry. | After retry exhaustion or malformed history, S4 persists a successful `REVIEW` assessment with reason `LEDGER_UNAVAILABLE`. For a 404 it uses `ACCOUNT_NOT_FOUND`. A matching rule that yields `REJECT` retains higher severity than this REVIEW. A failed S2 call alone is not an S4 HTTP 503/504. | `s4_rsk/integrations/ledger_client.py`; `s4_rsk/integrations/test_ledger_retry.py`, `test_ledger_client_stub.py`; assessment integration tests. |
| 2 | S1 account age / verification | Not implemented; no such call is currently made by S4. | N/A | N/A | N/A | No client or test. |

The timeout is applied to each request, not to the complete paginated operation.
There is currently no whole-operation deadline, so the caller must impose an
end-to-end deadline. The client reads up to 10 pages, with up to 3 attempts per
page.

## Events and completeness

S4 consumes `ledger.EntryPosted` from durable queue `risk.velocity-counters`,
bound to durable topic exchange `labbank.events` with routing key
`ledger.EntryPosted`. The consumer uses `RABBITMQ_URL`. It records the envelope
`event_id` and entry/debit facts in one database transaction, then ACKs the
RabbitMQ delivery. Repeated delivery with the same `event_id` does not insert or
count the entry twice. Malformed messages are rejected to the durable DLQ
`risk.velocity-counters.dlq`.

The complete-data rule is explicit and testable: data is incomplete during the
first 10 minutes after S4 first declares the durable queue, or while the queue
has unprocessed messages, the dead-letter queue contains rejected events, or
the broker heartbeat has been missing for more than 30 seconds. The queue
initialization time, broker heartbeat, and pending-message state are stored in
S4's database. Debit totals/counts use each event's
`occurred_at` in the Tehran business day, not message arrival time. Current
counted entry types are `TRANSFER_INTERNAL` and `TRANSFER_EXTERNAL`.

While the event-derived data is incomplete, S4 should still evaluate every
independent rule. If no rule produces DENY, it should persist and return a
successful `REVIEW` assessment with reason `VELOCITY_DATA_INCOMPLETE`. A rule
that independently produces DENY takes precedence. If S2 history retrieval
fails after retry, S4 similarly returns successful `REVIEW` with
`LEDGER_UNAVAILABLE`, unless an independent rule denies the request. S4 returns
HTTP 503 only when S4 itself cannot decide or persist the result, such as its
own database being unavailable; a caller deadline may surface as HTTP 504.

S2 confirmed the envelope and `data` field names: `entry_id`, `entry_number`,
`entry_type`, `reference_id`, `posted_at`, `reverses_entry_id`, `currency`, and
`lines[]` with scalar `amount`. `aggregate_id` equals `entry_id`, and envelope
`occurred_at` equals the UTC `posted_at` time. S4 validates both equalities.
`TRANSFER_INTERNAL` and `TRANSFER_EXTERNAL` count only their `DEBIT` lines;
`OPENING_BALANCE`, `ADJUSTMENT`, and `REVERSAL` are not counted independently.
For a full `REVERSAL`, S4 excludes the original entry's debit amount and count
from the original `occurred_at` day. It also stores a reversal that arrives
before its original, so the original remains excluded when it later arrives.
S2 confirmed partial reversals are not supported in this contract. The shared
broker URL is still pending before joint verification.

## Neighbour outage behavior

| Neighbour | What continues | What is unavailable | Result |
| --- | --- | --- | --- |
| S2-LDG | S4 evaluates other rules and records a safe assessment if S4's own database works. | Daily history-based rules cannot make a positive decision from missing history. | HTTP success with `REVIEW` / `LEDGER_UNAVAILABLE`; any independent DENY wins. |
| S1 account | Current S4 flow does not call S1. | Account age and verification checks are not part of this implementation. | No S1-derived decision is made. |
| S4 database | Nothing requiring a durable assessment can be guaranteed. | S4 cannot persist its decision, reasons, history, or idempotency response. | Service-level 503; never represent a failed persistence as a successful assessment. |

## Fault injection status

Automated client tests cover transient retry exhaustion and non-retry of a 400.
Compose-based dependency outage, delayed-neighbour behavior, durable queue
recovery, and duplicate `EntryPosted` delivery have not yet been run. Record
actual HTTP responses and correlation-ID logs in `docs/reports/session-09.md`
after those scenarios are executed.
