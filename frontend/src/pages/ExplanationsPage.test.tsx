import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { ExplanationsPage } from "./ExplanationsPage";

vi.mock("../api/client", () => ({ api: { GET: vi.fn() } }));

describe("decision explanations", () => {
  beforeEach(() => vi.resetAllMocks());

  it("shows recorded reasons and follows the next cursor", async () => {
    vi.mocked(api.GET)
      .mockResolvedValueOnce({ data: { items: [{ code: "MATCH", message: "Rule matched", rule_id: "rule-id", rule_revision: 2 }], next_cursor: "next" }, response: new Response() } as never)
      .mockResolvedValueOnce({ data: { decision_id: "decision-id", transaction_id: "transaction-id", decision: "REJECT", evaluated_at: "2026-01-01T00:00:00Z" }, response: new Response() } as never)
      .mockResolvedValueOnce({ data: { items: [{ code: "SECOND", message: "Second reason", rule_id: null, rule_revision: null }], next_cursor: null }, response: new Response() } as never);
    render(<ExplanationsPage />);
    fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "token" } });
    fireEvent.change(screen.getByLabelText("Decision ID"), { target: { value: "decision-id" } });
    fireEvent.click(screen.getByText("Load reasons"));
    expect(await screen.findByText("Rule matched")).toBeInTheDocument();
    expect(screen.getByText(/Rule revision: 2/)).toBeInTheDocument();
    expect(screen.getByText("REJECT")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View transaction timeline" })).toHaveAttribute("href", "/history?transaction_id=transaction-id");
    fireEvent.click(screen.getByText("More reasons"));
    expect(await screen.findByText("Second reason")).toBeInTheDocument();
    await waitFor(() => expect(api.GET).toHaveBeenLastCalledWith("/risk-assessments/{decision_id}/reasons", expect.objectContaining({
      params: { path: { decision_id: "decision-id" }, query: { limit: 50, cursor: "next" } },
    })));
  });

  it("prefills a linked ID and clears stale results and pagination on edit", async () => {
    const previous = window.location.href;
    window.history.replaceState(null, "", "/explanations?decision_id=decision-id");
    try {
      vi.mocked(api.GET)
        .mockResolvedValueOnce({ data: { items: [{ code: "MATCH", message: "Old reason" }], next_cursor: "next" }, response: new Response() } as never)
        .mockResolvedValueOnce({ data: { decision_id: "decision-id", transaction_id: "tx", decision: "REVIEW", evaluated_at: "2026-01-01T00:00:00Z" }, response: new Response() } as never);
      render(<ExplanationsPage />);
      const id = screen.getByLabelText("Decision ID");
      expect(id).toHaveValue("decision-id");
      expect(api.GET).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "token" } });
      fireEvent.click(screen.getByText("Load reasons"));
      expect(await screen.findByText("Old reason")).toBeInTheDocument();
      expect(screen.getByText("More reasons")).toBeInTheDocument();
      fireEvent.change(id, { target: { value: "   " } });
      expect(screen.getByText("Load reasons")).toBeDisabled();
      expect(screen.queryByText("Old reason")).not.toBeInTheDocument();
      expect(screen.queryByText("More reasons")).not.toBeInTheDocument();
      expect(screen.queryByText("REVIEW")).not.toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });

  it("displays an API error", async () => {
    vi.mocked(api.GET).mockResolvedValue({ error: { title: "Not found", status: 404 }, response: new Response(null, { status: 404 }) } as never);
    render(<ExplanationsPage />);
    fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "token" } });
    fireEvent.change(screen.getByLabelText("Decision ID"), { target: { value: "missing" } });
    fireEvent.click(screen.getByText("Load reasons"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not found");
  });

  it("prevents duplicate submissions while reasons are loading", async () => {
    let finish!: (value: never) => void;
    vi.mocked(api.GET).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(api.GET).mockResolvedValueOnce({ data: { decision_id: "decision-id", transaction_id: "transaction-id", decision: "APPROVE", evaluated_at: "2026-01-01T00:00:00Z" }, response: new Response() } as never);
    render(<ExplanationsPage />);
    fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "token" } });
    fireEvent.change(screen.getByLabelText("Decision ID"), { target: { value: "decision-id" } });
    fireEvent.click(screen.getByText("Load reasons"));
    expect(screen.getByRole("button", { name: "Loading reasons…" })).toBeDisabled();
    expect(api.GET).toHaveBeenCalledTimes(1);
    finish({ data: { items: [], next_cursor: null }, response: new Response() } as never);
    expect(await screen.findByText("No reasons have been recorded.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load reasons" })).toBeEnabled();
  });
});
