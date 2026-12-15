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