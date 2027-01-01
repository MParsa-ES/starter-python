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
    fireEvent.change(screen.getByLabelText("توکن مدیر"), { target: { value: "token" } });
    fireEvent.click(screen.getByText("دریافت قوانین"));
    fireEvent.click(await screen.findByText("ویرایش"));
    fireEvent.change(screen.getByLabelText("نام قانون"), { target: { value: "Updated" } });
    fireEvent.click(screen.getByText("ذخیره"));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/risk-rules/{rule_id}", expect.objectContaining({
      body: expect.objectContaining({ name: "Updated", expected_revision: 1 }),
      headers: { Authorization: "Bearer token" },
    })));
    expect(await screen.findByText("قانون ذخیره شد.")).toBeInTheDocument();
  });

  it("submits numeric daily limits and keeps separate blocklist parameters", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({ data: rule, response: new Response() } as never);
    vi.mocked(api.GET).mockResolvedValueOnce({ data: { items: [], next_cursor: null }, response: new Response() } as never);
    render(<RulesPage />);
    const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change("توکن مدیر", "token");
    change("نام قانون", "Daily limits");
    change("آستانه ریسک مبلغ روزانه (ریال)", "500");
    change("سقف تعداد انتقال روزانه", "7");
    change("تصمیم سایر محدودیت‌ها", "REVIEW");
    change("نوع قانون", "BLOCKLIST");
    expect(screen.getByLabelText("شباهای مسدود")).toHaveValue("");
    change("نوع قانون", "AMOUNT_LIMIT");
    fireEvent.click(screen.getByText("ذخیره"));
    expect(await screen.findByText("قانون ذخیره شد.")).toBeInTheDocument();
    expect(api.POST).toHaveBeenCalledWith("/risk-rules", expect.objectContaining({
      body: expect.objectContaining({ parameters: {
        max_amount: 100, max_daily_amount: 500, max_daily_count: 7, decision: "REVIEW",
      } }),
    }));
  });

  it("rejects zero daily counts and removes cleared optional fields", () => {
    render(<RulesPage />);
    fireEvent.change(screen.getByLabelText("توکن مدیر"), { target: { value: "token" } });
    fireEvent.change(screen.getByLabelText("نام قانون"), { target: { value: "Limit" } });
    const count = screen.getByLabelText("سقف تعداد انتقال روزانه");
    fireEvent.change(count, { target: { value: "0" } });
    fireEvent.click(screen.getByText("ذخیره"));
    expect(screen.getByRole("status")).toHaveTextContent("عدد صحیح مثبت");
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(count, { target: { value: "" } });
    expect(count).toHaveValue("");
  });

  it("rejects invalid blocklist entries without submitting", () => {
    render(<RulesPage />);
    fireEvent.change(screen.getByLabelText("توکن مدیر"), { target: { value: "token" } });
    fireEvent.change(screen.getByLabelText("نام قانون"), { target: { value: "Limit" } });
    fireEvent.change(screen.getByLabelText("نوع قانون"), { target: { value: "BLOCKLIST" } });
    fireEvent.change(screen.getByLabelText("شباهای مسدود"), { target: { value: "[]" } });
    fireEvent.click(screen.getByText("ذخیره"));
    expect(screen.getByRole("status")).toHaveTextContent("مقدار نامعتبر");
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("submits a structured blocklist and keeps a conflict visible after reloading", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({
      error: { title: "Conflict", status: 409 }, response: new Response(null, { status: 409 }),
    } as never);
    vi.mocked(api.GET).mockResolvedValueOnce({
      data: { items: [], next_cursor: null }, response: new Response(),
    } as never);
    render(<RulesPage />);
    const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change("توکن مدیر", "token");
    change("نام قانون", "مسدودی");
    change("نوع قانون", "BLOCKLIST");
    change("شباهای مسدود", "IR760990000000100324200001\nIR760990000000100324200002");
    change("شناسهٔ حساب‌های مسدود (UUID)", "0192a7d1-0002-7000-8000-00000000a002");
    fireEvent.click(screen.getByText("ذخیره"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Conflict");
    expect(api.POST).toHaveBeenCalledWith("/risk-rules", expect.objectContaining({
      body: expect.objectContaining({ type: "BLOCKLIST", parameters: {
        blocked_ibans: ["IR760990000000100324200001", "IR760990000000100324200002"],
        blocked_account_ids: ["0192a7d1-0002-7000-8000-00000000a002"],
      } }),
    }));
  });

  it("shows server authorization errors", async () => {
    vi.mocked(api.GET).mockResolvedValue({ error: { title: "Forbidden", status: 403 }, response: new Response(null, { status: 403 }) } as never);
    render(<RulesPage />);
    fireEvent.change(screen.getByLabelText("توکن مدیر"), { target: { value: "token" } });
    fireEvent.click(screen.getByText("دریافت قوانین"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Forbidden");
  });
});
