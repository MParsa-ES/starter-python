import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { AuthContext, type AuthContextValue } from "../auth/authContext";
import { ManualReviewPage } from "./ManualReviewPage";

vi.mock("../api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn() },
}));

const ITEM_ID = "019a0200-0001-7000-8000-000000000001";
const DEC_ID = "019a0200-0002-7000-8000-000000000002";
const TX_ID = "019a0200-0003-7000-8000-000000000003";

const openItem = {
  item_id: ITEM_ID,
  decision_id: DEC_ID,
  transaction_id: TX_ID,
  state: "OPEN" as const,
  claimed_by: null,
  created_at: "2026-10-24T10:00:00Z",
};

const claimedItem = {
  ...openItem,
  state: "CLAIMED" as const,
  claimed_by: "operator1",
};

const decidedItem = {
  ...claimedItem,
  state: "DECIDED" as const,
};

function renderWithAuth(authenticated: boolean, onNavigate = vi.fn()) {
  const value: AuthContextValue = {
    session: authenticated
      ? { username: "operator1", accessToken: "op-jwt", refreshToken: "ref-jwt" }
      : null,
    isAuthenticated: authenticated,
    login: vi.fn(),
    logout: vi.fn(),
    refreshAccessToken: vi.fn().mockResolvedValue(null),
    getAuthHeaders: (): Record<string, string> => {
      if (authenticated) return { Authorization: "Bearer op-jwt" };
      return {};
    },
  };

  return render(
    <AuthContext.Provider value={value}>
      <ManualReviewPage onNavigate={onNavigate} />
    </AuthContext.Provider>,
  );
}

describe("ManualReviewPage (US-04)", () => {
  beforeEach(() => vi.resetAllMocks());

  it("ignores a late initial response after switching filters", async () => {
    let finish!: () => void;
    vi.mocked(api.GET)
      .mockReturnValueOnce(new Promise((resolve) => {
        finish = () => resolve({ data: { items: [openItem], next_cursor: null }, response: new Response() });
      }) as never)
      .mockResolvedValueOnce({ data: { items: [], next_cursor: null }, response: new Response() } as never);
    renderWithAuth(true);
    expect(screen.getByText(/Loading manual review queue/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Decided" }));
    expect(await screen.findByText(/No manual review items/)).toBeInTheDocument();
    await act(async () => { finish(); });
    expect(screen.queryByText(`TX: ${TX_ID}`)).not.toBeInTheDocument();
    expect(screen.getByText(/No manual review items/)).toBeInTheDocument();
  });

  it("does not report a failed request as an empty queue", async () => {
    vi.mocked(api.GET).mockRejectedValueOnce(new Error("Offline"));
    renderWithAuth(true);
    expect(await screen.findByText(/Queue unavailable/)).toBeInTheDocument();
    expect(screen.queryByText(/No manual review items/)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("NETWORK_ERROR");
  });

  it("prompts unauthenticated visitors to sign in", () => {
    const onNavigate = vi.fn();
    renderWithAuth(false, onNavigate);

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onNavigate).toHaveBeenCalledWith("/login");
    expect(api.GET).not.toHaveBeenCalled();
  });

  it("claims an open item and submits a final REJECT decision with Idempotency-Key", async () => {
    vi.mocked(api.GET)
      .mockResolvedValueOnce({
        data: { items: [openItem], next_cursor: null },
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { items: [claimedItem], next_cursor: null },
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { items: [decidedItem], next_cursor: null },
        response: new Response(null, { status: 200 }),
      } as never);

    vi.mocked(api.POST)
      .mockResolvedValueOnce({
        data: claimedItem,
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: decidedItem,
        response: new Response(null, { status: 200 }),
      } as never);

    renderWithAuth(true);
    expect(await screen.findByText(`TX: ${TX_ID}`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Claim" }));

    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith(
        "/manual-review-queue/{item_id}/claim",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer op-jwt",
            "Idempotency-Key": expect.any(String),
          }),
          params: { path: { item_id: ITEM_ID } },
        }),
      ),
    );

    expect(await screen.findByLabelText("Final decision form")).toBeInTheDocument();

    fireEvent.click(screen.getByDisplayValue("REJECT"));
    fireEvent.change(screen.getByLabelText("Decision reason (mandatory)"), {
      target: { value: "Customer denied authorizing this transfer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit REJECT" }));

    await waitFor(() =>
      expect(api.POST).toHaveBeenLastCalledWith(
        "/manual-review-queue/{item_id}/decision",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer op-jwt",
            "Idempotency-Key": expect.any(String),
          }),
          params: { path: { item_id: ITEM_ID } },
          body: {
            decision: "REJECT",
            reason: "Customer denied authorizing this transfer",
          },
        }),
      ),
    );

    expect(await screen.findByText("DECIDED")).toBeInTheDocument();
  });

  it("does not infer approval from DECIDED and opens the transaction timeline", async () => {
    vi.mocked(api.GET)
      .mockResolvedValueOnce({ data: { items: [claimedItem], next_cursor: null }, response: new Response() } as never)
      .mockRejectedValueOnce(new Error("Queue refresh failed"));
    vi.mocked(api.POST).mockResolvedValueOnce({ data: decidedItem, response: new Response() } as never);
    const navigate = vi.fn();
    renderWithAuth(true, navigate);
    fireEvent.click(await screen.findByRole("button", { name: "Decide" }));
    expect(screen.getByText(/Daily count limits are checked again/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Decision reason (mandatory)"), { target: { value: "Verified" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit APPROVE" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Queue refresh failed");
    expect(screen.getByText("DECIDED")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Decide" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).not.toHaveTextContent(/APPROVE|REJECT/i);
    fireEvent.click(screen.getByRole("button", { name: "View final decision in timeline" }));
    expect(navigate).toHaveBeenCalledWith(`/history?transaction_id=${TX_ID}`);
  });

  it("allows takeover of an expired claim held by another operator", async () => {
    const stale = { ...claimedItem, claimed_by: "operator2", reclaimable: true };
    vi.mocked(api.GET).mockResolvedValue({
      data: { items: [stale], next_cursor: null }, response: new Response(),
    } as never);
    renderWithAuth(true);
    expect(await screen.findByRole("button", { name: "Claim" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Decide" })).not.toBeInTheDocument();
  });

  it("keeps the reason and retry key when daily quota data is unavailable", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: { items: [claimedItem], next_cursor: null }, response: new Response(),
    } as never);
    vi.mocked(api.POST)
      .mockResolvedValueOnce({
        error: { title: "Daily quota unavailable", code: "VELOCITY_DATA_INCOMPLETE" },
        response: new Response(null, { status: 503 }),
      } as never)
      .mockResolvedValueOnce({ data: decidedItem, response: new Response() } as never);
    renderWithAuth(true);
    fireEvent.click(await screen.findByRole("button", { name: "Decide" }));
    const reason = screen.getByLabelText("Decision reason (mandatory)");
    fireEvent.change(reason, { target: { value: "Verified" } });
    const submit = screen.getByRole("button", { name: "Submit APPROVE" });
    fireEvent.click(submit);
    expect(reason).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent("VELOCITY_DATA_INCOMPLETE");
    expect(reason).toHaveValue("Verified");
    expect(screen.queryByText(/Review submitted/)).not.toBeInTheDocument();
    fireEvent.click(submit);
    expect(await screen.findByText(/Review submitted/)).toBeInTheDocument();
    const calls = vi.mocked(api.POST).mock.calls as [string, { headers: Record<string, string> }][];
    const keys = calls.map(([, options]) => options.headers["Idempotency-Key"]);
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  it("rejects whitespace-only decision reasons on the client", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: { items: [claimedItem], next_cursor: null },
      response: new Response(null, { status: 200 }),
    } as never);

    renderWithAuth(true);
    fireEvent.click(await screen.findByRole("button", { name: "Decide" }));

    fireEvent.change(screen.getByLabelText("Decision reason (mandatory)"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit APPROVE" }));

    expect(screen.getByRole("status")).toHaveTextContent("non-empty reason");
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("renders RFC 9457 ProblemDetails on 409 CONFLICT when another operator already claimed", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: { items: [openItem], next_cursor: null },
      response: new Response(null, { status: 200 }),
    } as never);
    vi.mocked(api.POST).mockResolvedValue({
      error: {
        title: "Conflict",
        status: 409,
        code: "CONFLICT",
        detail: "This review item has already been claimed.",
      },
      response: new Response(null, { status: 409 }),
    } as never);

    renderWithAuth(true);
    fireEvent.click(await screen.findByRole("button", { name: "Claim" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Conflict");
    expect(alert).toHaveTextContent("CONFLICT");
  });
});
