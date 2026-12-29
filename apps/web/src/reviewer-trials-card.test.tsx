import {
  defaultFloorSettings,
  type ConfirmedBreak,
  type Floor,
  type KnownBug,
  type ReviewerTrial,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { ReviewerTrialsCard } from "./reviewer-trials-card.tsx";
import { chooseOption, optionsOf } from "./testing/select.ts";

// A Floor's Reviewer trials card (Reviewer trials PRD, FR-370 to FR-372,
// FR-375, FR-378): adding a Known Bug, starting a trial, and its results,
// marked when they are too few to compare.

const at = "2026-12-26T09:00:00.000Z";
const api = "/api/floors/web-shop";

const bug = (id: number): KnownBug => ({
  id,
  pullRequest: 40 + id,
  title: "Basket",
  url: `https://github.com/adrianeyre/web-shop/pull/${String(40 + id)}`,
  headSha: "abcdef0123456789",
  reviewed: id !== 1,
  path: "src/basket.ts",
  line: id,
  description: `Bug ${String(id)}`,
  addedAt: at,
});

const trial = (changes: Partial<ReviewerTrial> = {}): ReviewerTrial => ({
  id: 3,
  status: "finished",
  reason: "",
  models: ["claude-opus-5-6", "gpt-5.5-mini"],
  tokenLimit: 500_000,
  tokensUsed: 210_000,
  knownBugs: 6,
  pullRequests: 6,
  comparedBugs: 6,
  comparedPullRequests: 6,
  tooFew: true,
  results: [
    {
      model: "claude-opus-5-6",
      caught: 5,
      wrongBlocks: [
        {
          pullRequest: 41,
          path: "src/basket.ts",
          line: 30,
          body: "<b>Never</b> do this.",
        },
      ],
      unreadable: 0,
      tokens: 130_000,
      cost: 1.4,
    },
    {
      model: "gpt-5.5-mini",
      caught: 3,
      wrongBlocks: [],
      unreadable: 1,
      tokens: 80_000,
      cost: null,
    },
  ],
  startedAt: at,
  endedAt: at,
  ...changes,
});

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function show(options: {
  readonly bugs: number;
  readonly breaks?: readonly ConfirmedBreak[];
  readonly trials?: readonly ReviewerTrial[];
  readonly refuse?: string;
  readonly archivedAt?: string;
}): Sent[] {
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
    archivedAt: options.archivedAt ?? null,
  };
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        sent.push({
          method,
          url,
          body:
            init?.body === undefined
              ? undefined
              : JSON.parse(init.body as string),
        });
        return Promise.resolve(
          options.refuse === undefined
            ? Response.json({}, { status: 201 })
            : Response.json(
                { error: "known_bug_unusable", message: options.refuse },
                { status: 400 },
              ),
        );
      }
      return Promise.resolve(
        url === "/api/session"
          ? Response.json({ csrfToken: "csrf-token-1", expiresAt: at })
          : url === `${api}/reviewer-trials`
            ? Response.json({
                knownBugs: Array.from({ length: options.bugs }, (_, i) =>
                  bug(i + 1),
                ),
                breaks: options.breaks ?? [],
                trials: options.trials ?? [],
                models: [
                  { aiProvider: "Claude", model: "claude-opus-5-6" },
                  { aiProvider: "ChatGPT", model: "gpt-5.5-mini" },
                ],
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
      <ReviewerTrialsCard floor={floor} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("adds a Known Bug, and says why one was refused", async () => {
  const user = userEvent.setup();
  const sent = show({ bugs: 0, refuse: "Pull request #7 has no such file." });
  const form = within(
    await screen.findByRole("form", { name: "Add a Known Bug" }),
  );
  await user.type(form.getByLabelText("Pull request"), "7");
  await user.type(form.getByLabelText("File"), "src/basket.ts");
  await user.type(form.getByLabelText("Line"), "12");
  await user.type(form.getByLabelText("What was wrong"), "Rounds down.{Enter}");
  expect((await form.findByRole("alert")).textContent).toBe(
    "Pull request #7 has no such file.",
  );
  expect(sent).toEqual([
    {
      method: "POST",
      url: `${api}/known-bugs`,
      body: {
        pullRequest: 7,
        path: "src/basket.ts",
        line: 12,
        description: "Rounds down.",
      },
    },
  ]);
});

it("fills in a Known Bug from a break Merge Watch found (FR-371)", async () => {
  const user = userEvent.setup();
  const sent = show({
    bugs: 0,
    breaks: [
      {
        pullRequest: 51,
        title: "Totals",
        url: "https://github.com/adrianeyre/web-shop/pull/51",
        checks: ["test", "lint"],
        brokenAt: at,
      },
    ],
  });
  await user.click(
    await screen.findByRole("button", { name: "Use #51 as a Known Bug" }),
  );
  const form = within(screen.getByRole("form", { name: "Add a Known Bug" }));
  // The Owner says where it was wrong: the check does not.
  expect(document.activeElement).toBe(form.getByLabelText("File"));
  await user.keyboard("src/totals.ts");
  await user.type(form.getByLabelText("Line"), "8{Enter}");
  expect(sent).toEqual([
    {
      method: "POST",
      url: `${api}/known-bugs`,
      body: {
        pullRequest: 51,
        path: "src/totals.ts",
        line: 8,
        description: "Broke the default branch: test, lint failed.",
      },
    },
  ]);
});

it("deletes a Known Bug", async () => {
  const user = userEvent.setup();
  const sent = show({ bugs: 2 });
  const list = await screen.findByRole("list", { name: "Known Bugs" });
  expect(list.textContent).toContain("never reviewed by AI Office");
  await user.click(
    screen.getByRole("button", {
      name: "Delete the Known Bug at src/basket.ts:2 on #42",
    }),
  );
  expect(sent).toEqual([
    { method: "DELETE", url: `${api}/known-bugs/2`, body: undefined },
  ]);
});

it("starts a trial of two Models with a token limit", async () => {
  const user = userEvent.setup();
  const sent = show({ bugs: 6 });
  const form = within(
    await screen.findByRole("form", { name: "Start a Reviewer Trial" }),
  );
  expect(form.getByText(/will be marked as too few/)).toBeTruthy();
  const start = form.getByRole<HTMLButtonElement>("button", {
    name: "Start trial",
  });
  expect(start.disabled).toBe(true);
  await chooseOption(user, form.getByLabelText("Model 1"), "claude-opus-5-6");
  // Each Model is chosen once.
  expect(
    optionsOf(form.getByLabelText("Model 2")).find(
      ({ text }) => text === "claude-opus-5-6",
    )?.disabled,
  ).toBe(true);
  await chooseOption(user, form.getByLabelText("Model 2"), "gpt-5.5-mini");
  const limit = form.getByLabelText<HTMLInputElement>("Token limit");
  expect(limit.value).toBe("500000");
  await user.clear(limit);
  await user.type(limit, "250000");
  await user.click(start);
  expect(sent).toEqual([
    {
      method: "POST",
      url: `${api}/reviewer-trials`,
      body: {
        models: ["claude-opus-5-6", "gpt-5.5-mini"],
        tokenLimit: 250_000,
      },
    },
  ]);
});

it("does not start one with four Known Bugs, nor while one runs", async () => {
  show({ bugs: 4 });
  expect(await screen.findByText(/add 1 more/)).toBeTruthy();
  cleanup();
  show({ bugs: 6, trials: [trial({ status: "running", endedAt: null })] });
  expect(
    (
      await screen.findByRole<HTMLButtonElement>("button", {
        name: "A trial is running",
      })
    ).disabled,
  ).toBe(true);
});

it("compares what each Model caught, wrongly blocked and cost, marked as too few", async () => {
  show({ bugs: 6, trials: [trial()] });
  const results = within(await screen.findByRole("article"));
  expect(results.getByText("Too few to compare")).toBeTruthy();
  expect(
    results
      .getAllByRole("row")
      .slice(1)
      .map((row) => [...row.children].map(({ textContent }) => textContent)),
  ).toEqual([
    ["claude-opus-5-6", "5 of 6", "1", "0", "130,000", "$1.40"],
    ["gpt-5.5-mini", "3 of 6", "0", "1", "80,000", "No price"],
  ]);
  // Each wrong block can be read, as plain text.
  expect(results.getByText("<b>Never</b> do this.")).toBeTruthy();
  expect(results.getByText("#41 src/basket.ts:30")).toBeTruthy();
  cleanup();
  show({ bugs: 12, trials: [trial({ comparedBugs: 12, tooFew: false })] });
  await screen.findByRole("article");
  expect(screen.queryByText("Too few to compare")).toBeNull();
});

it("stops a running trial and deletes an ended one", async () => {
  const user = userEvent.setup();
  let sent = show({
    bugs: 6,
    trials: [trial({ status: "running", endedAt: null })],
  });
  await user.click(await screen.findByRole("button", { name: /^Stop the/ }));
  expect(sent[0]).toMatchObject({
    method: "POST",
    url: `${api}/reviewer-trials/3/stop`,
  });
  cleanup();
  sent = show({
    bugs: 6,
    trials: [trial({ status: "failed", reason: "At its Token Cap." })],
    archivedAt: at,
  });
  expect(await screen.findByText("At its Token Cap.")).toBeTruthy();
  expect(screen.queryByRole("form")).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Delete the trial/ }));
  expect(sent[0]).toMatchObject({
    method: "DELETE",
    url: `${api}/reviewer-trials/3`,
  });
});
