import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { components } from "../api/schema";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";
import type { ProblemDetailsBody } from "../api/problem";

type Rule = components["schemas"]["RiskRule"];
type Revision = components["schemas"]["RuleRevision"];

type RulesPageProps = {
  onNavigate?: (path: string) => void;
};

function unsafeNumbers(value: unknown): boolean {
  if (typeof value === "number") return !Number.isSafeInteger(value);
  if (value && typeof value === "object") return Object.values(value).some(unsafeNumbers);
  return false;
}

const limits = [
  ["max_amount", "Per transfer (IRR)"],
  ["max_daily_amount", "Daily amount (IRR)"],
  ["max_daily_count", "Daily transfer count"],
] as const;

const lists = [
  ["blocked_ibans", "Blocked IBANs"],
  ["blocked_account_ids", "Blocked account UUIDs"],
  ["blocked_targets", "Mixed identifiers"],
] as const;

export function RulesPage({ onNavigate }: RulesPageProps = {}) {
  const { session, isAuthenticated, refreshAccessToken } = useAuth();
  const [manualToken, setManualToken] = useState("");
  const [rules, setRules] = useState<Rule[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [history, setHistory] = useState<Revision[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyRule, setHistoryRule] = useState<string | null>(null);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [name, setName] = useState("");
  const [type, setType] = useState<Rule["type"]>("AMOUNT_LIMIT");
  const [draft, setParameters] = useState<Record<string, unknown>>({ max_amount: 100 });
  const [otherParameters, setOtherParameters] = useState<Record<string, unknown>>({});
  const [enabled, setEnabled] = useState(false);
  const [effectiveAt, setEffectiveAt] = useState("");
  const [problem, setProblem] = useState<ProblemDetailsBody | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pendingCreate = useRef<{ body: string; key: string } | null>(null);

  const activeToken = session?.accessToken ?? manualToken;

  function changeParameter(key: string, value: string) {
    const updated = { ...draft };
    if (!value) delete updated[key];
    else if (key === "decision") updated[key] = value;
    else if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value))) updated[key] = Number(value);
    else updated[key] = value; // Keep invalid input visible without rounding it.
    setParameters(updated);
  }

  function fail(error: unknown, status: number) {
    const body = error as Partial<ProblemDetailsBody> | undefined;
    setProblem({ title: body?.title ?? "Server communication error", status, ...body });
  }

  useEffect(() => {
    const sessionToken = session?.accessToken;
    if (!sessionToken) return;
    let active = true;
    void api
      .GET("/risk-rules", {
        headers: { Authorization: `Bearer ${sessionToken}` },
        params: { query: { limit: 50 } },
      })
      .then(({ data, error, response }) => {
        if (!active) return;
        if (error || !data) {
          const body = error as Partial<ProblemDetailsBody> | undefined;
          setProblem({ title: body?.title ?? "Server communication error", status: response.status, ...body });
          return;
        }
        setProblem(null);
        setRules(data.items);
        setCursor(data.next_cursor);
      })
      .catch(() => {
        if (active) setMessage("Could not connect to the server.");
      });
    return () => {
      active = false;
    };
  }, [session?.accessToken]);

  async function loadRules(next?: string) {
    setProblem(null);
    try {
      let headers = { Authorization: `Bearer ${activeToken}` };
      let res = await api.GET("/risk-rules", {
        headers,
        params: { query: { limit: 50, ...(next ? { cursor: next } : {}) } },
      });
      if (res.response.status === 401 && isAuthenticated) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = { Authorization: `Bearer ${fresh}` };
          res = await api.GET("/risk-rules", {
            headers,
            params: { query: { limit: 50, ...(next ? { cursor: next } : {}) } },
          });
        }
      }
      if (res.error || !res.data) return fail(res.error, res.response.status);
      setRules((previous) => (next ? [...previous, ...res.data.items] : res.data.items));
      setCursor(res.data.next_cursor);
    } catch {
      setMessage("Could not connect to the server.");
    }
  }

  async function loadHistory(ruleId: string, next?: string) {
    setProblem(null);
    try {
      let headers = { Authorization: `Bearer ${activeToken}` };
      let res = await api.GET("/risk-rules/{rule_id}/audit", {
        headers,
        params: { path: { rule_id: ruleId }, query: { limit: 50, ...(next ? { cursor: next } : {}) } },
      });
      if (res.response.status === 401 && isAuthenticated) {
        const fresh = await refreshAccessToken();
        if (fresh) {
          headers = { Authorization: `Bearer ${fresh}` };
          res = await api.GET("/risk-rules/{rule_id}/audit", {
            headers,
            params: { path: { rule_id: ruleId }, query: { limit: 50, ...(next ? { cursor: next } : {}) } },
          });
        }
      }
      if (res.error || !res.data) return fail(res.error, res.response.status);
      setHistoryRule(ruleId);
      setHistory((previous) => (next ? [...previous, ...res.data.items] : res.data.items));
      setHistoryCursor(res.data.next_cursor);
    } catch {
      setMessage("Could not connect to the server.");
    }
  }

  function edit(rule: Rule) {
    if (unsafeNumbers(rule.parameters)) {
      setMessage("Numbers outside the browser's safe integer range cannot be edited here; use the API.");
      return;
    }
    setEditing(rule);
    setName(rule.name);
    setType(rule.type);
    setParameters({ ...rule.parameters });
    setEnabled(rule.enabled);
    setEffectiveAt(rule.effective_at);
    setMessage("");
  }

  function reset() {
    setEditing(null);
    setName("");
    setType("AMOUNT_LIMIT");
    setParameters({ max_amount: 100 });
    setOtherParameters({});
    setEnabled(false);
    setEffectiveAt("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setProblem(null);
    setMessage("");
    const parsed = { ...draft };
    if (type === "BLOCKLIST") {
      for (const [key, label] of lists) {
        const input = parsed[key];
        if (input === undefined) continue;
        const values = (Array.isArray(input) ? input.join("\n") : String(input)).split(/[\s,]+/).filter(Boolean);
        if (!values.length) {
          delete parsed[key];
          continue;
        }
        for (const value of values) {
          const iban = /^IR[0-9]{24}$/.test(value);
          const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
          if (!((key !== "blocked_account_ids" && iban) || (key !== "blocked_ibans" && uuid))) {
            setMessage('Invalid entry in ' + label);
            return;
          }
        }
        parsed[key] = values;
      }
    }
    if ((effectiveAt && (!/(Z|[+-]\d{2}:\d{2})$/i.test(effectiveAt) || Number.isNaN(Date.parse(effectiveAt))))) {
      setMessage("Enter a valid time with a time zone.");
      return;
    }
    if (type === "AMOUNT_LIMIT") {
      for (const [key, label] of limits) {
        if (key !== "max_amount" && !(key in parsed)) continue;
        const value = parsed[key];
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
          setMessage(`${label} must be a positive safe integer.`);
          return;
        }
      }
      if ("decision" in parsed && parsed.decision !== "REJECT" && parsed.decision !== "REVIEW") {
        setMessage("Decision must be REJECT or REVIEW.");
        return;
      }
    }

    const fields = {
      name,
      parameters: parsed,
      enabled,
      ...(effectiveAt ? { effective_at: new Date(effectiveAt).toISOString() } : {}),
    };
    setBusy(true);
    try {
      const createBody = { ...fields, type };
      const signature = JSON.stringify(createBody);
      if (!editing && pendingCreate.current?.body !== signature) {
        pendingCreate.current = { body: signature, key: crypto.randomUUID() };
      }

      const headers = { Authorization: `Bearer ${activeToken}` };
      const result = editing
        ? await api.PATCH("/risk-rules/{rule_id}", {
            headers,
            params: { path: { rule_id: editing.id } },
            body: { ...fields, expected_revision: editing.revision },
          })
        : await api.POST("/risk-rules", {
            headers: { ...headers, "Idempotency-Key": pendingCreate.current!.key },
            body: createBody,
          });
      if (result.error || !result.data) {
        fail(result.error, result.response.status);
        if (result.response.status === 409) {
          await loadRules();
        }
        return;
      }
      pendingCreate.current = null;
      reset();
      setMessage("Rule saved.");
      await loadRules();
    } catch {
      setMessage("Could not connect to the server; check the rule list before retrying.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="card rules-card" dir="ltr">
      <div className="panel-header">
        <div>
          <div className="eyebrow-pill">US-02 · Risk Rules &amp; Audit History</div>
          <h1>Risk rule management</h1>
          <p className="sub">Create, edit, and review rule history</p>
        </div>
        <button type="button" disabled={!activeToken} onClick={() => void loadRules()}>
          Load rules
        </button>
      </div>

      {isAuthenticated && session ? (
        <p className="hint-box">
          Authenticated via active session as <strong>{session.username}</strong> (<code>manager</code> role required).
        </p>
      ) : (
        <div className="hint-box">
          <label>
            Manager token
            <input
              type="password"
              value={manualToken}
              onChange={(event) => {
                setManualToken(event.target.value);
                setRules([]);
                setCursor(null);
                setHistory([]);
                setHistoryRule(null);
                pendingCreate.current = null;
                reset();
              }}
              autoComplete="off"
            />
          </label>
          {onNavigate && (
            <button type="button" className="btn-secondary" onClick={() => onNavigate("/login")}>
              Or sign in with account
            </button>
          )}
        </div>
      )}

      {problem && <ProblemDetails problem={problem} />}
      {message && <p role="status" className="badge ok">{message}</p>}

      <form onSubmit={(event) => void save(event)}>
        <h2>{editing ? `Edit revision ${editing.revision}` : "New rule"}</h2>
        <label>
          Name
          <input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          Type
          <select
            disabled={!!editing}
            value={type}
            onChange={(event) => {
              const next = event.target.value as Rule["type"];
              setType(next);
              setOtherParameters(draft);
              setParameters(otherParameters);
            }}
          >
            <option value="AMOUNT_LIMIT">Amount limit</option>
            <option value="BLOCKLIST">Blocklist</option>
          </select>
        </label>
        {type === "AMOUNT_LIMIT" && (
          <fieldset disabled={busy}>
            <legend>Transfer limits</legend>
            <p className="sub">Leave either daily limit blank to omit it. Amounts are in IRR.</p>
            {limits.map(([key, label]) => (
              <label key={key}>
                {label}
                <input inputMode="numeric" value={String(draft?.[key] ?? "")}
                  onChange={(event) => changeParameter(key, event.target.value)} />
              </label>
            ))}
            <label>
              Decision on limit breach
              <select value={String(draft?.decision ?? "")} onChange={(event) => changeParameter("decision", event.target.value)}>
                <option value="">Default (REJECT)</option>
                <option value="REJECT">Reject</option>
                <option value="REVIEW">Manual review</option>
              </select>
            </label>
          </fieldset>
        )}
        {type === "BLOCKLIST" && (
          <fieldset disabled={busy}>
            <legend>Blocklist rule</legend>
            <p>Enter one identifier per line. Active registry entries are always rejected.</p>
            {lists.map(([key, label]) => {
              const value = draft[key];
              return <label key={key}>
                {label}
                <textarea value={Array.isArray(value) ? value.join("\n") : String(value ?? "")}
                  onChange={(event) => setParameters({ ...draft, [key]: event.target.value })} />
              </label>;
            })}
            <label>
              Decision for listed identifiers
              <select value={String(draft.decision ?? "")} onChange={(event) => changeParameter("decision", event.target.value)}>
                <option value="">Default (REJECT)</option>
                <option value="REJECT">Reject</option>
                <option value="REVIEW">Manual review</option>
              </select>
            </label>
          </fieldset>
        )}
        <label>
          Effective time (ISO 8601 with time zone)
          <input
            dir="ltr"
            placeholder="2026-11-26T12:00:00Z"
            value={effectiveAt}
            onChange={(event) => setEffectiveAt(event.target.value)}
          />
        </label>
        <label>
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Enabled
        </label>
        <button disabled={!activeToken || busy} type="submit">
          Save
        </button>
        {editing && (
          <button type="button" className="btn-secondary" onClick={reset}>
            Cancel
          </button>
        )}
      </form>

      <h2>Rules ({rules.length})</h2>
      {rules.map((rule) => (
        <section className="rule-item" key={rule.id}>
          <div className="panel-header">
            <div>
              <h2>{rule.name}</h2>
              <p className="sub">
                {rule.type} · Revision {rule.revision} ·{" "}
                <span className={`status-pill ${rule.enabled ? "pill-approve" : "pill-muted"}`}>
                  {rule.enabled ? "Enabled" : "Disabled"}
                </span>
              </p>
            </div>
            <code className="muted-line" dir="ltr">{rule.effective_at}</code>
          </div>
          <pre>{JSON.stringify(rule.parameters, null, 2)}</pre>
          <button type="button" onClick={() => edit(rule)}>
            Edit
          </button>
          <button type="button" className="btn-secondary" onClick={() => void loadHistory(rule.id)}>
            History
          </button>
          {historyRule === rule.id && (
            <div>
              <h3>History</h3>
              {history.map((item) => (
                <section key={item.revision}>
                  <p>
                    Revision {item.revision} · {item.actor} · {item.changed_at}
                  </p>
                  <pre>{JSON.stringify({ before: item.before, after: item.after }, null, 2)}</pre>
                </section>
              ))}
              {historyCursor && (
                <button type="button" className="btn-secondary" onClick={() => void loadHistory(rule.id, historyCursor)}>
                  More history
                </button>
              )}
            </div>
          )}
        </section>
      ))}
      {cursor && (
        <button type="button" className="btn-secondary" onClick={() => void loadRules(cursor)}>
          More rules
        </button>
      )}
    </main>
  );
}