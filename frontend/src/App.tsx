import { useCallback, useEffect, useState } from "react";
import "./App.css";
import { AuthProvider } from "./auth/AuthProvider";
import { AppShell } from "./components/AppShell";
import { ExplanationsPage } from "./pages/ExplanationsPage";
import { BlocklistPage } from "./pages/BlocklistPage";
import { DashboardPage } from "./pages/DashboardPage";
import { HealthPage } from "./pages/HealthPage";
import { DeliveriesPage } from "./pages/DeliveriesPage";
import { HistoryPage } from "./pages/HistoryPage";
import { LoginPage } from "./pages/LoginPage";
import { ManualReviewPage } from "./pages/ManualReviewPage";
import { RulesPage } from "./pages/RulesPage";
import {AssessmentsPage} from "./pages/AssessmentsPage.tsx";

function normalizePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

function readPath() {
  const path = normalizePath(window.location.pathname);
  return path === "/" ? "/health" : path;
}

function ConsoleRoutes() {
  const [path, setPath] = useState(readPath);

  useEffect(() => {
    const onPopState = () => {
      const next = readPath();
      const { pathname, search, hash } = window.location;
      if (normalizePath(pathname) === "/") {
        window.history.replaceState(window.history.state, "", `${next}${search}${hash}`);
      }
      setPath(next);
    };
    onPopState();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    const target = new URL(nextPath, window.location.origin);
    const normalized = normalizePath(target.pathname);
    if (normalized !== normalizePath(window.location.pathname) || (target.search && target.search !== window.location.search)) {
      window.history.pushState(null, "", normalized + target.search);
    }
    setPath(normalized);
  }, []);

  function renderPage() {
    if (path === "/health") return <HealthPage />;
    if (path === "/login") return <LoginPage onSuccess={() => navigate("/dashboard")} />;
    if (path === "/dashboard") return <DashboardPage onNavigate={navigate} />;
    if (path === "/reviews") return <ManualReviewPage onNavigate={navigate} />;
    if (path === "/blocklist") return <BlocklistPage onNavigate={navigate} />;
    if (path === "/deliveries") return <DeliveriesPage onNavigate={navigate} />;
    if (path === "/history") return <HistoryPage onNavigate={navigate} />;
    if (path === "/rules") return <RulesPage onNavigate={navigate} />;
    if (path === "/explanations") return <ExplanationsPage onNavigate={navigate} />;
    if (path === "/assessments") return <AssessmentsPage onNavigate={navigate} />;

    return (
      <main className="card" dir="ltr">
        <h1>404</h1>
        <p className="sub">
          This page does not exist.{" "}
          <a
            href="/health"
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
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
