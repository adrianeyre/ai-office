import {
  defaultFloorSettings,
  type Floor,
  type ModelRecommendation,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { ModelRecommendationsCard } from "./model-recommendations-card.tsx";

// A Floor's Model Recommendations card (their own PRD, FR-607 to FR-613): a
// change with its figures, approved once confirmed; a Coder Trial to run
// first; and too little evidence.

const at = "2026-12-26T09:00:00.000Z";
const api = "/api/floors/web-shop/model-recommendations";

const recommendation = (
  changes: Partial<ModelRecommendation>,
): ModelRecommendation => ({
  agentId: "ada",
  agentName: "Ada",
  stage: "work",
  size: "small",
  today: {
    model: "claude-opus-5-6",
    finished: 40,
    merged: 38,
    costPerMerged: 0.9,
  },
  others: [],
  advice: { kind: "none", why: "no_other" },
  ...changes,
});
const cheap = {
  model: "claude-haiku-5-5",
  finished: 25,
  merged: 23,
  costPerMerged: 0.31,
};

function show(recommendations: ModelRecommendation[], refusal?: string) {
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
  };
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        sent.push([url, JSON.parse(init.body as string)]);
        return Promise.resolve(
          refusal === undefined
            ? Response.json({ recommendations })
            : Response.json(
                { error: "no_longer_holds", message: refusal },
                { status: 409 },
              ),
        );
      }
      return Promise.resolve(
        url === "/api/session"
          ? Response.json({ csrfToken: "csrf-token-1", expiresAt: at })
          : url === api
            ? Response.json({ recommendations })
            : new Response(null, { status: 404 }),
      );
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ModelRecommendationsCard floor={floor} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows both records and what to expect, and approves only once confirmed", async () => {
  const user = userEvent.setup();
  const sent = show(
    [
      recommendation({
        others: [cheap],
        advice: {
          kind: "change",
          aiProvider: "Claude",
          record: cheap,
          points: -3,
          percentCheaper: 65.6,
          saving: 0.59,
        },
      }),
    ],
    "The figures have changed.",
  );
  expect(
    await screen.findByText(/Today: claude-opus-5-6: 38 of 40 merged/),
  ).toBeDefined();
  expect(screen.getByText(/claude-haiku-5-5: 23 of 25 merged/)).toBeDefined();
  expect(
    screen.getByText(/a merged rate 3 points lower.*65\.6% less/),
  ).toBeDefined();
  await user.click(
    screen.getByRole("button", {
      name: "Use claude-haiku-5-5 for Ada's small issues",
    }),
  );
  expect(sent).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Change the Model" }));
  expect(sent).toEqual([
    [
      `${api}/approve`,
      { agentId: "ada", size: "small", model: "claude-haiku-5-5" },
    ],
  ]);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The figures have changed.",
  );
});

it("suggests a Coder Trial, or says how many more issues are needed, and offers no change", async () => {
  show([
    recommendation({
      advice: {
        kind: "trial",
        aiProvider: "Claude",
        record: { ...cheap, finished: 4, merged: 4 },
      },
    }),
    recommendation({
      size: "large",
      advice: { kind: "too_few", model: "claude-opus-5-6", needed: 11 },
    }),
  ]);
  expect(
    (await screen.findByRole("link", { name: "Coder Trial" })).getAttribute(
      "href",
    ),
  ).toBe("#coder-trials");
  expect(screen.getByText(/finished only 4 of the 20/)).toBeDefined();
  expect(screen.getByText(/needs 11 more finished issues/)).toBeDefined();
  expect(screen.queryByRole("button")).toBeNull();
});

it("says once that work never done here has too little evidence", async () => {
  const none = {
    model: "claude-opus-5-6",
    finished: 0,
    merged: 0,
    costPerMerged: null,
  };
  const advice = { kind: "too_few", model: none.model, needed: 20 } as const;
  show([
    recommendation({ today: none, advice }),
    recommendation({ size: "medium", today: none, advice }),
  ]);
  expect(
    await screen.findByText(
      /Too little evidence to recommend anything for any Agent/,
    ),
  ).toBeDefined();
  expect(screen.queryByRole("list")).toBeNull();
});
