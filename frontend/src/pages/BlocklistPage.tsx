import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { toProblemDetails } from "../api/helpers";
import type { components } from "../api/schema";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";
import type { ProblemDetailsBody } from "../api/problem";

type BlockedItem = components["schemas"]["BlockedIdentifier"];
type ActiveFilter = "all" | "active" | "inactive";

type BlocklistPageProps = {
  onNavigate: (path: string) => void;
};

type FetchListResult =
  | { ok: true; items: BlockedItem[]; nextCursor: string | null }
  | { ok: false; problem: ProblemDetailsBody };

const IBAN_REGEX = /^IR[0-9]{24}$/;

function filterToQuery(filter: ActiveFilter): boolean | undefined {
  if (filter === "active") return true;
  if (filter === "inactive") return false;
  return undefined;
}

export function BlocklistPage({ onNavigate }: BlocklistPageProps) {
  const { isAuthenticated, getAuthHeaders, refreshAccessToken } = useAuth();

  const [filter, setFilter] = useState<ActiveFilter>("all");
  const [items, setItems] = useState<BlockedItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [listFailed, setListFailed] = useState(false);
  const listRequest = useRef(0);
  const [submitting, setSubmitting] = useState(false);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);

  const writing = submitting || deactivatingId !== null;
  const [accountId, setAccountId] = useState("");
  const [iban, setIban] = useState("");
  const [reason, setReason] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [validationError, setValidationError] = useState("");
  const [problem, setProblem] = useState<ProblemDetailsBody | null>(null);

  const pendingCreate = useRef<{ signature: string; key: string } | null>(null);

  const fetchList = useCallback(
    async (targetFilter: ActiveFilter, next?: string): Promise<FetchListResult> => {
      try {
        const activeParam = filterToQuery(targetFilter);
        const query = {
          limit: 50,
          ...(activeParam !== undefined ? { active: activeParam } : {}),
          ...(next ? { cursor: next } : {}),
        };

        let headers = getAuthHeaders();
        let res = await api.GET("/blocked-identifiers", { headers, params: { query } });

        if (res.response.status === 401 && headers.Authorization) {
          const fresh = await refreshAccessToken();
          if (fresh) {
            headers = { Authorization: `Bearer ${fresh}` };
            res = await api.GET("/blocked-identifiers", { headers, params: { query } });
          }
        }

        if (res.error || !res.data) {
          return {
            ok: false,
            problem: toProblemDetails(res.error, res.response.status, "Could not load blocked identifiers"),
          };
        }
        return { ok: true, items: res.data.items, nextCursor: res.data.next_cursor };
      } catch (err) {
        return {
          ok: false,
          problem: {
            title: "Could not connect to backend",
            status: 0,
            code: "NETWORK_ERROR",
            detail: err instanceof Error ? err.message : "Network error",
          },
        };
      }
    },
    [getAuthHeaders, refreshAccessToken],
  );

  const loadList = useCallback(
    async (targetFilter: ActiveFilter, next?: string) => {
      setProblem(null);
      const request = ++listRequest.current;
      setLoading(true);
      try {
        const result = await fetchList(targetFilter, next);
        if (request !== listRequest.current) return;
        setListFailed(!result.ok);
        if (!result.ok) {
          setProblem(result.problem);
          return;
        }
        setItems((prev) => (next ? [...prev, ...result.items] : result.items));
        setCursor(result.nextCursor);
      } finally {
        if (request === listRequest.current) setLoading(false);
      }
    },
    [fetchList],
  );

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    const request = ++listRequest.current;
    void fetchList("all").then((result) => {
      if (!active || request !== listRequest.current) return;
      setLoading(false);
      setListFailed(!result.ok);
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
  }, [isAuthenticated, fetchList]);

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    setProblem(null);
    setStatusMessage("");
    setValidationError("");

    const normalizedIban = iban.trim().toUpperCase();
    const cleanedReason = reason.trim();

    if (!IBAN_REGEX.test(normalizedIban)) {
      setValidationError("IBAN must start with 'IR' followed by exactly 24 digits (26 characters total).");
      return;
    }
    if (!cleanedReason || cleanedReason.length > 255) {
      setValidationError("Reason is required and must be at most 255 characters.");
      return;
    }

    const body = { kind: "IBAN" as const, value: normalizedIban,
      ...(accountId.trim() ? { account_id: accountId.trim() } : {}), reason: cleanedReason };
    const signature = JSON.stringify(body);
    if (pendingCreate.current?.signature !== signature) {
      pendingCreate.current = { signature, key: crypto.randomUUID() };
    }

    setSubmitting(true);
    try {
      let headers: Record<string, string> = {
        ...getAuthHeaders(),
        "Idempotency-Key": pendingCreate.current.key,
      };
      let res = await api.POST("/blocked-identifiers", { headers, body });

      if (res.response.status === 401 && headers.Authorization) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = {
            Authorization: `Bearer ${fresh}`,
            "Idempotency-Key": pendingCreate.current.key,
          };
          res = await api.POST("/blocked-identifiers", { headers, body });
        }
      }

      if (res.error || !res.data) {
        setProblem(toProblemDetails(res.error, res.response.status, "Could not block IBAN"));
        return;
      }

      pendingCreate.current = null;
      setIban("");
      setAccountId("");
      setReason("");
      setStatusMessage(`Blocked ${res.data.value}.`);
      await loadList(filter);
    } catch (err) {
      setProblem({
        title: "Network error while blocking IBAN",
        status: 0,
        code: "NETWORK_ERROR",
        detail: err instanceof Error ? err.message : "Check the list before retrying.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeactivate(entry: BlockedItem) {
    setProblem(null);
    setStatusMessage("");
    setDeactivatingId(entry.id);
    try {
      let headers = getAuthHeaders();
      let res = await api.DELETE("/blocked-identifiers/{id}", {
        headers,
        params: { path: { id: entry.id } },
      });

      if (res.response.status === 401 && headers.Authorization) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = { Authorization: `Bearer ${fresh}` };
          res = await api.DELETE("/blocked-identifiers/{id}", {
            headers,
            params: { path: { id: entry.id } },
          });
        }
      }

      if (res.error || !res.response.ok) {
        setProblem(toProblemDetails(res.error, res.response.status, "Could not deactivate identifier"));
        return;
      }

      setStatusMessage(`Deactivated ${entry.value} (audit record preserved).`);
      await loadList(filter);
    } catch (err) {
      setProblem({
        title: "Network error while deactivating identifier",
        status: 0,
        code: "NETWORK_ERROR",
        detail: err instanceof Error ? err.message : "Network error",
      });
    } finally {
      setDeactivatingId(null);
    }
  }

  function switchFilter(nextFilter: ActiveFilter) {
    if (nextFilter !== filter) {
      setItems([]);
      setCursor(null);
    }
    setFilter(nextFilter);
    setStatusMessage("");
    void loadList(nextFilter);
  }

  if (!isAuthenticated) {
    return (
      <main className="panel narrow-panel" dir="ltr">
        <div className="eyebrow-pill">US-05 · Manager Role Required</div>
        <h1>Blocklist (IBAN)</h1>
        <p className="sub">
          Sign in with an active <code>manager</code> account to view, add, or deactivate blocked IBANs.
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
            <div className="eyebrow-pill">US-05 · Blocklist Management</div>
            <h1>Blocked Identifiers (IBAN)</h1>
            <p className="sub">
              Active IBANs are enforced immediately by the S4-RSK risk engine. Deactivation performs a soft delete and keeps audit history.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            disabled={loading || writing}
            onClick={() => void loadList(filter)}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        <form className="filter-grid" onSubmit={(event) => void handleCreate(event)}>
          <label className="field">
            <span>Iranian IBAN (IR + 24 digits)</span>
            <input
              type="text"
              dir="ltr"
              required
              maxLength={26}
              placeholder="IR760990000000100324200001"
              disabled={writing}
              value={iban}
              onChange={(event) => setIban(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Internal account UUID (required to block internal transfers)</span>
            <input dir="ltr" value={accountId} disabled={writing}
              onChange={(event) => setAccountId(event.target.value)} />
          </label>
          <label className="field">
            <span>Reason</span>
            <input
              type="text"
              required
              maxLength={255}
              placeholder="e.g. Confirmed fraud destination"
              disabled={writing}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="filter-submit">
            <button type="submit" className="btn-primary" disabled={writing || loading}>
              {submitting ? "Blocking…" : "Block IBAN"}
            </button>
          </div>
        </form>

        {validationError && (
          <p role="status" className="badge err">
            {validationError}
          </p>
        )}
        {statusMessage && (
          <p role="status" className="badge ok">
            {statusMessage}
          </p>
        )}
        {problem && <ProblemDetails problem={problem} />}
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>Registry ({items.length})</h2>
          <div className="preset-bar" role="group" aria-label="Filter by status">
            {(
              [
                ["all", "All"],
                ["active", "Active only"],
                ["inactive", "Deactivated"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`pill-btn${filter === key ? " is-active" : ""}`}
                aria-pressed={filter === key}
                disabled={writing}
                onClick={() => switchFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {items.length === 0 ? (
          <p className="hint-box" aria-live="polite">
            {loading ? "Loading blocked identifiers…" : listFailed
              ? "Registry unavailable. Select Refresh to try again."
              : "No blocked identifiers match the current filter."}
          </p>
        ) : (
          <div className="table-wrap" role="region" aria-label="Blocked identifiers" tabIndex={0}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>IBAN</th>
                  <th>Reason</th>
                  <th>Created By</th>
                  <th>Timestamps (UTC)</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((entry) => (
                  <tr key={entry.id}>
                    <td>
                      <span className={`status-pill ${entry.active ? "pill-reject" : "pill-muted"}`}>
                        {entry.active ? "ACTIVE" : "INACTIVE"}
                      </span>
                    </td>
                    <td>
                      <code>{entry.value}</code>
                      {entry.account_id && <div><code>{entry.account_id}</code></div>}
                    </td>
                    <td>{entry.reason}</td>
                    <td>{entry.created_by}</td>
                    <td className="mono-cell">
                      <div>Added: {entry.created_at}</div>
                      {entry.deactivated_at && (
                        <div className="muted-line">Deactivated: {entry.deactivated_at}</div>
                      )}
                    </td>
                    <td>
                      {entry.active ? (
                        <button
                          type="button"
                          className="btn-danger-outline"
                          disabled={loading || writing}
                          onClick={() => void handleDeactivate(entry)}
                        >
                          {deactivatingId === entry.id ? "Deactivating…" : "Deactivate"}
                        </button>
                      ) : (
                        <span className="muted-line">Archived</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {cursor && (
          <div className="btn-row">
            <button
              type="button"
              className="btn-secondary"
              disabled={loading || writing}
              onClick={() => void loadList(filter, cursor)}
            >
              Load more
            </button>
          </div>
        )}
      </section>
    </main>
  );
}