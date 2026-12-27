import { readdir } from "node:fs/promises";
import { join } from "node:path";

import type { CompetingAttemptsSettings, IssueSize } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { gitIn } from "../sandbox/git-backed-github.ts";
import {
  approve,
  branch,
  labelsOf,
  ofType,
  repository,
  scenario,
  takes,
  type CompetingOffice,
  type Scenario,
  type ScenarioOptions,
} from "../work/scenario.ts";
import {
  createCompetingAttempts,
  type CompetingAttemptsOptions,
  type CompetingAttemptsService,
} from "./competing-attempts.ts";
import type { AttemptTests } from "./tests.ts";
import { attemptOutcomes, createCompetitionViews } from "./views.ts";

// Competing Attempts end to end (its PRD, §5, FR-637 to FR-648): the Owner
// labels an issue, its coder makes each attempt with another Model (Claude
// Code, as a script in a fake sandbox, on real Git), tests rule out
// failures, a reviewer (a fake model) picks one, and that one goes through
// the ordinary pipeline to its pull request, review, QA and docs.

const opus = { aiProvider: "Claude", model: "claude-opus-5-6" };
const sonnet = { aiProvider: "Claude", model: "claude-sonnet-5-6" };
const large: CompetingAttemptsSettings = {
  mode: "large",
  attempts: 2,
  models: [opus, sonnet],
};
const [takeOne = "", takeTwo = ""] = takes;

const passes: AttemptTests = { status: "ran", exitCode: 0, output: "ok" };
const fails = (count: number): AttemptTests => ({
  status: "ran",
  exitCode: 1,
  output: `      Tests  ${String(count)} failed | 9 passed (10)\n`,
});

let setup: Scenario | undefined;
let service: CompetingAttemptsService | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
  service = undefined;
});

interface Options {
  readonly settings?: CompetingAttemptsSettings;
  readonly size?: IssueSize | null;
  /** What testing gives, attempt by attempt; a function may wait. */
  readonly tests?: readonly (
    AttemptTests | ((signal: AbortSignal) => Promise<AttemptTests>)
  )[];
  readonly caps?: Partial<
    Pick<CompetingAttemptsOptions, "tokenCaps" | "spendCaps" | "random">
  >;
  readonly scenario?: ScenarioOptions;
  readonly testCommand?: string;
}

const capsLeft = (left: number): CompetingAttemptsOptions["tokenCaps"] => {
  const use = {
    level: "floor",
    cap: 1_000_000,
    used: 1_000_000 - left,
  } as const;
  return { capUse: () => Promise.resolve({ daily: use, monthly: use }) };
};

async function set(options: Options = {}): Promise<Scenario> {
  const tests = [...(options.tests ?? [])];
  const competing = (office: CompetingOffice): CompetingAttemptsService => {
    service = createCompetingAttempts({
      store: office.stores.competitions,
      agents: office.stores.agents,
      github: office.github,
      events: office.events,
      notices: office.notices,
      tester: {
        test: ({ signal }) => {
          const next = tests.shift() ?? passes;
          return typeof next === "function"
            ? next(signal)
            : Promise.resolve(next);
        },
      },
      models: office.models,
      issueSize: () =>
        Promise.resolve(options.size === undefined ? "large" : options.size),
      ownerLogin: () => Promise.resolve("adrianeyre"),
      tokenCaps: capsLeft(5_000_000),
      scorecards: office.stores.scorecards,
      estimate: (_model, { inputTokens, outputTokens }) =>
        ((inputTokens ?? 0) + (outputTokens ?? 0)) / 1_000_000,
      capPaused: office.capPaused,
      // The last letter first: Opus makes B, and Sonnet A.
      random: () => 0.99,
      onError: (error) => {
        throw error;
      },
      ...options.caps,
    });
    return service;
  };
  const made = await scenario({ ...options.scenario, competing });
  setup = made;
  await made.stores.floors.update("web-shop", {
    competingAttempts: options.settings ?? large,
    ...(options.testCommand === undefined
      ? {}
      : { testCommand: options.testCommand }),
  });
  return made;
}

const choose = (choice: string, reason = `${choice} is simpler.`): string =>
  JSON.stringify({ choice, reason });

const competitionsOf = (made: Scenario) =>
  made.stores.competitions.list("web-shop", 10);

const basketOnGitHub = (made: Scenario) =>
  gitIn(made.remote, "show", `${branch}:src/basket.ts`);

/** The clones the coder's runs left behind. */
const clones = async (made: Scenario): Promise<string[]> =>
  (await readdir(join(made.root, "work")).catch(() => [])).filter(
    (name) => !name.startsWith("."),
  );

describe("Competing Attempts", () => {
  it("has two Models try a large issue, and takes the one the reviewer picks through every Stage (scenario 1)", async () => {
    const made = await set({
      tests: [passes, passes],
      scenario: { withDocs: true },
    });
    const { model, grace, quinta, coder } = made;
    model.answer(grace.id, choose("B", "B is the smaller change."), approve());
    model.answer(quinta.id, approve());
    await made.run();

    // Both were asked the same, but for the Model in their commits' trailer.
    expect(made.prompts).toHaveLength(2);
    const [first = "", second = ""] = made.prompts;
    expect(first).toContain(opus.model);
    expect(second).toBe(first.replaceAll(opus.model, sonnet.model));

    // B was Opus's, made first; only it was pushed, and it is one pull
    // request, reviewed, checked by QA and documented.
    expect(await basketOnGitHub(made)).toBe(takeOne.trimEnd());
    const pulls = await made.fake.repository(repository).listPullRequests();
    expect(pulls).toHaveLength(1);
    expect(made.qaPrompts).toHaveLength(1);
    expect(made.docsPrompts).toHaveLength(1);
    expect(await labelsOf(made, 1)).toEqual(["ai-office", "ready-to-merge"]);
    const trailers = await gitIn(
      made.remote,
      "log",
      "--format=%B",
      `main..${branch}`,
    );
    expect(trailers).toContain(opus.model);
    expect(trailers).not.toContain(sonnet.model);
    expect(
      await gitIn(made.remote, "branch", "--format=%(refname:short)"),
    ).toBe(`${branch}\nmain`);
    expect(await clones(made)).toEqual([]);

    // The Owner sees each attempt, why B was chosen, and the whole cost.
    const views = createCompetitionViews({
      store: made.stores.competitions,
      floors: made.stores.floors,
      choices: () => Promise.resolve([opus, sonnet]),
    });
    const { competitions } = await views.list("web-shop");
    expect(competitions).toMatchObject([
      {
        issue: 1,
        status: "chosen",
        chosenBy: "reviewer",
        reviewer: grace.name,
        reason: "B is the smaller change.",
        size: "large",
        tokens: 2400,
        attempts: [
          {
            letter: "A",
            ...sonnet,
            chosen: false,
            tests: "passed",
            tokens: 1200,
            cost: 0.0012,
          },
          {
            letter: "B",
            ...opus,
            chosen: true,
            tests: "passed",
            changedLines: 1,
          },
        ],
      },
    ]);
    expect(competitions[0]?.cost).toBeCloseTo(0.0024);
    const detail = await views.get("web-shop", competitions[0]?.id ?? 0);
    expect(detail?.attempts[0]?.diff).toContain("+export const size");
    expect(detail?.attempts[1]).toMatchObject({ testOutput: "ok" });
    expect(
      await attemptOutcomes(made.stores.competitions)("web-shop", 1),
    ).toEqual([
      { agentId: coder.id, model: sonnet.model, won: false },
      { agentId: coder.id, model: opus.model, won: true },
    ]);

    // And the Activity Feed says so.
    const events = await made.events();
    expect(ofType(events, "competing_attempts.started")).toMatchObject([
      { issue: 1, models: [opus.model, sonnet.model] },
    ]);
    expect(ofType(events, "competing_attempts.chosen")).toMatchObject([
      { letter: "B", model: opus.model, by: "reviewer", tokens: 2400 },
    ]);
  });

  it("tells the reviewer who picks nothing of who wrote what (FR-641)", async () => {
    const made = await set({ tests: [passes, passes] });
    made.model.answer(made.grace.id, choose("A"), approve());
    made.model.answer(made.quinta.id, approve());
    await made.run();
    const [asked] = made.model.requestsOf(made.grace.id);
    const text = `${asked?.system ?? ""}\n${JSON.stringify(asked?.messages)}`;
    // Both diffs, and the issue.
    expect(text).toContain("Shoppers need a basket");
    expect(text).toContain("export const size");
    for (const name of [
      opus.model,
      sonnet.model,
      "Claude",
      "ChatGPT",
      "Opus",
      "Sonnet",
      "tokens",
      made.coder.name,
      made.coder.id,
      made.grace.name,
      made.quinta.name,
    ]) {
      expect(text.toLowerCase()).not.toContain(name.toLowerCase());
    }
    expect(await basketOnGitHub(made)).toBe(takeTwo.trimEnd());
  });

  it("rules out the attempt whose tests fail, and asks no reviewer about the one left (scenario 2)", async () => {
    const made = await set({ tests: [passes, fails(2)] });
    made.model.answer(made.grace.id, approve());
    made.model.answer(made.quinta.id, approve());
    await made.run();
    expect(await basketOnGitHub(made)).toBe(takeOne.trimEnd());
    // Its only request is the review itself.
    expect(made.model.requestsOf(made.grace.id)).toHaveLength(1);
    expect(await competitionsOf(made)).toMatchObject([
      {
        status: "chosen",
        chosenBy: "tests",
        reviewer: null,
        attempts: [
          { letter: "A", tests: "failed", failingTests: 2, chosen: false },
          { letter: "B", tests: "passed", chosen: true },
        ],
      },
    ]);
  });

  it("carries on with the fewest failing tests when every attempt fails, and tells the Owner (scenario 3)", async () => {
    // A, Sonnet's, was made second, and fails five; B fails one.
    const made = await set({ tests: [fails(1), fails(5)] });
    made.model.answer(made.grace.id, approve());
    made.model.answer(made.quinta.id, approve());
    await made.run();
    expect(await basketOnGitHub(made)).toBe(takeOne.trimEnd());
    expect(await competitionsOf(made)).toMatchObject([
      {
        status: "all_failed",
        chosenBy: "fewest_failures",
        reason:
          "Every attempt failed. Attempt B carries on, as it has the fewest failing tests, 1.",
      },
    ]);
    const notices = await made.notices.open();
    expect(notices).toContainEqual(
      expect.objectContaining({
        kind: "info",
        title: "Every attempt at #1 failed its tests: attempt B carries on",
      }),
    );
  });

  it("works the issue once near a Token Cap, and says why (scenario 4)", async () => {
    // Two attempts are taken to need 400,000 tokens each.
    const made = await set({ caps: { tokenCaps: capsLeft(799_999) } });
    made.model.answer(made.grace.id, approve());
    made.model.answer(made.quinta.id, approve());
    await made.run();
    expect(made.prompts).toHaveLength(1);
    expect(await competitionsOf(made)).toEqual([]);
    expect(
      ofType(await made.events(), "competing_attempts.worked_once"),
    ).toMatchObject([{ issue: 1, attempts: 2, reason: "token_cap" }]);
    expect(await labelsOf(made, 1)).toEqual(["ai-office", "ready-to-merge"]);
  });

  it("works the issue once near a Spend Cap", async () => {
    const made = await set({
      caps: {
        spendCaps: {
          view: () =>
            Promise.resolve({
              caps: [
                { floorId: "web-shop", limitUsd: 10, spent: { usd: 9.5 } },
              ],
            } as never),
        },
      },
    });
    made.model.answer(made.grace.id, approve());
    made.model.answer(made.quinta.id, approve());
    await made.run();
    expect(made.prompts).toHaveLength(1);
    expect(
      ofType(await made.events(), "competing_attempts.worked_once"),
    ).toMatchObject([{ reason: "spend_cap" }]);
  });

  it("throws the attempts away when AI Office stops part-way, and works the issue again from the queue (scenario 5)", async () => {
    let testing: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      testing = resolve;
    });
    const made = await set({
      tests: [
        // The first time, AI Office stops while attempt B is tested.
        (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => {
              reject(signal.reason as Error);
            });
            testing();
          }),
        passes,
        passes,
      ],
      scenario: { written: [takeOne, takeOne, takeTwo] },
    });
    made.model.answer(made.grace.id, choose("A"), approve());
    made.model.answer(made.quinta.id, approve());
    const running = made.run();
    await reached;
    await made.queue.stop();
    expect(await clones(made)).toEqual([]);
    // As if it was killed: nothing had ended it.
    const lost = await made.stores.competitions.start({
      floorId: "web-shop",
      issue: 9,
      issueTitle: "Killed",
      issueUrl: "https://github.com/adrianeyre/web-shop/issues/9",
      size: null,
      agentId: made.coder.id,
      startedAt: new Date(),
    });
    await service?.recover();
    expect(await made.stores.competitions.get("web-shop", lost)).toMatchObject({
      status: "interrupted",
    });
    expect(await made.stores.competitions.running()).toEqual([]);

    await running;
    await made.queue.start();
    // A server that was killed finds the work still running, and queues it
    // again (`requeueRunning`); one told to stop leaves it to the watchdog.
    await made.queue.enqueue({
      floorId: "web-shop",
      issue: 1,
      stage: "needs-work",
    });
    await made.queue.idle();
    expect(made.prompts).toHaveLength(3);
    const ofIssue = (await competitionsOf(made)).filter(
      ({ issue }) => issue === 1,
    );
    expect(ofIssue).toMatchObject([
      { status: "chosen" },
      { status: "interrupted", attempts: [] },
    ]);
    expect(await basketOnGitHub(made)).toBe(takeTwo.trimEnd());
    expect(
      await made.fake.repository(repository).listPullRequests(),
    ).toHaveLength(1);
    expect(await labelsOf(made, 1)).toEqual(["ai-office", "ready-to-merge"]);
  });

  it.each([
    ["off by default", { mode: "off", attempts: 2, models: [] }, "large", []],
    ["a small issue", large, "small", []],
    ["one nobody picked", { ...large, mode: "picked" }, "large", []],
    [
      "one somebody other than the Owner labelled",
      { ...large, mode: "picked" },
      "large",
      [{ name: "compete", actor: "a-stranger" }],
    ],
  ] as const)(
    "works an issue once: %s (FR-637)",
    async (_, settings, size, issueLabels) => {
      const made = await set({
        settings: settings as CompetingAttemptsSettings,
        size,
        scenario: { issueLabels },
      });
      made.model.answer(made.grace.id, approve());
      made.model.answer(made.quinta.id, approve());
      await made.run();
      expect(made.prompts).toHaveLength(1);
      expect(await competitionsOf(made)).toEqual([]);
    },
  );

  it("has the issue the Owner labelled compete, whatever its Size, with three attempts and no test command", async () => {
    const haiku = { aiProvider: "Claude", model: "claude-haiku-5-5" };
    const made = await set({
      settings: { mode: "picked", attempts: 3, models: [opus, sonnet, haiku] },
      size: null,
      testCommand: "",
      scenario: { issueLabels: [{ name: "compete" }] },
    });
    made.model.answer(made.grace.id, choose("B"), approve());
    made.model.answer(made.quinta.id, approve());
    await made.run();
    expect(made.prompts).toHaveLength(3);
    expect(await competitionsOf(made)).toMatchObject([
      {
        chosenBy: "reviewer",
        reason:
          "B is simpler. The Floor has no test command, so tests ruled none out.",
        attempts: [
          { tests: "no_command" },
          { tests: "no_command", chosen: true },
          { tests: "no_command" },
        ],
      },
    ]);
  });

  it("takes the smallest change when the reviewer's answer cannot be read twice (FR-642)", async () => {
    const made = await set({ tests: [passes, passes] });
    made.model.answer(made.grace.id, "B, I think.", choose("C"), approve());
    made.model.answer(made.quinta.id, approve());
    await made.run();
    expect(await basketOnGitHub(made)).toBe(takeOne.trimEnd());
    expect(await competitionsOf(made)).toMatchObject([
      {
        chosenBy: "smallest",
        reviewer: null,
        reason:
          "The reviewer's answer could not be read twice, so the smallest change was chosen.",
      },
    ]);
  });

  it("blocks the issue as today when no attempt makes a commit (FR-643)", async () => {
    const made = await set({
      // The file is there already, so neither attempt has a commit to make.
      scenario: {
        startingFiles: { "src/basket.ts": takeOne },
        written: [takeOne],
      },
    });
    await made.run();
    expect(made.prompts).toHaveLength(2);
    expect(await competitionsOf(made)).toMatchObject([
      {
        status: "nothing",
        attempts: [{ status: "no_change" }, { status: "no_change" }],
      },
    ]);
    expect(
      ofType(await made.events(), "agent.status_changed").at(-1),
    ).toMatchObject({ agentId: made.coder.id, status: "blocked", issue: 1 });
    expect(await made.fake.repository(repository).listPullRequests()).toEqual(
      [],
    );
  });

  it("does not compete again in the Review Loop", async () => {
    const made = await set({
      tests: [passes, passes],
      scenario: { written: [takeOne, takeOne, takeTwo] },
    });
    made.model.answer(
      made.grace.id,
      choose("A"),
      JSON.stringify({
        verdict: "changes_requested",
        summary: "No add.",
        comments: [
          {
            severity: "blocking",
            path: "src/basket.ts",
            line: 1,
            body: "Add an add function.",
          },
        ],
      }),
      approve(),
    );
    made.model.answer(made.quinta.id, approve(), approve());
    await made.run();
    expect(made.prompts).toHaveLength(3);
    expect(await competitionsOf(made)).toHaveLength(1);
    expect(await labelsOf(made, 1)).toEqual(["ai-office", "ready-to-merge"]);
  });
});
