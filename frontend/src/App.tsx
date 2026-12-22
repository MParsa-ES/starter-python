import { Component, lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import "./App.css";
import { AuthProvider } from "./auth/AuthProvider";
import { AppShell } from "./components/AppShell";
import { HealthPage } from "./pages/HealthPage";

// Keep the landing page eager so its probes never wait for a route chunk.
const ExplanationsPage = lazy(() => import("./pages/ExplanationsPage").then(m => ({ default: m.ExplanationsPage })));
const BlocklistPage = lazy(() => import("./pages/BlocklistPage").then(m => ({ default: m.BlocklistPage })));
const DashboardPage = lazy(() => import("./pages/DashboardPage").then(m => ({ default: m.DashboardPage })));
const DeliveriesPage = lazy(() => import("./pages/DeliveriesPage").then(m => ({ default: m.DeliveriesPage })));
const HistoryPage = lazy(() => import("./pages/HistoryPage").then(m => ({ default: m.HistoryPage })));
const LoginPage = lazy(() => import("./pages/LoginPage").then(m => ({ default: m.LoginPage })));
const ManualReviewPage = lazy(() => import("./pages/ManualReviewPage").then(m => ({ default: m.ManualReviewPage })));
const RulesPage = lazy(() => import("./pages/RulesPage").then(m => ({ default: m.RulesPage })));
const AssessmentsPage = lazy(() => import("./pages/AssessmentsPage").then(m => ({ default: m.AssessmentsPage })));

class PageBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="card">
        <p role="alert">This page could not be loaded.</p>
        <button type="button" onClick={() => window.location.reload()}>Reload page</button>
      </main>
    );
  }
}

function normalizePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

function readPath() {
  const path = normalizePath(window.location.pathname);
  return path === "/" ? "/health" : path;
}

function ConsoleRoutes() {
  const [route, setRoute] = useState(() => readPath() + window.location.search);
  const path = route.split("?", 1)[0];

  useEffect(() => {
    const onPopState = () => {
      const next = readPath();
      const { pathname, search, hash } = window.location;
      if (normalizePath(pathname) === "/") {
        window.history.replaceState(window.history.state, "", `${next}${search}${hash}`);
      }
      setRoute(next + search);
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
    setRoute(normalized + window.location.search);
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
      <PageBoundary key={route}>
        <Suspense fallback={<p role="status">Loading page…</p>}>
          {renderPage()}
        </Suspense>
      </PageBoundary>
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
