import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { DashboardPage } from "./DashboardPage";

vi.mock("../api/client", () => ({
  api: { GET: vi.fn() },
}));

describe("DashboardPage (US-03)", () => {
  beforeEach(() => vi.resetAllMocks());

  it("loads statistics and renders KPI cards and queue snapshot", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: {
        start: "2026-10-24T00:00:00Z",
        end: "2026-10-25T00:00:00Z",
        decisions: { APPROVE: 120, REVIEW: 7, REJECT: 3 },
        queue_size_now: 5,
      },
      response: new Response(null, { status: 200 }),
    } as never);

    const onNavigate = vi.fn();
    render(<DashboardPage onNavigate={onNavigate} />);

    const kpiGrid = await screen.findByLabelText("Key risk metrics");
    expect(within(kpiGrid).getByText("130")).toBeInTheDocument();
    expect(within(kpiGrid).getByText("120")).toBeInTheDocument();
    expect(within(kpiGrid).getByText("7")).toBeInTheDocument();
    expect(within(kpiGrid).getByText("3")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Open Review Queue/i }));
    expect(onNavigate).toHaveBeenCalledWith("/reviews");
  });

  it("rejects inverted time ranges on the client without calling API", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      data: {
        start: "2026-10-24T00:00:00Z",
        end: "2026-10-25T00:00:00Z",
        decisions: { APPROVE: 0, REVIEW: 0, REJECT: 0 },
        queue_size_now: 0,
      },
      response: new Response(null, { status: 200 }),
    } as never);

    render(<DashboardPage onNavigate={vi.fn()} />);
    await waitFor(() => expect(api.GET).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Start (inclusive, UTC)"), {
      target: { value: "2026-10-26T00:00:00Z" },
    });
    fireEvent.change(screen.getByLabelText("End (exclusive, UTC)"), {
      target: { value: "2026-10-25T00:00:00Z" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply range" }));

    expect(screen.getByRole("status")).toHaveTextContent("start must not be later than end.");
    expect(api.GET).toHaveBeenCalledTimes(1);
  });

  it("displays RFC 9457 ProblemDetails when backend rejects the request", async () => {
    vi.mocked(api.GET).mockResolvedValue({
      error: {
        title: "Access to resource is forbidden",
        status: 403,
        code: "FORBIDDEN",
        detail: "The manager role is required.",
      },
      response: new Response(null, { status: 403 }),
    } as never);

    render(<DashboardPage onNavigate={vi.fn()} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Access to resource is forbidden");
    expect(alert).toHaveTextContent("FORBIDDEN");
  });
});