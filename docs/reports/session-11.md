# Session 11 Report — Performance & Observability (`S4-RSK`)

## 1. Summary & Requirement Status

- **Target NFR:** `RSK-NFR-01` — `POST /api/v1/risk-assessments` `p95 < 200 ms` at `50 req/s` with `1,000,000` past velocity rows.
- **At required rate (`RATE=50`, plus `100 req/s` probe):** **MET** (`baseline-no-s2` 3-run median `p95 = 16.5 ms`, `0.00%` error, `0` dropped; `100 req/s` probe `p95 = 19.9 ms`).
- **At 4× breaking rate (`RATE=200`, `P95_MS=200`):** **NOT MET** (single code optimization cut median `p95` from `8,421.2 ms` to `795.8 ms`, `p50` from `4,021.7 ms` to `44.5 ms`, and lifted throughput from `192.1` to `200.0 req/s` with `0` dropped iterations).
- **Frontend (`/health` mobile preview):** Entry JS bundle reduced by **16.0%** (`86.69 kB` → `72.79 kB` gzip) and Mobile LCP improved by **147 ms** (`1843 ms` → `1696 ms`, score `92`, `TBT = 0 ms`).

## 2. Pull Requests & Artifacts

- **PR #1 (metrics, 1M-row seed, baseline, hypothesis, initial profiling):** [`#43`](https://github.com/MParsa-ES/starter-python/pull/43) (`b7e4a21`)
  - Hypothesis commit (before profiling): `68de6a9`
  - Flame graph & Grafana baseline: `docs/perf/profile-before.svg`, `docs/perf/dashboard-before.png`
- **PR #2 (standalone perf override, Phase 2 `RATE=200` baseline/evidence, single backend fix):**
  - CI run (includes Session 10 concurrency tests after change): [Actions run 50492625131](https://github.com/MParsa-ES/starter-python/actions/runs/50492625131)
  - Phase 2 hypothesis commit (before profiling): `57516e9`
  - Flame graph & dashboards: `docs/perf/profile-before-r200.svg`, `docs/perf/dashboard-after-ledger-fix.png`, `docs/perf/dashboard-before-r200.png`, `docs/perf/dashboard-after-r200.png`
- **Frontend performance PR (route-level code splitting):**
  - CI run: [Actions run 50683387834](https://github.com/MParsa-ES/starter-python/actions/runs/50683387834)
  - Detailed frontend report & artifacts: `docs/reports/session-11-frontend.md`, `docs/perf/frontend/results.md`
- **PR #3 (CI `perf-smoke` guard & combined report):**
  - `perf-smoke` CI run: [Actions run 50756905423](https://github.com/MParsa-ES/starter-python/actions/runs/50756905423)
- **Full backend benchmark log:** `docs/performance.md`

## 3. Backend Performance Summary

### Phase 1 — Initial Baseline & Falsified Hypothesis (`RATE=50`, 1M rows)

The initial hypothesis (`68de6a9`) blamed `daily_velocity_for_account()` on the 1M-row velocity tables. Wall-clock profiling (`py-spy --idle --subprocesses`, `8,997` worker samples / `14,995` total) falsified it:

- **`assess_ledger_history` (`integrations/ledger_client.py:190`)** consumed **`96.6%`** of worker time (`8,691` samples): failed DNS lookups for unreachable `s2-ldg` (`62.6%`), retry backoff `time.sleep` (`32.1%`), and per-request `httpx.Client` / SSL context recreation (`1.3%`).
- **Root cause:** `S2_LDG_BASE_URL=http://s2-ldg:8082` was loaded from `s4_rsk/.env` without an `s2-ldg` container running, forcing `LEDGER_UNAVAILABLE` (`REVIEW`) on every request (`14,983` rows) plus an extra `rsk_manual_review_items` insert.
- **PostgreSQL:** `with_db_retry` used only `2.4%` of worker time (`215` samples); warm `daily_velocity_for_account()` ran in `0.367 ms` (`506` shared hits) on the populated Dec 18 Tehran window (`22,088` rows).

### Phase 2 — Standalone Velocity-Only Benchmark & Single Fix (`RATE=200`)

Clearing `S2_LDG_BASE_URL` and `NEIGHBOR_BASE_URL` strictly via `docker-compose.perf.yml` (leaving `s4_rsk/.env` and staging intact) and re-seeding live Dec 19 rows (`19,080` rows in the current Tehran day) produced zero `LEDGER_UNAVAILABLE` rows:

| Benchmark | p50 (ms) | p95 (ms) | p99 (ms) | Throughput (req/s) | Errors | Dropped |
|---|---:|---:|---:|---:|---:|---:|
| Initial `baseline` (`RATE=50`, dead `s2-ldg`) | 51,773.9 | 60,000.6 | 60,001.0 | 10.4 | 15.26% | 7,003 |
| `baseline-no-s2` (`RATE=50`, 3-run median) | 12.8 | 16.5 | 19.3 | 50.0 | 0.00% | 0 |
| `probe-r100` (`RATE=100`, 30s probe) | 14.2 | 19.9 | 25.1 | 100.0 | 0.00% | 0 |
| `baseline-r200` (`RATE=200`, 3-run median) | 4,021.7 | 8,421.2 | 8,981.0 | 192.1 | 0.00% | 1,428 |
| **`after-r200` (`RATE=200`, 3-run median)** | **44.5** | **795.8** | **916.7** | **200.0** | **0.00%** | **0** |

- **Evidence at `RATE=200`:** `s4-rsk` pinned at `195.93% / 200%` CPU (`cpus: "2"`) while `s4-rsk-db` ran at `90.00%`. In `docs/perf/profile-before-r200.svg`, `RiskAssessment.objects.prefetch_related("reasons").get(...)` (`services.py:225`) took `149 / 1,099` active worker samples (`13.6%`) and generated `23,866` extra `SELECT` queries (`858 ms` in `pg_stat_statements`).
- **Single change (`s4_rsk/assessments/services.py`):** Reused the `DecisionReason` instances returned by `bulk_create(...)` via `assessment._prefetched_objects_cache = {"reasons": reasons}` instead of re-reading them inside the same transaction.
- **Next bottlenecks (if pushing `RATE=200` under `200 ms`):** `s4-rsk` remains near its 2-CPU ceiling (`184.55%–189.22%`, DB `88.09%–93.03%`). Next candidates: (1) remove pre-check `SELECT` on `AssessmentCreateRequest` before `INSERT ... ON CONFLICT` (`views.py:112`, `509 ms`), (2) cache `list_active_rules()` with invalidation / tune Gunicorn workers, and (3) add a composite velocity index targeting `daily_velocity_for_account()` (`10,309 ms` / `62.5%` of top-10 DB time).

## 4. CI Smoke Guard (`perf-smoke`)

- Added `perf/seed-ci.sql` (`10,000` rows covering the current Tehran day window, active daily velocity rule, and warmed `rsk_velocity_consumer_state`).
- Added the `perf-smoke` job in `.github/workflows/ci.yml` running `perf/run.sh k6/post.js` against `docker-compose.yaml` + `docker-compose.perf.yml` (`RATE=5`, `WARMUP=5s`, `DURATION=30s`, `P95_MS=200`) and uploading `perf/results/ci-smoke-*.json`.

## 5. Frontend Performance Summary

Full details and screenshots live in [`docs/reports/session-11-frontend.md`](./session-11-frontend.md) and [`docs/perf/frontend/results.md`](../perf/frontend/results.md).

- **Change (`frontend/src/App.tsx`):** Split all 9 non-landing console routes with `React.lazy`, `<Suspense>`, and `PageBoundary`, keeping `HealthPage` eager so `/health` and `/ready` probes never wait for a lazy route chunk.
- **Measured on `/health` (production preview `localhost:5173`, API `localhost:8084`, Mobile Lighthouse 12.8.2, 2nd of 2 runs):**

| Variant | Entry JS (gzip) | Performance | LCP (ms) | TBT (ms) | CLS |
|---|---:|---:|---:|---:|---:|
| Before | 86.69 kB | 92 | 1843 | 0 | 0.1651 |
| After | 72.79 kB | 92 | 1696 | 0 | 0.1651 |
| **Change** | **−13.90 kB (−16.0%)** | **0** | **−147 ms (−8.0%)** | **0** | **0** |

- **Waterfall & verification artifacts:** `docs/perf/frontend/before.svg`, `docs/perf/frontend/after.svg`, `bundle-before.png`, `bundle-after.png`, `lighthouse-before.png`, `lighthouse-after.png`, `waterfall-before.png`, `waterfall-after.png`, `tests-after.png` (reproducible via `frontend/session11-perf.mjs`).

## 6. Release Readiness Note (`v0.11.0`)

Because `s4-rsk` calls S2-LDG synchronously with 3 retries whenever `S2_LDG_BASE_URL` or `NEIGHBOR_BASE_URL` is non-empty, staging (`labbank-platform`) must either point `S2_LDG_BASE_URL` to a live `s2-ldg` container or leave it blank until S2 is deployed. Adding a circuit breaker in `integrations/ledger_client.py` is the recommended resilience follow-up.