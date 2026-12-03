import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../api/client";
import { AuthContext, type AuthContextValue } from "../auth/authContext";
import { ExplanationsPage } from "../ExplanationsPage";
import { RulesPage } from "../RulesPage";

vi.mock("../api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() },
}));

function makeAuthValue(): AuthContextValue {
  return {
    session: { username: "manager1", accessToken: "session-jwt", refreshToken: "ref-jwt" },
    isAuthenticated: true,
    login: vi.fn(),
    logout: vi.fn(),
    refreshAccessToken: vi.fn().mockResolvedValue(null),
    getAuthHeaders: (): Record<string, string> => ({ Authorization: "Bearer session-jwt" }),
  };
}

describe("Console integration (Phase 6)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("toggles between light and dark themes from the topbar", async () => {
    window.history.replaceState(null, "", "/health");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: "UP", service: "s4-rsk" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    render(<App />);
    const toggle = screen.getByRole("button", { name: "Toggle color theme" });
    const initialTheme = document.documentElement.dataset.theme;

    fireEvent.click(toggle);
    expect(document.documentElement.dataset.theme).not.toBe(initialTheme);

    fireEvent.click(toggle);
    expect(document.documentElement.dataset.theme).toBe(initialTheme);
  });

  it("auto-loads RulesPage using the active JWT session without manual token input", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: { items: [], next_cursor: null },
      response: new Response(null, { status: 200 }),
    } as never);

    render(
      <AuthContext.Provider value={makeAuthValue()}>
        <RulesPage />
      </AuthContext.Provider>,
    );

    expect(screen.queryByLabelText("Manager token")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(api.GET).toHaveBeenCalledWith(
        "/risk-rules",
        expect.objectContaining({
          headers: { Authorization: "Bearer session-jwt" },
        }),
      ),
    );
  });

  it("uses the active JWT session on ExplanationsPage without manual token input", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: {
        items: [{ code: "AMOUNT_LIMIT_EXCEEDED", message: "Exceeded cap", rule_id: null, rule_revision: null }],
        next_cursor: null,
      },
      response: new Response(null, { status: 200 }),
    } as never);

    render(
      <AuthContext.Provider value={makeAuthValue()}>
        <ExplanationsPage />
      </AuthContext.Provider>,
    );

    expect(screen.queryByLabelText("Access token")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Decision ID"), { target: { value: "dec-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load reasons" }));

    expect(await screen.findByText("AMOUNT_LIMIT_EXCEEDED")).toBeInTheDocument();
    expect(api.GET).toHaveBeenCalledWith(
      "/risk-assessments/{decision_id}/reasons",
      expect.objectContaining({
        headers: { Authorization: "Bearer session-jwt" },
      }),
    );
  });
});