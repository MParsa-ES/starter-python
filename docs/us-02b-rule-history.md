# US-02B: Rule revision history

Manager-only POST, PATCH and audit endpoints use the transactional services in `rules.services`. They validate rule parameters, lock the rule during updates, reject stale revisions and record the actor and before/after snapshots atomically. Existing rules do not receive fabricated history: their first service update records the previous and new state. The `AMOUNT_LIMIT` parameter is `max_amount` and must be an integer between 1 and the signed 64-bit maximum. `BLOCKLIST` currently accepts any object; more specific semantics need team agreement.

The PostgreSQL migration rejects ordinary UPDATE and DELETE statements on history rows. It does not restrict TRUNCATE or a database owner who disables the trigger. Direct ORM, bulk and SQL writes to `RiskRule` bypass service validation and history; production deployment needs separate, restricted database roles and an agreed way to enforce the service boundary. Database-owner privileges are not an audit protection boundary.

The amount is expressed in IRR. Migration 0005 renames the legacy `max_amount_irr` key in current AMOUNT_LIMIT rules, retaining other parameters. If both keys exist with conflicting values, the migration stops for manual resolution. History snapshots and stored idempotent responses are intentionally not rewritten, so historical responses may still contain the old key. New requests must use `max_amount`. This data migration does not reverse the rename when rolled back.

See [API testing](reports/us-02-api-testing.md) and the [test matrix](test-matrices/us-02.md). Run tests from `s4_rsk`, or from the repository root with `python -m pytest -c s4_rsk/pytest.ini s4_rsk`; after new migrations, `--create-db` recreates the **test database**. Use a dedicated PostgreSQL instance and preserve important data. The subprocess test sets its working directory to `s4_rsk` so its relative `manage.py` path works from either directory.

## RSK-31 progress

Daily limits include posted ledger events and quota reservations keyed by S3
transaction ID. A database lock serializes assessments and manual approvals for
the same account. The quota worker polls S3 every 60 seconds by default with a
small jitter: SETTLED converts a reservation to daily consumption while FAILED,
RISK_REJECTED and HOLD_FAILED release it. The reservation's original business
day is retained; S3 `updated_at` is not a settlement timestamp. Unknown statuses,
REVERSED, COMPENSATING, timeouts and invalid responses preserve the reservation.
Pending reservations remain counted across days. Ledger events with the same
reference ID are not counted twice.

The 60-second interval is an S4 operational policy, not an S3 SLA. Set
`S3_QUOTA_POLL_INTERVAL_SECONDS` and `S3_QUOTA_POLL_JITTER_SECONDS` when needed.
The status endpoint is currently unauthenticated in S3's contract and must be
network-restricted before production. Reliable historical ledger ingestion
remains necessary for transfers that did not pass through the reservation
mechanism. REVERSED preserves the original daily consumption; any net-exposure
adjustment requires a verified S2 reversal event.

- Optional `max_daily_amount` and `max_daily_count` must be positive signed 64-bit integers; a configured `decision` must be `REVIEW` or `REJECT`. `max_daily_amount` is an independent risk threshold and always produces `REVIEW`, even when the rule specifies `REJECT`. An operator may approve that review; other applicable rules still apply. S1 owns the account's `source.limit` and S3 enforces that limit based on its UTC-day calculation. S4's velocity data and reservations have different semantics and are not a substitute for S3's calculation. S3 has reported that concurrent requests with different idempotency keys are not yet serialized per account.
- When an enabled daily limit cannot be evaluated because no ledger client is configured, the engine returns `REVIEW` with `LEDGER_UNAVAILABLE` instead of silently approving it. The existing assessment API exposes the reason and rule snapshot to consumers.
- The `/rules` frontend supports manager token authentication, listing and pagination, creating and editing rules with optimistic revision checks, and paginated audit history. The token remains in component memory. Production nginx proxies `/api/` to the backend. Integers outside JavaScript's safe range cannot be edited through this UI; use the API instead.
- PostgreSQL-backed tests exercise management and assessment integration; frontend component tests cover editing, validation, and API errors. The ledger service must be configured for daily limits; its provider contract and deployment credentials remain a cross-team dependency.
