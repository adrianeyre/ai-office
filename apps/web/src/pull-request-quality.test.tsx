import type { PullRequestQuality } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { eventSources } from "./event-stream.ts";
import {
  PullRequestQualityView,
  RiskScoreView,
} from "./pull-request-quality.tsx";

// What was measured of a pull request, where the Owner decides: its Risk
// Score (its PRD, FR-434), Test Strength (FR-424), Regression Budgets
// (FR-536) and what Exploratory QA found (FR-557).

const at = "2026-12-26T09:00:00.000Z";
const head = "c0ffee1c0ffee1";

const empty: PullRequestQuality = {
  risk: null,
  testStrength: [],
  budgets: [],
  exploration: null,
};

const risk: NonNullable<PullRequestQuality["risk"]> = {
  score: "high",
  reasons: [
    {
      score: "high",
      text: "It changes a sensitive path `src/auth/session.ts` (`**/auth/**`).",
    },
    { score: "high", text: "It took 5 rounds of review: 5 or more." },
  ],
  headSha: head,
  rulesVersion: 1,
};

const show = (
  quality: PullRequestQuality,
  what: "page" | "notice" = "page",
  latest = head,
) => {
  const sent: string[] = [];
  vi.spyOn(eventSources, "open").mockReturnValue({
    readyState: 1,
    onopen: null,
    onmessage: null,
    onerror: null,
    close: () => undefined,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        sent.push(url);
        return Promise.resolve(Response.json({}));
      }
      return Promise.resolve(
        Response.json(
          url === "/api/session"
            ? { csrfToken: "csrf-token-1", expiresAt: at }
            : url.endsWith("/quality")
              ? quality
              : {
                  pullRequest: {
                    number: 14,
                    title: "Add a basket",
                    url: "https://github.com/a/b/pull/14",
                    open: true,
                    headSha: latest,
                  },
                  evidence: [],
                },
        ),
      );
    }),
  );
  const View = what === "page" ? PullRequestQualityView : RiskScoreView;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <View floorId="web-shop" pullRequest={14} />
    </QueryClientProvider>,
  );
  return sent;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Risk Score", () => {
  it.each(["page", "notice"] as const)(
    "is on the %s with every reason",
    async (what) => {
      show({ ...empty, risk }, what);
      const section = await screen.findByRole("region", { name: "Risk Score" });
      expect(within(section).getByText("High")).toBeDefined();
      expect(
        within(within(section).getByRole("list", { name: "Why" }))
          .getAllByRole("listitem")
          .map(({ textContent }) => textContent),
      ).toEqual(risk.reasons.map(({ text }) => text));
      expect(within(section).queryByText(/Not the latest/)).toBeNull();
    },
  );

  it("says when it is for an older commit", async () => {
    show({ ...empty, risk }, "page", "d00d1e5d00d1e5");
    expect(
      await screen.findByText("Not the latest: scored at c0ffee1"),
    ).toBeDefined();
  });

  it("shows nothing before there is one", async () => {
    show(empty, "notice");
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled();
    });
    expect(screen.queryByRole("region")).toBeNull();
  });
});

describe("Test Strength", () => {
  it("shows the count, what was left out, and each break with what became of it", async () => {
    const gap = {
      path: "src/basket.ts",
      line: 12,
      rule: "logic_swapped" as const,
      before: "if (a && b) {",
      after: "if (a || b) {",
      reason: "",
    };
    show({
      ...empty,
      testStrength: [
        {
          issue: 4,
          pullRequest: 14,
          round: 1,
          headSha: head,
          checkedSha: head,
          createdAt: at,
          result: {
            outcome: "measured",
            reason: "",
            noticed: 18,
            tried: 20,
            notCompiled: 0,
            notTried: 3,
            gaps: [
              { ...gap, id: "B1", state: "unnoticed" },
              { ...gap, id: "B2", state: "excused", reason: "Same result." },
            ],
            languages: [],
            rulesVersion: 1,
          },
        },
      ],
    });
    const section = await screen.findByRole("region", {
      name: "Test Strength",
    });
    expect(section.textContent).toContain("18 of 20 Planted Breaks noticed");
    expect(section.textContent).toContain("3 breaks were not tried");
    const breaks = within(section)
      .getByRole("list", { name: "Breaks not noticed at first" })
      .querySelectorAll("li");
    expect(breaks[0]?.textContent).toContain("src/basket.ts:12");
    expect(breaks[0]?.textContent).toContain("No test notices it.");
    expect(breaks[1]?.textContent).toContain(
      "QA says no test could see it: Same result.",
    );
  });
});

describe("Regression Budgets", () => {
  it("shows each with its verdict and causes", async () => {
    show({
      ...empty,
      budgets: [
        {
          issue: 4,
          pullRequest: 14,
          headSha: head,
          baseSha: "ba5eba5eba5e",
          createdAt: at,
          findings: [
            {
              kind: "bundle",
              verdict: "blocked",
              text: "Bundle size grew by 34 kB (18.9%), past 5% and 10 kB.",
              causes: ["assets/index.js grew by 33 kB."],
            },
          ],
        },
      ],
    });
    const section = await screen.findByRole("region", {
      name: "Regression Budgets",
    });
    expect(within(section).getByText("Over")).toBeDefined();
    expect(section.textContent).toContain("past 5% and 10 kB");
    expect(section.textContent).toContain("assets/index.js grew by 33 kB.");
  });
});

describe("Exploratory QA", () => {
  const finding = {
    id: "finding-1",
    title: "Adding -1 fails",
    observed: "The server answered 500 to POST /basket.",
    steps: ['Type "-1" in Quantity', "Click Add"],
    recording: ["shot-1", "shot-2"],
    state: "waiting" as const,
    issue: null,
  };
  const exploration: PullRequestQuality["exploration"] = {
    id: "exploration-1",
    pullRequest: 14,
    headSha: head,
    outcome: "time_limit",
    reason: "",
    tokens: 41_200,
    findings: [
      finding,
      {
        ...finding,
        id: "finding-2",
        title: "Blank page",
        state: "accepted",
        issue: { number: 60, url: "https://github.com/a/b/issues/60" },
      },
    ],
    startedAt: at,
    endedAt: at,
  };

  it("shows each finding's steps with their screenshots, and files or dismisses it", async () => {
    const sent = show({ ...empty, exploration });
    const section = await screen.findByRole("region", {
      name: "Exploratory QA",
    });
    expect(section.textContent).toContain("It stopped at its time limit.");
    expect(section.textContent).toContain("41,200 tokens");
    const steps = within(section).getByRole("list", {
      name: "Steps for Adding -1 fails",
    });
    expect(
      within(steps)
        .getAllByRole<HTMLImageElement>("img")
        .map(({ alt, src }) => [alt, new URL(src).pathname]),
    ).toEqual([
      [
        'After step 1: Type "-1" in Quantity',
        "/api/floors/web-shop/exploratory-recordings/shot-1",
      ],
      [
        "After step 2: Click Add",
        "/api/floors/web-shop/exploratory-recordings/shot-2",
      ],
    ]);
    expect(section.textContent).toContain("Filed as #60");
    const fileIt = within(section).getByRole("button", {
      name: "File an issue",
    });
    await vi.waitFor(() => {
      expect(fileIt.hasAttribute("disabled")).toBe(false);
    });
    await userEvent.click(fileIt);
    await userEvent.click(
      within(section).getByRole("button", { name: "Dismiss" }),
    );
    expect(sent).toEqual([
      "/api/floors/web-shop/exploratory-findings/finding-1/accept",
      "/api/floors/web-shop/exploratory-findings/finding-1/dismiss",
    ]);
  });
});
