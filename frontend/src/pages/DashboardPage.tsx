import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { toProblemDetails } from "../api/helpers";
import type { components } from "../api/schema";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";
import type { ProblemDetailsBody } from "../api/problem";

type RiskStatistics = components["schemas"]["RiskStatistics"];
type PresetKey = "24h" | "7d" | "30d" | "today";

type DashboardPageProps = {
  onNavigate: (path: string) => void;
};

function toUtcInputValue(date: Date): string {
  return date.toISOString().slice(0, 19) + "Z";
}

function buildPresetRange(preset: PresetKey): { start: string; end: string } {
  const now = new Date();
  if (preset === "today") {
    const startOfDay = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0),
    );
    const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
    return { start: toUtcInputValue(startOfDay), end: toUtcInputValue(endOfDay) };
  }
  const hours = preset === "24h" ? 24 : preset === "7d" ? 24 * 7 : 24 * 30;
  const start = new Date(now.getTime() - hours * 60 * 60 * 1000);
  return { start: toUtcInputValue(start), end: toUtcInputValue(now) };
}

function pct(part: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function DecisionDonut({
  approve,
  review,
  reject,
}: {
  approve: number;
  review: number;
  reject: number;
}) {
  const total = approve + review + reject;
  const radius = 56;
  const circumference = 2 * Math.PI * radius;

  const segments = [
    { key: "APPROVE", value: approve, color: "#22c55e" },
    { key: "REVIEW", value: review, color: "#f59e0b" },
    { key: "REJECT", value: reject, color: "#ef4444" },
  ];

  let offset = 0;

  return (
    <div className="donut-wrap">
      <svg className="donut-svg" viewBox="0 0 148 148" role="img" aria-label="Decision distribution chart">
        <circle className="donut-track" cx="74" cy="74" r={radius} strokeWidth="18" fill="none" />
        {total > 0 &&
          segments.map((seg) => {
            if (seg.value === 0) return null;
            const dash = (seg.value / total) * circumference;
            const dashOffset = -offset;
            offset += dash;
            return (
              <circle
                key={seg.key}
                cx="74"
                cy="74"
                r={radius}
                stroke={seg.color}
                strokeWidth="18"
                fill="none"
                strokeDasharray={`${dash} ${circumference - dash}`}
                strokeDashoffset={dashOffset}
                transform="rotate(-90 74 74)"
              />
            );
          })}
        <text x="74" y="70" textAnchor="middle" className="donut-total">
          {total.toLocaleString("en-US")}
        </text>
        <text x="74" y="88" textAnchor="middle" className="donut-caption">
          assessments
        </text>
      </svg>

      <div className="donut-legend">
        {segments.map((seg) => (
          <div className="legend-row" key={seg.key}>
            <span className="legend-label">
              <span className="legend-dot" style={{ background: seg.color }} aria-hidden="true" />
              {seg.key}
            </span>
            <span className="legend-val">
              <strong>{seg.value.toLocaleString("en-US")}</strong> ({pct(seg.value, total)}%)
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const { getAuthHeaders, refreshAccessToken } = useAuth();
  const initialRange = buildPresetRange("24h");

  const [activePreset, setActivePreset] = useState<PresetKey | "custom">("24h");
  const [startInput, setStartInput] = useState(initialRange.start);
  const [endInput, setEndInput] = useState(initialRange.end);
  const [stats, setStats] = useState<RiskStatistics | null>(null);
  const latestRequest = useRef(0);
  const [loading, setLoading] = useState(false);
  const [validationError, setValidationError] = useState("");
  const [problem, setProblem] = useState<ProblemDetailsBody | null>(null);

  const fetchStats = useCallback(
    async (start: string, end: string) => {
      setValidationError("");
      setProblem(null);

      const startMs = Date.parse(start);
      const endMs = Date.parse(end);
      if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
        setValidationError("Enter valid ISO 8601 UTC timestamps (e.g. 2026-10-24T00:00:00Z).");
        return;
      }
      if (startMs > endMs) {
        setValidationError("start must not be later than end.");
        return;
      }

      const request = ++latestRequest.current;
      setStats(null);
      setLoading(true);
      try {
        let headers = getAuthHeaders();
        let res = await api.GET("/risk-statistics", {
          headers,
          params: { query: { start, end } },
        });

        if (request !== latestRequest.current) return;
        if (res.response.status === 401 && headers.Authorization) {
          const fresh = await refreshAccessToken();
          if (request !== latestRequest.current) return;
          if (fresh) {
            headers = { Authorization: `Bearer ${fresh}` };
            res = await api.GET("/risk-statistics", {
              headers,
              params: { query: { start, end } },
            });
          }
        }

        if (request !== latestRequest.current) return;
        if (res.error || !res.data) {
          setProblem(toProblemDetails(res.error, res.response.status, "Could not load risk statistics"));
          return;
        }
        setStats(res.data);
      } catch (err) {
        if (request !== latestRequest.current) return;
        setProblem({
          title: "Could not reach backend service",
          status: 0,
          code: "NETWORK_ERROR",
          detail: err instanceof Error ? err.message : "Network error",
        });
      } finally {
        if (request === latestRequest.current) setLoading(false);
      }
    },
    [getAuthHeaders, refreshAccessToken],
  );

  useEffect(() => {
    void fetchStats(initialRange.start, initialRange.end);
    // Load initial 24h snapshot once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyPreset(preset: PresetKey) {
    const range = buildPresetRange(preset);
    setActivePreset(preset);
    setStartInput(range.start);
    setEndInput(range.end);
    void fetchStats(range.start, range.end);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setActivePreset("custom");
    void fetchStats(startInput.trim(), endInput.trim());
  }

  const approve = stats?.decisions.APPROVE ?? 0;
  const review = stats?.decisions.REVIEW ?? 0;
  const reject = stats?.decisions.REJECT ?? 0;
  const total = approve + review + reject;

  return (
    <main className="page-stack" dir="ltr">
      <section className="panel">
        <div className="panel-header">
          <div>
            <div className="eyebrow-pill">US-03 · Risk Statistics</div>
            <h1>Risk Decision Dashboard</h1>
            <p className="sub">
              Initial automated decisions in half-open UTC window <code>[start, end)</code> plus live manual review queue size.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            disabled={loading}
            onClick={() => void fetchStats(startInput.trim(), endInput.trim())}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        <div className="preset-bar" role="group" aria-label="Time range presets">
          {(
            [
              ["24h", "Last 24h"],
              ["today", "Today (UTC)"],
              ["7d", "Last 7 days"],
              ["30d", "Last 30 days"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`pill-btn${activePreset === key ? " is-active" : ""}`}
              aria-pressed={activePreset === key}
              onClick={() => applyPreset(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <form className="filter-grid" onSubmit={handleSubmit}>
          <label className="field">
            <span>Start (inclusive, UTC)</span>
            <input
              type="text"
              dir="ltr"
              required
              value={startInput}
              onChange={(event) => {
                setActivePreset("custom");
                setStartInput(event.target.value);
              }}
            />
          </label>
          <label className="field">
            <span>End (exclusive, UTC)</span>
            <input
              type="text"
              dir="ltr"
              required
              value={endInput}
              onChange={(event) => {
                setActivePreset("custom");
                setEndInput(event.target.value);
              }}
            />
          </label>
          <div className="filter-submit">
            <button type="submit" className="btn-primary" disabled={loading}>
              Apply range
            </button>
          </div>
        </form>

        <p aria-live="polite" className="sub">
          {loading ? "Loading risk statistics…" : problem ? "Statistics unavailable." : stats ?
            `Showing ${stats.start} to ${stats.end} (UTC).` : null}
        </p>
        {validationError && (
          <p role="status" className="badge err">
            {validationError}
          </p>
        )}
        {problem && <ProblemDetails problem={problem} />}
      </section>

      {stats && (
        <>
          <section className="kpi-grid" aria-label="Key risk metrics">
            <article className="kpi-card">
              <div className="kpi-label">Total Evaluated</div>
              <div className="kpi-value">{total.toLocaleString("en-US")}</div>
              <div className="kpi-meta">Initial decisions in range</div>
            </article>

            <article className="kpi-card kpi-approve">
              <div className="kpi-label">Approved</div>
              <div className="kpi-value">{approve.toLocaleString("en-US")}</div>
              <div className="kpi-meta">{pct(approve, total)}% of total</div>
            </article>

            <article className="kpi-card kpi-review">
              <div className="kpi-label">Sent to Review</div>
              <div className="kpi-value">{review.toLocaleString("en-US")}</div>
              <div className="kpi-meta">{pct(review, total)}% of total</div>
            </article>

            <article className="kpi-card kpi-reject">
              <div className="kpi-label">Rejected</div>
              <div className="kpi-value">{reject.toLocaleString("en-US")}</div>
              <div className="kpi-meta">{pct(reject, total)}% of total</div>
            </article>
          </section>

          <section className="dashboard-split">
            <article className="panel">
              <h2>Decision Breakdown</h2>
              <p className="sub">
                Window: <code>{stats.start}</code> → <code>{stats.end}</code>
              </p>

              <DecisionDonut approve={approve} review={review} reject={reject} />

              <div className="stacked-bar" aria-hidden="true">
                {total > 0 ? (
                  <>
                    <div className="bar-seg bar-approve" style={{ width: `${pct(approve, total)}%` }} />
                    <div className="bar-seg bar-review" style={{ width: `${pct(review, total)}%` }} />
                    <div className="bar-seg bar-reject" style={{ width: `${pct(reject, total)}%` }} />
                  </>
                ) : (
                  <div className="bar-empty" />
                )}
              </div>

              {total === 0 && (
                <p className="hint-box">
                  No risk assessments were recorded inside this UTC window. Try expanding the time range or creating a test assessment.
                </p>
              )}
            </article>

            <article className="panel queue-snapshot-card">
              <div className="eyebrow-pill">Live Snapshot</div>
              <h2>Open Manual Review Queue</h2>
              <div className="queue-big-num">{stats.queue_size_now.toLocaleString("en-US")}</div>
              <p className="sub">
                Current open items awaiting an operator decision right now (snapshot at request time, independent of the selected range).
              </p>
              <button
                type="button"
                className="btn-primary"
                onClick={() => onNavigate("/reviews")}
              >
                Open Review Queue →
              </button>
            </article>
          </section>
        </>
      )}
    </main>
  );
}