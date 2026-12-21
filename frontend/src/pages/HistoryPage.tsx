import { useCallback, useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { InitialReasonsButton } from "../components/InitialReasonsButton";
import { toProblemDetails } from "../api/helpers";
import type { components } from "../api/schema";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";
import type { ProblemDetailsBody } from "../api/problem";

type Decision = components["schemas"]["Decision"];
type DecisionEvent = components["schemas"]["DecisionEvent"];
type DecisionFilter = "ALL" | Decision;
type HistoryMode = "search" | "timeline";

type HistoryPageProps = {
  onNavigate: (path: string) => void;
};

type EventsFetchResult =
  | { ok: true; items: DecisionEvent[]; nextCursor: string | null }
  | { ok: false; problem: ProblemDetailsBody };

const INVALID_TX = "Enter a valid transaction UUID (e.g. 0192a7d1-0001-7000-8000-00000000a001).";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TZ_SUFFIX_REGEX = /(Z|[+-]\d{2}:\d{2})$/i;

function decisionBadgeClass(decision: Decision): string {
  if (decision === "APPROVE") return "pill-approve";
  if (decision === "REVIEW") return "pill-review";
  return "pill-reject";
}

function toUtcIso(date: Date): string {
  return date.toISOString().slice(0, 19) + "Z";
}

function validateTimeRange(fromStr: string, toStr: string): string | null {
  if (fromStr) {
    if (!TZ_SUFFIX_REGEX.test(fromStr) || Number.isNaN(Date.parse(fromStr))) {
      return "from must be a valid ISO 8601 timestamp with timezone (e.g. 2026-10-24T00:00:00Z).";
    }
  }
  if (toStr) {
    if (!TZ_SUFFIX_REGEX.test(toStr) || Number.isNaN(Date.parse(toStr))) {
      return "to must be a valid ISO 8601 timestamp with timezone (e.g. 2026-10-25T00:00:00Z).";
    }
  }
  if (fromStr && toStr && Date.parse(fromStr) > Date.parse(toStr)) {
    return "from must not be later than to.";
  }
  return null;
}

export function HistoryPage({ onNavigate }: HistoryPageProps) {
  const { isAuthenticated, getAuthHeaders, refreshAccessToken } = useAuth();

  const initialTransaction = new URLSearchParams(window.location.search).get("transaction_id")?.trim() ?? "";
  const validInitialTransaction = UUID_REGEX.test(initialTransaction);
  const [mode, setMode] = useState<HistoryMode>(initialTransaction ? "timeline" : "search");
  const [searchProblem, setProblem] = useState<ProblemDetailsBody | null>(null);
  const [timelineProblem, setTimelineProblem] = useState<ProblemDetailsBody | null>(null);
  const problem = mode === "search" ? searchProblem : timelineProblem;
  const [validationError, setValidationError] = useState(initialTransaction && !validInitialTransaction ? INVALID_TX : "");

  // Event search state
  const [decisionFilter, setDecisionFilter] = useState<DecisionFilter>("ALL");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [events, setEvents] = useState<DecisionEvent[]>([]);
  const [searchCursor, setSearchCursor] = useState<string | null>(null);
  const [searchLoading, setSearchLoading] = useState(!initialTransaction);
  const searchRequest = useRef(0);
  const appliedFilters = useRef<{ decision: DecisionFilter; from: string; to: string }>({
    decision: "ALL", from: "", to: "",
  });

  // Transaction timeline state
  const [txIdInput, setTxIdInput] = useState(initialTransaction);
  const [loadedTxId, setLoadedTxId] = useState("");
  const [timeline, setTimeline] = useState<DecisionEvent[]>([]);
  const [timelineCursor, setTimelineCursor] = useState<string | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(validInitialTransaction);
  const [comparison, setComparison] = useState<string[]>([]);

  const fetchEvents = useCallback(
    async (
      filters: { decision: DecisionFilter; from: string; to: string },
      next?: string,
    ): Promise<EventsFetchResult> => {
      try {
        const query = {
          limit: 50,
          ...(filters.decision !== "ALL" ? { decision: filters.decision } : {}),
          ...(filters.from ? { from: filters.from } : {}),
          ...(filters.to ? { to: filters.to } : {}),
          ...(next ? { cursor: next } : {}),
        };

        let headers = getAuthHeaders();
        let res = await api.GET("/decision-events", { headers, params: { query } });

        if (res.response.status === 401 && headers.Authorization) {
          const fresh = await refreshAccessToken();
          if (fresh) {
            headers = { Authorization: `Bearer ${fresh}` };
            res = await api.GET("/decision-events", { headers, params: { query } });
          }
        }

        if (res.error || !res.data) {
          return {
            ok: false,
            problem: toProblemDetails(res.error, res.response.status, "Could not load decision events"),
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

  const loadEvents = useCallback(
    async (filters: { decision: DecisionFilter; from: string; to: string }, next?: string) => {
      setValidationError("");

      const rangeError = validateTimeRange(filters.from, filters.to);
      if (rangeError) {
        setValidationError(rangeError);
        return;
      }

      setProblem(null);
      if (!next) {
        setEvents([]);
        setSearchCursor(null);
      }
      const request = ++searchRequest.current;
      setSearchLoading(true);
      try {
        const result = await fetchEvents(filters, next);
        if (request !== searchRequest.current) return;
        if (!result.ok) {
          setProblem(result.problem);
          return;
        }
        appliedFilters.current = filters;
        setEvents((prev) => (next ? [...prev, ...result.items] : result.items));
        setSearchCursor(result.nextCursor);
      } finally {
        if (request === searchRequest.current) setSearchLoading(false);
      }
    },
    [fetchEvents],
  );

  function loadTimeline(transactionId: string, next?: string) {
    const cleaned = transactionId.trim();
    setTimelineProblem(null);
    setValidationError("");
    if (!UUID_REGEX.test(cleaned)) {
      setValidationError(INVALID_TX);
      return;
    }
    if (!next) {
      setTimeline([]);
      setTimelineCursor(null);
      setLoadedTxId("");
      setComparison([]);
    }
    setTimelineLoading(true);
    return fetchTimeline(cleaned, next);
  }

  const fetchTimeline = useCallback(
    async (cleaned: string, next?: string, signal?: AbortSignal) => {
      try {
        const query = { limit: 50, ...(next ? { cursor: next } : {}) };
        let headers = getAuthHeaders();
        let res = await api.GET("/transactions/{transaction_id}/decisions", {
          headers, signal,
          params: { path: { transaction_id: cleaned }, query },
        });
        if (signal?.aborted) return;

        if (res.response.status === 401 && headers.Authorization) {
          const fresh = await refreshAccessToken();
          if (signal?.aborted) return;
          if (fresh) {
            headers = { Authorization: `Bearer ${fresh}` };
            res = await api.GET("/transactions/{transaction_id}/decisions", {
              headers, signal,
              params: { path: { transaction_id: cleaned }, query },
            });
            if (signal?.aborted) return;
          }
        }

        if (res.error || !res.data) {
          setTimelineProblem(toProblemDetails(res.error, res.response.status, "Could not load transaction history"));
          return;
        }

        setLoadedTxId(cleaned);
        setTimeline((prev) => (next ? [...prev, ...res.data.items] : res.data.items));
        setTimelineCursor(res.data.next_cursor);
      } catch (err) {
        if (signal?.aborted) return;
        setTimelineProblem({
          title: "Could not reach backend service",
          status: 0,
          code: "NETWORK_ERROR",
          detail: err instanceof Error ? err.message : "Network error",
        });
      } finally {
        if (!signal?.aborted) setTimelineLoading(false);
      }
    },
    [getAuthHeaders, refreshAccessToken],
  );

  const fetchInitialTimeline = useEffectEvent((id: string, signal: AbortSignal) =>
    fetchTimeline(id, undefined, signal),
  );

  useEffect(() => {
    if (!isAuthenticated || !validInitialTransaction) return;
    const controller = new AbortController();
    void fetchInitialTimeline(initialTransaction, controller.signal);
    return () => controller.abort();
  }, [isAuthenticated, initialTransaction, validInitialTransaction]);

  useEffect(() => {
    if (!isAuthenticated || initialTransaction) return;
    let active = true;
    const request = ++searchRequest.current;
    const filters = appliedFilters.current;
    void fetchEvents(filters).then((result) => {
      if (!active || request !== searchRequest.current) return;
      setSearchLoading(false);
      if (result.ok) {
        setEvents(result.items);
        setSearchCursor(result.nextCursor);
      } else {
        setProblem(result.problem);
      }
    });
    return () => {
      active = false;
    };
  }, [isAuthenticated, fetchEvents, initialTransaction]);

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    void loadEvents({
      decision: decisionFilter,
      from: fromInput.trim(),
      to: toInput.trim(),
    });
  }

  function applyQuickRange(hours: number | null) {
    if (hours === null) {
      setFromInput("");
      setToInput("");
      void loadEvents({ decision: decisionFilter, from: "", to: "" });
      return;
    }
    const now = new Date();
    const from = toUtcIso(new Date(now.getTime() - hours * 60 * 60 * 1000));
    const to = toUtcIso(now);
    setFromInput(from);
    setToInput(to);
    void loadEvents({ decision: decisionFilter, from, to });
  }

  function handleTimelineSubmit(event: FormEvent) {
    event.preventDefault();
    void loadTimeline(txIdInput);
  }

  function openTransactionTimeline(transactionId: string) {
    setMode("timeline");
    setTxIdInput(transactionId);
    void loadTimeline(transactionId);
  }

  if (!isAuthenticated) {
    return (
      <main className="panel narrow-panel" dir="ltr">
        <div className="eyebrow-pill">US-06 · Manager / Operator / Analyst</div>
        <h1>Decision History</h1>
        <p className="sub">
          Sign in with an active <code>manager</code>, <code>operator</code>, or <code>analyst</code> account to search decision events and inspect transaction timelines.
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
            <div className="eyebrow-pill">US-06 · Append-Only Audit Trail</div>
            <h1>Decision History &amp; Event Search</h1>
            <p className="sub">
              Search immutable risk decision events across the service or inspect the chronological timeline of a single transaction.
            </p>
          </div>
          <div className="preset-bar" role="tablist" aria-label="History views">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "search"}
              className={`pill-btn${mode === "search" ? " is-active" : ""}`}
              onClick={() => {
                setMode("search");
                setValidationError("");
              }}
            >
              Event Search
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "timeline"}
              className={`pill-btn${mode === "timeline" ? " is-active" : ""}`}
              onClick={() => {
                setMode("timeline");
                setValidationError("");
              }}
            >
              Transaction Timeline
            </button>
          </div>
        </div>

        {mode === "search" ? (
          <>
            <div className="preset-bar" role="group" aria-label="Quick time filters">
              <button type="button" className="pill-btn" onClick={() => applyQuickRange(null)}>
                All time
              </button>
              <button type="button" className="pill-btn" onClick={() => applyQuickRange(24)}>
                Last 24h
              </button>
              <button type="button" className="pill-btn" onClick={() => applyQuickRange(24 * 7)}>
                Last 7 days
              </button>
            </div>

            <form className="filter-grid" onSubmit={handleSearchSubmit}>
              <label className="field">
                <span>Decision</span>
                <select
                  value={decisionFilter}
                  onChange={(event) => setDecisionFilter(event.target.value as DecisionFilter)}
                >
                  <option value="ALL">All decisions</option>
                  <option value="APPROVE">APPROVE</option>
                  <option value="REVIEW">REVIEW</option>
                  <option value="REJECT">REJECT</option>
                </select>
              </label>

              <label className="field">
                <span>From (inclusive, UTC)</span>
                <input
                  type="text"
                  dir="ltr"
                  placeholder="2026-10-24T00:00:00Z"
                  value={fromInput}
                  onChange={(event) => setFromInput(event.target.value)}
                />
              </label>

              <label className="field">
                <span>To (exclusive, UTC)</span>
                <input
                  type="text"
                  dir="ltr"
                  placeholder="2026-10-25T00:00:00Z"
                  value={toInput}
                  onChange={(event) => setToInput(event.target.value)}
                />
              </label>

              <div className="filter-submit">
                <button type="submit" className="btn-primary" disabled={searchLoading}>
                  {searchLoading ? "Searching…" : "Search events"}
                </button>
              </div>
            </form>
          </>
        ) : (
          <form className="filter-grid" onSubmit={handleTimelineSubmit}>
            <label className="field">
              <span>Transaction ID (UUID)</span>
              <input
                type="text"
                dir="ltr"
                required
                placeholder="0192a7d1-0001-7000-8000-00000000a001"
                value={txIdInput}
                onChange={(event) => setTxIdInput(event.target.value)}
              />
            </label>
            <div className="filter-submit">
              <button type="submit" className="btn-primary" disabled={timelineLoading}>
                {timelineLoading ? "Loading…" : "Load timeline"}
              </button>
            </div>
          </form>
        )}

        {validationError && (
          <p role="status" className="badge err">
            {validationError}
          </p>
        )}
        {problem && <ProblemDetails problem={problem} />}
      </section>

      {mode === "search" ? (
        <section className="panel">
          <div className="panel-header">
            <h2>Decision Events ({events.length})</h2>
            <span className="muted-line">Ordered newest first</span>
          </div>

          {events.length === 0 ? (
            <p className="hint-box" aria-live="polite">
              {searchLoading ? "Loading decision events…" : searchProblem
                ? "Events unavailable. Select Search events to retry."
                : "No decision events matched your search filters."}
            </p>
          ) : (
            <div className="table-wrap" role="region" aria-label="Decision events" tabIndex={0}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Decision</th>
                    <th>Event Type</th>
                    <th>Actor</th>
                    <th>Reason</th>
                    <th>Transaction / Decision ID</th>
                    <th>Created At (UTC)</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((ev) => (
                    <tr key={ev.event_id}>
                      <td>
                        <span className={`status-pill ${decisionBadgeClass(ev.decision)}`}>
                          {ev.decision}
                        </span>
                      </td>
                      <td>
                        <span className="status-pill pill-info">{ev.event_type}</span>
                      </td>
                      <td>
                        <code>{ev.actor}</code>
                      </td>
                      <td>
                        <div>
                          <code>{ev.reason_code}</code>
                        </div>
                        {ev.reason_message && <div className="muted-line">{ev.reason_message}</div>}
                      </td>
                      <td className="mono-cell">
                        <div>TX: {ev.transaction_id}</div>
                        <div className="muted-line">DEC: {ev.decision_id}</div>
                      </td>
                      <td className="mono-cell">{ev.created_at}</td>
                      <td>
                        <InitialReasonsButton decisionId={ev.decision_id} onNavigate={onNavigate} />
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={timelineLoading}
                          onClick={() => openTransactionTimeline(ev.transaction_id)}
                        >
                          Timeline
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {searchCursor && (
            <div className="btn-row">
              <button
                type="button"
                className="btn-secondary"
                disabled={searchLoading}
                onClick={() => void loadEvents(appliedFilters.current, searchCursor)}
              >
                Load more
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Transaction Timeline</h2>
              {loadedTxId && (
                <p className="sub">
                  Append-only history for <code>{loadedTxId}</code> (oldest first)
                </p>
              )}
            </div>
          </div>

          {timeline.length === 0 ? (
            <p className="hint-box" aria-live="polite">
              {timelineLoading
                ? "Loading transaction timeline…"
                : timelineProblem ? "Timeline unavailable. Check the transaction UUID and retry."
                : loadedTxId ? "No decision events for this transaction."
                : "Enter a transaction UUID above or click 'Timeline' on any event in Event Search."}
            </p>
          ) : (
            <>
            <p>Select two events to compare their recorded decisions.</p>
            <ol className="timeline-list">
              {timeline.map((ev, index) => (
                <li className="timeline-item" key={ev.event_id}>
                  <div className="timeline-marker" aria-hidden="true">
                    {index + 1}
                  </div>
                  <div className="timeline-card">
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`Compare event ${ev.event_id}`}
                        checked={comparison.includes(ev.event_id)}
                        disabled={!comparison.includes(ev.event_id) && comparison.length >= 2}
                        onChange={(event) => setComparison((selected) => event.target.checked
                          ? [...selected, ev.event_id]
                          : selected.filter((id) => id !== ev.event_id))}
                      />
                      Compare
                    </label>
                    <div className="timeline-top">
                      <div className="btn-row" style={{ marginTop: 0 }}>
                        <span className={`status-pill ${decisionBadgeClass(ev.decision)}`}>
                          {ev.decision}
                        </span>
                        <span className="status-pill pill-info">{ev.event_type}</span>
                        <span className="status-pill pill-muted">Actor: {ev.actor}</span>
                      </div>
                      <code className="muted-line">{ev.created_at}</code>
                    </div>

                    <div className="timeline-reason">
                      <strong>
                        <code>{ev.reason_code}</code>
                      </strong>
                      {ev.reason_message && <p>{ev.reason_message}</p>}
                    </div>

                    <div className="timeline-meta">
                      <span>
                        Event ID: <code>{ev.event_id}</code>
                      </span>
                      <span>
                        Decision ID: <code>{ev.decision_id}</code>
                      </span>
                      {ev.event_type === "INITIAL_EVALUATION" && (
                        <InitialReasonsButton decisionId={ev.decision_id} onNavigate={onNavigate} />
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            {comparison.length === 2 && (
              <section aria-label="Decision comparison">
                <h3>Recorded decision comparison</h3>
                {comparison.map((id) => {
                  const selected = timeline.find((item) => item.event_id === id);
                  if (!selected) return null;
                  return (
                    <div className="hint-box" key={id}>
                      <p>{selected.event_type}: {selected.decision}</p>
                      <p>Actor: {selected.actor}</p>
                      <p>Reason: {selected.reason_code} — {selected.reason_message}</p>
                      <p>Rule revision: {selected.rule_revision ?? "Not recorded"}</p>
                    </div>
                  );
                })}
              </section>
            )}
            </>
          )}

          {timelineCursor && loadedTxId && (
            <div className="btn-row">
              <button
                type="button"
                className="btn-secondary"
                disabled={timelineLoading}
                onClick={() => void loadTimeline(loadedTxId, timelineCursor)}
              >
                Load more events
              </button>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
