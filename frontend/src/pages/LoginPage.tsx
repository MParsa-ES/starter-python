import { useState, type FormEvent } from "react";
import { useAuth } from "../auth/authContext";
import { ProblemDetails } from "../components/ProblemDetails";
import type { ProblemDetailsBody } from "../api/problem";

type LoginPageProps = {
  onSuccess: () => void;
};

export function LoginPage({ onSuccess }: LoginPageProps) {
  const { login, isAuthenticated, session, logout } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetailsBody | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setProblem(null);
    setBusy(true);
    try {
      const result = await login(username.trim(), password);
      if (!result.ok) {
        setProblem(result.problem);
        return;
      }
      setPassword("");
      onSuccess();
    } finally {
      setBusy(false);
    }
  }

  if (isAuthenticated && session) {
    return (
      <main className="panel narrow-panel" dir="ltr">
        <h1>Signed in</h1>
        <p className="sub">
          Active session for <strong>{session.username}</strong> (stored in memory only).
        </p>
        <div className="btn-row">
          <button type="button" className="btn-primary" onClick={onSuccess}>
            Open console
          </button>
          <button type="button" className="btn-secondary" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="panel narrow-panel" dir="ltr">
      <h1>Sign in to S4-RSK</h1>
      <p className="sub">
        Authenticate with your Django account (groups: <code>manager</code>, <code>operator</code>, or{" "}
        <code>analyst</code>).
      </p>

      {problem && <ProblemDetails problem={problem} />}

      <form aria-label="Sign in" aria-busy={busy} className="form-stack" onSubmit={(event) => void handleSubmit(event)}>
        <label className="field">
          <span>Username</span>
          <input
            type="text"
            required
            autoComplete="username"
            placeholder="e.g. manager"
            disabled={busy}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>

        <label className="field">
          <span>Password</span>
          <input
            type="password"
            required
            autoComplete="current-password"
            disabled={busy}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>

        <button type="submit" className="btn-primary" disabled={busy || !username.trim() || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>

      <p className="hint-box">
        Security note: Access and refresh tokens stay strictly in browser memory (never saved to{" "}
        <code>localStorage</code>) and are revoked on sign-out.
      </p>
    </main>
  );
}