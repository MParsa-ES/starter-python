# Performance — Risk and Fraud Service (`S4-RSK`)

> All numbers come from `perf/run.sh` across three runs on local Compose with fixed resource limits; medians are reported and all raw `perf/results/*.json` files are committed.

## 1. Requirement and Test Conditions

| Item | Value |
|---|---|
| Requirement (ID & text) | `RSK-NFR-01`: Assessment response time at the 95th percentile under 200 ms |
| Endpoint | `POST /api/v1/risk-assessments` |
| Request rate & duration | 50 req/s (`RATE=50`), 3 minutes measured after a 30-second warm-up, with `COOL_DOWN=90` seconds between runs |
| k6 threshold | `p(95)<200` (`P95_MS=200`) |
| Data volume | `1,000,000` rows in `rsk_velocity_ledger_entries` and `1,000,000` rows in `rsk_velocity_debit_lines` across `10,000` accounts over the last 30 days + 1 active `AMOUNT_LIMIT` rule with a daily velocity limit (`perf/seed.sql`) |
| Resources | `s4-rsk`: `cpus: "2"`, `mem_limit: 1g`; `s4-rsk-db`: `cpus: "2"`, `mem_limit: 1g` (`shared_preload_libraries=pg_stat_statements`) |
| Machine | VM `Linux 7.0.0-48-generic x86_64` (8 vCPU, 16 GB RAM) on host `Intel Core i5-12400` with 32 GB RAM |
| Neighbors | None (the S2-LDG HTTP URL is not intended to be set in the test environment; velocity history is read from local `EntryPosted` tables — see Section 4 for the `.env` finding) |
| Run command | `COOL_DOWN=90 AUTH_USER=s3-service AUTH_PASS=pass bash perf/run.sh k6/post.js 3 -e NAME=baseline -e BASE_URL=http://s4-rsk:8084/api/v1 -e PATH_TEMPLATE=/risk-assessments -e BODY=data/body.json -e IDS=data/ids.txt -e RATE=50 -e P95_MS=200` |

## 2. Baseline (Before Any Change)

| Metric | Run 1 | Run 2 | Run 3 | Median |
|---|---:|---:|---:|---:|
| p50 (ms) | 49803.7 | 52919.4 | 51773.9 | 51773.9 |
| p95 (ms) | 60000.6 | 60000.8 | 60000.3 | 60000.6 |
| p99 (ms) | 60001.0 | 60001.0 | 60000.9 | 60001.0 |
| Throughput (req/s) | 11.0 | 9.7 | 10.4 | 10.4 |
| Error rate | 15.26% | 25.74% | 9.43% | 15.26% |
| `dropped_iterations` | 6859 | 7052 | 7003 | 7003 |

Note: Even in the initial short dry run (`dryrun`, `5 req/s`, `WARMUP=5s`, `DURATION=10s`) with `0.00%` errors and `dropped=0`, latency reached `p50=290.7 ms` and `p95=412.7 ms`. The service therefore exceeded the 200 ms budget before reaching `50 req/s`, saturated around ~10 req/s at `RATE=50`, and hit k6's default 60-second request timeout. On the Grafana dashboard, server `5xx` errors stayed at `0%`; gaps/drops in the graphs at peak load came from worker saturation causing delayed/timed-out metric scrapes (exact latency figures come from k6).

Raw result files: `perf/results/baseline-20261218-135734.json`, `perf/results/baseline-20261218-140305.json`, `perf/results/baseline-20261218-140836.json`

Grafana dashboard screenshot during baseline: `docs/perf/dashboard-before.png`

## 3. Hypothesis (Before Change, Separate Commit)

- **Where we think the time goes:** Most of the time per `POST /api/v1/risk-assessments` request is likely spent in the `daily_velocity_for_account()` aggregate query against the 1M-row `rsk_velocity_debit_lines` and `rsk_velocity_ledger_entries` tables (plus queueing across 3 synchronous Gunicorn workers waiting on PostgreSQL).
- **Why (evidence from code or data):**
  1. In `s4_rsk/assessments/ledger_events.py`, this function joins on `entry_id`, filters on `occurred_at` (covering roughly 1/30 of the 30-day dataset, ~33k rows for a single day), and runs an `.exclude(entry_id__in=reversed_entry_ids)` subquery against `rsk_velocity_ledger_entries`.
  2. In `s4_rsk/assessments/models.py`, only single-column indexes (`account_id`, `occurred_at`, `reverses_entry_id`) are defined, with no composite or partial indexes (e.g., on `reverses_entry_id WHERE reverses_entry_id IS NOT NULL`, or covering the velocity filter columns).
  3. In the low-rate `5 req/s` dry run (no backlog queue), `p50` was `290.7 ms`. With 3 synchronous Gunicorn workers, the rough theoretical ceiling is `3 * (1000 / 290.7) ≈ 10.3 req/s`, very close to the baseline median throughput (`10.4 req/s`).
  4. As secondary factors, each request also executes `list_active_rules()`, an initial `AssessmentCreateRequest` lookup, the `IsPaymentService` group membership check, and several `INSERT`s (`RiskAssessment`, `DecisionReason`, `DecisionEvent`), though these are likely smaller than querying the 1M-row tables.
- **If this hypothesis is right, Profile and EXPLAIN will show:**
  - In a wall-clock Flame Graph (`py-spy --idle --subprocesses`), waiting on PostgreSQL responses inside `daily_velocity_for_account` should be the widest frame belonging to our code.
  - In `pg_stat_statements`, the `COUNT(DISTINCT ...), SUM(...)` aggregate on `rsk_velocity_debit_lines` should have the highest `total_exec_time` with a `mean_exec_time` in the tens to hundreds of milliseconds (whereas very high `calls` with low time per call would indicate an N+1 elsewhere).
  - In `EXPLAIN (ANALYZE, BUFFERS)`, a `Seq Scan`, `Bitmap Heap Scan`, or expensive `SubPlan` on `rsk_velocity_ledger_entries` or `rsk_velocity_debit_lines` with high buffer counts (`shared hit` / `read`) and `Rows Removed by Filter`.

## 4. Evidence

- **Profile (tool & mode: wall-clock, `py-spy record --idle --subprocesses --duration 30 --pid 1`):** `docs/perf/profile-before.svg` (`14,995` samples, `0` errors; the 3 synchronous Gunicorn workers accounted for `8,997` samples, or `60.0%` of the total SVG).
  - The widest frame belonging to our code is **`assess_ledger_history` (`integrations/ledger_client.py:190`)** with `8,691` samples (**`96.6%` of worker time** / `58.0%` of total SVG):
    - `socket.getaddrinfo` via `LedgerClient.recent_debits` (`line 140`): `5,632` samples (`62.6%` of worker time / `37.6%` of total) — waiting on failed DNS lookups for `s2-ldg` across 3 retry attempts.
    - `time.sleep` retry backoff in `LedgerClient.recent_debits` (`line 159`): `2,891` samples (`32.1%` of worker time / `19.3%` of total).
    - Recreating `httpx.Client` and `ssl.create_default_context()` per call in `LedgerClient.recent_debits` (`line 133`): `116` samples (`1.3%` of worker time / `0.8%` of total).
  - All database persistence work combined (`with_db_retry` in `common/concurrency.py:67`) accounted for only `215` samples (**`2.4%` of worker time** / `1.4%` of total).
- **Live database state (`pg_stat_activity`):** `6` connections `idle` (`ClientRead`) and only `1` `active` during `50 req/s` load — PostgreSQL was largely idle.
- **Environment & persisted-data confirmation:** `S2_LDG_BASE_URL=http://s2-ldg:8082` had been loaded into the container from `s4_rsk/.env` even though no `s2-ldg` container runs in `docker-compose.yaml`. The `rsk_decision_reasons` table contained `14,983` `LEDGER_UNAVAILABLE` rows (and `1,025` `DAILY_VELOCITY_LIMIT_EXCEEDED` rows), forcing every request to `REVIEW` and triggering an extra `INSERT INTO rsk_manual_review_items` per request.
- **`EXPLAIN (ANALYZE, BUFFERS)` for the main query, before change:**
  - For today's Tehran window (Dec 19, after midnight rolled over from the Dec 18 `seed.sql` run), `today_tehran_rows = 0` and the 3rd run took only `0.064 ms` (`shared hit=3`).
  - To test against populated data, the same query was run 3 times against the Dec 18 Tehran window (`22,088` rows). Run 1 (cold, `read=322`) took `1365.196 ms`; Run 2 (warm) took `0.516 ms`. Run 3 (warm) output:

```text
Aggregate  (cost=803.99..804.00 rows=1 width=40) (actual time=0.282..0.283 rows=1 loops=1)
  Buffers: shared hit=506
  ->  Sort  (cost=803.97..803.98 rows=1 width=24) (actual time=0.279..0.279 rows=2 loops=1)
        Sort Key: d.entry_id
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=506
        ->  Nested Loop  (cost=10.06..803.96 rows=1 width=24) (actual time=0.047..0.271 rows=2 loops=1)
              Buffers: shared hit=506
              ->  Bitmap Heap Scan on rsk_velocity_debit_lines d  (cost=9.63..381.59 rows=50 width=24) (actual time=0.038..0.091 rows=100 loops=1)
                    Recheck Cond: (account_id = '00000000-0000-7000-8000-000000000042'::uuid)
                    Filter: (NOT (hashed SubPlan 1))
                    Heap Blocks: exact=100
                    Buffers: shared hit=106
                    ->  Bitmap Index Scan on rsk_velocity_debit_lines_account_id_c3791bd7  (cost=0.00..5.17 rows=100 width=0) (actual time=0.013..0.013 rows=100 loops=1)
                          Index Cond: (account_id = '00000000-0000-7000-8000-000000000042'::uuid)
                          Buffers: shared hit=3
                    SubPlan 1
                      ->  Index Only Scan using rsk_velocity_ledger_entries_reverses_entry_id_0b6a534c on rsk_velocity_ledger_entries u0  (cost=0.42..4.44 rows=1 width=16) (actual time=0.009..0.009 rows=0 loops=1)
                            Index Cond: (reverses_entry_id IS NOT NULL)
                            Heap Fetches: 0
                            Buffers: shared hit=3
              ->  Index Scan using rsk_velocity_ledger_entries_pkey on rsk_velocity_ledger_entries e  (cost=0.42..8.45 rows=1 width=16) (actual time=0.002..0.002 rows=0 loops=100)
                    Index Cond: (entry_id = d.entry_id)
                    Filter: (counts_toward_velocity AND (occurred_at >= '2026-12-17 20:30:00+00'::timestamp with time zone) AND (occurred_at < '2026-12-18 14:00:00+00'::timestamp with time zone))
                    Rows Removed by Filter: 1
                    Buffers: shared hit=400
Planning:
  Buffers: shared hit=20
Planning Time: 0.281 ms
Execution Time: 0.367 ms
```

- **`pg_stat_statements` — top 5 queries by total time** (combined total across `908` requests: `9,199 ms`, or ~`10.1 ms/req`; `daily_velocity_for_account` had `908` calls, `20 ms` total, and `0.022 ms` mean):

| calls | total_ms | mean_ms | Query |
|---:|---:|---:|---|
| 908 | 4463 | 4.915 | `INSERT INTO "risk_assessments" (...)` |
| 908 | 2117 | 2.332 | `INSERT INTO "rsk_manual_review_items" (...)` |
| 908 | 1663 | 1.832 | `INSERT INTO "rsk_decision_events" (...)` |
| 908 | 551 | 0.607 | `INSERT INTO "rsk_decision_reasons" (...)` |
| 908 | 405 | 0.446 | `INSERT INTO rsk_assessment_create_requests (...)` |

- **Was the hypothesis correct? If not, what is the new hypothesis?**
  **No — the initial hypothesis was falsified.** Under the initial baseline conditions, `daily_velocity_for_account()` was not the bottleneck (even on the populated Dec 18 window it executed in `0.367 ms` warm). Instead, `96.6%` of worker time went to synchronous failing HTTP calls to `S2_LDG_BASE_URL=http://s2-ldg:8082` (3 failed DNS lookups, `time.sleep` retry backoffs, and per-request `httpx.Client` instantiation), plus an extra manual review queue `INSERT` (`LEDGER_UNAVAILABLE`).
  **New hypothesis:** Removing the unreachable `s2-ldg` HTTP target in the standalone benchmark environment (clearing `S2_LDG_BASE_URL` via a local Compose override, matching Section 1) should drop latency sharply from ~`290 ms` / `60 s` and push throughput into the tens of requests per second or higher. Re-testing with fresh data covering the current Tehran day will show whether the next bottleneck at `50 req/s` (or higher) is database writes (`INSERT INTO risk_assessments`), the 506 buffer hits in `daily_velocity_for_account()`, or worker count.

---

## Phase 2 — Real Benchmark Without Missing `s2-ldg` and Finding the Breaking Rate (`RATE=200`)

To benchmark the real `EntryPosted` velocity path without modifying `s4_rsk/.env` or staging, `docker-compose.perf.yml` clears `S2_LDG_BASE_URL` and `NEIGHBOR_BASE_URL` for local benchmark runs only, and `perf/seed.sql` was re-run so the current Tehran day contains `19,080` live rows. Checking `rsk_decision_reasons` afterward showed `27,500` `NO_RULE_MATCHED` and `1,240` `DAILY_VELOCITY_LIMIT_EXCEEDED` rows, with zero `LEDGER_UNAVAILABLE` entries.

### `RATE=50` Baseline Without `s2-ldg` (`baseline-no-s2`)

| Metric | Run 1 | Run 2 | Run 3 | Median |
|---|---:|---:|---:|---:|
| p50 (ms) | 12.8 | 12.9 | 12.8 | 12.8 |
| p95 (ms) | 16.5 | 16.6 | 16.5 | 16.5 |
| p99 (ms) | 19.6 | 19.3 | 18.9 | 19.3 |
| Throughput (req/s) | 50.0 | 50.0 | 50.0 | 50.0 |
| Error rate | 0.00% | 0.00% | 0.00% | 0.00% |
| `dropped_iterations` | 0 | 0 | 0 | 0 |

Raw result files: `perf/results/baseline-no-s2-20261219-102106.json`, `perf/results/baseline-no-s2-20261219-102508.json`, `perf/results/baseline-no-s2-20261219-102909.json`

### Doubling and Quadrupling Rate to Find the Breaking Point (30s Probes)

| Rate (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Throughput (req/s) | Error rate | Dropped | Requirement status |
|---|---:|---:|---:|---:|---:|---:|---|
| 100 (2×) | 14.2 | 19.9 | 25.1 | 100.0 | 0.00% | 0 | MET |
| 200 (4×) | 1363.7 | 3001.4 | 3090.6 | 189.9 | 0.00% | 303 | NOT MET |

Highest rate where `p95 < 200 ms` held: **`100 req/s`**. Grafana dashboard screenshot after disabling `s2-ldg`: `docs/perf/dashboard-after-ledger-fix.png`.

### 3-Run Baseline at the Breaking Rate `RATE=200` (`baseline-r200`)

Run command: `COOL_DOWN=30 AUTH_USER=s3-service AUTH_PASS=pass bash perf/run.sh k6/post.js 3 -e NAME=baseline-r200 -e BASE_URL=http://s4-rsk:8084/api/v1 -e PATH_TEMPLATE=/risk-assessments -e BODY=data/body.json -e IDS=data/ids.txt -e RATE=200 -e P95_MS=200`

| Metric | Run 1 | Run 2 | Run 3 | Median |
|---|---:|---:|---:|---:|
| p50 (ms) | 10703.4 | 3915.7 | 4021.7 | 4021.7 |
| p95 (ms) | 14419.2 | 6909.6 | 8421.2 | 8421.2 |
| p99 (ms) | 14848.4 | 7006.2 | 8981.0 | 8981.0 |
| Throughput (req/s) | 169.8 | 193.6 | 192.1 | 192.1 |
| Error rate | 0.00% | 0.00% | 0.00% | 0.00% |
| `dropped_iterations` | 5441 | 1153 | 1428 | 1428 |

Raw result files: `perf/results/baseline-r200-20261219-110135.json`, `perf/results/baseline-r200-20261219-110547.json`, `perf/results/baseline-r200-20261219-110957.json`

Grafana dashboard screenshot during `RATE=200` baseline: `docs/perf/dashboard-before-r200.png`

### Phase 2 Hypothesis (`RATE=200` — Before Profiling and Code Change)

- **Where we think the time goes:** At `200 req/s`, the 3 synchronous Gunicorn workers (`--workers 3`) likely hit their capacity limit because each `POST /api/v1/risk-assessments` request consumes roughly `13–15 ms` of wall-clock time across several SQL round-trips and synchronous database writes (`INSERT`s plus `506` buffer hits in `daily_velocity_for_account()`). Together, those put the rough theoretical ceiling around `3 * (1000 / 14.2) ≈ 211 req/s`, close to the measured median throughput (`192.1 req/s`).
- **Why (evidence from code or data):**
  1. In `s4_rsk/assessments/views.py`, every new request runs a `SELECT` on `AssessmentCreateRequest` outside the transaction, then an `INSERT ... ON CONFLICT` inside the transaction, and a final `UPDATE` on the same row (3 round-trips just for idempotency).
  2. In `s4_rsk/assessments/services.py`, after creating `RiskAssessment`, `DecisionReason`, and `DecisionEvent`, an extra `SELECT` + `prefetch_related("reasons")` re-reads the freshly inserted records.
  3. In `s4_rsk/assessments/services.py` and `s4_rsk/rules/selectors.py`, `velocity_data_is_complete()` and `list_active_rules()` hit PostgreSQL on every request, alongside the `payment_service` group check in `s4_rsk/common/permissions.py`.
  4. In `daily_velocity_for_account()` (`s4_rsk/assessments/ledger_events.py`), each request still reads ~`100` rows from `rsk_velocity_debit_lines` and performs `100` PK lookups into `rsk_velocity_ledger_entries` (`506` shared hits when warm, with an initial warm-up cost consistent with Run 1's lower `169.8 req/s`).
- **If correct, Profile, EXPLAIN, and `docker stats` will show:**
  - In `py-spy --idle --subprocesses`, worker time should be split between Python ORM/serialization (DRF/JWT) and short, frequent `psycopg` waits for SQL round-trips (with no HTTP blocking).
  - In `docker stats` under load, either `s4-rsk` or `s4-rsk-db` should sit near the `~200%` CPU ceiling; if both remain well below that, queueing is likely driven by the low sync worker count (`3`).
  - In `pg_stat_statements` (sorted by `total_exec_time` and `calls`), the `INSERT`s, redundant `SELECT`s (idempotency / `rules_riskrule` / `auth_group` / `prefetch`), and `daily_velocity_for_account` should account for the largest shares.

### Phase 2 Evidence (`RATE=200`)

- **Resource usage under load (`docker stats --no-stream`):**
  - `s4-rsk`: **`195.93%` CPU** (pinned at the `cpus: "2"` limit), `209.3MiB / 1GiB` RAM
  - `s4-rsk-db`: **`90.00%` CPU** (under half of the `cpus: "2"` limit), `191.5MiB / 1GiB` RAM
- **Database state (`pg_stat_activity`):** `3` connections `idle in transaction` (`ClientRead`), `3` `idle` (`ClientRead`), and only `1` `active` — the Gunicorn workers spent most of their time running Python inside open transactions rather than waiting on PostgreSQL.
- **Profiling run (`profile-r200-tmp`, `200 req/s`, `15s` warm-up + `60s` load):** `p50=3345.4 ms`, `p95=5739.3 ms`, `p99=6100.4 ms`, `throughput=186.4 req/s`, `errors=0.00%`, `dropped=818` (`11,933` total requests).
- **Wall-clock Flame Graph (`py-spy record --idle --subprocesses --duration 30 --pid 1`):** `docs/perf/profile-before-r200.svg` (`14,994` samples, `0` errors). Accuracy note: the 30s recording overlapped roughly the last ~`3.7s` of active load (`368 + 367 + 364 = 1,099` active samples in `SyncWorker.handle`; remainder in `SyncWorker.wait`), and the distribution was very consistent across all 3 workers:
  - `daily_velocity_for_account` (`services.py:148`): `170` samples (`15.5%` of active time) — `94` samples (`8.6%`) waiting in `psycopg` `Connection.wait` and ~`76` samples (`6.9%`) in ORM overhead.
  - `APIView.dispatch:503` (JWT auth + `IsPaymentService`): `154` samples (`14.0%`).
  - `RiskAssessment.objects.prefetch_related("reasons").get(...)` (`services.py:225`): **`149` samples (`13.6%`)** — primarily pure Python ORM overhead, double-fetching newly created rows, and `prefetch_related_objects`.
  - Initial `AssessmentCreateRequest` check (`views.py:112`): `67` samples (`6.1%`), plus final `UPDATE` (`views.py:179`): `51` samples (`4.6%`).
  - `velocity_data_is_complete` (`services.py:145`): `62` samples (`5.6%`); `evaluate_rules` (`services.py:166`): `52` samples (`4.7%`); `RiskAssessment.objects.create` (`services.py:170`): `45` samples (`4.1%`).
- **`pg_stat_statements` — top 10 queries by total time** (combined total `16,500 ms` across `11,933` requests ≈ `1.38 ms/req`):

| calls | total_ms | mean_ms | Query |
|---:|---:|---:|---|
| 11933 | 10309 | 0.864 | `SELECT COUNT(DISTINCT "rsk_velocity_debit_lines"."entry_id"), SUM("amount") ...` |
| 11933 | 1758 | 0.147 | `INSERT INTO "risk_assessments" (...)` |
| 11933 | 795 | 0.067 | `INSERT INTO "rsk_decision_events" (...)` |
| 11933 | 721 | 0.060 | `INSERT INTO rsk_assessment_create_requests (...)` |
| 11933 | 662 | 0.055 | `UPDATE "rsk_assessment_create_requests" SET "response" = ...` |
| 24392 | 571 | 0.023 | `SELECT $2 FROM ONLY "public"."risk_assessments" ... FOR KEY SHARE` |
| 11933 | 509 | 0.043 | `SELECT "rsk_assessment_create_requests" ...` |
| 11933 | 508 | 0.043 | `SELECT "rsk_decision_reasons" ...` |
| 11933 | 350 | 0.029 | `SELECT "risk_assessments" ...` |
| 11933 | 317 | 0.027 | `INSERT INTO "rsk_decision_reasons" (...)` |

- **Was the hypothesis correct?** **Mostly confirmed.** At `RATE=200`, the bottleneck is indeed the CPU ceiling of `s4-rsk` (`195.93% / 200%` ≈ `10.5 ms` CPU/req), while PostgreSQL runs at `90%`. Because sustaining `200 req/s` on 2 cores requires staying under `10.0 ms` CPU/req, the largest pure-Python cost removable without a migration or cache-staleness risk is the redundant `RiskAssessment` + `DecisionReason` re-read at `services.py:225` (`149` samples / `13.6%` and `23,866` extra queries totaling `858 ms`). Adding a composite index on the velocity tables (targeting `10,309 ms` / `62.5%` of top-10 DB time in `daily_velocity_for_account`) is noted as the follow-up improvement.

## 5. Improvement (Single Change Only)

- **Change:** Removed the redundant `RiskAssessment.objects.prefetch_related("reasons").get(...)` re-read in `s4_rsk/assessments/services.py` immediately after `create()` and `bulk_create()`. Instead, the list returned by `DecisionReason.objects.bulk_create(...)` is attached directly to `assessment._prefetched_objects_cache = {"reasons": reasons}` and returned.
- **Why this over alternatives:** Phase 2 evidence at `RATE=200` showed `s4-rsk` pinned at `195.93%` CPU (`cpus: "2"`) while `s4-rsk-db` ran at `90%`. This single change removes both `149` active worker samples (`13.6%`) in the Flame Graph and `23,866` redundant `SELECT` queries (`858 ms` total in `pg_stat_statements`) with no schema migration, no stale-cache risk, and no API contract change.
- **Tradeoff / cost:** Relies on Django's internal `_prefetched_objects_cache` attribute and PostgreSQL's `INSERT ... RETURNING` behavior to populate `id` on `bulk_create` (all `assessments/` tests remain passing).
- **If caching:** No cache was added; velocity counters and transaction decisions are still read directly from PostgreSQL on every request.

## 6. Before and After (Same Script, Same Data, Same Machine)

Comparison of 3-run medians at the breaking rate **`RATE=200`** (`30s` warm-up + `180s` load, `COOL_DOWN=30`, with `docker-compose.perf.yml`):

| Metric (median of 3 runs) | Before (`baseline-r200`) | After (`after-r200`) | Change |
|---|---:|---:|---|
| p50 (ms) | 4021.7 | 44.5 | −98.9% (~90.4× faster) |
| p95 (ms) | 8421.2 | 795.8 | −90.6% (~10.6× faster) |
| p99 (ms) | 8981.0 | 916.7 | −89.8% (~9.8× faster) |
| Throughput (req/s) | 192.1 | 200.0 | +4.1% |
| Error rate | 0.00% | 0.00% | Unchanged |
| `dropped_iterations` | 1428 | 0 | −100% (`335`, `0`, `0`) |

- **Individual post-change runs:** Run 1 (`p50=1393.8`, `p95=2510.1`, `throughput=198.1`, `dropped=335`), Run 2 (`p50=44.5`, `p95=795.8`, `throughput=200.0`, `dropped=0`), Run 3 (`p50=40.4`, `p95=329.7`, `throughput=200.0`, `dropped=0`).
- **Resource usage during runs (`docker stats --no-stream`):** `s4-rsk` `184.55%`–`189.22%` CPU (`210.5–212.5MiB / 1GiB`); `s4-rsk-db` `88.09%`–`93.03%` CPU (`197.6–198.7MiB / 1GiB`).
- **Raw result files:** `perf/results/after-r200-20261219-125649.json`, `perf/results/after-r200-20261219-130050.json`, `perf/results/after-r200-20261219-130452.json`
- **Grafana dashboard screenshot after improvement:** `docs/perf/dashboard-after-r200.png` (all 3 runs show smooth `200 req/s` plateaus with no scrape gaps and `0%` `5xx` errors; the difference between Grafana's `p95` and k6's likely reflects Gunicorn accept-queue wait time captured by k6 before Django handles the request, plus histogram bucketing).
- **Session 10 concurrency tests after change:** `<CI_LINK_FROM_PR_2>`

## 7. Requirement Status

- **At the core NFR rate (`RSK-NFR-01`, `RATE=50`):** **MET** (`baseline-no-s2` median `p95 = 16.5 ms`, `0.00%` error, `0` dropped; `RATE=100` probe: `p95 = 19.9 ms`).
- **At the 4× breaking rate (`RATE=200`, `P95_MS=200`):** **NOT MET** (though this single change cut median `p95` from `8421.2 ms` to `795.8 ms`, `p50` from `4021.7 ms` to `44.5 ms`, and brought throughput to `200.0 req/s` with `0` dropped iterations).
- **Reason & next bottlenecks:** At `RATE=200`, `s4-rsk` CPU stays close to its `cpus: "2"` cap (`184.55%–189.22%`), so brief pauses in Gunicorn create short queues that push `p95` (especially on the colder Run 1) above `200 ms`. Recommended next steps: (1) remove the pre-check `SELECT` on `AssessmentCreateRequest` before `INSERT ... ON CONFLICT` (`views.py:112`, `509 ms` in `pg_stat_statements`), (2) tune Gunicorn worker count / add a short-TTL invalidated cache for `list_active_rules()`, and (3) add a composite index on the velocity tables to reduce the `10,309 ms` spent in `daily_velocity_for_account()`.