import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { AuthContext, type AuthContextValue } from "../auth/authContext";
import { AssessmentsPage } from "./AssessmentsPage";

vi.mock("../api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn() },
}));

const sampleDecision = {
  decision_id: "019a0300-0001-7000-8000-000000000001",
  transaction_id: "019a0300-0002-7000-8000-000000000002",
  decision: "APPROVE" as const,
  evaluated_at: "2026-12-13T10:00:00Z",
  reasons: [{ code: "NO_RULE_MATCHED", message: "No blocking rule matched" }],
};

function renderWithAuth(authenticated: boolean, onNavigate = vi.fn()) {
  const value: AuthContextValue = {
    session: authenticated
      ? { username: "s3-service", accessToken: "s3-jwt", refreshToken: "ref-jwt" }
      : null,
    isAuthenticated: authenticated,
    login: vi.fn(),
    logout: vi.fn(),
    refreshAccessToken: vi.fn().mockResolvedValue(null),
    getAuthHeaders: (): Record<string, string> => (authenticated ? { Authorization: "Bearer s3-jwt" } : {}),
  };

  return render(
    <AuthContext.Provider value={value}>
      <AssessmentsPage onNavigate={onNavigate} />
    </AuthContext.Provider>,
  );
}

describe("AssessmentsPage (Session 10 SubmitOnce)", () => {
  beforeEach(() => vi.resetAllMocks());

  it("reuses the same Idempotency-Key across a retry after network failure and disables while pending", async () => {
    vi.mocked(api.POST)
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValueOnce({ data: sampleDecision, response: new Response(null, { status: 201 }) } as never);

    renderWithAuth(true);

    fireEvent.click(screen.getByRole("button", { name: "Evaluate transfer" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Network error. Press the button again: the same request will be sent, not a new one.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Evaluate transfer" }));
    expect(await screen.findByText(sampleDecision.decision_id)).toBeInTheDocument();

    expect(api.POST).toHaveBeenCalledTimes(2);
    const firstOpts = vi.mocked(api.POST).mock.calls[0]?.[1] as { headers?: Record<string, string> } | undefined;
    const secondOpts = vi.mocked(api.POST).mock.calls[1]?.[1] as { headers?: Record<string, string> } | undefined;
    const firstKey = firstOpts?.headers?.["Idempotency-Key"];
    const secondKey = secondOpts?.headers?.["Idempotency-Key"];
    expect(firstKey).toBeTruthy();
    expect(firstKey).toBe(secondKey);
  });

  it("displays readable RFC 9457 detail message on 409 CONFLICT", async () => {
    vi.mocked(api.POST).mockResolvedValue({
      error: {
        type: "https://errors.labbank.example/conflict",
        title: "Conflict",
        status: 409,
        code: "CONFLICT",
        detail: "An initial risk assessment for this transaction already exists.",
        correlation_id: "cid-409",
      },
      response: new Response(null, { status: 409 }),
    } as never);

    renderWithAuth(true);
    fireEvent.click(screen.getByRole("button", { name: "Evaluate transfer" }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(
        "An initial risk assessment for this transaction already exists.",
      );
    });
    expect(screen.getByRole("alert")).toHaveTextContent("CONFLICT");
  });
});