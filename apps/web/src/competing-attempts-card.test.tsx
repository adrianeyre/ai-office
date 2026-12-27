import {
  defaultFloorSettings,
  type Competition,
  type CompetitionDetail,
  type Floor,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CompetingAttemptsCard } from "./competing-attempts-card.tsx";

// A Floor's Competing Attempts card (Competing attempts PRD, FR-637,
// FR-645): the setting, and each issue's attempts with why one was chosen,
// by whom, and what they cost together.

const at = "2026-12-27T09:00:00.000Z";
const api = "/api/floors/web-shop/competing-attempts";

const attempt = {
  aiProvider: "Claude",
  status: "finished",
  tests: "passed",
  failingTests: 0,
  changedLines: 12,
  tokens: 400_000,
  cost: 2,
  chosen: false,
  problem: "",
} as const;

const competition: Competition = {
  id: 7,
  issue: 12,
  issueTitle: "Rewrite the basket",
  issueUrl: "https://github.com/adrianeyre/web-shop/issues/12",
  size: "large",
  status: "chosen",
  chosenBy: "reviewer",
  reviewer: "Grace",
  reason: "B does the same with a smaller change.",
  attempts: [
    { ...attempt, letter: "A", model: "claude-opus-5-6" },
    { ...attempt, letter: "B", model: "gpt-5.5", cost: 1.25, chosen: true },
  ],
  tokens: 812_000,
  cost: 3.3,
  startedAt: at,
  endedAt: at,
};

const detail: CompetitionDetail = {
  ...competition,
  attempts: competition.attempts.map((each) => ({
    ...each,
    diff: `+diff of ${each.letter}`,
    testOutput: each.letter === "A" ? "" : "42 passed",
  })),
};

const show = (
  competitions: readonly Competition[] = [],
  changes: Partial<Floor> = {},
  refuse?: string,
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
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      asked.push(url);
      if (init?.method === "PATCH") {
        const body = JSON.parse(init.body as string) as Partial<Floor>;
        sent.push(body);
        return Promise.resolve(
          refuse === undefined
            ? Response.json({ ...floor, ...body })
            : Response.json(
                { error: "invalid", message: refuse },
                { status: 400 },
              ),
        );
      }
      const answers: Partial<Record<string, unknown>> = {
        "/api/session": { csrfToken: "csrf-token-1", expiresAt: at },
        [api]: {
          models: [
            { aiProvider: "Claude", model: "claude-opus-5-6" },
            { aiProvider: "ChatGPT", model: "gpt-5.5" },
          ],
          competitions,
        },
        [`${api}/7`]: detail,
      };
      const answer = answers[url];
      return Promise.resolve(
        answer === undefined
          ? new Response(null, { status: 404 })
          : Response.json(answer),
      );
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <CompetingAttemptsCard floor={floor} />
    </QueryClientProvider>,
  );
  return { sent, asked };
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Competing Attempts card", () => {
  it("is off, and turns on with a different Model for each of two attempts", async () => {
    const user = userEvent.setup();
    const { sent } = show();
    const mode = await screen.findByLabelText("Which issues");
    expect(mode).toHaveProperty("value", "off");
    expect(screen.queryByLabelText("Attempts")).toBeNull();

    await user.selectOptions(mode, "large");
    expect(screen.getByLabelText("Attempts")).toHaveProperty("value", "2");
    expect(
      screen.getByText(/no test command, so tests rule no attempt out/),
    ).toBeTruthy();
    await user.selectOptions(
      screen.getByLabelText("Model 1"),
      "claude-opus-5-6 (Claude)",
    );
    // One Model makes one attempt.
    expect(
      within(screen.getByLabelText("Model 2")).getByRole("option", {
        name: "claude-opus-5-6 (Claude)",
      }),
    ).toHaveProperty("disabled", true);
    await user.selectOptions(
      screen.getByLabelText("Model 2"),
      "gpt-5.5 (ChatGPT)",
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(sent).toEqual([
      {
        competingAttempts: {
          mode: "large",
          attempts: 2,
          models: [
            { aiProvider: "Claude", model: "claude-opus-5-6" },
            { aiProvider: "ChatGPT", model: "gpt-5.5" },
          ],
        },
      },
    ]);
  });

  it("offers two or three attempts, and says why a change was refused", async () => {
    const user = userEvent.setup();
    show(
      [],
      {
        competingAttempts: {
          mode: "picked",
          attempts: 2,
          models: [
            { aiProvider: "Claude", model: "claude-opus-5-6" },
            // One no AI Account lists any more is still shown.
            { aiProvider: "Gemini", model: "gemini-old" },
          ],
        },
      },
      "This Floor is archived.",
    );
    const attempts = await screen.findByLabelText("Attempts");
    expect(
      within(attempts)
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual(["2", "3"]);
    expect(
      screen.getByLabelText<HTMLSelectElement>("Model 2").selectedOptions[0]
        ?.textContent,
    ).toBe("gemini-old (Gemini)");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This Floor is archived.",
    );
  });

  it("shows each attempt, why the winner was chosen and by whom, and the cost together", async () => {
    const user = userEvent.setup();
    const { asked } = show([competition]);
    const article = within(
      await screen.findByRole("article", { name: "Attempts at #12" }),
    );
    expect(
      article.getByText("B does the same with a smaller change."),
    ).toBeTruthy();
    expect(
      article.getByText(/Chosen by Grace, who was not told which Model/)
        .textContent,
    ).toContain("Together: 812,000 tokens, est. cost $3.30.");
    expect(
      article
        .getAllByRole("row")
        .slice(1)
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Aclaude-opus-5-6FinishedPassed12400,000$2.00",
      "Bgpt-5.5Carried onPassed12400,000$1.25",
    ]);

    // Diffs and output are read only when asked for.
    expect(asked).not.toContain(`${api}/7`);
    await user.click(article.getByText("Diffs and test output"));
    expect(await article.findByText("+diff of A")).toBeTruthy();
    expect(article.getByText("+diff of B")).toBeTruthy();
    expect(article.getByText("42 passed")).toBeTruthy();
    expect(article.getByText("No tests were run.")).toBeTruthy();
  });

  it("says when every attempt failed, and when one was cut short", async () => {
    show([
      {
        ...competition,
        id: 9,
        issue: 13,
        status: "interrupted",
        chosenBy: null,
        reviewer: null,
        reason: "",
        attempts: [],
        tokens: 0,
        cost: 0,
      },
      {
        ...competition,
        id: 8,
        status: "all_failed",
        chosenBy: "fewest_failures",
        reviewer: null,
        cost: null,
        attempts: competition.attempts.map((each) => ({
          ...each,
          tests: "failed",
          failingTests: each.letter === "A" ? 5 : null,
        })),
      },
    ]);
    const failed = within(
      await screen.findByRole("article", { name: "Attempts at #12" }),
    );
    expect(failed.getByText("All failed")).toBeTruthy();
    expect(failed.getByText("5 failed")).toBeTruthy();
    expect(failed.getByText("Failed")).toBeTruthy();
    expect(
      failed.getByText(/Chosen for the fewest failing tests/).textContent,
    ).toContain("No price");
    expect(
      screen.getByText(/stopped part-way, so its attempts were thrown away/),
    ).toBeTruthy();
  });
});
