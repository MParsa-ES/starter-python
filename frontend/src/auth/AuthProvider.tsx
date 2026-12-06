import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { readProblem, type ProblemDetailsBody } from "../api/problem";
import { AuthContext, type AuthSession, type LoginResult } from "./authContext";

type TokenPairResponse = {
  access: string;
  refresh: string;
};

async function parseAuthError(res: Response, fallbackTitle: string): Promise<ProblemDetailsBody> {
  const problem = await readProblem(res);
  if (problem) return problem;
  try {
    const json = (await res.json()) as { detail?: string; title?: string; code?: string };
    return {
      title: json.title ?? fallbackTitle,
      status: res.status,
      code: json.code ?? (res.status === 401 ? "UNAUTHORIZED" : undefined),
      detail: json.detail,
    };
  } catch {
    return {
      title: fallbackTitle,
      status: res.status,
      detail: `HTTP ${res.status}`,
    };
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const sessionRef = useRef<AuthSession | null>(null);

  const updateSession = useCallback((next: AuthSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const login = useCallback(
    async (username: string, password: string): Promise<LoginResult> => {
      try {
        const res = await fetch("/api/v1/auth/token/", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ username, password }),
        });
        if (!res.ok) {
          return { ok: false, problem: await parseAuthError(res, "Sign-in failed") };
        }
        const data = (await res.json()) as TokenPairResponse;
        updateSession({
          username,
          accessToken: data.access,
          refreshToken: data.refresh,
        });
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          problem: {
            title: "Could not reach authentication server",
            status: 0,
            code: "NETWORK_ERROR",
            detail: err instanceof Error ? err.message : "Network error",
          },
        };
      }
    },
    [updateSession],
  );

  const refreshAccessToken = useCallback(async (): Promise<string | null> => {
    const current = sessionRef.current;
    if (!current?.refreshToken) return null;
    try {
      const res = await fetch("/api/v1/auth/token/refresh/", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ refresh: current.refreshToken }),
      });
      if (!res.ok) {
        updateSession(null);
        return null;
      }
      const data = (await res.json()) as Partial<TokenPairResponse>;
      if (!data.access) {
        updateSession(null);
        return null;
      }
      updateSession({
        username: current.username,
        accessToken: data.access,
        refreshToken: data.refresh ?? current.refreshToken,
      });
      return data.access;
    } catch {
      return null;
    }
  }, [updateSession]);

  const logout = useCallback(async () => {
    const current = sessionRef.current;
    updateSession(null);
    if (!current?.refreshToken) return;
    try {
      await fetch("/api/v1/auth/token/logout/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh: current.refreshToken }),
      });
    } catch {
      // Session is already cleared locally; network error during revoke is non-fatal.
    }
  }, [updateSession]);

  const getAuthHeaders = useCallback((): Record<string, string> => {
    const token = sessionRef.current?.accessToken;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, []);

  const value = useMemo(
    () => ({
      session,
      isAuthenticated: session !== null,
      login,
      logout,
      refreshAccessToken,
      getAuthHeaders,
    }),
    [session, login, logout, refreshAccessToken, getAuthHeaders],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}