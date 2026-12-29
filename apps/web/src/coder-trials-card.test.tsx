import {
  defaultFloorSettings,
  type CoderTrial,
  type CoderTrials,
  type Floor,
  type TrialIssue,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { CoderTrialsCard } from "./coder-trials-card.tsx";
import { chooseOption } from "./testing/select.ts";

// A Floor's Coder trials card (Coder Trials PRD, FR-463 to FR-474): the
// issues that qualify, starting a trial, its results before and after unfair
// failures, and giving the live Agent a Set-up, once confirmed.

const at = "2026-12-26T09:00:00.000Z";
const api = "/api/floors/web-shop/coder-trials";
const live = {
  aiProvider: "Claude",
  model: "claude-opus-5-6",
  instructions: "Keep it short.",
  skills: null,
};
const cheap = { ...live, model: "claude-haiku-5-5" };

const issue = (number: number, reason = ""): TrialIssue => ({
  issue: number,
  title: `Part ${String(number)}`,
  url: `https://github.com/adrianeyre/web-shop/issues/${String(number)}`,
  size: "small",
  pullRequest: number + 1,
  mergedAt: at,
  qualifies: reason === "",
  reason,
});

const trial = (changes: Partial<CoderTrial> = {}): CoderTrial => ({
  id: 3,
  agentId: "ada",
  agentName: "Ada",
  status: "finished",
  reason: "",
  setups: [live, cheap],
  tokenLimit: 2_000_000,
  tokensUsed: 910_000,
  issues: [1, 2, 3, 4, 5, 6],
  leftOut: [{ issue: 6, reason: "The sandbox broke." }],
  compared: 5,
  tooFew: true,
  results: [
    {
      setup: 0,
      passed: 5,
      passedWithUnfair: 5,
      issues: 5,
      bySize: [{ size: "small", passed: 5, passedWithUnfair: 5, issues: 5 }],
      tokens: 600_000,
      cost: 9.1,
      milliseconds: 5_400_000,
    },
    {
      setup: 1,
      passed: 3,
      passedWithUnfair: 4,
      issues: 5,
      bySize: [{ size: "small", passed: 3, passedWithUnfair: 4, issues: 5 }],
      tokens: 310_000,
      cost: null,
      milliseconds: 600_000,
    },
  ],
  attempts: [
    {
      issue: 1,
      title: "Part 1",
      size: "small",
      setup: 1,
      passed: false,
      unfair: false,
      tokens: 1000,
      cost: null,
      milliseconds: 60_000,
    },
  ],
  use: null,
  startedAt: at,
  endedAt: at,
  ...changes,
});

const data = (changes: Partial<CoderTrials> = {}): CoderTrials => ({
  check: { running: false, checked: 0, total: 0, problem: "" },
  issues: [1, 2, 3, 4, 5, 6].map((number) => issue(number)),
  suggested: [1, 2, 3, 4, 5],
  trials: [],
  coders: [{ id: "ada", name: "Ada", setup: live }],
  models: [
    { aiProvider: "Claude", model: live.model },
    { aiProvider: "Claude", model: cheap.model },
  ],
  skills: ["tests", "docs"],
  unavailable: "",
  ...changes,
});

function show(given: CoderTrials) {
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
  const sent: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") !== "GET") {
        sent.push({
          url,
          body:
            init?.body === undefined
              ? undefined
              : JSON.parse(init.body as string),
        });
        return Promise.resolve(Response.json({}));
      }
      return Promise.resolve(
        url === "/api/session"
          ? Response.json({ csrfToken: "csrf-token-1", expiresAt: at })
          : url === api
            ? Response.json(given)
            : url === `${api}/3/attempts/1/1`
              ? Response.json({
                  ...trial().attempts[0],
                  diff: "+<b>one</b>",
                  output: "FAILED tests/part-1",
                })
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
      <CoderTrialsCard floor={floor} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("starts a trial of the suggested issues, as the Owner changed them, with the limit shown", async () => {
  const user = userEvent.setup();
  const sent = show(data());
  await user.click(await screen.findByLabelText("Use #5"));
  expect(screen.getByText(/A trial needs at least 5 issues/)).toBeDefined();
  await user.click(screen.getByLabelText("Use #6"));
  expect(screen.getByText(/marked as too few to compare/)).toBeDefined();
  const form = within(
    screen.getByRole("form", { name: "Start a Coder Trial" }),
  );
  const start = form.getByRole("button", { name: "Start trial" });
  expect(start).toHaveProperty("disabled", true);
  expect(form.getByLabelText("Token limit")).toHaveProperty("value", "2000000");
  const second = within(form.getByRole("group", { name: "Set-up 2" }));
  await chooseOption(user, second.getByLabelText("Model"), cheap.model);
  // It begins from the live Agent's instructions and Skills.
  expect(second.getByLabelText("Instructions")).toHaveProperty(
    "value",
    "Keep it short.",
  );
  await user.type(second.getByLabelText("Instructions"), " Really.");
  await user.click(second.getByLabelText("docs"));
  await user.click(start);
  expect(sent).toEqual([
    {
      url: api,
      body: {
        agentId: "ada",
        setups: [
          {
            ...cheap,
            instructions: "Keep it short. Really.",
            skills: ["tests"],
          },
        ],
        issues: [1, 2, 3, 4, 6],
        tokenLimit: 2_000_000,
      },
    },
  ]);
});

it("says why issues do not qualify, and offers no trial of too few", async () => {
  show(
    data({
      issues: [
        ...[1, 2, 3, 4].map((number) => issue(number)),
        issue(7, "Its pull request added or changed no tests."),
      ],
      suggested: [1, 2, 3, 4],
    }),
  );
  expect(
    await screen.findByText("Its pull request added or changed no tests."),
  ).toBeDefined();
  expect(screen.getByText(/at least 5 issues that qualify: 4/)).toBeDefined();
});

it("shows results before and after unfair failures, what a trial cannot show, and an attempt's diff as text", async () => {
  const user = userEvent.setup();
  const sent = show(data({ trials: [trial()] }));
  const shown = within(await screen.findByRole("article"));
  expect(shown.getByText("Too few to compare")).toBeDefined();
  expect(shown.getAllByText("3 of 5").length).toBeGreaterThan(0);
  expect(
    shown.getAllByText("4 without unfair failures").length,
  ).toBeGreaterThan(0);
  expect(shown.getByText("No price")).toBeDefined();
  expect(shown.getByText("1 h 30 min")).toBeDefined();
  expect(shown.getByText(/cannot use the web or MCP Servers/)).toBeDefined();
  expect(shown.getByText("#6: The sandbox broke.")).toBeDefined();

  await user.click(shown.getByLabelText("Read #1, Set-up 2"));
  expect(await screen.findByText("+<b>one</b>")).toBeDefined();
  expect(screen.getByText("FAILED tests/part-1")).toBeDefined();
  await user.click(
    shown.getByLabelText("Mark #1, Set-up 2 as an unfair failure"),
  );
  expect(sent).toEqual([
    { url: `${api}/3/unfair`, body: { issue: 1, setup: 1, unfair: true } },
  ]);
});

it("gives the live Agent a Set-up only once confirmed, for chosen Sizes, and puts it back", async () => {
  const user = userEvent.setup();
  const sent = show(data({ trials: [trial()] }));
  await user.click(await screen.findByRole("button", { name: "Use Set-up 2" }));
  expect(sent).toEqual([]);
  await user.click(screen.getByLabelText("Issues of these Sizes only"));
  await user.click(screen.getByRole("button", { name: "Use this Set-up" }));
  expect(sent).toEqual([
    { url: `${api}/3/use`, body: { setup: 1, sizes: ["small"] } },
  ]);
  cleanup();

  const back = show(
    data({
      trials: [
        trial({
          use: { setup: 1, sizes: ["small"], usedAt: at, putBackAt: null },
        }),
      ],
    }),
  );
  expect(
    await screen.findByText("Ada was given Set-up 2 for small issues."),
  ).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Put back" }));
  expect(back).toEqual([{ url: `${api}/3/put-back`, body: {} }]);
});

it("tries Brief Output, says which Set-up had it, and turns it on for every issue alone (Brief Output PRD, FR-787)", async () => {
  const user = userEvent.setup();
  const own = { ...live, briefOutput: false };
  const brief = { ...live, briefOutput: true };
  const sent = show(
    data({
      coders: [{ id: "ada", name: "Ada", setup: own }],
      trials: [trial({ setups: [own, brief] })],
    }),
  );
  const form = within(
    await screen.findByRole("form", { name: "Start a Coder Trial" }),
  );
  const second = within(form.getByRole("group", { name: "Set-up 2" }));
  await chooseOption(user, second.getByLabelText("Model"), live.model);
  await user.click(second.getByLabelText("Brief Output"));
  await user.click(form.getByRole("button", { name: "Start trial" }));
  expect(sent.pop()).toMatchObject({ url: api, body: { setups: [brief] } });

  const shown = within(screen.getByRole("article"));
  expect(shown.getByText(/, Brief Output on$/)).toBeDefined();
  expect(shown.getByText(/, Brief Output off$/)).toBeDefined();
  await user.click(shown.getByRole("button", { name: "Use Set-up 2" }));
  expect(screen.getByText(/It also turns Brief Output on/)).toBeDefined();
  expect(screen.getByLabelText("Issues of these Sizes only")).toHaveProperty(
    "disabled",
    true,
  );
  await user.click(screen.getByRole("button", { name: "Use this Set-up" }));
  expect(sent).toEqual([
    { url: `${api}/3/use`, body: { setup: 1, sizes: null } },
  ]);
});
