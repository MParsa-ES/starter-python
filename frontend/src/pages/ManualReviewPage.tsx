import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api/client";
import { toProblemDetails } from "../api/helpers";
import type { components } from "../api/schema";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";
import type { ProblemDetailsBody } from "../api/problem";

type ReviewItem = components["schemas"]["ReviewItem"];
type ReviewState = components["schemas"]["ReviewState"];
type StateFilter = "ALL" | ReviewState;
type FinalDecision = "APPROVE" | "REJECT";

type ManualReviewPageProps = {
  onNavigate: (path: string) => void;
};

type QueueFetchResult =
  | { ok: true; items: ReviewItem[]; nextCursor: string | null }
  | { ok: false; problem: ProblemDetailsBody };

function statePillClass(state: ReviewState): string {
  if (state === "OPEN") return "pill-review";
  if (state === "CLAIMED") return "pill-info";
  return "pill-approve";
}

export function ManualReviewPage({ onNavigate }: ManualReviewPageProps) {
  const { session, isAuthenticated, getAuthHeaders, refreshAccessToken } = useAuth();

  const [stateFilter, setStateFilter] = useState<StateFilter>("ALL");
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const queueRequest = useRef(0);

  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [activeDecisionItem, setActiveDecisionItem] = useState<ReviewItem | null>(null);
  const [decisionChoice, setDecisionChoice] = useState<FinalDecision>("APPROVE");
  const [reason, setReason] = useState("");
  const [submittingDecision, setSubmittingDecision] = useState(false);

  const [statusMessage, setStatusMessage] = useState<ReactNode>(null);
  const [validationError, setValidationError] = useState("");
  const [problem, setProblem] = useState<ProblemDetailsBody | null>(null);

  // Preserve Idempotency-Key across network retries for the same action/payload.
const claimKeys = useRef(new Map<string, string>());
const pendingDecision = useRef<{ signature: string; key: string } | null>(null);

  const fetchQueue = useCallback(
    async (filter: StateFilter, next?: string): Promise<QueueFetchResult> => {
      try {
        const query = {
          limit: 50,
          ...(filter !== "ALL" ? { state: filter } : {}),
          ...(next ? { cursor: next } : {}),
        };

        let headers = getAuthHeaders();
        let res = await api.GET("/manual-review-queue", { headers, params: { query } });

        if (res.response.status === 401 && headers.Authorization) {
          const fresh = await refreshAccessToken();
          if (fresh) {
            headers = { Authorization: `Bearer ${fresh}` };
            res = await api.GET("/manual-review-queue", { headers, params: { query } });
          }
        }

        if (res.error || !res.data) {
          return {
            ok: false,
            problem: toProblemDetails(res.error, res.response.status, "Could not load manual review queue"),
          };
        }
        return { ok: true, items: res.data.items, nextCursor: res.data.next_cursor };
      } catch (err) {
        return {
          ok: false,
          problem: {
            title: "Could not reach backend service",
            status: 0,
            code: "NETWORK_ERROR",
            detail: err instanceof Error ? err.message : "Network error",
          },
        };
      }
    },
    [getAuthHeaders, refreshAccessToken],
  );

  const loadQueue = useCallback(
    async (filter: StateFilter, next?: string) => {
      const request = ++queueRequest.current;
      setProblem(null);
      setLoading(true);
      try {
        const result = await fetchQueue(filter, next);
        if (request !== queueRequest.current) return;
        if (!result.ok) {
          setProblem(result.problem);
          return;
        }
        setItems((prev) => (next ? [...prev, ...result.items] : result.items));
        setCursor(result.nextCursor);
      } finally {
        if (request === queueRequest.current) setLoading(false);
      }
    },
    [fetchQueue],
  );

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    const request = ++queueRequest.current;
    void fetchQueue(stateFilter).then((result) => {
      if (!active || request !== queueRequest.current) return;
      setLoading(false);
      setProblem(null);
      if (result.ok) {
        setItems(result.items);
        setCursor(result.nextCursor);
      } else {
        setProblem(result.problem);
      }
    });
    return () => {
      active = false;
    };
  }, [isAuthenticated, fetchQueue, stateFilter]);

  function switchFilter(nextFilter: StateFilter) {
    if (nextFilter === stateFilter) {
      void loadQueue(nextFilter);
      return;
    }
    setItems([]);
    setCursor(null);
    setProblem(null);
    setLoading(true);
    setStateFilter(nextFilter);
    setStatusMessage("");
    setValidationError("");
  }

  async function handleClaim(item: ReviewItem) {
    setProblem(null);
    setStatusMessage("");
    setValidationError("");
    setClaimingId(item.item_id);

    let key = claimKeys.current.get(item.item_id);
    if (!key) {
      key = crypto.randomUUID();
      claimKeys.current.set(item.item_id, key);
    }

    try {
      let headers: Record<string, string> = {
        ...getAuthHeaders(),
        "Idempotency-Key": key,
      };
      let res = await api.POST("/manual-review-queue/{item_id}/claim", {
        headers,
        params: { path: { item_id: item.item_id } },
      });

      if (res.response.status === 401 && headers.Authorization) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = { Authorization: `Bearer ${fresh}`, "Idempotency-Key": key };
          res = await api.POST("/manual-review-queue/{item_id}/claim", {
            headers,
            params: { path: { item_id: item.item_id } },
          });
        }
      }

      if (res.error || !res.data) {
        setProblem(toProblemDetails(res.error, res.response.status, "Could not claim review item"));
        return;
      }

      claimKeys.current.delete(item.item_id);
      setStatusMessage(`Claimed item ${res.data.item_id}. You can now submit a final decision.`);
      setActiveDecisionItem(res.data);
      setDecisionChoice("APPROVE");
      setReason("");
      await loadQueue(stateFilter);
    } catch (err) {
      setProblem({
        title: "Network error while claiming review item",
        status: 0,
        code: "NETWORK_ERROR",
        detail: err instanceof Error ? err.message : "Network error",
      });
    } finally {
      setClaimingId(null);
    }
  }

  function openDecisionForm(item: ReviewItem) {
    setProblem(null);
    setValidationError("");
    setStatusMessage("");
    setActiveDecisionItem(item);
    setDecisionChoice("APPROVE");
    setReason("");
    pendingDecision.current = null;
  }

  async function handleDecisionSubmit(event: FormEvent) {
    event.preventDefault();
    if (!activeDecisionItem || submittingDecision) return;

    setProblem(null);
    setStatusMessage("");
    setValidationError("");

    const cleanedReason = reason.trim();
    if (!cleanedReason || cleanedReason.length > 255) {
      setValidationError("A non-empty reason (1 to 255 characters) is required.");
      return;
    }

    const body = { decision: decisionChoice, reason: cleanedReason };
    const signature = JSON.stringify({ item_id: activeDecisionItem.item_id, ...body });
    if (pendingDecision.current?.signature !== signature) {
      pendingDecision.current = { signature, key: crypto.randomUUID() };
    }

    setSubmittingDecision(true);
    try {
      let headers: Record<string, string> = {
        ...getAuthHeaders(),
        "Idempotency-Key": pendingDecision.current.key,
      };
      let res = await api.POST("/manual-review-queue/{item_id}/decision", {
        headers,
        params: { path: { item_id: activeDecisionItem.item_id } },
        body,
      });

      if (res.response.status === 401 && headers.Authorization) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = {
            Authorization: `Bearer ${fresh}`,
            "Idempotency-Key": pendingDecision.current.key,
          };
          res = await api.POST("/manual-review-queue/{item_id}/decision", {
            headers,
            params: { path: { item_id: activeDecisionItem.item_id } },
            body,
          });
        }
      }

      if (res.error || !res.data) {
        setProblem(toProblemDetails(res.error, res.response.status, "Could not submit final decision"));
        return;
      }

      pendingDecision.current = null;
      // ReviewItem reports queue state, not the outcome after daily quota checks.
      const reviewed = res.data;
      const transactionId = reviewed.transaction_id;
      // Do not leave a stale Decide action available if the refresh fails.
      setItems((previous) => previous.flatMap((item) => {
        if (item.item_id !== reviewed.item_id) return [item];
        return stateFilter === "ALL" || stateFilter === reviewed.state ? [reviewed] : [];
      }));
      setStatusMessage(
        <>
          Review submitted for transaction {transactionId}.{" "}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => onNavigate(`/history?transaction_id=${encodeURIComponent(transactionId)}`)}
          >
            View final decision in timeline
          </button>
        </>,
      );
      setActiveDecisionItem(null);
      setReason("");
      await loadQueue(stateFilter);
    } catch (err) {
      setProblem({
        title: "Network error while submitting decision",
        status: 0,
        code: "NETWORK_ERROR",
        detail: err instanceof Error ? err.message : "Network error",
      });
    } finally {
      setSubmittingDecision(false);
    }
  }

  if (!isAuthenticated) {
    return (
      <main className="panel narrow-panel" dir="ltr">
        <div className="eyebrow-pill">US-04 · Operator Role Required</div>
        <h1>Manual Review Queue</h1>
        <p className="sub">
          Sign in with an active <code>operator</code> account to view flagged transactions, claim items, and record final decisions.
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
            <div className="eyebrow-pill">US-04 · Human-in-the-Loop Decisions</div>
            <h1>Manual Review Queue</h1>
            <p className="sub">
              Claim an open item or take over an expired claim before submitting a final <code>APPROVE</code> or <code>REJECT</code> decision. Only the claiming operator can decide.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            disabled={loading || !!claimingId || submittingDecision}
            onClick={() => void loadQueue(stateFilter)}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        <div className="preset-bar" role="group" aria-label="Filter queue by state">
          {(
            [
              ["ALL", "All items"],
              ["OPEN", "Open"],
              ["CLAIMED", "Claimed"],
              ["DECIDED", "Decided"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`pill-btn${stateFilter === key ? " is-active" : ""}`}
              disabled={!!claimingId || submittingDecision}
              aria-pressed={stateFilter === key}
              onClick={() => switchFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {validationError && (
          <p role="status" className="badge err">
            {validationError}
          </p>
        )}
        {statusMessage && (
          <div className="hint-box" role="status">
            {statusMessage}
          </div>
        )}
        {problem && <ProblemDetails problem={problem} />}
      </section>

      {activeDecisionItem && (
        <section className="panel decision-drawer" aria-label="Final decision form">
          <div className="panel-header">
            <div>
              <div className="eyebrow-pill">Final Operator Decision</div>
              <h2>Decide Item</h2>
              <p className="sub">
                Item: <code>{activeDecisionItem.item_id}</code> · Transaction:{" "}
                <code>{activeDecisionItem.transaction_id}</code>
              </p>
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={submittingDecision}
              onClick={() => {
                setActiveDecisionItem(null);
                setValidationError("");
              }}
            >
              Cancel
            </button>
          </div>

          <form className="form-stack" onSubmit={(event) => void handleDecisionSubmit(event)}>
            <div className="decision-choice-row" role="radiogroup" aria-label="Final decision outcome">
              <label className={`choice-card${decisionChoice === "APPROVE" ? " is-approve" : ""}`}>
                <input
                  type="radio"
                  name="final-decision"
                  disabled={submittingDecision}
                  value="APPROVE"
                  checked={decisionChoice === "APPROVE"}
                  onChange={() => setDecisionChoice("APPROVE")}
                />
                <span>
                  <strong>APPROVE</strong> — Request approval
                </span>
              </label>

              <label className={`choice-card${decisionChoice === "REJECT" ? " is-reject" : ""}`}>
                <input
                  type="radio"
                  name="final-decision"
                  disabled={submittingDecision}
                  value="REJECT"
                  checked={decisionChoice === "REJECT"}
                  onChange={() => setDecisionChoice("REJECT")}
                />
                <span>
                  <strong>REJECT</strong> — Block transfer
                </span>
              </label>
            </div>

            {decisionChoice === "APPROVE" && (
              <p className="hint-box">
                Daily count limits are checked again on submission. The daily amount risk threshold does not block manual approval. Verify the daily total independently when ledger data is incomplete.
              </p>
            )}

            <label className="field">
              <span>Decision reason (mandatory)</span>
              <textarea
                disabled={submittingDecision}
                required
                maxLength={255}
                rows={3}
                placeholder="Explain the verification outcome (recorded in append-only decision history)..."
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>

            <div className="btn-row">
              <button
                type="submit"
                className={decisionChoice === "APPROVE" ? "btn-success" : "btn-danger"}
                disabled={submittingDecision}
              >
                {submittingDecision ? "Submitting…" : `Submit ${decisionChoice}`}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="panel">
        <div className="panel-header">
          <h2>Queue Items{!loading && !problem && ` (${items.length})`}</h2>
          <span className="muted-line">Signed in as: {session?.username}</span>
        </div>

        {items.length === 0 ? (
          <p className="hint-box" role="status">
            {loading ? "Loading manual review queue…" : problem ? "Queue unavailable. Select Refresh to try again." : "No manual review items match the selected state."}
          </p>
        ) : (
          <div className="table-wrap" role="region" aria-label="Manual review items" tabIndex={0}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>State</th>
                  <th>Transaction / Decision ID</th>
                  <th>Item ID</th>
                  <th>Claimed By</th>
                  <th>Created At (UTC)</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const isClaimedByMe =
                    item.state === "CLAIMED" && item.claimed_by === session?.username;
                  return (
                    <tr key={item.item_id}>
                      <td>
                        <span className={`status-pill ${statePillClass(item.state)}`}>
                          {item.state}
                        </span>
                      </td>
                      <td className="mono-cell">
                        <div>TX: {item.transaction_id}</div>
                        <div className="muted-line">DEC: {item.decision_id}</div>
                      </td>
                      <td className="mono-cell">{item.item_id}</td>
                      <td>
                        {item.claimed_by ? (
                          <code>{item.claimed_by}</code>
                        ) : (
                          <span className="muted-line">Unassigned</span>
                        )}
                      </td>
                      <td className="mono-cell">{item.created_at}</td>
                      <td>
                        {(item.state === "OPEN" || (item.reclaimable && !isClaimedByMe)) && (
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={!!claimingId || submittingDecision}
                            onClick={() => void handleClaim(item)}
                          >
                            {claimingId === item.item_id ? "Claiming…" : "Claim"}
                          </button>
                        )}
                        {isClaimedByMe && (
                          <button
                            type="button"
                            className="btn-success"
                            disabled={!!claimingId || submittingDecision}
                            onClick={() => openDecisionForm(item)}
                          >
                            Decide
                          </button>
                        )}
                        {item.state === "CLAIMED" && !isClaimedByMe && !item.reclaimable && (
                          <span className="muted-line">Locked by {item.claimed_by}</span>
                        )}
                        {item.state === "DECIDED" && (
                          <span className="muted-line">Completed</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {cursor && (
          <div className="btn-row">
            <button
              type="button"
              className="btn-secondary"
              disabled={loading || submittingDecision || !!claimingId}
              onClick={() => void loadQueue(stateFilter, cursor)}
            >
              Load more
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
