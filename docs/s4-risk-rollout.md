# S4 risk service rollout

## Before starting the updated image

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
