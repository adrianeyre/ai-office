import {
  defaultFloorSettings,
  type Floor,
  type SecurityAlertOverview,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SecurityAlertsCard } from "./security-alerts-card.tsx";

// A Floor's Security alerts card (Security alerts PRD, FR-343, FR-344,
// FR-347): the severities, what is missing, and the issues in order.

const at = "2026-12-26T09:00:00.000Z";

const show = (
  overview: SecurityAlertOverview,
  changes: Partial<Floor> = {},
) => {
  const floor: Floor = {
    ...defaultFloorSettings,
    ownerOnlyPaths: [],
    requiredReviewerAgentIds: [],
    id: "web-shop",
    name: "Web shop",
    repository: "adrianeyre/web-shop",
    githubRepositoryId: 1,
    template: { id: "development", name: "Development" },
    theme: "office",
    defaultBranch: "main",
    createdAt: at,
    archivedAt: null,
    ...changes,
  };
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({ csrfToken: "csrf-token-1", expiresAt: at }),
        );
      }
      if (init?.method === "PATCH") {
        const body = JSON.parse(init.body as string) as Partial<Floor>;
        sent.push(body);
        return Promise.resolve(Response.json({ ...floor, ...body }));
      }
      return Promise.resolve(Response.json(overview));
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SecurityAlertsCard floor={floor} />
    </QueryClientProvider>,
  );
  return sent;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Security alerts card", () => {
  it("lists the issues as given, and saves a severity as it is ticked", async () => {
    const sent = show({
      reads: [
        { kind: "dependency", status: "working", reason: "", readAt: at },
      ],
      issues: [
        {
          issue: 9,
          url: "https://github.com/a/b/issues/9",
          severity: "critical",
          subject: "lodash (npm)",
          alerts: 3,
          filedAt: at,
        },
        {
          issue: 4,
          url: "https://github.com/a/b/issues/4",
          severity: "high",
          subject: "<b>minimist</b> (npm)",
          alerts: 1,
          filedAt: at,
        },
      ],
    });
    const list = await screen.findByRole("list", {
      name: "Issues with open alerts",
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "critical#9lodash (npm)3 open alerts",
      "high#4<b>minimist</b> (npm)1 open alert",
    ]);
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", { name: "high" }).checked,
    ).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: "medium" }));
    expect(sent).toEqual([{ alertSeverities: ["critical", "high", "medium"] }]);
  });

  it("says which permission is missing, what is turned off, and why a reading failed", async () => {
    show(
      {
        reads: [
          {
            kind: "dependency",
            status: "not_permitted",
            reason: "",
            readAt: at,
          },
          {
            kind: "code_scanning",
            status: "failed",
            reason: "GitHub answered 502",
            readAt: at,
          },
        ],
        issues: [],
      },
      { alertSeverities: [] },
    );
    expect(
      await screen.findByText(/give it “Dependabot alerts: Read-only”/),
    ).toBeDefined();
    expect(screen.getByText(/GitHub answered 502/)).toBeDefined();
    expect(screen.getByText(/no issue is filed/)).toBeDefined();
  });
});
