import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api } from "../api/client";
import { toProblemDetails } from "../api/helpers";
import type { ProblemDetailsBody } from "../api/problem";
import type { components } from "../api/schema";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";

type Delivery = components["schemas"]["Delivery"];
type Filter = Delivery["status"] | "ALL";
const filters = ["ALL", "PENDING", "DELIVERED", "FAILED"] as const;
const colors = { PENDING: "pill-review", DELIVERED: "pill-approve", FAILED: "pill-reject" };

export function DeliveriesPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { isAuthenticated } = useAuth();
  if (isAuthenticated) return <DeliveryList />;
  return <main className="panel narrow-panel" dir="ltr">
    <div className="eyebrow-pill">US-07 · Manager / Operator</div>
    <h1>Decision Deliveries</h1>
    <p className="sub">Sign in with an active manager or operator account to inspect deliveries and retry failed sends.</p>
    <button className="btn-primary" onClick={() => onNavigate("/login")}>Sign in</button>
  </main>;
}

function DeliveryList() {
  const { getAuthHeaders, refreshAccessToken } = useAuth();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [items, setItems] = useState<Delivery[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState<ProblemDetailsBody | null>(null);
  const keys = useRef(new Map<string, string>());

  async function authorized<T extends { response: Response }>(send: (headers: Record<string, string>) => Promise<T>) {
    const headers = getAuthHeaders();
    const result = await send(headers);
    if (result.response.status !== 401 || !headers.Authorization) return result;
    const token = await refreshAccessToken();
    return token ? send({ Authorization: `Bearer ${token}` }) : result;
  }

  function load(status: Filter, cursor?: string) {
    setBusy(true);
    setProblem(null);
    setNotice("");
    if (!cursor) {
      setItems([]);
      setNext(null);
    }
    return fetchPage(status, cursor);
  }

  async function fetchPage(status: Filter, cursor?: string, signal?: AbortSignal) {
    try {
      const query = { limit: 25, ...(status === "ALL" ? {} : { status }), ...(cursor ? { cursor } : {}) };
      const res = await authorized(headers => api.GET("/deliveries", { headers, params: { query }, signal }));
      if (signal?.aborted) return;
      const page = res.data;
      if (!page) {
        setProblem(toProblemDetails(res.error, res.response.status, "Could not load deliveries"));
        return;
      }
      setItems(previous => cursor ? [...previous, ...page.items] : page.items);
      setNext(page.next_cursor);
    } catch {
      if (!signal?.aborted) setProblem({ status: 0, title: "Could not reach the delivery service" });
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  const initialLoad = useEffectEvent((signal: AbortSignal) => void fetchPage("ALL", undefined, signal));
  useEffect(() => {
    const controller = new AbortController();
    initialLoad(controller.signal);
    return () => controller.abort();
  }, []);

  async function retry(id: string) {
    setBusy(true);
    setProblem(null);
    setNotice("");
    try {
      // Preserve the same key if the response was lost or the token expired.
      const key = keys.current.get(id) ?? crypto.randomUUID();
      keys.current.set(id, key);
      const res = await authorized(headers => api.POST("/deliveries/{delivery_id}/retry", {
        params: { path: { delivery_id: id } }, headers: { ...headers, "Idempotency-Key": key },
      }));
      const updated = res.data;
      if (!updated || res.response.status !== 202) {
        setProblem(toProblemDetails(res.error, res.response.status, "Retry was not accepted"));
        return;
      }
      keys.current.delete(id);
      setItems(rows => rows.map(row => row.delivery_id === id ? updated : row)
        .filter(row => filter === "ALL" || row.status === filter));
      setNotice("Retry accepted. Refresh to check the final delivery status.");
    } catch {
      setProblem({ status: 0, title: "Retry could not be confirmed. Refresh to check the delivery status." });
    } finally {
      setBusy(false);
    }
  }

  return <main className="page-stack" dir="ltr">
    <section className="panel">
      <div className="panel-header">
        <div>
          <div className="eyebrow-pill">US-07 · Manager / Operator</div>
          <h1>Decision Deliveries</h1>
          <p className="sub">Track decisions sent to S3-PAY and retry failed deliveries.</p>
        </div>
        <button className="btn-secondary" disabled={busy} onClick={() => void load(filter)}>Refresh</button>
      </div>
      <div className="preset-bar" role="group" aria-label="Delivery status">
        {filters.map(status => <button key={status} disabled={busy} aria-pressed={filter === status}
          className={`pill-btn${filter === status ? " is-active" : ""}`}
          onClick={() => { setFilter(status); void load(status); }}>
          {status === "ALL" ? "All deliveries" : status[0] + status.slice(1).toLowerCase()}
        </button>)}
      </div>
      {notice && <p role="status" className="hint-box">{notice}</p>}
      {problem && <ProblemDetails problem={problem} />}
    </section>
    <section className="panel" aria-busy={busy}>
      <h2>Deliveries ({items.length})</h2>
      {busy && <p role="status">Loading…</p>}
      {!busy && !problem && !items.length && !next && <p className="hint-box">No deliveries match the selected status.</p>}
      {!!items.length && <div className="table-wrap" role="region" aria-label="Decision deliveries" tabIndex={0}>
        <table className="data-table">
          <thead><tr><th>Status</th><th>Identifiers</th><th>Attempts</th><th>Last error</th><th>Created at (UTC)</th><th>Action</th></tr></thead>
          <tbody>{items.map(row => <tr key={row.delivery_id}>
            <td><span className={`status-pill ${colors[row.status]}`}>{row.status}</span></td>
            <td className="mono-cell">ID: {row.delivery_id}<br />TX: {row.transaction_id}<br />DEC: {row.decision_id}</td>
            <td>{row.attempts}</td><td>{row.last_error || "—"}</td>
            <td className="mono-cell">{row.created_at}</td>
            <td>{row.status === "FAILED" ? <button className="btn-secondary" disabled={busy}
              onClick={() => void retry(row.delivery_id)}>Retry</button> : "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {next && <div className="btn-row"><button className="btn-secondary" disabled={busy}
        onClick={() => void load(filter, next)}>Load more</button></div>}
    </section>
  </main>;
}
