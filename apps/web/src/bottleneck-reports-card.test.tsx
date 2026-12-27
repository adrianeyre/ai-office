import {
  defaultFloorSettings,
  type BottleneckReport,
  type Floor,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { BottleneckReportsCard } from "./bottleneck-reports-card.tsx";

// A Floor's Bottleneck Reports card (Bottleneck Report PRD, §7): a report,
// a suggestion being applied and put back, and a quiet week.

const at = "2026-12-28T00:01:00.000Z";
const api = "/api/floors/web-shop";
const hour = 60 * 60_000;
const none = { medianMs: 0, totalMs: 0 };

const report = (changes: Partial<BottleneckReport> = {}): BottleneckReport => ({
  id: 4,
  week: "2026-12-21",
  writtenAt: at,
  tooFew: false,
  figures: {
    issues: 12,
    totalMs: 144 * hour,
    working: {
      work: { medianMs: hour, totalMs: 12 * hour },
      review: none,
      qa: { medianMs: hour / 3, totalMs: 4 * hour },
      docs: none,
    },
    waiting: {
      work: none,
      review: none,
      qa: { medianMs: 9 * hour, totalMs: 108 * hour },
      docs: none,
      merge: none,
      owner: { medianMs: 2 * hour, totalMs: 20 * hour },
    },
    unknownMs: 3 * hour,
    rework: {
      issues: 2,
      reviewRounds: 3,
      qaRounds: 1,
      designRounds: 0,
      ms: 5 * hour,
      tokens: 120_000,
      costUsd: 1.5,
    },
  },
  suggestion: {
    kind: "add_agent",
    aimsAt: "qa",
    why: "Issues waited longest for QA.",
    role: "qa",
    roleName: "QA",
    from: 1,
    to: 2,
  },
  noSuggestion: "",
  canApply: true,
  applied: null,
  verdict: null,
  ...changes,
});

function show(
  reports: readonly BottleneckReport[],
  options: { readonly refuse?: string; readonly archivedAt?: string } = {},
) {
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
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") !== "GET") {
        sent.push(url);
        return Promise.resolve(
          options.refuse === undefined
            ? Response.json({})
            : Response.json(
                { error: "refused", message: options.refuse },
                { status: 409 },
              ),
        );
      }
      return Promise.resolve(
        url === "/api/session"
          ? Response.json({ csrfToken: "csrf-token-1", expiresAt: at })
          : url === `${api}/bottleneck-reports`
            ? Response.json({ reports })
            : Response.json({}, { status: 404 }),
      );
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <BottleneckReportsCard floor={floor} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows where issues waited and worked, what rework cost, and time unknown", async () => {
  show([report()]);
  const week = await screen.findByRole("article", {
    name: "Week of 21 December 2026",
  });
  const row = within(week).getByRole("row", { name: /^QA/ });
  expect(
    within(row)
      .getAllByRole("cell")
      .map(({ textContent }) => textContent),
  ).toEqual(["9 hours", "4.5 days", "20 minutes", "4 hours"]);
  expect(week.textContent).toContain(
    "Rework: 2 issues sent back, for 5 hours over 3 review rounds, 1 QA round after the first. It used 120,000 tokens, an estimated $1.50.",
  );
  expect(week.textContent).toContain("3 hours is unknown");
});

it("applies the suggestion only once the Owner confirms", async () => {
  const user = userEvent.setup();
  const sent = show([report()]);
  await user.click(await screen.findByRole("button", { name: "Apply" }));
  expect(sent).toEqual([]);
  const dialog = screen.getByRole("dialog", { name: "Apply this change?" });
  expect(dialog.textContent).toContain(
    "Add an Agent to the QA Role, making 2.",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Apply the change" }),
  );
  expect(sent).toEqual([`${api}/bottleneck-reports/4/apply`]);
});

it("says why a suggestion could not be applied", async () => {
  const user = userEvent.setup();
  show([report()], { refuse: "That setting has changed since." });
  await user.click(await screen.findByRole("button", { name: "Apply" }));
  await user.click(screen.getByRole("button", { name: "Apply the change" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "That setting has changed since.",
  );
});

it.each([
  [null, `${api}/bottleneck-reports/4/put-back`],
  [812, "/api/events/812/put-back"],
])("puts back what was applied (event %s)", async (eventId, url) => {
  const user = userEvent.setup();
  const sent = show([
    report({
      canApply: false,
      applied: { at, eventId, standing: true, judged: false },
    }),
  ]);
  await user.click(await screen.findByRole("button", { name: "Put back" }));
  expect(sent).toEqual([url]);
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

it("offers nothing to put back once it has been, nor on an archived Floor", async () => {
  show([
    report({
      canApply: false,
      applied: { at, eventId: 812, standing: false, judged: false },
    }),
  ]);
  await screen.findByText("Put back or changed");
  expect(screen.queryByRole("button", { name: "Put back" })).toBeNull();
  cleanup();
  show([report()], { archivedAt: at });
  await screen.findByText(/Issues waited longest for QA/);
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

it("says that a quiet week had too little work, and shows earlier weeks and a verdict", async () => {
  const user = userEvent.setup();
  const suggestion = report().suggestion;
  if (suggestion === null) {
    throw new Error("It suggests one.");
  }
  show([
    report({
      id: 5,
      week: "2026-12-28",
      tooFew: true,
      figures: { ...report().figures, issues: 2 },
      suggestion: null,
      noSuggestion: "There was too little work to compare.",
      canApply: false,
      verdict: {
        reportId: 4,
        suggestion,
        outcome: "helped",
        beforeMs: 9 * hour,
        afterMs: 2 * hour,
        issuesBefore: 10,
        issuesAfter: 12,
        reason: "",
      },
    }),
    report({ canApply: false }),
  ]);
  const quiet = await screen.findByRole("article");
  expect(quiet.textContent).toContain(
    "There was too little work to compare: 2 issues finished.",
  );
  expect(quiet.textContent).toContain("No change suggested.");
  expect(quiet.textContent).toContain("it helped. Waiting for QA went from");
  await user.click(screen.getByRole("button", { name: "21 December 2026" }));
  expect(
    screen.getByRole("article", { name: "Week of 21 December 2026" }),
  ).toBeDefined();
});
