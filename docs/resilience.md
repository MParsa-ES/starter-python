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

S4's required durable `ledger.EntryPosted` consumer and persistent velocity
counter are not implemented yet. The proposed complete-data rule is explicit
and testable: data is incomplete during the first 10 minutes after the durable
consumer queue is first declared, or while the queue has unprocessed messages.
The queue creation timestamp and counters must be stored in S4's database.
Debit totals/counts must use each entry's `occurred_at` in the Tehran business
day, not message arrival time. Process each `event_id` once in a database
transaction, update the counter, commit, and only then acknowledge RabbitMQ.
Repeated delivery must not increment the counter again.

While the event-derived data is incomplete, S4 should still evaluate every
independent rule. If no rule produces DENY, it should persist and return a
successful `REVIEW` assessment with reason `VELOCITY_DATA_INCOMPLETE`. A rule
that independently produces DENY takes precedence. If S2 history retrieval
fails after retry, S4 similarly returns successful `REVIEW` with
`LEDGER_UNAVAILABLE`, unless an independent rule denies the request. S4 returns
HTTP 503 only when S4 itself cannot decide or persist the result, such as its
own database being unavailable; a caller deadline may surface as HTTP 504.

The sample `EntryPosted` envelope indicates the event fields S4 needs:
`event_id`, `occurred_at`, and `data.lines[]` entries with `account_id`,
`direction`, `amount.amount`, and `amount.currency`. This is a proposed mapping
from the provided example, not an agreed S2 contract. Confirm field names and
semantics with S2 before implementing the consumer. The producer has not yet
implemented the event, according to the team's update.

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
