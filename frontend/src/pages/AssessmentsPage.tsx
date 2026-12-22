import { useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { InitialReasonsButton } from "../components/InitialReasonsButton";
import { toProblemDetails } from "../api/helpers";
import type { ProblemDetailsBody } from "../api/problem";
import type { components } from "../api/schema";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";

type RiskAssessment = components["schemas"]["RiskAssessment"];
type TransferType = components["schemas"]["TransferType"];

type AssessmentsPageProps = {
  onNavigate: (path: string) => void;
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IBAN_REGEX = /^IR[0-9]{24}$/;
const DEFAULT_SOURCE_ACCOUNT = "0192a7d1-0001-7000-8000-00000000a001";
const DEFAULT_DEST_ACCOUNT = "0192a7d1-0002-7000-8000-00000000a002";

function currentUtcIso(): string {
  return new Date().toISOString().slice(0, 19) + "Z";
}

function decisionPillClass(decision: RiskAssessment["decision"]): string {
  if (decision === "APPROVE") return "pill-approve";
  if (decision === "REVIEW") return "pill-review";
  return "pill-reject";
}

export function AssessmentsPage({ onNavigate }: AssessmentsPageProps) {
  const { isAuthenticated, getAuthHeaders, refreshAccessToken } = useAuth();

  // Session 10 (SubmitOnce): generate Idempotency-Key when the form opens, NOT on click.
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  const [transactionId, setTransactionId] = useState<string>(() => crypto.randomUUID());
  const [transferType, setTransferType] = useState<TransferType>("INTERNAL");
  const [sourceAccountId, setSourceAccountId] = useState(DEFAULT_SOURCE_ACCOUNT);
  const [destinationAccountId, setDestinationAccountId] = useState(DEFAULT_DEST_ACCOUNT);
  const [destinationIban, setDestinationIban] = useState("IR760990000000100324200002");
  const [amountInput, setAmountInput] = useState("2500000");

  const lastSubmission = useRef<{ signature: string; occurredAt: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [validationError, setValidationError] = useState("");
  const [notice, setNotice] = useState<{ kind: "ok" | "err" | "wait"; text: string } | null>(null);
  const [problem, setProblem] = useState<ProblemDetailsBody | null>(null);
  const [results, setResults] = useState<RiskAssessment[]>([]);

  async function refreshLatestDecision(decisionId: string) {
    try {
      let headers = getAuthHeaders();
      let res = await api.GET("/risk-assessments/{decision_id}", {
        headers,
        params: { path: { decision_id: decisionId } },
      });
      if (res.response.status === 401 && headers.Authorization) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = { Authorization: `Bearer ${fresh}` };
          res = await api.GET("/risk-assessments/{decision_id}", {
            headers,
            params: { path: { decision_id: decisionId } },
          });
        }
      }
      if (res.data) {
        const latest = res.data;
        setResults((prev) => [latest, ...prev.filter((item) => item.decision_id !== latest.decision_id)]);
      }
    } catch {
      // Non-fatal refresh error; the primary message remains visible.
    }
  }

  function resetFormForNewTransfer() {
    setIdempotencyKey(crypto.randomUUID());
    setTransactionId(crypto.randomUUID());
    setValidationError("");
    setNotice(null);
    setProblem(null);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;

    setValidationError("");
    setNotice(null);
    setProblem(null);

    const txId = transactionId.trim();
    const srcId = sourceAccountId.trim();
    const dstId = destinationAccountId.trim();
    const dstIban = destinationIban.trim().toUpperCase();
    const parsedAmount = Number(amountInput.trim());

    if (!UUID_REGEX.test(txId)) {
      setValidationError("Transaction ID must be a valid UUID.");
      return;
    }
    if (!UUID_REGEX.test(srcId)) {
      setValidationError("Source Account ID must be a valid UUID.");
      return;
    }
    if (transferType === "INTERNAL" && (!UUID_REGEX.test(dstId) || dstId === srcId)) {
      setValidationError("Destination Account ID must be a valid UUID different from source account.");
      return;
    }
    if (transferType === "EXTERNAL" && !IBAN_REGEX.test(dstIban)) {
      setValidationError("Destination IBAN must start with 'IR' followed by 24 digits.");
      return;
    }
    if (!Number.isSafeInteger(parsedAmount) || parsedAmount < 1) {
      setValidationError("Amount must be a positive integer in IRR.");
      return;
    }

    const fields = {
      transaction_id: txId,
      transfer_type: transferType,
      source_account_id: srcId,
      destination_account_id: transferType === "INTERNAL" ? dstId : null,
      destination_iban: transferType === "EXTERNAL" ? dstIban : null,
      amount: parsedAmount,
      currency: "IRR" as const,
    };
    // occurred_at participates in the backend fingerprint. Reuse it on unchanged retries.
    const signature = JSON.stringify([idempotencyKey, fields]);
    if (lastSubmission.current?.signature !== signature) {
      lastSubmission.current = { signature, occurredAt: currentUtcIso() };
    }
    const body = { ...fields, occurred_at: lastSubmission.current.occurredAt };

    setPending(true);
    try {
      let headers: Record<string, string> = {
        ...getAuthHeaders(),
        "Idempotency-Key": idempotencyKey,
      };
      let res = await api.POST("/risk-assessments", { headers, body });

      if (res.response.status === 401 && headers.Authorization) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = {
            Authorization: `Bearer ${fresh}`,
            "Idempotency-Key": idempotencyKey,
          };
          res = await api.POST("/risk-assessments", { headers, body });
        }
      }

      if (res.data && res.response.ok) {
        const created = res.data;
        setResults((prev) => [created, ...prev.filter((item) => item.decision_id !== created.decision_id)]);
        setNotice({
          kind: "ok",
          text: `Decision ${created.decision} recorded (decision_id: ${created.decision_id}).`,
        });
        return;
      }

      const parsedProblem = toProblemDetails(res.error, res.response.status, "Could not submit assessment");
      if (res.response.status === 409) {
        setProblem(parsedProblem);
        setNotice({
          kind: "err",
          text:
            parsedProblem.detail ??
            "This request is already being processed or conflicts with an existing assessment for this transfer.",
        });
        const existingMatch = results.find((item) => item.transaction_id === txId);
        if (existingMatch) {
          await refreshLatestDecision(existingMatch.decision_id);
        }
      } else if (res.response.status === 503 || res.response.status === 504) {
        setProblem(parsedProblem);
        setNotice({
          kind: "wait",
          text: "The result is not known yet. Check the list before trying again.",
        });
      } else {
        setProblem(parsedProblem);
      }
    } catch {
      setNotice({
        kind: "err",
        text: "Network error. Press the button again: the same request will be sent, not a new one.",
      });
    } finally {
      setPending(false);
    }
  }

  if (!isAuthenticated) {
    return (
      <main className="panel narrow-panel" dir="ltr">
        <div className="eyebrow-pill">US-01 · Payment Service Role Required</div>
        <h1>Submit Risk Assessment</h1>
        <p className="sub">
          Sign in with an active <code>payment_service</code> account (e.g. <code>s3-service</code>) to submit transfers for risk evaluation.
        </p>
        <button type="button" className="btn-primary" onClick={() => onNavigate("/login")}>
          Sign in
        </button>
      </main>
    );
  }

  return (
    <main className="page-stack" dir="ltr">
      <section className="panel">
        <div className="panel-header">
          <div>
            <div className="eyebrow-pill">US-01 · Idempotent Risk Assessment</div>
            <h1>Submit Risk Assessment</h1>
            <p className="sub">
              Uses a stable <code>Idempotency-Key</code> generated when the form opens so double-clicks and retries never create duplicate decisions.
            </p>
          </div>
          <button type="button" className="btn-secondary" onClick={resetFormForNewTransfer} disabled={pending}>
            New transfer form
          </button>
        </div>

        <p className="hint-box" style={{ marginTop: 0, marginBottom: 16 }}>
          Active <code>Idempotency-Key</code>: <code>{idempotencyKey}</code>
        </p>

        <form aria-label="Transfer assessment" aria-busy={pending} className="form-stack" onSubmit={(event) => void handleSubmit(event)}>
          <div className="filter-grid">
            <label className="field">
              <span>Transaction ID (UUID)</span>
              <input
                type="text"
                dir="ltr"
                required
                disabled={pending}
                value={transactionId}
                onChange={(event) => setTransactionId(event.target.value)}
              />
            </label>

            <label className="field">
              <span>Transfer Type</span>
              <select
                disabled={pending}
                value={transferType}
                onChange={(event) => setTransferType(event.target.value as TransferType)}
              >
                <option value="INTERNAL">INTERNAL</option>
                <option value="EXTERNAL">EXTERNAL</option>
              </select>
            </label>

            <label className="field">
              <span>Amount (IRR)</span>
              <input
                type="number"
                min={1}
                step={1}
                required
                disabled={pending}
                value={amountInput}
                onChange={(event) => setAmountInput(event.target.value)}
              />
            </label>
          </div>

          <div className="filter-grid">
            <label className="field">
              <span>Source Account ID (UUID)</span>
              <input
                type="text"
                dir="ltr"
                required
                disabled={pending}
                value={sourceAccountId}
                onChange={(event) => setSourceAccountId(event.target.value)}
              />
            </label>

            {transferType === "INTERNAL" ? (
              <label className="field">
                <span>Destination Account ID (UUID)</span>
                <input
                  type="text"
                  dir="ltr"
                  required
                  disabled={pending}
                  value={destinationAccountId}
                  onChange={(event) => setDestinationAccountId(event.target.value)}
                />
              </label>
            ) : (
              <label className="field">
                <span>Destination IBAN (IR + 24 digits)</span>
                <input
                  type="text"
                  dir="ltr"
                  required
                  maxLength={26}
                  disabled={pending}
                  value={destinationIban}
                  onChange={(event) => setDestinationIban(event.target.value)}
                />
              </label>
            )}
          </div>

          <div className="btn-row">
            <button type="submit" className="btn-primary" disabled={pending}>
              {pending ? "Sending…" : "Evaluate transfer"}
            </button>
          </div>
        </form>

        {validationError && (
          <p role="status" className="badge err">
            {validationError}
          </p>
        )}
        {notice && (
          <p role="status" className={`badge ${notice.kind}`}>
            {notice.text}
          </p>
        )}
        {problem?.status === 403 && (
          <p className="hint-box">Risk assessment submission requires an active payment_service account (S3-PAY).</p>
        )}
        {problem && <ProblemDetails problem={problem} />}
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>Recent Decisions in This Session ({results.length})</h2>
        </div>

        {results.length === 0 ? (
          <p className="hint-box">Submit a transfer above to see its persisted decision.</p>
        ) : (
          <div className="table-wrap" role="region" aria-label="Recent decisions" tabIndex={0}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Decision</th>
                  <th>Decision ID</th>
                  <th>Transaction ID</th>
                  <th>Reasons</th>
                  <th>Evaluated At (UTC)</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {results.map((item) => (
                  <tr key={item.decision_id}>
                    <td>
                      <span className={`status-pill ${decisionPillClass(item.decision)}`}>
                        {item.decision}
                      </span>
                    </td>
                    <td className="mono-cell">{item.decision_id}</td>
                    <td className="mono-cell">{item.transaction_id}</td>
                    <td>
                      {item.reasons.map((r, idx) => (
                        <div key={`${r.code}-${idx}`}>
                          <code>{r.code}</code> — {r.message}
                        </div>
                      ))}
                    </td>
                    <td className="mono-cell">{item.evaluated_at}</td>
                    <td>
                      <InitialReasonsButton decisionId={item.decision_id} onNavigate={onNavigate} />
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={pending}
                        onClick={() => void refreshLatestDecision(item.decision_id)}
                      >
                        Reload
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}