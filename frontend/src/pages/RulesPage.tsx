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
  ["max_amount", "سقف هر انتقال (ریال)"],
  ["max_daily_amount", "آستانه ریسک مبلغ روزانه (ریال)"],
  ["max_daily_count", "سقف تعداد انتقال روزانه"],
] as const;

const lists = [
  ["blocked_ibans", "شباهای مسدود"],
  ["blocked_account_ids", "شناسهٔ حساب‌های مسدود (UUID)"],
  ["blocked_targets", "ترکیب شبا و شناسهٔ حساب"],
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
    setProblem({ title: body?.title ?? "خطا در ارتباط با سرور", status, ...body });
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
          setProblem({ title: body?.title ?? "خطا در ارتباط با سرور", status: response.status, ...body });
          return;
        }
        setProblem(null);
        setRules(data.items);
        setCursor(data.next_cursor);
      })
      .catch(() => {
        if (active) setMessage("ارتباط با سرور برقرار نشد.");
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
      setMessage("ارتباط با سرور برقرار نشد.");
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
      setMessage("ارتباط با سرور برقرار نشد.");
    }
  }

  function edit(rule: Rule) {
    if (unsafeNumbers(rule.parameters)) {
      setMessage("مقدار این قانون از محدودهٔ اعداد دقیق مرورگر خارج است. برای ویرایش از API استفاده کنید.");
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
            setMessage('مقدار نامعتبر در فیلد ' + label);
            return;
          }
        }
        parsed[key] = values;
      }
    }
    if (effectiveAt && (!/(Z|[+-]\d{2}:\d{2})$/i.test(effectiveAt) || Number.isNaN(Date.parse(effectiveAt)))) {
      setMessage("زمان معتبر را با منطقهٔ زمانی وارد کنید.");
      return;
    }
    if (type === "AMOUNT_LIMIT") {
      for (const [key, label] of limits) {
        if (key !== "max_amount" && !(key in parsed)) continue;
        const value = parsed[key];
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
          setMessage(`${label} باید عدد صحیح مثبت در محدودهٔ مجاز مرورگر باشد.`);
          return;
        }
      }
      if ("decision" in parsed && parsed.decision !== "REJECT" && parsed.decision !== "REVIEW") {
        setMessage("تصمیم باید رد یا بررسی دستی باشد.");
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
        if (result.response.status === 409) await loadRules();
        fail(result.error, result.response.status);
        return;
      }
      pendingCreate.current = null;
      reset();
      setMessage("قانون ذخیره شد.");
      await loadRules();
    } catch {
      setMessage("ارتباط برقرار نشد. پیش از تلاش دوباره، فهرست قوانین را بررسی کنید.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="card rules-card" lang="fa" dir="rtl">
      <div className="panel-header">
        <div>
          <div className="eyebrow-pill">قوانین ریسک و تاریخچهٔ تغییرات</div>
          <h1>مدیریت قوانین ریسک</h1>
          <p className="sub">ایجاد و ویرایش قوانین و مشاهدهٔ تاریخچهٔ هر نسخه</p>
        </div>
        <button type="button" disabled={!activeToken} onClick={() => void loadRules()}>
          دریافت قوانین
        </button>
      </div>

      {isAuthenticated && session ? (
        <p className="hint-box">
          کاربر فعلی <bdi>{session.username}</bdi> است. دسترسی مدیر لازم است.
        </p>
      ) : (
        <div className="hint-box">
          <label>
            توکن مدیر
            <input
              type="password" dir="ltr"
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
              ورود با حساب کاربری
            </button>
          )}
        </div>
      )}

      {problem && <ProblemDetails problem={problem} />}
      {message && <p role="status" className="badge ok">{message}</p>}

      <form onSubmit={(event) => void save(event)}>
        <h2>{editing ? `ویرایش نسخهٔ ${editing.revision}` : "قانون جدید"}</h2>
        <label>
          نام قانون
          <input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          نوع قانون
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
            <option value="AMOUNT_LIMIT">سقف انتقال</option>
            <option value="BLOCKLIST">فهرست سیاه</option>
          </select>
        </label>
        {type === "AMOUNT_LIMIT" && (
          <fieldset disabled={busy}>
            <legend>محدودیت‌های انتقال</legend>
            <p className="sub">مبلغ‌ها به ریال هستند. عبور از آستانه ریسک مبلغ روزانه همیشه به بررسی دستی می‌رود؛ سقف قطعی حساب را سرویس پرداخت اعمال می‌کند.</p>
            {limits.map(([key, label]) => (
              <label key={key}>
                {label}
                <input dir="ltr" inputMode="numeric" value={String(draft?.[key] ?? "")}
                  onChange={(event) => changeParameter(key, event.target.value)} />
              </label>
            ))}
            <label>
              تصمیم سایر محدودیت‌ها
              <select value={String(draft?.decision ?? "")} onChange={(event) => changeParameter("decision", event.target.value)}>
                <option value="">پیش‌فرض (رد)</option>
                <option value="REJECT">رد</option>
                <option value="REVIEW">بررسی دستی</option>
              </select>
            </label>
          </fieldset>
        )}
        {type === "BLOCKLIST" && (
          <fieldset disabled={busy}>
            <legend>قانون فهرست سیاه</legend>
            <p>هر شناسه را در یک خط وارد کنید. انتقال‌های منطبق با فهرست سیاه فعال همیشه رد می‌شوند.</p>
            {lists.map(([key, label]) => {
              const value = draft[key];
              return <label key={key}>
                {label}
                <textarea dir="ltr" value={Array.isArray(value) ? value.join("\n") : String(value ?? "")}
                  onChange={(event) => setParameters({ ...draft, [key]: event.target.value })} />
              </label>;
            })}
            <label>
              تصمیم برای شناسه‌های این قانون
              <select value={String(draft.decision ?? "")} onChange={(event) => changeParameter("decision", event.target.value)}>
                <option value="">پیش‌فرض (رد)</option>
                <option value="REJECT">رد</option>
                <option value="REVIEW">بررسی دستی</option>
              </select>
            </label>
          </fieldset>
        )}
        <label>
          زمان اجرا با منطقهٔ زمانی (ISO 8601)
          <input
            dir="ltr"
            placeholder="2026-11-26T12:00:00Z"
            value={effectiveAt}
            onChange={(event) => setEffectiveAt(event.target.value)}
          />
        </label>
        <label>
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> فعال
        </label>
        <button disabled={!activeToken || busy} type="submit">
          ذخیره
        </button>
        {editing && (
          <button type="button" className="btn-secondary" onClick={reset}>
            انصراف
          </button>
        )}
      </form>

      <h2>قوانین ({rules.length})</h2>
      {rules.map((rule) => (
        <section className="rule-item" key={rule.id}>
          <div className="panel-header">
            <div>
              <h2>{rule.name}</h2>
              <p className="sub">
                {rule.type === "AMOUNT_LIMIT" ? "سقف انتقال" : "فهرست سیاه"} · نسخهٔ {rule.revision} ·{" "}
                <span className={`status-pill ${rule.enabled ? "pill-approve" : "pill-muted"}`}>
                  {rule.enabled ? "فعال" : "غیرفعال"}
                </span>
              </p>
            </div>
            <code className="muted-line" dir="ltr">{rule.effective_at}</code>
          </div>
          <pre dir="ltr">{JSON.stringify(rule.parameters, null, 2)}</pre>
          <button type="button" onClick={() => edit(rule)}>
            ویرایش
          </button>
          <button type="button" className="btn-secondary" onClick={() => void loadHistory(rule.id)}>
            تاریخچه
          </button>
          {historyRule === rule.id && (
            <div>
              <h3>تاریخچه</h3>
              {history.map((item) => (
                <section key={item.revision}>
                  <p>
                    نسخهٔ {item.revision} · {item.actor} · {item.changed_at}
                  </p>
                  <pre dir="ltr">{JSON.stringify({ before: item.before, after: item.after }, null, 2)}</pre>
                </section>
              ))}
              {historyCursor && (
                <button type="button" className="btn-secondary" onClick={() => void loadHistory(rule.id, historyCursor)}>
                  تاریخچهٔ بیشتر
                </button>
              )}
            </div>
          )}
        </section>
      ))}
      {cursor && (
        <button type="button" className="btn-secondary" onClick={() => void loadRules(cursor)}>
          قوانین بیشتر
        </button>
      )}
    </main>
  );
}
