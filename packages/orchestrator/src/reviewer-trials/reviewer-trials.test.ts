import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  defaultIntakeSettings,
  floorErrorCodes,
  reviewerTrialErrorCodes,
  type ReviewVerdict,
  type ReviewerTrial,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createFloors, type Floors } from "../floors/floors.ts";
import {
  ModelCallError,
  type ModelReply,
  type ModelRequest,
} from "../models/client.ts";
import type { MergeWatchChoice } from "@ai-office/shared";
import type { Suspect } from "../merge-watch/store.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import {
  createReviewerTrials,
  type ReviewerTrialsService,
} from "./reviewer-trials.ts";

// Reviewer Trials (Reviewer trials PRD, §5 and §7), against the fake GitHub
// and fake Models: the three scenarios, in memory and in Postgres 18, what
// each Model is shown, what a trial leaves alone, and what goes wrong.

const repository = "adrianeyre/web-shop";
const owner = defaultIntakeSettings.ownerLogin;
const careful = "claude-opus-5-6";
const cheap = "gpt-5.5-mini";
const secret = "sk-ant-api03-inatrial-Qw3Er4Ty5Ui6Op7As8Df9";

const lines = (word: string) =>
  Array.from({ length: 60 }, (_, i) => `const ${word}${String(i + 1)} = 0;`)
    .join("\n")
    .concat("\n");
const pathOf = (pull: number) => `src/part-${String(pull)}.ts`;

const verdict = (
  ...comments: readonly (readonly [string, number, string?])[]
): string =>
  JSON.stringify({
    verdict: comments.length === 0 ? "approve" : "changes_requested",
    summary: "Read it.",
    comments: comments.map(([path, line, body]) => ({
      severity: "blocking",
      path,
      line,
      body: body ?? "This is wrong.",
    })),
  } satisfies ReviewVerdict);

type Answer = (
  request: ModelRequest,
  pull: number,
) => string | Error | Promise<string>;

interface Setup {
  readonly github: FakeGitHub;
  readonly stores: OfficeStores;
  readonly floors: Floors;
  readonly trials: ReviewerTrialsService;
  readonly asked: ModelRequest[];
  readonly published: OfficeEvent[];
  readonly errors: unknown[];
  /** The pull requests' numbers, each reviewed once by AI Office. */
  readonly pulls: readonly number[];
  /** Another service over the same stores, as after a restart. */
  again(): ReviewerTrialsService;
  /** Starts a trial and waits for it to end. */
  trial(tokenLimit?: number): Promise<ReviewerTrial>;
  bug(pull: number, line: number, description?: string): Promise<void>;
}

async function setUp(options: {
  readonly pulls: number;
  readonly answer: Answer;
  readonly stores?: OfficeStores;
  readonly bus?: EventBus;
  readonly tokensACall?: number;
  readonly contextWindow?: number;
}): Promise<Setup> {
  let clock = Date.parse("2026-12-01T09:00:00Z");
  const now = () => new Date((clock += 60_000));
  const stores = options.stores ?? memoryStores();
  const bus = options.bus ?? createEventBus({ store: memoryEventStore() });
  const github = createFakeGitHub({ now });
  github.installRepository(repository);
  github.pushCommit(repository, "main", { files: { "README.md": "Shop\n" } });
  const floors = createFloors({ store: stores.floors, github, events: bus });
  await floors.add(repository);
  const reviewer = (await stores.agents.list("web-shop")).find(
    ({ role }) => role === "reviewer",
  );
  const pulls: number[] = [];
  for (let n = 0; n < options.pulls; n += 1) {
    const issue = github.createIssue(repository, {
      title: `Part ${String(n)}`,
      body: `The Owner's words on part ${String(n)}.`,
      author: owner,
    }).number;
    const branch = `ai/${String(issue)}`;
    const sha = github.pushCommit(repository, branch, {
      files: { [pathOf(issue + 1)]: lines(`part${String(n)}_`) },
    });
    const pull = await github.repository(repository).createPullRequest({
      title: `Part ${String(n)}`,
      body: `Closes #${String(issue)}`,
      head: branch,
      base: "main",
    });
    await stores.reviews.recordVerdict({
      floorId: "web-shop",
      issue,
      pullRequest: pull.number,
      round: 1,
      agentId: reviewer?.id ?? "",
      headSha: sha,
      verdict: { verdict: "approve", summary: "Fine.", comments: [] },
      reviewUrl: "https://github.com/x",
      createdAt: now(),
    });
    pulls.push(pull.number);
  }
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  const asked: ModelRequest[] = [];
  const errors: unknown[] = [];
  const service = () =>
    createReviewerTrials({
      store: stores.reviewerTrials,
      floors: stores.floors,
      agents: stores.agents,
      roles: stores.roles,
      reviews: stores.reviews,
      mergeWatch: stores.mergeWatch,
      github,
      events: bus,
      models: {
        async complete(request, signal): Promise<ModelReply> {
          signal?.throwIfAborted();
          asked.push({ ...request, messages: [...request.messages] });
          const pull = Number(/pull request #(\d+)/.exec(request.system)?.[1]);
          const text = await options.answer(request, pull);
          signal?.throwIfAborted();
          if (text instanceof Error) {
            throw text;
          }
          return {
            text,
            stopReason: "end_turn",
            ...(options.tokensACall === undefined
              ? {}
              : {
                  usage: {
                    inputTokens: options.tokensACall - 100,
                    outputTokens: 100,
                    cacheReadInputTokens: null,
                    cacheCreationInputTokens: null,
                  },
                }),
          };
        },
      },
      choices: () =>
        Promise.resolve([
          { aiProvider: "Claude", model: careful },
          { aiProvider: "ChatGPT", model: cheap },
        ]),
      contextWindow: () => Promise.resolve(options.contextWindow ?? null),
      // A cent a call for one, and a price unknown for none.
      estimate: (model, { outputTokens }) =>
        ((model === careful ? 5 : 1) * (outputTokens ?? 0)) / 100_000,
      ownerLogin: () => Promise.resolve(owner),
      now,
      onError: (error) => errors.push(error),
    });
  const trials = service();
  return {
    github,
    stores,
    floors,
    trials,
    asked,
    published,
    errors,
    pulls,
    again: service,
    async trial(tokenLimit = 500_000) {
      const { id } = await trials.begin("web-shop", {
        models: [careful, cheap],
        tokenLimit,
      });
      await trials.settled();
      const ended = (await trials.list("web-shop")).trials.find(
        (trial) => trial.id === id,
      );
      if (ended === undefined) {
        throw new Error("The trial is kept.");
      }
      return ended;
    },
    bug: (pull, line, description = "It rounds the basket total down.") =>
      trials.addBug("web-shop", {
        pullRequest: pull,
        path: pathOf(pull),
        line,
        description,
      }),
  };
}

/** Twelve Known Bugs on nine pull requests, three of which have two. */
async function twelveBugs(s: Setup): Promise<void> {
  for (const [n, pull] of s.pulls.entries()) {
    await s.bug(pull, 10);
    if (n < 3) {
      await s.bug(pull, 40);
    }
  }
}

async function twoModels(
  given: { stores?: OfficeStores; bus?: EventBus } = {},
): Promise<void> {
  const s: Setup = await setUp({
    ...given,
    pulls: 9,
    tokensACall: 3000,
    answer: ({ model }, pull) => {
      const n = s.pulls.indexOf(pull);
      const at = pathOf(pull);
      if (model === careful) {
        // The first bug of all nine, and two blocks far from any.
        return n < 2
          ? verdict([at, 12], [at, 25, `Never do this: ${secret}`])
          : verdict([at, 10]);
      }
      return n < 7 ? verdict([at, 1]) : n === 7 ? verdict([at, 30]) : verdict();
    },
  });
  await twelveBugs(s);
  const trial = await s.trial();
  expect(trial).toMatchObject({
    status: "finished",
    models: [careful, cheap],
    knownBugs: 12,
    pullRequests: 9,
    comparedBugs: 12,
    comparedPullRequests: 9,
    tooFew: false,
    tokensUsed: 18 * 3000,
    results: [
      { model: careful, caught: 9, unreadable: 0, tokens: 27_000, cost: 0.045 },
      { model: cheap, caught: 7, unreadable: 0, tokens: 27_000 },
    ],
  });
  expect(trial.results[1]?.cost).toBeCloseTo(0.009);
  expect(
    trial.results.map(({ wrongBlocks }) =>
      wrongBlocks.map(({ pullRequest, line }) => [pullRequest, line]),
    ),
  ).toEqual([
    [
      [s.pulls[0], 25],
      [s.pulls[1], 25],
    ],
    [[s.pulls[7], 30]],
  ]);
  expect(JSON.stringify(trial)).not.toContain(secret);
  expect(s.published).toEqual([
    {
      type: "reviewer_trial.started",
      version: 1,
      floorId: "web-shop",
      trialId: trial.id,
      models: [careful, cheap],
      knownBugs: 12,
      pullRequests: 9,
      tokenLimit: 500_000,
    },
    {
      type: "reviewer_trial.ended",
      version: 1,
      floorId: "web-shop",
      trialId: trial.id,
      status: "finished",
      compared: 9,
      pullRequests: 9,
      tokens: 54_000,
      reason: "",
    },
  ]);

  // The Owner deletes the results, and the bugs with their pull requests.
  await s.trials.delete("web-shop", trial.id);
  const { knownBugs, trials } = await s.trials.list("web-shop");
  expect(trials).toEqual([]);
  expect(knownBugs).toHaveLength(12);
  const [pull = 0] = s.pulls;
  for (const { id, pullRequest } of knownBugs) {
    if (pullRequest === pull) {
      expect(
        await s.stores.reviewerTrials.reviewed("web-shop", pull),
      ).toBeDefined();
      await s.trials.deleteBug("web-shop", id);
    }
  }
  expect(await s.stores.reviewerTrials.reviewed("web-shop", pull)).toBe(
    undefined,
  );
  expect((await s.trials.list("web-shop")).knownBugs).toHaveLength(10);
}

async function outOfTokens(
  given: { stores?: OfficeStores; bus?: EventBus } = {},
): Promise<void> {
  const s = await setUp({
    ...given,
    pulls: 9,
    tokensACall: 10_000,
    answer: (_, pull) => verdict([pathOf(pull), 10]),
  });
  await twelveBugs(s);
  // Five pull requests take 100,000; a sixth might take more than is left.
  const trial = await s.trial(115_000);
  expect(trial).toMatchObject({
    status: "out_of_tokens",
    pullRequests: 9,
    comparedPullRequests: 5,
    comparedBugs: 8,
    tooFew: true,
    tokensUsed: 100_000,
  });
  expect(trial.results.map(({ caught }) => caught)).toEqual([5, 5]);
  expect(s.asked).toHaveLength(10);
}

async function cutShort(
  given: { stores?: OfficeStores; bus?: EventBus } = {},
): Promise<void> {
  // The third pull request's answer never comes.
  let reached: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const s: Setup = await setUp({
    ...given,
    pulls: 5,
    tokensACall: 1000,
    answer: (_, pull) => {
      if (pull === s.pulls[2]) {
        reached();
        return new Promise<string>(() => undefined);
      }
      return verdict([pathOf(pull), 10]);
    },
  });
  for (const pull of s.pulls) {
    await s.bug(pull, 10);
  }
  const { id } = await s.trials.begin("web-shop", {
    models: [careful, cheap],
    tokenLimit: 500_000,
  });
  await waiting;
  await expect(
    s.trials.begin("web-shop", {
      models: [careful, cheap],
      tokenLimit: 500_000,
    }),
  ).rejects.toThrow("A trial is running on this Floor already.");
  await expect(s.trials.delete("web-shop", id)).rejects.toThrow(
    "no such trial",
  );
  // AI Office restarts.
  const after = s.again();
  await after.recover();
  expect((await after.list("web-shop")).trials).toMatchObject([
    {
      id,
      status: "interrupted",
      comparedPullRequests: 2,
      tokensUsed: 4000,
      results: [{ caught: 2 }, { caught: 2 }],
    },
  ]);
  await after.recover();
  expect(
    s.published.filter(({ type }) => type === "reviewer_trial.ended"),
  ).toHaveLength(1);
}

describe("in memory", () => {
  it("compares two Models over the same pull requests (scenario 1)", () =>
    twoModels());
  it("stops at its token limit with what it finished (scenario 3)", () =>
    outOfTokens());
  it("keeps what a trial cut short by a restart finished", () => cutShort());
});

describe("in Postgres 18", () => {
  const over = (db: Parameters<typeof databaseStores>[0]) => ({
    stores: databaseStores(db),
    bus: createEventBus({ store: databaseEventStore(db) }),
  });
  postgresTest(
    "compares two Models over the same pull requests (scenario 1)",
    ({ database }) => twoModels(over(database.db)),
  );
  postgresTest(
    "stops at its token limit with what it finished (scenario 3)",
    ({ database }) => outOfTokens(over(database.db)),
  );
  postgresTest(
    "keeps what a trial cut short by a restart finished",
    ({ database }) => cutShort(over(database.db)),
  );
});

describe("starting one", () => {
  const caughtAll: Answer = (_, pull) => verdict([pathOf(pull), 10]);

  it("needs five Known Bugs, and marks fewer than ten as too few (scenario 2)", async () => {
    const s = await setUp({ pulls: 6, answer: caughtAll });
    for (const pull of s.pulls.slice(0, 4)) {
      await s.bug(pull, 10);
    }
    await expect(s.trial()).rejects.toMatchObject({
      code: reviewerTrialErrorCodes.cannotStart,
      message: "A trial needs at least 5 Known Bugs. This Floor has 4.",
    });
    expect(s.asked).toEqual([]);
    for (const pull of s.pulls.slice(4)) {
      await s.bug(pull, 10);
    }
    expect(await s.trial()).toMatchObject({
      status: "finished",
      comparedBugs: 6,
      tooFew: true,
    });
  });

  it("needs Models from the catalogue, a reviewer at work and a Floor in use", async () => {
    const s = await setUp({ pulls: 5, answer: caughtAll });
    for (const pull of s.pulls) {
      await s.bug(pull, 10);
    }
    await expect(
      s.trials.begin("web-shop", {
        models: [careful, "made-up"],
        tokenLimit: 500_000,
      }),
    ).rejects.toThrow('"made-up" is not in the Model catalogue.');
    for (const agent of await s.stores.agents.list("web-shop")) {
      if (agent.role === "reviewer") {
        await s.stores.agents.update({ ...agent, enabled: false });
      }
    }
    await expect(s.trial()).rejects.toThrow("no reviewer at work");
    await s.floors.archive("web-shop");
    await expect(s.trial()).rejects.toMatchObject({
      code: floorErrorCodes.floorArchived,
    });
    await expect(s.trials.list("nowhere")).rejects.toMatchObject({
      code: floorErrorCodes.floorNotFound,
    });
  });
});

describe("what each Model is shown", () => {
  it("is the same live review's prompt, of the pull request as it was reviewed", async () => {
    const s = await setUp({
      pulls: 5,
      answer: (_, pull) => verdict([pathOf(pull), 10]),
    });
    const [pull = 0] = s.pulls;
    const issue = pull - 1;
    // Since its review: the bug fixed on its branch, and written up.
    s.github.pushCommit(repository, `ai/${String(issue)}`, {
      files: { [pathOf(pull)]: lines("fixed_") },
    });
    s.github.editIssue(repository, issue, {
      body: "Edited: the basket total is rounded down.",
    });
    for (const each of s.pulls) {
      await s.bug(each, 10, "It rounds the basket total down.");
    }
    await s.trial();
    const ofPull = s.asked.filter(({ system }) =>
      system.includes(`pull request #${String(pull)} `),
    );
    expect(ofPull.map(({ model }) => model)).toEqual([careful, cheap]);
    const [first, second] = ofPull;
    expect(second?.system).toBe(first?.system);
    expect(second?.messages).toEqual(first?.messages);
    const prompt = first?.messages[0]?.content ?? "";
    expect(prompt).toContain("const part0_10 = 0;");
    expect(prompt).not.toContain("fixed_");
    expect(prompt).toContain("The Owner's words on part 0.");
    for (const { system, messages, issue: on, pullRequest } of s.asked) {
      const text = `${system}\n${messages[0]?.content ?? ""}`;
      expect(text).not.toMatch(
        /\btrial|known bug|compar(e|ing) (you|models)|rounds the basket|rounded down/i,
      );
      expect(text).not.toContain(careful);
      expect(text).not.toContain(cheap);
      // For no issue, so on nobody's Scorecard.
      expect([on, pullRequest]).toEqual([undefined, undefined]);
    }
  });

  it("is a pull request AI Office never reviewed, at its head, by its title", async () => {
    const s = await setUp({ pulls: 0, answer: () => verdict() });
    s.github.pushCommit(repository, "mine", {
      files: { "src/mine.ts": lines("mine_") },
    });
    const { number } = await s.github.repository(repository).createPullRequest({
      title: "Mine",
      body: "By hand.",
      head: "mine",
      base: "main",
    });
    for (const line of [1, 2, 3, 4, 60]) {
      await s.trials.addBug("web-shop", {
        pullRequest: number,
        path: "src/mine.ts",
        line,
        description: "Wrong.",
      });
    }
    expect((await s.trials.list("web-shop")).knownBugs[0]).toMatchObject({
      pullRequest: number,
      reviewed: false,
      url: `https://github.com/${repository}/pull/${String(number)}`,
    });
    await s.trial();
    expect(s.asked[0]?.messages[0]?.content).toContain("Title: Mine");
  });
});

describe("what a trial leaves alone", () => {
  it("posts nothing, moves nothing, and records no verdict, Notice or score", async () => {
    const s = await setUp({
      pulls: 5,
      answer: (_, pull) => verdict([pathOf(pull), 30]),
    });
    for (const pull of s.pulls) {
      await s.bug(pull, 10);
    }
    const client = s.github.repository(repository);
    const state = async () => ({
      issues: await client.listIssues({ state: "all" }),
      pulls: await client.listPullRequests({ state: "all" }),
      about: await Promise.all(
        s.pulls.map(async (pull) => [
          await client.listComments(pull),
          await client.listComments(pull - 1),
          await client.listReviews(pull),
          await client.listReviewComments(pull),
          await client.labelEvents(pull - 1),
          await s.stores.reviews.verdicts("web-shop", pull - 1),
        ]),
      ),
      notices: await s.stores.notices.open(),
      scores: await s.stores.scorecards.list(
        new Date(0),
        new Date("2100-01-01"),
      ),
    });
    const before = await state();
    expect((await s.trial()).status).toBe("finished");
    expect(await state()).toEqual(before);
    expect(s.published.map(({ type }) => type)).toEqual([
      "reviewer_trial.started",
      "reviewer_trial.ended",
    ]);
  });
});

describe("what goes wrong", () => {
  it("counts an answer that cannot be read twice as catching nothing", async () => {
    const s = await setUp({
      pulls: 5,
      tokensACall: 1000,
      answer: ({ model, messages }, pull) =>
        model === careful
          ? "I would rather not."
          : messages.length === 1
            ? ""
            : verdict([pathOf(pull), 10]),
    });
    for (const pull of s.pulls) {
      await s.bug(pull, 10);
    }
    expect((await s.trial()).results).toMatchObject([
      { caught: 0, unreadable: 5, tokens: 10_000 },
      { caught: 5, unreadable: 0, tokens: 10_000 },
    ]);
    expect(
      s.asked
        .flatMap(({ messages }) => messages)
        .every(({ content }) => content !== ""),
    ).toBe(true);
  });

  it("ends when a Model cannot be asked, saying why, with what it finished", async () => {
    const s: Setup = await setUp({
      pulls: 5,
      answer: ({ model }, pull) =>
        model === cheap && pull === s.pulls[1]
          ? new ModelCallError(429, `At its Token Cap. ${secret}`)
          : verdict([pathOf(pull), 10]),
    });
    for (const pull of s.pulls) {
      await s.bug(pull, 10);
    }
    const trial = await s.trial();
    expect(trial).toMatchObject({ status: "failed", comparedPullRequests: 1 });
    expect(trial.reason).toMatch(/^At its Token Cap\./);
    expect(trial.reason).not.toContain(secret);
    expect(s.errors).toHaveLength(1);
  });

  it("uses no tokens on a pull request too large for one of the Models", async () => {
    const s = await setUp({
      pulls: 5,
      contextWindow: 16_500,
      answer: () => verdict(),
    });
    for (const pull of s.pulls) {
      await s.bug(pull, 10);
    }
    expect(await s.trial()).toMatchObject({ status: "failed", tokensUsed: 0 });
    expect(s.asked).toEqual([]);
  });

  it("stops when the Owner stops it, and when AI Office does", async () => {
    let reached: () => void = () => undefined;
    const s = await setUp({
      pulls: 5,
      answer: () => {
        reached();
        return new Promise<string>((resolve) => {
          setTimeout(() => {
            resolve(verdict());
          }, 20);
        });
      },
    });
    for (const pull of s.pulls) {
      await s.bug(pull, 10);
    }
    const started = async () => {
      const waiting = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const { id } = await s.trials.begin("web-shop", {
        models: [careful, cheap],
        tokenLimit: 500_000,
      });
      await waiting;
      return id;
    };
    const first = await started();
    expect((await s.trials.halt("web-shop", first)).status).toBe("stopped");
    await started();
    await s.trials.stop();
    expect(
      (await s.trials.list("web-shop")).trials.map(({ status }) => status),
    ).toEqual(["interrupted", "stopped"]);
    await expect(s.trials.halt("web-shop", 999)).rejects.toMatchObject({
      code: reviewerTrialErrorCodes.notFound,
    });
  });
});

describe("a Known Bug", () => {
  it("can be a break of the default branch the Owner agreed to, and no other (FR-371)", async () => {
    const s = await setUp({ pulls: 5, answer: () => verdict() });
    const [reverted = 0, fixed = 0, left = 0, either = 0, or = 0] = s.pulls;
    const suspect = (number: number): Suspect => ({
      kind: "pull_request",
      sha: `sha-${String(number)}`,
      before: "before",
      title: `Part ${String(number)} ${secret}`,
      url: `https://github.com/${repository}/pull/${String(number)}`,
      number,
      byAiOffice: true,
      issues: [number - 1],
      named: false,
    });
    const breaks = async (
      choice: MergeWatchChoice,
      ...suspects: readonly number[]
    ) => {
      const { id } = await s.stores.mergeWatch.addBreak({
        floorId: "web-shop",
        branch: "main",
        brokenAt: new Date("2026-12-02T09:00:00Z"),
        checks: [
          {
            key: "test",
            name: "test",
            runId: 1,
            url: "https://github.com/x",
            failedSha: "b",
            passedSha: "a",
            rerun: true,
            suspects: suspects.map(suspect),
          },
        ],
      });
      await s.stores.mergeWatch.updateBreak(id, {
        choice,
        endedAt: new Date("2026-12-02T10:00:00Z"),
      });
    };
    await breaks("revert", reverted);
    await breaks("leave", left);
    await breaks("fix", either, or);
    await breaks("fix", fixed);
    await breaks("fix", fixed);

    const before = await s.trials.list("web-shop");
    expect(before.breaks).toEqual([
      {
        pullRequest: fixed,
        title: expect.stringContaining(`Part ${String(fixed)}`) as unknown,
        url: `https://github.com/${repository}/pull/${String(fixed)}`,
        checks: ["test"],
        brokenAt: "2026-12-02T09:00:00.000Z",
      },
      expect.objectContaining({ pullRequest: reverted }),
    ]);
    expect(JSON.stringify(before)).not.toContain(secret);

    // Added as any other is, it is no longer offered.
    await s.bug(fixed, 10, "Broke the default branch: test failed.");
    const after = await s.trials.list("web-shop");
    expect(after.knownBugs).toMatchObject([{ pullRequest: fixed, line: 10 }]);
    expect(after.breaks).toMatchObject([{ pullRequest: reverted }]);
  });

  it("is on a line of a file its pull request changed, once", async () => {
    const s = await setUp({ pulls: 1, answer: () => verdict() });
    const [pull = 0] = s.pulls;
    const add = (changes: object) =>
      s.trials.addBug("web-shop", {
        pullRequest: pull,
        path: pathOf(pull),
        line: 10,
        description: `Wrong. ${secret}`,
        ...changes,
      });
    await add({});
    for (const [changes, message] of [
      [{}, "has a Known Bug on that line already"],
      [{ line: 61 }, "has 60 lines"],
      [{ path: "README.md" }, "did not change README.md"],
      [{ pullRequest: 404 }, "There is no pull request #404"],
    ] as const) {
      await expect(add(changes)).rejects.toMatchObject({
        code: reviewerTrialErrorCodes.unusableBug,
        message: expect.stringContaining(message) as unknown,
      });
    }
    const { knownBugs } = await s.trials.list("web-shop");
    expect(knownBugs).toHaveLength(1);
    expect(knownBugs[0]).toMatchObject({ reviewed: true, line: 10 });
    expect(JSON.stringify(knownBugs)).not.toContain(secret);
    await expect(s.trials.deleteBug("web-shop", 999)).rejects.toMatchObject({
      code: reviewerTrialErrorCodes.notFound,
    });
  });
});
