# S4-RSK security scans

## Secret scanning

The local Gitleaks scan of the reachable history on the session 12 security
branch found no leaks before the changes. No actual secret was identified or
rotated by this scan. The CI job scans the checked-out history with redacted
output; `.gitleaksignore` has no fingerprint exceptions. The existing
`.gitleaks.toml` contains allowlisted example patterns and should be reviewed
alongside new findings rather than assuming every branch has been scanned.

## Dependency scans

| Dependency | Before | After | Findings before |
| --- | --- | --- | --- |
| Django | 5.1.15 | 5.2.20 | 15 reported entries |
| Django REST framework | 3.17.2 | 3.18.2 | CVE-2026-114138, CVE-2026-114136, CVE-2026-114137 |
| sqlparse | 0.6.0 | 0.6.1 | CVE-2026-112307 |
| Vite | 8.3.4 range | 8.4.6 in lockfile | GHSA-p4f5-76q4-ffq7 |

The baseline `pip-audit -r requirements.txt` reported 19 entries, including
one duplicate Django advisory identifier. The baseline frontend audit reported
one critical finding. The frontend audit after updating the lockfile reported
zero vulnerabilities. The final Python audit also reported zero known
vulnerabilities. No vulnerability exceptions have been configured; hosted CI
results remain to be verified after the branch is pushed.

## Outstanding verification

- Require the existing `gitleaks` and new `dependencies` checks in the GitHub
  main-branch protection settings after the checks have run.
- Record the shared service-key inventory, log inspection, CORS policy and
  security-header checks as the remaining work is completed.

## S3 service credential

Risk requires a bearer token for a payment-service account and the caller's
`X-Service-Key` for assessment creation and retrieval. Risk stores only the
SHA-256 hex digest configured through `S3_TO_S4_SERVICE_KEY_SHA256` and compares
digests using a constant-time comparison. The key does not authorize management
endpoints. Missing configuration fails closed. Provision a unique high-entropy
key through the platform secret manager and rotate the caller's key and Risk's
digest together. S3 must send the header before shared staging is upgraded.
