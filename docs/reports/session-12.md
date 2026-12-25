# Session 12 security report — S4-RSK

Status: draft. The controls and local results below are on the session 12
branches and must be verified together after their pull requests are merged.
The required green CI run and integration release are still pending.

## Main threats

| Threat | STRIDE | Control | Attack test |
| --- | --- | --- | --- |
| Forged or invalid caller token | Spoofing | JWT authentication and generic authentication errors | Invalid, expired, tampered, unsigned, wrong-issuer and refresh tokens cannot create rules. |
| Unauthorized rule changes | Tampering | Manager-only rule writes | Ordinary users and the payment service cannot create or update rules or history. |
| Unattributed rule changes | Repudiation | Rule revisions record the authenticated actor | Changes by two managers are attributed to their respective accounts. |
| Access to another operator's claimed review | Information disclosure | Ownership checks on review decisions | A different operator receives 403 and cannot change the review. |
| Excessive request body or pagination | Denial of service | Request size and pagination limits | Oversized bodies and invalid limits are rejected. |

The full model and scan details are in `docs/threat-model.md` and
`docs/security.md` once their respective branches have been merged.

## Attack tests and CI

The tests above are on the RSK-58, RSK-59 and RSK-60 branches. Their
targeted local test runs passed. A single green CI run containing all tests
has not yet been produced; add its link here after the branches are merged.

## Secret and dependency scans

| Scan | Before | After |
| --- | --- | --- |
| Gitleaks, reachable history | 0 findings | 0 findings in the local scan; hosted CI pending |
| Python dependencies | 19 advisory entries, including a duplicate | 0 known vulnerabilities in the local scan |
| Frontend dependencies | 1 critical vulnerability | 0 vulnerabilities in the local scan |

No secret was identified or rotated. Django, Django REST framework, sqlparse
and Vite were updated. Existing Gitleaks allowlist patterns still need review;
the scan does not establish the state of every remote ref.

## Access and identity decisions

Another operator's claimed review returns 403 because operators can already
list the queue. S4 currently authenticates its own provisioned user and
payment-service accounts with SimpleJWT; it does not validate S1 customer
tokens as customer identity. Outbound callbacks use RS256 and expose a public
JWKS. Per-caller service keys require agreement with the dependent teams and
are not yet implemented.

## Open risks and release dependencies

- HTTP between Compose services and missing HSTS require deployment-level TLS.
- Required branch protection, log hygiene and full integration verification
  have not been verified.
- The S3 payment JWKS configuration requires review and deployment; the
  platform's `RISK_IMAGE` is currently empty.
- Publishing the final image and recording its digest, a green platform verify
  run and the session release tag depend on the reviewed changes being merged.
