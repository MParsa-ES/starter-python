import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";

const originalTitle = document.title;

afterEach(() => {
  window.history.replaceState(null, "", "/");
  document.title = originalTitle;
  vi.unstubAllGlobals();
});

function open(path: string) {
  window.history.replaceState(null, "", path);
  render(<App />);
}

it("loads the login form on a direct visit to the lazy route", async () => {
  open("/login");
  expect(await screen.findByRole("form", { name: "Sign in" })).toBeInTheDocument();
  expect(screen.queryByText("Loading page…")).not.toBeInTheDocument();
});

it("recognizes a direct link with a trailing slash and avoids duplicate entries", () => {
  open("/history/?source=console");
  const link = screen.getByRole("link", { name: /Decision History/ });
  expect(link).toHaveAttribute("aria-current", "page");
  const length = window.history.length;
  fireEvent.click(link);
  expect(window.history.length).toBe(length);
  expect(window.location.search).toBe("?source=console");
});

it("closes navigation on selection and moves focus to the destination", () => {
  open("/login");
  const menu = screen.getByRole("button", { name: "Menu" });
  fireEvent.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(screen.getByRole("link", { name: /Risk Assessments/ }));
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(window.location.pathname).toBe("/assessments");
  expect(document.title).toContain("Risk Assessments");
  expect(document.getElementById("console-content")).toHaveFocus();
});

it("returns focus to the menu button on Escape", () => {
  open("/login");
  const menu = screen.getByRole("button", { name: "Menu" });
  fireEvent.click(menu);
  fireEvent.keyDown(screen.getByRole("navigation"), { key: "Escape" });
  expect(menu).toHaveFocus();
  expect(menu).toHaveAttribute("aria-expanded", "false");
});

it("updates the active link and title after history traversal including 404", () => {
  open("/history");
  for (const path of ["/missing", "/reviews"]) {
    window.history.replaceState(null, "", path);
    fireEvent(window, new PopStateEvent("popstate"));
    if (path === "/missing") {
      expect(screen.getByText("404")).toBeInTheDocument();
      expect(document.querySelector('[aria-current="page"]')).toBeNull();
      expect(document.title).toContain("Page not found");
    }
  }
  expect(screen.getByRole("link", { name: /Manual Review Queue/ })).toHaveAttribute("aria-current", "page");
});

it("resolves root history entries to health without dropping query or fragment", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "UP", service: "s4-rsk" })));
  open("/login");
  window.history.replaceState({ source: "test" }, "", "/?view=all#console-content");
  fireEvent(window, new PopStateEvent("popstate"));
  expect(window.location.href).toContain("/health?view=all#console-content");
  expect(window.history.state).toEqual({ source: "test" });
  expect(await screen.findByText(/Backend is available/)).toBeInTheDocument();
});
