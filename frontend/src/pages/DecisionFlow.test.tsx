import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../api/client";
import { AuthContext } from "../auth/authContext";

vi.mock("../api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("../auth/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => (
    <AuthContext.Provider value={{
      session: { username: "analyst", accessToken: "test", refreshToken: "test-refresh" },
      isAuthenticated: true,
      login: vi.fn(), logout: vi.fn(), refreshAccessToken: vi.fn(),
      getAuthHeaders: () => ({ Authorization: "Bearer test" }),
    }}>{children}</AuthContext.Provider>
  ),
}));

const transaction_id = "0192a7d1-0001-7000-8000-00000000a001";
const decision_id = "0192a7d1-0002-7000-8000-00000000a002";
const event = {
  transaction_id, decision_id, event_id: "0192a7d1-0003-7000-8000-00000000a003",
  event_type: "INITIAL_EVALUATION", actor: "SYSTEM", decision: "REVIEW",
  reason_code: "DAILY_VELOCITY_LIMIT_EXCEEDED", reason_message: "Review required",
  created_at: "2026-10-24T09:00:00Z", rule_revision: 3,
};

function reply(data: unknown) {
  vi.mocked(api.GET).mockResolvedValueOnce({ response: new Response(), data } as never);
}

function explain() {
  reply({ items: [{ code: event.reason_code, message: "Daily limit reached", rule_revision: 3 }], next_cursor: null });
  reply({ transaction_id, decision_id, decision: event.decision, evaluated_at: event.created_at });
  fireEvent.click(screen.getByRole("button", { name: "Load reasons" }));
}

afterEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
});

it("keeps decision and transaction IDs distinct across history, reasons and timeline", async () => {
  window.history.replaceState(null, "", "/history");
  reply({ items: [event], next_cursor: null });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "View initial reasons" }));
  expect(await screen.findByLabelText("Decision ID")).toHaveValue(decision_id);
  explain();
  expect(await screen.findByText("Daily limit reached")).toBeInTheDocument();
  for (const suffix of ["reasons", "explanation"]) {
    expect(api.GET).toHaveBeenCalledWith(`/risk-assessments/{decision_id}/${suffix}`, expect.objectContaining({
      headers: { Authorization: "Bearer test" }, params: expect.objectContaining({ path: { decision_id } }),
    }));
  }
  reply({ items: [event], next_cursor: null });
  fireEvent.click(screen.getByRole("link", { name: "View transaction timeline" }));
  expect(await screen.findByRole("button", { name: "View initial reasons" })).toBeInTheDocument();
  expect(api.GET).toHaveBeenLastCalledWith("/transactions/{transaction_id}/decisions", expect.objectContaining({
    params: expect.objectContaining({ path: { transaction_id } }),
  }));
});

it("clears old reasons when browser traversal changes only the decision query", async () => {
  window.history.replaceState(null, "", `/explanations?decision_id=${decision_id}`);
  render(<App />);
  await screen.findByLabelText("Decision ID");
  explain();
  await screen.findByText("Daily limit reached");
  const next = "0192a7d1-0004-7000-8000-00000000a004";
  window.history.replaceState(null, "", `/explanations?decision_id=${next}`);
  fireEvent(window, new PopStateEvent("popstate"));
  expect(await screen.findByDisplayValue(next)).toBeInTheDocument();
  expect(screen.queryByText("Daily limit reached")).not.toBeInTheDocument();
  expect(api.GET).toHaveBeenCalledTimes(2);
});
