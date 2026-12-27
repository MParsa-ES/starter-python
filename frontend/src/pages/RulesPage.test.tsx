import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RulesPage } from "./RulesPage";
import { api } from "../api/client";

vi.mock("../api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() } }));

const rule = { id: "rule-1", name: "Limit", type: "AMOUNT_LIMIT", parameters: { max_amount: 100 }, enabled: true, effective_at: "2026-01-01T00:00:00Z", revision: 1, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };

describe("rule management", () => {
  beforeEach(() => vi.resetAllMocks());

  it("loads rules and updates the selected revision", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [rule], next_cursor: null }, response: new Response() } as never);
    vi.mocked(api.PATCH).mockResolvedValue({ data: { ...rule, revision: 2 }, response: new Response() } as never);
    render(<RulesPage />);
    fireEvent.change(screen.getByLabelText("Manager token"), { target: { value: "token" } });
    fireEvent.click(screen.getByText("Load rules"));
    fireEvent.click(await screen.findByText("Edit"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Updated" } });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/risk-rules/{rule_id}", expect.objectContaining({
      body: expect.objectContaining({ name: "Updated", expected_revision: 1 }),
      headers: { Authorization: "Bearer token" },
    })));
    expect(await screen.findByText("Rule saved.")).toBeInTheDocument();
  });

  it("submits numeric daily limits and keeps separate blocklist parameters", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({ data: rule, response: new Response() } as never);
    vi.mocked(api.GET).mockResolvedValueOnce({ data: { items: [], next_cursor: null }, response: new Response() } as never);
    render(<RulesPage />);
    const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change("Manager token", "token");
    change("Name", "Daily limits");
    change("Daily amount (IRR)", "500");
    change("Daily transfer count", "7");
    change("Decision on limit breach", "REVIEW");
    change("Type", "BLOCKLIST");
    expect(screen.getByLabelText("Blocked IBANs")).toHaveValue("");
    change("Type", "AMOUNT_LIMIT");
    fireEvent.click(screen.getByText("Save"));
    expect(await screen.findByText("Rule saved.")).toBeInTheDocument();
    expect(api.POST).toHaveBeenCalledWith("/risk-rules", expect.objectContaining({
      body: expect.objectContaining({ parameters: {
        max_amount: 100, max_daily_amount: 500, max_daily_count: 7, decision: "REVIEW",
      } }),
    }));
  });

  it("rejects zero daily counts and removes cleared optional fields", () => {
    render(<RulesPage />);
    fireEvent.change(screen.getByLabelText("Manager token"), { target: { value: "token" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Limit" } });
    const count = screen.getByLabelText("Daily transfer count");
    fireEvent.change(count, { target: { value: "0" } });
    fireEvent.click(screen.getByText("Save"));
    expect(screen.getByRole("status")).toHaveTextContent("positive safe integer");
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(count, { target: { value: "" } });
    expect(count).toHaveValue("");
  });

  it("rejects invalid blocklist entries without submitting", () => {
    render(<RulesPage />);
    fireEvent.change(screen.getByLabelText("Manager token"), { target: { value: "token" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Limit" } });
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "BLOCKLIST" } });
    fireEvent.change(screen.getByLabelText("Blocked IBANs"), { target: { value: "[]" } });
    fireEvent.click(screen.getByText("Save"));
    expect(screen.getByRole("status")).toHaveTextContent("Invalid entry");
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("shows server authorization errors", async () => {
    vi.mocked(api.GET).mockResolvedValue({ error: { title: "Forbidden", status: 403 }, response: new Response(null, { status: 403 }) } as never);
    render(<RulesPage />);
    fireEvent.change(screen.getByLabelText("Manager token"), { target: { value: "token" } });
    fireEvent.click(screen.getByText("Load rules"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Forbidden");
  });
});
