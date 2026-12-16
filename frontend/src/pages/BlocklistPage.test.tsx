import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { AuthContext, type AuthContextValue } from "../auth/authContext";
import { BlocklistPage } from "./BlocklistPage";

vi.mock("../api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() },
}));

const VALID_IBAN = "IR760990000000100324200001";

const sampleEntry = {
  id: "019a0100-0000-7000-8000-000000000001",
  kind: "IBAN" as const,
  value: VALID_IBAN,
  reason: "Suspected mule account",
  active: true,
  created_by: "manager1",
  created_at: "2026-10-24T10:00:00Z",
  deactivated_at: null,
};

function renderWithAuth(authenticated: boolean, onNavigate = vi.fn()) {
  const value: AuthContextValue = {
    session: authenticated
      ? { username: "manager1", accessToken: "mgr-token", refreshToken: "ref-token" }
      : null,
    isAuthenticated: authenticated,
    login: vi.fn(),
    logout: vi.fn(),
    refreshAccessToken: vi.fn().mockResolvedValue(null),
    getAuthHeaders: (): Record<string, string> => {
      if (authenticated) return { Authorization: "Bearer mgr-token" };
      return {};
    },
  };

  return render(
    <AuthContext.Provider value={value}>
      <BlocklistPage onNavigate={onNavigate} />
    </AuthContext.Provider>,
  );
}

describe("BlocklistPage (US-05)", () => {
  beforeEach(() => vi.resetAllMocks());

  it("distinguishes a failed registry load from an empty result and retries", async () => {
    vi.mocked(api.GET).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({
      data: { items: [], next_cursor: null }, response: new Response(null),
    } as never);
    renderWithAuth(true);
    expect(screen.getByText(/Loading blocked identifiers/)).toBeInTheDocument();
    expect(await screen.findByText(/Registry unavailable/)).toBeInTheDocument();
    expect(screen.queryByText(/No blocked identifiers/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/No blocked identifiers/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("clears previous rows and cursor immediately on a filter change", async () => {
    vi.mocked(api.GET).mockResolvedValueOnce({
      data: { items: [sampleEntry], next_cursor: "old" }, response: new Response(null),
    } as never).mockResolvedValueOnce({
      data: { items: [], next_cursor: null }, response: new Response(null),
    } as never);
    renderWithAuth(true);
    await screen.findByText(VALID_IBAN);
    const filter = screen.getByRole("button", { name: "Deactivated" });
    fireEvent.click(filter);
    expect(filter).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(VALID_IBAN)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Load more/i })).not.toBeInTheDocument();
    expect(await screen.findByText(/No blocked identifiers/)).toBeInTheDocument();
  });

  it("prompts unauthenticated visitors to sign in", () => {
    const onNavigate = vi.fn();
    renderWithAuth(false, onNavigate);

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onNavigate).toHaveBeenCalledWith("/login");
    expect(api.GET).not.toHaveBeenCalled();
  });

  it("loads entries, blocks a new IBAN with Idempotency-Key, and deactivates it", async () => {
    vi.mocked(api.GET)
      .mockResolvedValueOnce({ data: { items: [], next_cursor: null }, response: new Response(null, { status: 200 }) } as never)
      .mockResolvedValueOnce({ data: { items: [sampleEntry], next_cursor: null }, response: new Response(null, { status: 200 }) } as never)
      .mockResolvedValueOnce({
        data: { items: [{ ...sampleEntry, active: false, deactivated_at: "2026-10-24T12:00:00Z" }], next_cursor: null },
        response: new Response(null, { status: 200 }),
      } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: sampleEntry, response: new Response(null, { status: 201 }) } as never);
    vi.mocked(api.DELETE).mockResolvedValue({ response: new Response(null, { status: 204 }) } as never);

    renderWithAuth(true);
    await waitFor(() => expect(api.GET).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Iranian IBAN (IR + 24 digits)"), { target: { value: VALID_IBAN } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Suspected mule account" } });
    fireEvent.click(screen.getByRole("button", { name: "Block IBAN" }));

    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith(
        "/blocked-identifiers",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer mgr-token",
            "Idempotency-Key": expect.any(String),
          }),
          body: { kind: "IBAN", value: VALID_IBAN, reason: "Suspected mule account" },
        }),
      ),
    );

    expect(await screen.findByText(VALID_IBAN)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    await waitFor(() =>
      expect(api.DELETE).toHaveBeenCalledWith(
        "/blocked-identifiers/{id}",
        expect.objectContaining({
          params: { path: { id: sampleEntry.id } },
        }),
      ),
    );
    expect(await screen.findByText("INACTIVE")).toBeInTheDocument();
  });

  it("rejects invalid IBAN locally without calling POST", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: { items: [], next_cursor: null },
      response: new Response(null, { status: 200 }),
    } as never);

    renderWithAuth(true);
    await waitFor(() => expect(api.GET).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Iranian IBAN (IR + 24 digits)"), { target: { value: "INVALID123" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Bad IBAN" } });
    fireEvent.click(screen.getByRole("button", { name: "Block IBAN" }));

    expect(screen.getByRole("status")).toHaveTextContent("IR");
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("renders RFC 9457 ProblemDetails on 409 CONFLICT", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: { items: [sampleEntry], next_cursor: null },
      response: new Response(null, { status: 200 }),
    } as never);
    vi.mocked(api.POST).mockResolvedValue({
      error: {
        title: "Resource conflict",
        status: 409,
        code: "CONFLICT",
        detail: "An active blocked identifier already exists.",
      },
      response: new Response(null, { status: 409 }),
    } as never);

    renderWithAuth(true);
    await screen.findByText(VALID_IBAN);

    fireEvent.change(screen.getByLabelText("Iranian IBAN (IR + 24 digits)"), { target: { value: VALID_IBAN } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Duplicate block" } });
    fireEvent.click(screen.getByRole("button", { name: "Block IBAN" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Resource conflict");
    expect(alert).toHaveTextContent("CONFLICT");
  });
});