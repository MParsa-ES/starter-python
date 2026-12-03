import { useCallback, useEffect, useState } from "react";
import "./App.css";
import { AuthProvider } from "./auth/AuthProvider";
import { AppShell } from "./components/AppShell";
import { ExplanationsPage } from "./ExplanationsPage";
import { HealthPage } from "./pages/HealthPage";
import { LoginPage } from "./pages/LoginPage";
import { RulesPage } from "./RulesPage";

function normalizePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

function PhasePlaceholder({
  title,
  story,
  endpoint,
}: {
  title: string;
  story: string;
  endpoint: string;
}) {
  return (
    <main className="panel" dir="ltr">
      <div className="eyebrow-pill">{story}</div>
      <h1>{title}</h1>
      <p className="sub">
        Backend endpoint <code>{endpoint}</code> is ready. This console view will be wired in the next phase.
      </p>
    </main>
  );
}

function ConsoleRoutes() {
  const [path, setPath] = useState<string>(() => {
    const initial = normalizePath(window.location.pathname);
    if (initial === "/") {
      window.history.replaceState(null, "", "/health");
      return "/health";
    }
    return initial;
  });

  useEffect(() => {
    const onPopState = () => setPath(normalizePath(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    const normalized = normalizePath(nextPath);
    if (normalized !== normalizePath(window.location.pathname)) {
      window.history.pushState(null, "", normalized);
    }
    setPath(normalized);
  }, []);

  function renderPage() {
    if (path === "/health") return <HealthPage />;
    if (path === "/login") return <LoginPage onSuccess={() => navigate("/rules")} />;
    if (path === "/rules") return <RulesPage />;
    if (path === "/explanations") return <ExplanationsPage />;
    if (path === "/dashboard") {
      return (
        <PhasePlaceholder
          title="Risk Dashboard"
          story="US-03 · Phase 2"
          endpoint="GET /api/v1/risk-statistics"
        />
      );
    }
    if (path === "/blocklist") {
      return (
        <PhasePlaceholder
          title="Blocked Identifiers (IBAN)"
          story="US-05 · Phase 3"
          endpoint="/api/v1/blocked-identifiers"
        />
      );
    }
    if (path === "/history") {
      return (
        <PhasePlaceholder
          title="Decision History & Event Search"
          story="US-06 · Phase 4"
          endpoint="GET /api/v1/decision-events"
        />
      );
    }
    if (path === "/reviews") {
      return (
        <PhasePlaceholder
          title="Manual Review Queue"
          story="US-04 · Phase 5"
          endpoint="/api/v1/manual-review-queue"
        />
      );
    }

    return (
      <main className="card" dir="ltr">
        <h1>404</h1>
        <p className="sub">
          This page does not exist.{" "}
          <a
            href="/health"
            onClick={(event) => {
              event.preventDefault();
              navigate("/health");
            }}
          >
            Go to /health
          </a>
        </p>
      </main>
    );
  }

  return (
    <AppShell currentPath={path} onNavigate={navigate}>
      {renderPage()}
    </AppShell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ConsoleRoutes />
    </AuthProvider>
  );
}