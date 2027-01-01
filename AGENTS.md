# LabBank S4 — Risk

S4 owns rules and revisions, the block registry, decisions, local quota reservations, review history and callback delivery. S1 owns account identities, S2 ledger entries and balances, S3 transfer status. Never infer a balance or an IBAN-to-account mapping. Public API in `openapi/s4_rsk.yaml`, S2 consumer schema in `openapi/neighbors/s2_ldg.yaml`.

## Local checks

Use Python 3.12+, requirements-dev.txt and Node with npm. On a fresh clone provision a local environment from `s4_rsk/.env.example` only if absent. Never overwrite an existing environment.

- Build with `docker build -t s4-session13:clean .`.
- Run with `docker compose up -d s4-rsk`. Check `/ready` on port 8084. The PostgreSQL host port is 5434. Avoid duplicate container names on shared machines.
- From `s4_rsk/` run `ruff check .`, `python manage.py check` and `python -m pytest -q` against disposable PostgreSQL. Docker is optional with an existing test server. Match surrounding formatting and avoid unrelated reformatting.
- For all three S2 contract tests start Prism against the neighbor schema. Set NEIGHBOR_BASE_URL and NEIGHBOR_CONTRACT_TOKEN in the test shell and add `--run-neighbor-contract`. Never point tests at staging.
- From `frontend/` run `npm ci`, `npm run lint`, `npm test` and `npm run build`.

## Boundaries and workflow

- Keep integer IRR amounts, UTC timestamps, Tehran quota days, problem+json codes, idempotency keys and X-Correlation-ID. Use outbound timeouts. Keep HTTP outside row locks.
- Assessment calls require a payment bearer token and X-Service-Key. Never hardcode, log or commit credentials, tokens, request bodies or personal identifiers.
- Read `docs/adr/` before architectural changes. Under `s4_rsk/`, views handle HTTP, assessments/engine.py evaluates rules, services coordinate writes, models and migrations define storage.
- Use a focused `fix/<topic>` or `feat/<topic>` branch. Write and commit the failing test separately before the fix. Keep PRs near 400 changed lines or less. Run build, lint and tests before handoff.
- Never weaken tests, edit merged migrations, change contracts without coordination, force-push or remove database volumes. Keep real secrets outside Git.
