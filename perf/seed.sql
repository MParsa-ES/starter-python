-- Session 11 seed for S4-RSK (RSK-NFR-01):
-- 1,000,000 past TRANSFER_INTERNAL debits across 10,000 accounts over the last 30 days.
-- Repeatable via setseed(0.42), ends with ANALYZE.
--
-- Usage:
--   docker compose exec -T s4-rsk-db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < perf/seed.sql

SELECT setseed(0.42);

TRUNCATE rsk_velocity_debit_lines, rsk_velocity_ledger_entries;

INSERT INTO rsk_velocity_ledger_entries (
    entry_id,
    entry_type,
    occurred_at,
    reverses_entry_id,
    counts_toward_velocity
)
SELECT
    ('00000000-0000-7000-9000-' || lpad(g::text, 12, '0'))::uuid,
    'TRANSFER_INTERNAL',
    now() - random() * interval '30 days',
    NULL,
    TRUE
FROM generate_series(1, 1000000) g;

INSERT INTO rsk_velocity_debit_lines (
    entry_id,
    line_number,
    account_id,
    amount
)
SELECT
    ('00000000-0000-7000-9000-' || lpad(g::text, 12, '0'))::uuid,
    0,
    ('00000000-0000-7000-8000-' || lpad((g % 10000)::text, 12, '0'))::uuid,
    (random() * 5000000)::bigint + 1000
FROM generate_series(1, 1000000) g;

-- Ensure velocity_data_is_complete() evaluates to True immediately during benchmarks
-- (the running consumer keeps last_heartbeat_at fresh every 5 seconds).
INSERT INTO rsk_velocity_consumer_state (
    consumer,
    queue_created_at,
    pending_messages,
    dead_letter_messages,
    broker_connected,
    last_heartbeat_at
)
VALUES (
    'risk.velocity-counters',
    now() - interval '1 hour',
    0,
    0,
    TRUE,
    now()
)
ON CONFLICT (consumer) DO UPDATE
   SET queue_created_at = now() - interval '1 hour',
       pending_messages = 0,
       dead_letter_messages = 0,
       broker_connected = TRUE,
       last_heartbeat_at = now();

-- Ensure at least one active AMOUNT_LIMIT rule with daily velocity thresholds exists.
INSERT INTO rules_riskrule (
    id,
    name,
    type,
    parameters,
    enabled,
    effective_at,
    revision,
    created_at,
    updated_at
)
VALUES (
    '00000000-0000-7000-7000-000000000001'::uuid,
    'Perf daily velocity rule',
    'AMOUNT_LIMIT',
    '{"max_amount": 50000000, "max_daily_amount": 500000000, "max_daily_count": 5, "decision": "REVIEW"}'::jsonb,
    TRUE,
    now() - interval '1 day',
    1,
    now(),
    now()
)
ON CONFLICT (id) DO NOTHING;

ANALYZE;