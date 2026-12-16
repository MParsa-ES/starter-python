import { useEffect, useState } from "react";
import { ProblemDetails } from "../components/ProblemDetails";
import { readProblem, type ProblemDetailsBody } from "../api/problem";
import type { components } from "../api/schema";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8084";
type Probe = "health" | "ready";
type Result = {
  ms: number;
  status?: number;
  data?: components["schemas"]["Health" | "Ready"];
  problem?: ProblemDetailsBody;
  error?: string;
};

async function check(probe: Probe, signal: AbortSignal): Promise<Result> {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let status: number | undefined;
  try {
    const response = await fetch(`${API_BASE_URL}/${probe}`, {
      signal, cache: "no-store", headers: { Accept: "application/json, application/problem+json" },
    });
    status = response.status;
    if (!response.ok) {
      const problem = await readProblem(response);
      if (problem) return { status, ms: elapsed(), problem };
      throw new Error(`HTTP ${status}`);
    }
    const data = await response.json();
    const valid = probe === "health" ? data?.status === "UP"
      : data?.status === "READY" && data.database === "CONNECTED";
    if (!valid || typeof data.service !== "string") throw new Error("Unexpected response");
    return { status, ms: elapsed(), data };
  } catch (err) {
    return { status, ms: elapsed(), error: signal.aborted ? "Request timed out"
      : err instanceof Error ? err.message : "Request failed" };
  }
}

function ProbeDetails({ probe, result }: { probe: Probe; result?: Result }) {
  const live = probe === "health";
  return (
    <section aria-busy={!result} aria-label={live ? "Liveness" : "Readiness"}>
      <div className="row">
        <strong>{live ? "Liveness" : "Readiness"}</strong>
        <code>GET {API_BASE_URL}/{probe}</code>
      </div>
      {!result ? <p className="badge wait">Checking…</p> : <>
        {result.data && <p className="badge ok">{live ? "Backend is available ✔" : "Database connected ✔"}</p>}
        {live && result.problem && <ProblemDetails problem={result.problem} />}
        {live && result.error && <p className="badge err">Error: {result.error}</p>}
        {!live && !result.data && <p className="badge err">
          {result.status === 503 ? "Service not ready" : "Readiness unknown"}
          {result.problem?.correlation_id && ` · ID: ${result.problem.correlation_id}`}
        </p>}
        <div className="row"><span>HTTP status</span><code>{result.status ?? "No response"}</code></div>
        <div className="row"><span>Response time</span><code>{result.ms} ms</code></div>
        {live && result.data && <pre tabIndex={0} role="region" aria-label="Liveness response">{JSON.stringify(result.data, null, 2)}</pre>}
      </>}
    </section>
  );
}

export function HealthPage() {
  const [round, setRound] = useState(0);
  const [results, setResults] = useState<Partial<Record<Probe, Result>>>({});
  const [checked, setChecked] = useState("");
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    const run = async (probe: Probe) => {
      const result = await check(probe, controller.signal);
      if (active) setResults(prev => ({ ...prev, [probe]: result }));
    };
    void Promise.all([run("health"), run("ready")]).then(() => {
      clearTimeout(timer);
      if (active) setChecked(new Date().toLocaleTimeString("en-GB"));
    });
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [round]);

  const healthy = results.health?.data && results.ready?.data;
  return (
    <main className="card health-card" dir="ltr">
      <h1>LabBank · S4-RSK</h1>
      <p className="sub" role="status">{!checked ? "Checking service…" :
        `${healthy ? "All checks passed" : "Some checks failed"} · Last checked: ${checked}`}</p>
      <ProbeDetails probe="health" result={results.health} />
      <ProbeDetails probe="ready" result={results.ready} />
      <button type="button" disabled={!checked} onClick={() => {
        setChecked("");
        setResults({});
        setRound(n => n + 1);
      }}>Check again</button>
    </main>
  );
}
