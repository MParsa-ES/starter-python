import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Authentication & Console Navigation", () => {
  it("signs in via JWT endpoint, displays username in topbar, and signs out", async () => {
    window.history.replaceState(null, "", "/login");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access: "access-jwt", refresh: "refresh-jwt" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            start: "2026-10-24T00:00:00Z",
            end: "2026-10-25T00:00:00Z",
            decisions: { APPROVE: 0, REVIEW: 0, REJECT: 0 },
            queue_size_now: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "manager1" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret123" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("manager1")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/dashboard");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/auth/token/logout/",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(screen.queryByText("manager1")).not.toBeInTheDocument();
  });

  it("shows RFC 9457 ProblemDetails on failed login", async () => {
    window.history.replaceState(null, "", "/login");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            title: "Authentication required or failed",
            status: 401,
            code: "UNAUTHORIZED",
            detail: "No active account found with the given credentials",
            correlation_id: "cid-auth-1",
          }),
          { status: 401, headers: { "Content-Type": "application/problem+json" } },
        ),
      ),
    );

    render(<App />);
    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "baduser" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const form = screen.getByRole("form", { name: "Sign in" });
    expect(form).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText("Username")).toBeDisabled();
    expect(screen.getByLabelText("Password")).toBeDisabled();
    const alert = await screen.findByRole("alert");
    expect(form).toHaveAttribute("aria-busy", "false");
    expect(screen.getByLabelText("Username")).toBeEnabled();
    expect(screen.getByLabelText("Password")).toBeEnabled();
    expect(alert).toHaveTextContent("Authentication required or failed");
    expect(alert).toHaveTextContent("UNAUTHORIZED");
  });
});