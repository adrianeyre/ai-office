import {
  defaultFloorSettings,
  noBriefOutputTotals,
  type BriefOutputTotals,
  type Floor,
  type FlakyTest,
  type FlakyTests,
  type PastRisk,
  type PastRisks,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { eventSources } from "./event-stream.ts";
import { FlakyTestsCard } from "./flaky-tests-card.tsx";
import {
  BriefOutputCard,
  ExploratoryQaCard,
  RegressionBudgetsCard,
  TestStrengthCard,
} from "./quality-settings.tsx";
import { RiskLookBack } from "./risk-look-back.tsx";
import { sessionQuery } from "./session.ts";

// A Floor's quality checks in its settings: Test Strength (its PRD, FR-423),
// Regression Budgets (FR-546, FR-553), Exploratory QA (FR-570), flaky tests
// (FR-558 to FR-568) and the look back beside the Merge Policy (Risk Score
// PRD, FR-434), against a stubbed server.

const at = "2026-12-26T09:00:00.000Z";

const floorOf = (changes: Partial<Floor> = {}): Floor => ({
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
});

interface Server {
  /** Whether its team has a QA Agent. */
  readonly qaAgent?: boolean;
  readonly speedMeasured?: number;
  readonly flaky?: FlakyTests;
  readonly past?: PastRisks | Response;
  readonly brief?: BriefOutputTotals;
  readonly refuse?: string;
}

const qa = {
  id: "quinn",
  floorId: "web-shop",
  name: "Quinn",
  role: "qa",
  stage: "qa",
  leavingAt: null,
};

/** Shows `children` with the server answering as `server`; what it was sent. */
const show = (floor: Floor, server: Server, children: ReactNode) => {
  const sent: [string, unknown][] = [];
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
      const answer = (body: unknown, status = 200) =>
        Promise.resolve(Response.json(body, { status }));
      if (url === "/api/session") {
        return answer({ csrfToken: "csrf-token-1", expiresAt: at });
      }
      if (init?.method === "PATCH" || init?.method === "POST") {
        const body = JSON.parse(init.body as string) as Partial<Floor>;
        sent.push([url, body]);
        return server.refuse === undefined
          ? answer({ ...floor, ...body })
          : answer(
              { error: "setting_needs_more", message: server.refuse },
              422,
            );
      }
      if (url.endsWith("/regression-budgets")) {
        return answer({ speedMeasured: server.speedMeasured ?? 0 });
      }
      if (url.endsWith("/brief-output")) {
        return answer(server.brief ?? noBriefOutputTotals);
      }
      if (url.endsWith("/flaky-tests")) {
        return answer(server.flaky ?? { read: "not_read", tests: [] });
      }
      if (url.endsWith("/past-risk-scores")) {
        return server.past instanceof Response
          ? Promise.resolve(server.past)
          : answer(server.past);
      }
      return answer({}, 404);
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  // Signed in already, so nothing is disabled while it is asked.
  client.setQueryData(sessionQuery.queryKey, {
    csrfToken: "csrf-token-1",
    expiresAt: at,
    gatewayKeyId: null,
    passwordId: null,
    passkeyId: null,
    allowedInternalHosts: [],
  });
  client.setQueryData(
    ["floors", "web-shop", "agents"],
    server.qaAgent === false ? [] : [qa],
  );
  render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
  return sent;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const patched = "/api/floors/web-shop";

describe("the Brief Output card (its PRD, FR-786)", () => {
  it("is off at first, says nothing has been shortened, and turns it on", async () => {
    const floor = floorOf();
    const sent = show(floor, {}, <BriefOutputCard floor={floor} />);
    const box = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Shorten what long commands print",
    });
    expect(box.checked).toBe(false);
    await screen.findByText("It has not shortened anything on this Floor yet.");
    await userEvent.click(box);
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(sent).toEqual([[patched, { briefOutput: true }]]);
  });

  it("says about how much it saved, and how often the whole output was opened or the command run again", async () => {
    const floor = floorOf({ briefOutput: true });
    show(
      floor,
      {
        brief: {
          shortened: 12,
          tokensSaved: 65_000,
          opened: 1,
          runAgain: 0,
          since: at,
        },
      },
      <BriefOutputCard floor={floor} />,
    );
    await screen.findByText(
      "Since 26 Dec 2026 it saved about 65,000 tokens, by shortening 12 outputs. Agents opened the whole output once, and ran a command again without it no times.",
    );
    expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
  });
});

describe("the Test Strength card", () => {
  it("says what the Floor lacks, and offers nothing but Off without it", async () => {
    const floor = floorOf();
    show(floor, { qaAgent: false }, <TestStrengthCard floor={floor} />);
    expect(
      await screen.findByText("It needs a QA Agent and a Test command first."),
    ).toBeDefined();
    const setting = screen.getByLabelText("When it is used");
    expect(
      within(setting)
        .getAllByRole<HTMLOptionElement>("option")
        .map(({ textContent, disabled }) => [textContent, disabled]),
    ).toEqual([
      ["Off", false],
      ["Report only", true],
      ["Required", true],
    ]);
  });

  it("is turned on at Report only, with its time limit", async () => {
    const floor = floorOf({ testCommand: "pnpm test" });
    const sent = show(floor, {}, <TestStrengthCard floor={floor} />);
    const setting = screen.getByLabelText("When it is used");
    expect(
      within(setting).getByRole<HTMLOptionElement>("option", {
        name: "Required",
      }).disabled,
    ).toBe(true);
    await userEvent.selectOptions(setting, "Report only");
    const minutes = screen.getByLabelText("Time limit (minutes)");
    await userEvent.clear(minutes);
    await userEvent.type(minutes, "20");
    await userEvent.click(
      screen.getByRole("button", { name: "Save Test Strength" }),
    );
    expect(await screen.findByText("Saved.")).toBeDefined();
    expect(sent).toEqual([
      [patched, { testStrength: "report", testStrengthMinutes: 20 }],
    ]);
  });

  it("offers Required once it is at Report only, and says why a change was refused", async () => {
    const floor = floorOf({ testCommand: "pnpm test", testStrength: "report" });
    show(
      floor,
      { refuse: "Test Strength needs a QA Agent." },
      <TestStrengthCard floor={floor} />,
    );
    await userEvent.selectOptions(
      screen.getByLabelText("When it is used"),
      "Required",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save Test Strength" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Test Strength needs a QA Agent.",
    );
  });
});

describe("the Regression Budgets card", () => {
  it("says what it needs until a build is typed, and saves the limits and pages", async () => {
    const floor = floorOf();
    const sent = show(floor, {}, <RegressionBudgetsCard floor={floor} />);
    expect(await screen.findByText(/either a build command/)).toBeDefined();
    await userEvent.click(screen.getByLabelText("Measure every pull request"));
    await userEvent.type(screen.getByLabelText("Build command"), "pnpm build");
    await userEvent.type(screen.getByLabelText("Build folder"), "dist");
    expect(screen.queryByText(/either a build command/)).toBeNull();
    await userEvent.type(
      screen.getByLabelText("Pages to measure"),
      "\n/basket\n",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save Regression Budgets" }),
    );
    expect(await screen.findByText("Saved.")).toBeDefined();
    expect(sent).toEqual([
      [
        patched,
        {
          regressionBudgets: true,
          budgetBuildCommand: "pnpm build",
          budgetBuildOutput: "dist",
          budgetPages: ["/", "/basket"],
          budgetBundlePercent: 5,
          budgetBundleKb: 10,
          budgetSpeedBlocks: false,
        },
      ],
    ]);
  });

  it("lets page speed block only once 20 pull requests were measured (FR-553)", async () => {
    const floor = floorOf();
    show(floor, { speedMeasured: 7 }, <RegressionBudgetsCard floor={floor} />);
    expect(
      await screen.findByText(
        "Page speed only warns until 20 pull requests have been measured: 7 so far.",
      ),
    ).toBeDefined();
    const speed = () =>
      screen.getByLabelText<HTMLInputElement>(
        "A slower page goes back to the coder too",
      );
    expect(speed().disabled).toBe(true);
    cleanup();
    show(floor, { speedMeasured: 20 }, <RegressionBudgetsCard floor={floor} />);
    await screen.findByText(/^Off, a page slower/);
    expect(speed().disabled).toBe(false);
  });
});

describe("the Exploratory QA card", () => {
  it("says which of the QA Agent, Start command and Port is missing (FR-570)", async () => {
    const floor = floorOf({ previewCommand: "pnpm start" });
    show(floor, {}, <ExploratoryQaCard floor={floor} />);
    expect(await screen.findByText("It needs a Port first.")).toBeDefined();
  });

  it("is turned on with its two limits", async () => {
    const floor = floorOf({ previewCommand: "pnpm start", previewPort: 3000 });
    const sent = show(floor, {}, <ExploratoryQaCard floor={floor} />);
    await userEvent.click(
      screen.getByLabelText("Explore every pull request QA passes"),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save Exploratory QA" }),
    );
    expect(await screen.findByText("Saved.")).toBeDefined();
    expect(sent).toEqual([
      [
        patched,
        {
          exploratoryQa: true,
          exploratoryMinutes: 15,
          exploratoryTokens: 200_000,
        },
      ],
    ]);
  });
});

describe("the Flaky tests card", () => {
  const flaky = (changes: Partial<FlakyTest>): FlakyTest => ({
    id: "flaky-1",
    name: "cart.test.ts > adds an item",
    state: "proposed",
    evidence: [
      {
        sha: "c0ffee1c0ffee1",
        failedUrl: "https://github.com/a/b/actions/runs/1/attempts/1",
        passedUrl: "https://github.com/a/b/actions/runs/1/attempts/2",
        seenAt: at,
      },
    ],
    issue: null,
    quarantinedAt: null,
    endsAt: null,
    endReason: null,
    ...changes,
  });

  it("saves the test checks, one a line", async () => {
    const floor = floorOf();
    const sent = show(floor, {}, <FlakyTestsCard floor={floor} />);
    await userEvent.type(screen.getByLabelText("Test checks"), "test\ne2e\n");
    await userEvent.click(
      screen.getByRole("button", { name: "Save test checks" }),
    );
    expect(sent).toEqual([[patched, { flakyChecks: ["test", "e2e"] }]]);
  });

  it("says when the permission is missing or no run has a report (FR-559)", async () => {
    const floor = floorOf({ flakyChecks: ["test"] });
    show(
      floor,
      { flaky: { read: "not_permitted", tests: [] } },
      <FlakyTestsCard floor={floor} />,
    );
    expect(await screen.findByText(/lacks the “Actions”/)).toBeDefined();
    cleanup();
    show(
      floor,
      { flaky: { read: "no_reports", tests: [] } },
      <FlakyTestsCard floor={floor} />,
    );
    expect(await screen.findByText(/has uploaded a report/)).toBeDefined();
  });

  it("lists each with its evidence, and takes the Owner's choice (FR-562, FR-568)", async () => {
    const floor = floorOf({ flakyChecks: ["test"] });
    const sent = show(
      floor,
      {
        flaky: {
          read: "working",
          tests: [
            flaky({
              id: "over",
              name: "over.test.ts",
              state: "ended",
              endReason: "fix_merged",
              issue: { number: 8, url: "https://github.com/a/b/issues/8" },
            }),
            flaky({
              id: "in",
              name: "in.test.ts",
              state: "quarantined",
              endsAt: "2027-01-09T09:00:00.000Z",
              issue: { number: 9, url: "https://github.com/a/b/issues/9" },
            }),
            flaky({}),
          ],
        },
      },
      <FlakyTestsCard floor={floor} />,
    );
    const list = await screen.findByRole("list", { name: "Flaky tests" });
    // Those waiting for the Owner come first.
    expect(
      [...list.children].map((each) => each.querySelector("span")?.textContent),
    ).toEqual(["Waiting for you", "In Quarantine", "Quarantine ended"]);
    expect(list.textContent).toContain(
      "It blocks again, as its issue was closed.",
    );
    await userEvent.click(
      within(list).getByRole("button", { name: "Quarantine it" }),
    );
    await userEvent.click(
      within(list).getByRole("button", { name: "End the Quarantine" }),
    );
    expect(sent.map(([url]) => url)).toEqual([
      "/api/floors/web-shop/flaky-tests/flaky-1/quarantine",
      "/api/floors/web-shop/flaky-tests/in/end",
    ]);
  });
});

describe("the look back over merged pull requests (Risk Score PRD, FR-434)", () => {
  const past = (pullRequest: number, changes: Partial<PastRisk> = {}) =>
    ({
      pullRequest,
      title: `Change ${String(pullRequest)}`,
      url: `https://github.com/a/b/pull/${String(pullRequest)}`,
      mergedAt: at,
      assessment: {
        score: "low",
        reasons: [{ score: "low", text: "It changes 4 lines, at most 200." }],
        headSha: "c0ffee1",
        rulesVersion: 1,
      },
      holds: [],
      waived: false,
      brokeDefaultBranch: false,
      ...changes,
    }) satisfies PastRisk;

  const open = async (answer: PastRisks | Response) => {
    show(floorOf(), { past: answer }, <RiskLookBack floorId="web-shop" />);
    await userEvent.click(
      screen.getByRole("button", {
        name: "See how the last 30 merged would have scored",
      }),
    );
  };

  it("counts all 30 at each score and each choice, with reasons, holds and those that broke the default branch", async () => {
    await open({
      pullRequests: [
        past(30, { brokeDefaultBranch: true }),
        past(29, { holds: ["it changes what CI runs"] }),
        ...Array.from({ length: 28 }, (_, index) => past(28 - index)),
      ],
      counts: { low: 21, medium: 6, high: 3 },
      merged: { low: 18, medium: 23 },
    });
    expect(
      await screen.findByText(
        "Of the last 30 pull requests: 21 Low, 6 Medium, 3 High.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText("Up to Low: 18 would have merged automatically."),
    ).toBeDefined();
    expect(
      screen.getByText("Up to Medium: 23 would have merged automatically."),
    ).toBeDefined();
    const list = screen.getByRole("list", { name: "Merged pull requests" });
    expect(list.children).toHaveLength(30);
    expect(list.children[0]?.textContent).toContain("Broke the default branch");
    expect(list.children[1]?.textContent).toContain(
      "It would go to you whatever its score, as it changes what CI runs.",
    );
    expect(
      screen.getByRole("list", { name: "Why #30 scores Low" }).textContent,
    ).toBe("It changes 4 lines, at most 200.");
  });

  it("says how many there are when there are fewer than 30, or none", async () => {
    await open({
      pullRequests: [past(2), past(1)],
      counts: { low: 2, medium: 0, high: 0 },
      merged: { low: 2, medium: 2 },
    });
    expect(
      await screen.findByText(/^Only 2 pull requests have been merged/),
    ).toBeDefined();
    cleanup();
    await open({
      pullRequests: [],
      counts: { low: 0, medium: 0, high: 0 },
      merged: { low: 0, medium: 0 },
    });
    expect(
      await screen.findByText(
        "No pull request has been merged on this Floor yet.",
      ),
    ).toBeDefined();
  });

  it("asks nothing until it is opened, and says when GitHub cannot be read", async () => {
    show(floorOf(), {}, <RiskLookBack floorId="web-shop" />);
    expect(fetch).not.toHaveBeenCalled();
    cleanup();
    await open(
      Response.json(
        {
          error: "github_unavailable",
          message: "The merged pull requests could not be read from GitHub.",
        },
        { status: 502 },
      ),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "could not be read from GitHub",
    );
  });
});
