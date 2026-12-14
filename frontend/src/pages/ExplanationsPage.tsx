import { useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { components } from "../api/schema";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";
import type { ProblemDetailsBody } from "../api/problem";

type Explanation = components["schemas"]["DecisionExplanation"];

type ExplanationsPageProps = {
  onNavigate?: (path: string) => void;
};

export function ExplanationsPage({ onNavigate }: ExplanationsPageProps = {}) {
  const { session, isAuthenticated, refreshAccessToken } = useAuth();
  const [manualToken, setManualToken] = useState("");
  const [decisionId, setDecisionId] = useState("");
  const [loadedId, setLoadedId] = useState("");
  const [items, setItems] = useState<Explanation[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<ProblemDetailsBody | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  const activeToken = session?.accessToken ?? manualToken;

  async function load(id: string, next?: string) {
    if (loading) return;
    setLoading(true);
    setProblem(null);
    setMessage("");
    try {
      let headers = { Authorization: `Bearer ${activeToken}` };
      let res = await api.GET("/risk-assessments/{decision_id}/reasons", {
        headers,
        params: { path: { decision_id: id }, query: { limit: 50, ...(next ? { cursor: next } : {}) } },
      });

      if (res.response.status === 401 && isAuthenticated) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = { Authorization: `Bearer ${fresh}` };
          res = await api.GET("/risk-assessments/{decision_id}/reasons", {
            headers,
            params: { path: { decision_id: id }, query: { limit: 50, ...(next ? { cursor: next } : {}) } },
          });
        }
      }

      if (res.error || !res.data) {
        const body = res.error as Partial<ProblemDetailsBody> | undefined;
        setProblem({ title: body?.title ?? "Could not retrieve reasons", status: res.response.status, ...body });
        return;
      }
      setLoadedId(id);
      setItems((previous) => (next ? [...(previous ?? []), ...res.data.items] : res.data.items));
      setCursor(res.data.next_cursor);
    } catch {
      setMessage("Could not connect to the server.");
    } finally {
      setLoading(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setItems(null);
    setCursor(null);
    void load(decisionId.trim());
  }

  return (
    <main className="card rules-card" dir="ltr">
      <div className="eyebrow-pill">US-08 · Decision Explanations</div>
      <h1>Risk decision reasons</h1>
      <p className="sub">View recorded reasons for a decision ID</p>

      {isAuthenticated && session ? (
        <p className="hint-box">
          Authenticated via active session as <strong>{session.username}</strong>.
        </p>
      ) : (
        onNavigate && (
          <p className="hint-box">
            Sign in once to avoid pasting tokens manually.{" "}
            <button type="button" className="btn-secondary" onClick={() => onNavigate("/login")}>
              Sign in
            </button>
          </p>
        )
      )}

      <form onSubmit={submit}>
        {!isAuthenticated && (
          <label>
            Access token
            <input
              type="password"
              autoComplete="off"
              value={manualToken}
              onChange={(event) => {
                setManualToken(event.target.value);
                setItems(null);
                setCursor(null);
              }}
            />
          </label>
        )}
        <label>
          Decision ID
          <input dir="ltr" required value={decisionId} onChange={(event) => setDecisionId(event.target.value)} />
        </label>
        <button type="submit" disabled={!activeToken || loading}>
          {loading ? "Loading reasons…" : "Load reasons"}
        </button>
      </form>

      {problem && <ProblemDetails problem={problem} />}
      {message && <p role="status" className="badge err">{message}</p>}
      {items && items.length === 0 && <p className="hint-box">No reasons have been recorded.</p>}
      {items?.map((item, index) => (
        <section className="rule-item" key={`${item.code}-${index}`}>
          <h2 dir="ltr">{item.code}</h2>
          <p dir="ltr">{item.message}</p>
          {item.rule_id && (
            <p>
              Rule ID: <code dir="ltr">{item.rule_id}</code>
            </p>
          )}
          {item.rule_revision != null && <p>Rule revision: {item.rule_revision}</p>}
        </section>
      ))}
      {cursor && (
        <button type="button" className="btn-secondary" disabled={loading} onClick={() => void load(loadedId, cursor)}>
          More reasons
        </button>
      )}
    </main>
  );
}
