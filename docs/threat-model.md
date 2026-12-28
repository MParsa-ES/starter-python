# S4-RSK threat model

This model describes S4-RSK and its own trust boundaries. It reflects the
current implementation; outstanding controls and tests are not marked complete.

## Data flow and trust boundaries

```mermaid
flowchart LR
    U([Risk operator, manager or analyst]) -- "1: browser and JWT" --> F[Frontend nginx]
    F -- "2: API requests and JWT" --> S[S4 Django API]
    P([S3 payment service]) -- "3: assessment requests and S4 JWT" --> S
    S -- "4: callbacks and RS256 JWT" --> P
    S -- "5: SQL" --> D[(PostgreSQL)]
    L([S2 ledger]) -- "6: ledger events" --> Q[(RabbitMQ)]
    Q -- "7: consumed events" --> W[S4 velocity consumer]
    W -- "8: SQL" --> D
    S -- "9: ledger queries" --> L
```

Flows 1 and 3–9 cross trust boundaries between actors, processes or data
stores; flow 2 crosses from the browser-facing frontend into the API. A
container's presence on the Compose network does not establish its identity.
The standalone Compose configuration includes RabbitMQ, PostgreSQL, API and
workers; S2 and S3 represent external integrations.

## Sensitive data

| Data | Location or flow | Authorized access |
| --- | --- | --- |
| Account identifiers, amounts and risk decisions | API, PostgreSQL, S2/S3 integrations | Payment service and authorized risk roles as required |
| Rules, blocklist and review history | PostgreSQL and risk API | Appropriate risk roles; managers change rules |
| Access and refresh tokens, signing keys | Browser memory, API requests and service configuration | Issuing service and authorized caller; never logs or repository |
| Callback signing key | S4 configuration and callback signer | S4 signer only; S3 receives the public key |

## STRIDE assessment

| Category | Flow or component | Threat | Control and code | Evidence or outstanding work |
| --- | --- | --- | --- | --- |
| Spoofing | 2–3 | A caller supplies an invalid JWT to impersonate a user or service. | SimpleJWT authentication in `s4_rsk/config/settings.py`. | `s4_rsk/common/test_jwt_auth.py::test_invalid_token_and_non_manager_are_rejected`; expand negative token coverage in RSK-58. |
| Tampering | Rules API | A caller without the manager role changes a risk rule. | `s4_rsk/common/permissions.py` and `s4_rsk/rules/services.py`. | `s4_rsk/rules/tests.py::test_non_managers_are_denied`; explicit no-side-effect API attack tests are tracked in RSK-60. |
| Repudiation | Rule history | A manager changes a rule without an attributable record. | Atomic revisions with authenticated actor in `s4_rsk/rules/services.py`. | `s4_rsk/rules/test_rule_history.py::test_create_and_update_record_before_after_and_actor`. |
| Information disclosure | Decision history | A caller without an authorized risk role reads decision history. | Role checks in `s4_rsk/assessments/history_views.py` and `s4_rsk/common/permissions.py`. | `s4_rsk/assessments/test_explanation_api.py::test_permissions_missing_and_empty_assessments`; object-level authorization requires review in RSK-58. |
| Denial of service | Assessment API | An attacker submits invalid or excessive input to exhaust resources or corrupt decisions. | Validation in `s4_rsk/assessments/serializers.py`. | `s4_rsk/assessments/tests.py::TestRiskAssessmentCreateAPI::test_rejects_invalid_amount_types_and_boundaries`; body and pagination limits require review in RSK-59. |
| Elevation of privilege | Rules API | An authenticated payment service account performs manager operations. | Explicit group permissions in `s4_rsk/common/permissions.py`. | `s4_rsk/common/test_jwt_auth.py::test_payment_service_role_has_access_but_cannot_list_rules`; write-side effects require RSK-60 coverage. |

Test names and coverage will be checked and this table updated as the remaining
session 12 controls are completed. A control without a relevant attack test is
not considered complete.

## Decisions and current identity model

- S4 issues and verifies SimpleJWT tokens for its provisioned users, including
  a payment-service account. It does not accept S1 customer tokens as customer
  identity. The assessment endpoints also require an S3-specific service key;
  S4 compares its configured digest in constant time. Deployment requires S3
  to send the new header and both teams to provision matching credentials.
- Manager, operator, analyst and payment-service permissions come from the
  authenticated user's groups. S4 signs outgoing S3 callbacks with RS256;
  its public key is exposed through JWKS.
- The current response when another operator attempts to decide a claimed review
  item is 403: operators can already list the review queue, so the response
  does not newly disclose the item's existence. Consistent enforcement across
  applicable endpoints remains to be verified in RSK-58; role-wide access to
  operational records is distinct from customer ownership.

## Accepted risks and open items

- Compose traffic is HTTP without transport encryption; peers on the network
  may observe requests and tokens. Production requires HTTPS and network controls.
- HSTS cannot protect the local HTTP Compose deployment; HTTPS termination and
  HSTS remain deployment work.
- S3 must adopt and test the new service-key header before shared deployment;
  S2 integration authentication still requires end-to-end verification.
- Security headers, CORS, dependency findings, log hygiene and full-history
  secret scanning are assessed in RSK-61 and RSK-62.
