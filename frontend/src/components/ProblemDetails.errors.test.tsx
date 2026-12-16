import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { toProblemDetails } from "../api/helpers";
import { readProblem } from "../api/problem";
import { ProblemDetails } from "./ProblemDetails";

describe("Shared problem details", () => {
  it("ignores invalid fields instead of rendering objects as React children", () => {
    const problem = toProblemDetails({ title: " ", detail: { error: true }, code: [1] }, 502, "Queue failed");
    render(<ProblemDetails problem={problem} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Queue failed");
    expect(problem.detail).toBeUndefined();
    expect(problem.code).toBeUndefined();
  });

  it("uses the actual HTTP status and keeps valid diagnostic fields", async () => {
    const body = { title: "Forbidden", status: 500, code: "FORBIDDEN", detail: "Denied", correlation_id: "cid-1" };
    const response = new Response(JSON.stringify(body), {
      status: 403,
      headers: { "Content-Type": "application/problem+json; charset=utf-8" },
    });
    expect(await readProblem(response)).toMatchObject({ ...body, status: 403 });
  });

  it("distinguishes a network failure from an HTTP status", () => {
    render(<ProblemDetails problem={{ title: "Offline", status: 0, code: "NETWORK_ERROR" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("No HTTP response");
    expect(screen.getByRole("alert")).toHaveTextContent("NETWORK_ERROR");
  });
});
