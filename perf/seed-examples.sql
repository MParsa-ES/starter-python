-- Session 11: examples of repeatable bulk data with generate_series. Copy the part for your team into
-- perf/seed.sql in your repo and change table and column names to yours. Run it with:
--
--   docker compose exec -T db psql -U <user> <database> < perf/seed.sql
--
-- Rules: the same file always gives the same data (setseed), it starts from a known state (TRUNCATE
-- only the tables it fills), it ends with ANALYZE, and it writes the ids k6 needs (step at the end).
-- One million rows load in about 6 seconds on a laptop; inserting row by row through the API takes hours.

SELECT setseed(0.42);

-- ---------------------------------------------------------------------------------------------
-- S1: 100,000 customers and 200,000 accounts (ACC-NFR-01: GET /accounts/{id}, p95 < 100 ms at 50 req/s)
-- TRUNCATE accounts, customers CASCADE;
-- INSERT INTO customers (id, national_id, full_name, created_at)
-- SELECT ('00000000-0000-7000-8001-' || lpad(g::text, 12, '0'))::uuid, lpad(g::text, 10, '0'),
--        'Customer ' || g, now() - random() * interval '700 days'
-- FROM generate_series(1, 100000) g;
-- INSERT INTO accounts (id, customer_id, iban, currency, status, created_at)
-- SELECT gen_random_uuid(),
--        ('00000000-0000-7000-8001-' || lpad((g % 100000 + 1)::text, 12, '0'))::uuid,   -- two accounts per customer
--        'IR' || lpad((g % 100)::text, 2, '0') || '099' || lpad(g::text, 19, '0'),        -- IR + 24 digits, bank 099 (GEN-13)
--        'IRR', CASE WHEN random() < 0.95 THEN 'ACTIVE' ELSE 'FROZEN' END, now() - random() * interval '700 days'
-- FROM generate_series(1, 200000) g;
--     (The two check digits are not real mod-97 values; fine for a read test.)

-- ---------------------------------------------------------------------------------------------
-- S2: 1,000,000 entry lines over 2,000 accounts and 90 days (LDG-NFR-03: last 100 rows, p95 < 200 ms)
--     About 500 lines per account, so "the last 100" really needs ORDER BY ... LIMIT.
-- TRUNCATE entry_lines;
-- INSERT INTO entry_lines (id, entry_id, account_id, direction, amount, posted_at)
-- SELECT gen_random_uuid(), gen_random_uuid(),
--        ('00000000-0000-7000-8000-' || lpad((g % 2000)::text, 12, '0'))::uuid,
--        CASE WHEN g % 2 = 0 THEN 'DEBIT' ELSE 'CREDIT' END,
--        (random() * 5000000)::bigint + 1000,
--        timestamptz '2026-12-01 00:00+00' - random() * interval '90 days'
-- FROM generate_series(1, 1000000) g;
--     (Balanced double entries are not needed for a read test. If your service keeps a balance table,
--      fill it with one row per account too.)

-- ---------------------------------------------------------------------------------------------
-- S3: 500,000 past transfers from 1,000 accounts, so the daily-limit sum and the history queries
--     have real data under them (PAY-NFR-01). Neighbours are the stub (stub/s3-neighbours.json).
-- TRUNCATE transfers CASCADE;
-- INSERT INTO transfers (id, from_account_id, to_iban, amount, currency, status, created_at, updated_at)
-- SELECT gen_random_uuid(),
--        ('00000000-0000-7000-8000-' || lpad((g % 1000)::text, 12, '0'))::uuid,
--        'IR540990000000000000000001', (random() * 900000)::bigint * 1000 + 1000, 'IRR', 'COMPLETED', ts, ts
-- FROM generate_series(1, 500000) g,
--      LATERAL (SELECT now() - random() * interval '60 days' AS ts) t;

-- ---------------------------------------------------------------------------------------------
-- S4: 1,000,000 past withdrawals for the velocity rule over 10,000 accounts in the last 30 days
--     (RSK-NFR-01: POST /assessments, p95 < 200 ms at 50 req/s). Use the table your velocity rule reads.
-- TRUNCATE velocity_events;
-- INSERT INTO velocity_events (id, account_id, amount, occurred_at)
-- SELECT gen_random_uuid(),
--        ('00000000-0000-7000-8000-' || lpad((g % 10000)::text, 12, '0'))::uuid,
--        (random() * 5000000)::bigint + 1000,
--        now() - random() * interval '30 days'
-- FROM generate_series(1, 1000000) g;

-- ---------------------------------------------------------------------------------------------
-- S5: 1,000,000 clearing instructions over 20 days, 50,000 per day
--     (course target: GET /settlement-reports?date= for one day in under 5 s)
-- TRUNCATE clearing_instructions CASCADE;
-- INSERT INTO clearing_instructions (id, transfer_id, amount, currency, status, created_at, settled_at)
-- SELECT gen_random_uuid(), gen_random_uuid(), (random() * 900000)::bigint * 1000 + 1000, 'IRR',
--        CASE WHEN random() < 0.97 THEN 'SETTLED' ELSE 'REJECTED' END, ts, ts + interval '2 minutes'
-- FROM generate_series(0, 999999) g,
--      LATERAL (SELECT timestamptz '2026-11-12 00:00+03:30' + (g / 50000) * interval '1 day'
--                      + random() * interval '1 day' AS ts) t;

-- ---------------------------------------------------------------------------------------------
-- S6: the 100,000 transfers live in the stub (stub/gen_s6_data.py), not in your database.
--     Your own tables (exceptions, runs) start empty: TRUNCATE them before every measured run.

ANALYZE;

-- ---------------------------------------------------------------------------------------------
-- ids for k6: run this separately and save the output in perf/data/ids.txt
--   docker compose exec -T db psql -U <user> <database> -At \
--     -c "SELECT id FROM accounts ORDER BY random() LIMIT 5000" > perf/data/ids.txt
-- S5 needs dates instead of ids:  printf '2026-11-20\n2026-11-21\n2026-11-22\n' > perf/data/dates.txt
