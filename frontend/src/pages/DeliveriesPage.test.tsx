import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeliveriesPage } from "./DeliveriesPage";

const mocks = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn(), refresh: vi.fn(), signedIn: true }));
vi.mock("../api/client", () => ({ api: mocks }));
vi.mock("../auth/authContext", () => ({ useAuth: () => ({
  isAuthenticated: mocks.signedIn,
  getAuthHeaders: () => ({ Authorization: "Bearer old" }),
  refreshAccessToken: mocks.refresh,
}) }));

const failed = { delivery_id: "a", decision_id: "b", transaction_id: "c", attempts: 1,
  status: "FAILED", created_at: "2026-12-15T10:00:00Z", last_error: "Timeout" };
const page = (items: typeof failed[], next_cursor: string | null = null) => ({
  data: { items, next_cursor }, response: { status: 200 },
});

beforeEach(() => { vi.resetAllMocks(); mocks.signedIn = true; });
afterEach(cleanup);

it("requires sign-in before loading deliveries", () => {
  mocks.signedIn = false;
  const navigate = vi.fn();
  render(<DeliveriesPage onNavigate={navigate} />);
  fireEvent.click(screen.getByText("Sign in"));
  expect(navigate).toHaveBeenCalledWith("/login");
  expect(mocks.GET).not.toHaveBeenCalled();
});

it("appends cursor pages and resets the cursor on filter change", async () => {
  mocks.GET.mockResolvedValueOnce(page([failed], "next"))
    .mockResolvedValueOnce(page([{ ...failed, delivery_id: "d", status: "DELIVERED", last_error: "" }]))
    .mockResolvedValueOnce(page([]));
  render(<DeliveriesPage onNavigate={vi.fn()} />);
  const region = await screen.findByRole("region", { name: "Decision deliveries" });
  expect(region).toHaveAttribute("tabindex", "0");
  region.focus();
  expect(region).toHaveFocus();
  fireEvent.click(screen.getByText("Load more"));
  await screen.findByText("DELIVERED");
  expect(screen.getAllByText("Retry")).toHaveLength(1);
  expect(mocks.GET.mock.calls[1][1].params.query.cursor).toBe("next");
  fireEvent.click(screen.getByText("Pending"));
  await screen.findByText(/No deliveries match/);
  expect(mocks.GET.mock.calls[2][1].params.query).toEqual({ status: "PENDING", limit: 25 });
});

it("reuses the retry key after refresh and does not report 202 as delivered", async () => {
  mocks.GET.mockResolvedValue(page([failed]));
  mocks.refresh.mockResolvedValue("fresh");
  mocks.POST.mockResolvedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({
    response: { status: 202 }, data: { ...failed, status: "PENDING", last_error: null },
  });
  render(<DeliveriesPage onNavigate={vi.fn()} />);
  fireEvent.click(await screen.findByText("Retry"));
  await screen.findByText(/Retry accepted/);
  expect(screen.queryByText("Retry")).toBeNull();
  expect(screen.getByText("PENDING")).toBeTruthy();
  const key = mocks.POST.mock.calls[0][1].headers["Idempotency-Key"];
  expect(key).toBeTruthy();
  expect(mocks.POST).toHaveBeenLastCalledWith("/deliveries/{delivery_id}/retry", {
    params: { path: { delivery_id: "a" } }, headers: { Authorization: "Bearer fresh", "Idempotency-Key": key },
  });
});
