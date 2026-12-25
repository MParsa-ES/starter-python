# LabBank S4-RSK Frontend Console

Web console for the **S4-RSK (Risk & Fraud)** service, built with React 19, TypeScript, Vite, and `openapi-fetch` (types generated from `../openapi/s4_rsk.yaml`).

## Console Routes

| Route | Story | Description |
|---|---|---|
| `/login` | Auth | JWT sign-in (`/api/v1/auth/token/`), automatic refresh on 401, revoke on sign-out |
| `/dashboard` | US-03 | Risk statistics for half-open UTC `[start, end)`, KPI cards, SVG breakdown & live queue snapshot |
| `/reviews` | US-04 | Manual review queue (`OPEN / CLAIMED / DECIDED`), atomic claim & mandatory-reason final decision |
| `/history` | US-06 | Bounded decision event search & chronological append-only transaction timeline |
| `/explanations` | US-08 | Recorded decision reasons lookup by `decision_id` |
| `/rules` | US-02 | Risk rule CRUD with optimistic concurrency (`expected_revision`) and audit history |
| `/blocklist` | US-05 | Iranian IBAN blocklist management with idempotent creation and soft delete |
| `/health` | GEN-10 | Backend health probe & RFC 9457 Problem Details viewer |

## Security Note

Access and refresh JWTs are kept strictly in React memory (`src/auth/AuthProvider.tsx`) and are never written to `localStorage` or `sessionStorage`.
Health and readiness requests use same-origin `/api/probes/health` and `/api/probes/ready`; nginx and the Vite development proxy forward them to the backend.

## Folder Structure (`src/`)

- `api/` — Typed `openapi-fetch` client, generated OpenAPI schema (`schema.d.ts`), and RFC 9457 helpers
- `auth/` — In-memory JWT context and provider
- `components/` — Shared console layout (`AppShell`) and `ProblemDetails` alert component
- `pages/` — Route views and their Vitest component tests

## Commands

```bash
npm ci              # Install locked dependencies
npm run dev         # Start Vite dev server (proxies /api to http://localhost:8084)
npm run gen:api     # Regenerate src/api/schema.d.ts after OpenAPI changes
npm run lint        # Run oxlint
npx tsc -b --noEmit # TypeScript type check
npm test            # Run Vitest suite
npm run build       # Production build
