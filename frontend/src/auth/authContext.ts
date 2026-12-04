import { createContext, useContext } from "react";
import type { ProblemDetailsBody } from "../api/problem";

export type AuthSession = {
  username: string;
  accessToken: string;
  refreshToken: string;
};

export type LoginResult =
  | { ok: true }
  | { ok: false; problem: ProblemDetailsBody };

export type AuthContextValue = {
  session: AuthSession | null;
  isAuthenticated: boolean;
  login: (username: string, password: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  refreshAccessToken: () => Promise<string | null>;
  getAuthHeaders: () => Record<string, string>;
};

const defaultContext: AuthContextValue = {
  session: null,
  isAuthenticated: false,
  login: async () => ({
    ok: false,
    problem: { title: "Authentication provider is not mounted", status: 500 },
  }),
  logout: async () => {},
  refreshAccessToken: async () => null,
  getAuthHeaders: () => ({}),
};

export const AuthContext = createContext<AuthContextValue>(defaultContext);

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}