import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { AuthContext, type AuthContextValue } from "../auth/authContext";
import { HistoryPage } from "./HistoryPage";

vi.mock("../api/client", () => ({
  api: { GET: vi.fn() },
}));

const TX_ID = "0192a7d1-0001-7000-8000-00000000a001";
const DEC_ID = "0192a7d1-0002-7000-8000-00000000a002";

const initialEvent = {
  event_id: "0192a7d1-0003-7000-8000-00000000a003",
  decision_id: DEC_ID,
  transaction_id: TX_ID,
  event_type: "INITIAL_EVALUATION" as const,
  decision: "REVIEW" as const,
  actor: "SYSTEM",
  reason_code: "DAILY_VELOCITY_LIMIT_EXCEEDED",
  reason_message: "Needs manual review.",
  rule_revision: 3,
  created_at: "2026-10-24T09:00:00Z",
};

const manualEvent = {
  event_id: "0192a7d1-0004-7000-8000-00000000a004",
  decision_id: DEC_ID,
  transaction_id: TX_ID,
  event_type: "MANUAL_DECISION" as const,
  decision: "APPROVE" as const,
  actor: "operator-42",
  reason_code: "OPERATOR_VERIFIED",
  reason_message: "Confirmed with customer.",
  created_at: "2026-10-24T09:20:00Z",
};

function renderWithAuth(authenticated: boolean, onNavigate = vi.fn()) {
  const value: AuthContextValue = {
    session: authenticated
      ? { username: "analyst1", accessToken: "analyst-jwt", refreshToken: "ref-jwt" }
      : null,
    isAuthenticated: authenticated,
    login: vi.fn(),
    logout: vi.fn(),
    refreshAccessToken: vi.fn().mockResolvedValue(null),
    getAuthHeaders: (): Record<string, string> => {
      if (authenticated) return { Authorization: "Bearer analyst-jwt" };
      return {};
    },
  };

  return render(
    <AuthContext.Provider value={value}>
      <HistoryPage onNavigate={onNavigate} />
    </AuthContext.Provider>,
  );
}

describe("HistoryPage (US-06)", () => {
  beforeEach(() => vi.resetAllMocks());

  it("uses applied filters for pagination even when the form has unsaved edits", async () => {
    vi.mocked(api.GET).mockResolvedValueOnce({
      data: { items: [initialEvent], next_cursor: "page2" }, response: new Response(null),
    } as never).mockResolvedValueOnce({
      data: { items: [manualEvent], next_cursor: null }, response: new Response(null),
    } as never);
    renderWithAuth(true);
    const more = await screen.findByRole("button", { name: "Load more" });
    expect(api.GET).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("OPERATOR_VERIFIED")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Decision"), { target: { value: "REVIEW" } });
    fireEvent.click(more);
    expect(api.GET).toHaveBeenLastCalledWith("/decision-events", expect.objectContaining({
      params: { query: { limit: 50, cursor: "page2" } },
    }));
    expect(await screen.findByText("OPERATOR_VERIFIED")).toBeInTheDocument();
    expect(screen.getByText("DAILY_VELOCITY_LIMIT_EXCEEDED")).toBeInTheDocument();
    expect(api.GET).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("links a manual event to the original decision reasons", async () => {
    vi.mocked(api.GET).mockResolvedValueOnce({
      data: { items: [manualEvent], next_cursor: null }, response: new Response(),
    } as never);
    const navigate = vi.fn();
    renderWithAuth(true, navigate);
    fireEvent.click(await screen.findByRole("button", { name: "View initial reasons" }));
    expect(navigate).toHaveBeenCalledWith(`/explanations?decision_id=${DEC_ID}`);
  });

  it("does not report an empty audit trail when search fails", async () => {
    vi.mocked(api.GET).mockRejectedValueOnce(new Error("Offline"));
    renderWithAuth(true);
    expect(screen.getByText(/Loading decision events/)).toBeInTheDocument();
    expect(await screen.findByText(/Events unavailable/)).toBeInTheDocument();
    expect(screen.queryByText(/No decision events matched/)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("NETWORK_ERROR");
  });

  it("prompts unauthenticated visitors to sign in", () => {
    const onNavigate = vi.fn();
    renderWithAuth(false, onNavigate);

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onNavigate).toHaveBeenCalledWith("/login");
    expect(api.GET).not.toHaveBeenCalled();
  });

  it("searches decision events with filters and opens the transaction timeline", async () => {
    vi.mocked(api.GET)
      .mockResolvedValueOnce({
        data: { items: [initialEvent], next_cursor: null },
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { items: [initialEvent], next_cursor: null },
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { items: [initialEvent, manualEvent], next_cursor: null },
        response: new Response(null, { status: 200 }),
      } as never);

    renderWithAuth(true);
    expect(await screen.findByText("DAILY_VELOCITY_LIMIT_EXCEEDED")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Decision"), { target: { value: "REVIEW" } });
    fireEvent.change(screen.getByLabelText("From (inclusive, UTC)"), {
      target: { value: "2026-10-24T00:00:00Z" },
    });
    fireEvent.change(screen.getByLabelText("To (exclusive, UTC)"), {
      target: { value: "2026-10-25T00:00:00Z" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search events" }));

    await waitFor(() =>
      expect(api.GET).toHaveBeenCalledWith(
        "/decision-events",
        expect.objectContaining({
          headers: { Authorization: "Bearer analyst-jwt" },
          params: {
            query: {
              limit: 50,
              decision: "REVIEW",
              from: "2026-10-24T00:00:00Z",
              to: "2026-10-25T00:00:00Z",
            },
          },
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Timeline" }));

    expect(await screen.findByText("OPERATOR_VERIFIED")).toBeInTheDocument();
    expect(screen.getByText("Actor: operator-42")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(`Compare event ${initialEvent.event_id}`));
    fireEvent.click(screen.getByLabelText(`Compare event ${manualEvent.event_id}`));
    expect(screen.getByRole("region", { name: "Decision comparison" })).toHaveTextContent("Rule revision: 3");
    expect(screen.getByRole("region", { name: "Decision comparison" })).toHaveTextContent("operator-42");
    expect(api.GET).toHaveBeenLastCalledWith(
      "/transactions/{transaction_id}/decisions",
      expect.objectContaining({
        params: { path: { transaction_id: TX_ID }, query: { limit: 50 } },
      }),
    );
  });

  it("rejects inverted or timezone-naive timestamps without calling the API", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: { items: [], next_cursor: null },
      response: new Response(null, { status: 200 }),
    } as never);

    renderWithAuth(true);
    await waitFor(() => expect(api.GET).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("From (inclusive, UTC)"), {
      target: { value: "2026-10-24T08:00:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search events" }));

    expect(screen.getByRole("status")).toHaveTextContent("timezone");
    expect(api.GET).toHaveBeenCalledTimes(1);
  });

  it("opens a linked timeline without locking event search", async () => {
    const previous = window.location.href;
    window.history.replaceState(null, "", `/history?transaction_id=${TX_ID}`);
    try {
      vi.mocked(api.GET)
        .mockResolvedValueOnce({ data: { items: [initialEvent], next_cursor: null }, response: new Response() } as never)
        .mockResolvedValueOnce({ data: { items: [manualEvent], next_cursor: null }, response: new Response() } as never);
      renderWithAuth(true);
      expect(await screen.findByRole("button", { name: "View initial reasons" })).toBeInTheDocument();
      expect(api.GET).toHaveBeenCalledWith("/transactions/{transaction_id}/decisions", expect.objectContaining({
        params: { path: { transaction_id: TX_ID }, query: { limit: 50 } },
      }));
      fireEvent.click(screen.getByRole("tab", { name: "Event Search" }));
      fireEvent.click(screen.getByRole("button", { name: "Search events" }));
      expect(await screen.findByText("OPERATOR_VERIFIED")).toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });

  it("rejects an invalid linked transaction before fetching", () => {
    const previous = window.location.href;
    window.history.replaceState(null, "", "/history?transaction_id=invalid");
    try {
      renderWithAuth(true);
      expect(screen.getByText(/Enter a valid transaction UUID/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Load timeline" })).toBeEnabled();
      expect(api.GET).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });

  it("validates UUID and displays 404 ProblemDetails in timeline view", async () => {
    vi.mocked(api.GET)
      .mockResolvedValueOnce({
        data: { items: [], next_cursor: null },
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        error: {
          title: "Resource not found",
          status: 404,
          code: "NOT_FOUND",
          detail: "Decision history for transaction was not found.",
        },
        response: new Response(null, { status: 404 }),
      } as never);

    renderWithAuth(true);
    await waitFor(() => expect(api.GET).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("tab", { name: "Transaction Timeline" }));
    fireEvent.change(screen.getByLabelText("Transaction ID (UUID)"), {
      target: { value: "not-a-uuid" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load timeline" }));
    expect(screen.getByRole("status")).toHaveTextContent("UUID");
    expect(api.GET).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Transaction ID (UUID)"), {
      target: { value: TX_ID },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load timeline" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Resource not found");
    expect(alert).toHaveTextContent("NOT_FOUND");
  });
});
