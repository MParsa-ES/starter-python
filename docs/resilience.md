# S4-RSK communication and resilience (session 09, work in progress)

| Dependency and purpose | Timeout | Retry and safety | Failure behavior | Implementation and tests |
| --- | --- | --- | --- | --- |
| S2 ledger: read recent debits for daily risk limits | `LEDGER_TIMEOUT_MS` per attempt, default 500 ms | GET only; up to three attempts per page on timeout, network errors, 429, 502, 503 or 504, with exponential jitter (up to 100 ms then 200 ms). GET is read-only. Other 4xx are not retried. | Assessment is persisted with `REVIEW` and `LEDGER_UNAVAILABLE` (or `ACCOUNT_NOT_FOUND` for 404); it is not automatically approved. | `s4_rsk/integrations/ledger_client.py`; `s4_rsk/integrations/test_ledger_retry.py` and `test_ledger_client_stub.py`. |
| S1 account age and verification level | Not implemented | Not implemented | Not implemented | Optional project integration; no client exists. |

The S2 timeout applies to each attempt, not the complete paginated request.
An end-to-end caller deadline remains necessary before this policy satisfies
the exercise. The required S4 event consumer and a reliable completeness signal
for event-derived history are not implemented. Until then S4 still calls S2.
The exercise's standard error response requirement has not been implemented for
the assessment endpoint: it currently returns a successful `REVIEW` decision.
