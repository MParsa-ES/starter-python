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

    const clock = vi.spyOn(Date.prototype, "toISOString").mockReturnValue("2026-01-01T12:00:00.000Z");
    try {
      fireEvent.click(screen.getByRole("button", { name: "Evaluate transfer" }));
      expect(await screen.findByRole("status")).toHaveTextContent(
        "Network error. Press the button again: the same request will be sent, not a new one.",
      );
      clock.mockReturnValue("2026-01-01T12:01:00.000Z");
      fireEvent.click(screen.getByRole("button", { name: "Evaluate transfer" }));
      expect(await screen.findByText(sampleDecision.decision_id)).toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }

    expect(api.POST).toHaveBeenCalledTimes(2);
    type RequestOptions = { headers?: Record<string, string>; body: unknown };
    const firstOpts = vi.mocked(api.POST).mock.calls[0]?.[1] as RequestOptions | undefined;
    const secondOpts = vi.mocked(api.POST).mock.calls[1]?.[1] as RequestOptions | undefined;
    const firstKey = firstOpts?.headers?.["Idempotency-Key"];
    const secondKey = secondOpts?.headers?.["Idempotency-Key"];
    expect(firstKey).toBeTruthy();
    expect(firstKey).toBe(secondKey);
    const firstBody = firstOpts?.body;
    expect(firstBody).toHaveProperty("occurred_at", expect.any(String));
    expect(secondOpts?.body).toEqual(firstBody);
  });

  it("opens initial reasons for the returned decision, not its transaction", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({
      data: sampleDecision, response: new Response(null, { status: 201 }),
    } as never);
    const navigate = vi.fn();
    renderWithAuth(true, navigate);
    fireEvent.click(screen.getByRole("button", { name: "Evaluate transfer" }));
    fireEvent.click(await screen.findByRole("button", { name: "View initial reasons" }));
    expect(navigate).toHaveBeenCalledWith(`/explanations?decision_id=${sampleDecision.decision_id}`);
  });

  it("locks the submitted fields until the decision arrives", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({
      data: sampleDecision, response: new Response(null, { status: 201 }),
    } as never);
    renderWithAuth(true);
    const form = screen.getByRole("form", { name: "Transfer assessment" });
    const fields = form.querySelectorAll("input, select");
    expect(fields.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Evaluate transfer" }));
    expect(form).toHaveAttribute("aria-busy", "true");
    fields.forEach(field => expect(field).toBeDisabled());
    const region = await screen.findByRole("region", { name: "Recent decisions" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(form).toHaveAttribute("aria-busy", "false");
    fields.forEach(field => expect(field).toBeEnabled());
  });

  it("explains the required account without replacing the 403 details", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({
      error: { title: "Forbidden", status: 403, code: "FORBIDDEN", correlation_id: "cid-403" },
      response: new Response(null, { status: 403 }),
    } as never);
    renderWithAuth(true);
    fireEvent.click(screen.getByRole("button", { name: "Evaluate transfer" }));
    expect(await screen.findByText(/requires an active payment_service account/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("cid-403");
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