import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { useAuth } from "../auth/authContext";

type ThemeMode = "light" | "dark";

type NavItem = {
  path: string;
  label: string;
  tag?: string;
  section: "Operations" | "Governance" | "System";
};

const NAV_ITEMS: NavItem[] = [
    { path: "/assessments", label: "Risk Assessments", tag: "US-01", section: "Operations" },
  { path: "/dashboard", label: "Risk Dashboard", tag: "US-03", section: "Operations" },
  { path: "/reviews", label: "Manual Review Queue", tag: "US-04", section: "Operations" },
  { path: "/history", label: "Decision History", tag: "US-06", section: "Operations" },
  { path: "/deliveries", label: "Decision Deliveries", tag: "US-07", section: "Operations" },
  { path: "/explanations", label: "Decision Reasons", tag: "US-08", section: "Operations" },
  { path: "/rules", label: "Risk Rules", tag: "US-02", section: "Governance" },
  { path: "/blocklist", label: "Blocklist (IBAN)", tag: "US-05", section: "Governance" },
  { path: "/health", label: "Service Health", tag: "GEN-10", section: "System" },
];

const SECTIONS: NavItem["section"][] = ["Operations", "Governance", "System"];

type AppShellProps = {
  currentPath: string;
  onNavigate: (path: string) => void;
  children: ReactNode;
};

function detectInitialTheme(): ThemeMode {
  const existing = document.documentElement.dataset.theme;
  if (existing === "light" || existing === "dark") return existing;
  if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function AppShell({ currentPath, onNavigate, children }: AppShellProps) {
  const { session, isAuthenticated, logout } = useAuth();
  const [theme, setTheme] = useState<ThemeMode>(detectInitialTheme);
  const activeItem = NAV_ITEMS.find((item) => item.path === currentPath);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  function handleNavClick(event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <div className="console-layout" dir="ltr">
      <aside className="console-sidebar" aria-label="Primary navigation">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true">S4</div>
          <div>
            <div className="brand-name">LabBank RSK</div>
            <div className="brand-sub">Risk &amp; Fraud Console</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {SECTIONS.map((section) => (
            <div className="nav-section" key={section}>
              <div className="nav-section-title">{section}</div>
              {NAV_ITEMS.filter((item) => item.section === section).map((item) => {
                const isActive = currentPath === item.path;
                return (
                  <a
                    key={item.path}
                    href={item.path}
                    className={`nav-link${isActive ? " is-active" : ""}`}
                    aria-current={isActive ? "page" : undefined}
                    onClick={(event) => handleNavClick(event, item.path)}
                  >
                    <span>{item.label}</span>
                    {item.tag && <span className="nav-tag">{item.tag}</span>}
                  </a>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span className="status-dot" aria-hidden="true" />
          <span>OpenAPI 3.1 · JWT Auth</span>
        </div>
      </aside>

      <div className="console-main">
        <header className="console-topbar">
          <div>
            <div className="topbar-eyebrow">LabBank · S4-RSK</div>
            <div className="topbar-title">
              {currentPath === "/login" ? "Sign In" : (activeItem?.label ?? "Console")}
            </div>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="btn-secondary"
              aria-label="Toggle color theme"
              onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            >
              {theme === "dark" ? "☀ Light" : "☾ Dark"}
            </button>

            {isAuthenticated && session ? (
              <>
                <span className="user-pill">
                  <span className="user-avatar" aria-hidden="true">
                    {session.username.slice(0, 1).toUpperCase()}
                  </span>
                  <span>{session.username}</span>
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    void logout();
                  }}
                >
                  Sign out
                </button>
              </>
            ) : currentPath !== "/login" ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => onNavigate("/login")}
              >
                Sign in
              </button>
            ) : null}
          </div>
        </header>

        <div className="console-content">{children}</div>
      </div>
    </div>
  );
}