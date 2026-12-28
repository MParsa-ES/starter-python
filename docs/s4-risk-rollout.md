# S4 risk service rollout

## Before starting the updated image

For images containing RSK-58, coordinate the upgrade with S3. Set `S3_TO_S4_SERVICE_KEY_SHA256` to the lowercase SHA-256 hex digest of a dedicated service key. S3 must send the original key in `X-Service-Key` alongside its bearer token when creating or retrieving assessments. Login alone does not test this. Verify an authenticated assessment before promoting the image. Keep the key separate from the login password and the outbound `S3_PAY_STATUS_TOKEN`.

- Use separate secrets for `SECRET_KEY`, `JWT_SIGNING_KEY`, `POSTGRES_PASSWORD` and `S3_TO_S4_SERVICE_PASSWORD`. Set `DEBUG=False`. Supply the same RSA private key in `S4_CALLBACK_PRIVATE_KEY_PEM` to every S4 process. Keep `S4_CALLBACK_EPHEMERAL_KEY=false`.
- Set `S3_TO_S4_SERVICE_USERNAME` to the username S3 uses (default `payment_service`). The API entrypoint runs migrations and, when the password is supplied, creates or updates the dedicated login. An existing privileged, disabled or unrelated account stops provisioning.
- Set `S2_LDG_BASE_URL`, `S2_LDG_TOKEN`, `S3_PAY_BASE_URL`, `S3_PAY_STATUS_TOKEN` and `RABBITMQ_URL` using the shared environment. Check for an unintended `NEIGHBOR_BASE_URL` override.
- Ensure at least one approved risk rule is effective. Without an active policy or a working ledger, otherwise approvable transfers enter review.
- Existing IBAN records have no internal account mapping. Verify the account UUID with the account service before linking it. To extend coverage without interrupting an existing block, create an enabled BLOCKLIST rule with the verified UUID in `blocked_account_ids` and decision `REJECT`. New registry entries can include `account_id` directly.

## Workers

After migrations, run three supervised processes using the API image and environment. Override the image entrypoint for each process, as in the repository compose file.

```sh
python s4_rsk/manage.py consume_entryposted
python s4_rsk/manage.py deliver_decisions
python s4_rsk/manage.py reconcile_quota --loop
```

Check that all API replicas return the same JWKS. Verify S3 authentication, ledger access, consumer health and a test callback in staging. Transient callback failures stay pending with a delay of up to one hour. Previously failed deliveries still require a manual retry.

## Manual review

A claim becomes available for takeover after `REVIEW_CLAIM_MINUTES` (default 30). The current owner retains control until another operator claims it. Refresh the claimed queue to see available takeovers.

If ledger events are incomplete, verify the daily activity independently before approving. The service enforces all known debits and reservations and records the exception in decision history. A quota conflict leaves the case with its owner and sends no callback.

## Shared deployment configuration

The platform deployment and the team image must be updated together. Use a release digest containing these migrations, management commands and settings. The old 0.11.0 image does not include them.

| Staging input | S4 environment | Related configuration |
| --- | --- | --- |
| `RISK_DJANGO_SECRET` | `SECRET_KEY` | Private to S4 |
| `RISK_JWT_SIGNING_KEY` | `JWT_SIGNING_KEY` | Private to S4 |
| `RISK_CALLBACK_PRIVATE_KEY_PEM` | `S4_CALLBACK_PRIVATE_KEY_PEM` | RSA PKCS8 PEM with literal `\n` separators, stable across restarts |
| `S3_TO_S4_SERVICE_PASSWORD` | Same name | S3 uses `S4_RSK_PASSWORD` and `S4_RSK_USERNAME=payment_service` |
| `S4_TO_S2_SERVICE_TOKEN` | `S2_LDG_TOKEN` | S2 must authorize this token for the S4 client with `ledger.read` |
| `S3_NEIGHBOR_STATUS_BEARER_TOKEN` | `S3_PAY_STATUS_TOKEN` | S3 uses the same status token for reconciliation |

S3 reads `S4_RSK_BASE_URL` and `S4_CALLBACK_JWKS_URI`. The latter points to `/.well-known/jwks.json` on S4. The delivery worker is required when `S3_PAY_AUTO_DISPATCH=false`. Its callback retry schedule is persisted in PostgreSQL.

To run the optional consumer tests with Prism, use the example in `s4_rsk/integrations/test_ledger_contract.py`. Use a synthetic `NEIGHBOR_CONTRACT_TOKEN` for Prism. The suite does not pass the runtime token to an arbitrary test URL.
