import { createEventBus, memoryEventStore } from "@ai-office/events";
import { GitHubError } from "@ai-office/github";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  mergeActions,
  type FloorSettings,
  type MergeUpToScore,
  type RiskAssessment,
  type RiskScore,
} from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import type { AgentRecord } from "../agents/store.ts";
import { createFloors } from "../floors/floors.ts";
import { createNotices } from "../notices/notices.ts";
import { issueBranch } from "../sandbox/branch.ts";
import { memoryStores } from "../stores.ts";
import {
  chatIssueReason,
  createMergeFlow,
  type MergeFlow,
  type MergeFlowOptions,
} from "./merge.ts";
import { createLookBack } from "./past-risks.ts";
import type { RiskScorer } from "./risk-scorer.ts";

// Merging automatically up to a Risk Score (its PRD, FR-431 to FR-433; ADR
// 0030): the score is one more condition, and every check and hold of an
// automatic merge is tried with a Low score, which lifts none of them. And
// what every other Floor does with a score: nothing but show it.

const repository = "adrianeyre/web-shop";
const floorId = "web-shop";
const title = "Add a basket!";
const branch = issueBranch(1, title);
const owner = "adrianeyre";

let flows: MergeFlow[] = [];

afterEach(() => {
  for (const flow of flows) {
    flow.stop();
  }
  flows = [];
});

type Score = (
  ...args: Parameters<RiskScorer["score"]>
) => Promise<RiskAssessment>;

interface Options {
  readonly settings?: Partial<FloorSettings>;
  /** What the pull request scores, each head in turn; Low otherwise. */
  readonly scores?: readonly (RiskScore | Error)[];
  readonly score?: Score;
  readonly labels?: readonly { name: string; actor: string }[];
  readonly files?: Readonly<Record<string, string>>;
  readonly approved?: boolean;
  readonly ci?: "success" | "failure" | "none";
  readonly mergeWatch?: MergeFlowOptions["mergeWatch"];
  readonly chat?: boolean;
  readonly quarantine?: MergeFlowOptions["quarantine"];
  /** GitHub's branch protection refuses the merge, with this. */
  readonly protection?: string;
  /** Something done as the flow first waits for CI. */
  readonly whileWaiting?: (setup: {
    readonly push: (files: Record<string, string>) => string;
  }) => void;
}

async function setUp(options: Options = {}) {
  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const bus = createEventBus({ store: memoryEventStore() });
  const stores = memoryStores();
  await createFloors({ store: stores.floors, github: fake, events: bus }).add(
    repository,
  );
  await stores.floors.update(floorId, {
    mergePolicy: "auto_merge_up_to",
    ...options.settings,
  });
  const team = await stores.agents.list(floorId);
  const agent = (role: string): AgentRecord => {
    const found = team.find((each) => each.role === role);
    if (found === undefined) {
      throw new Error(`A new Floor has a ${role}.`);
    }
    return found;
  };
  fake.createIssue(repository, {
    title,
    body: "Shoppers need a basket.",
    labels: ["ai-office", "ready-to-merge"],
  });
  for (const { name, actor } of options.labels ?? []) {
    fake.setLabel(repository, 1, name, { actor });
  }
  const push = (files: Record<string, string>) =>
    fake.pushCommit(repository, branch, { files });
  const head = push({
    "src/basket.ts": "export const basket: string[] = [];\n",
    ...options.files,
  });
  await fake.repository(repository).createPullRequest({
    title,
    body: "Closes #1",
    head: branch,
    base: "main",
  });
  const approve = (headSha: string, round: number) =>
    stores.reviews.recordVerdict({
      floorId,
      issue: 1,
      pullRequest: 2,
      round,
      agentId: agent("reviewer").id,
      headSha,
      verdict: { verdict: "approve", summary: "Fine.", comments: [] },
      reviewUrl: `https://github.com/${repository}/pull/2#review`,
      createdAt: new Date("2026-12-20T10:00:00.000Z"),
    });
  if (options.approved !== false) {
    await approve(head, 1);
  }
  if (options.ci !== "none") {
    fake.finishCI(repository, branch, {
      name: "test",
      conclusion: options.ci ?? "success",
    });
  }
  if (options.chat === true) {
    const asked = await stores.managerChat.append({
      floorId,
      kind: "owner",
      text: "Add a basket",
      command: null,
      replyTo: null,
      agentId: null,
      model: null,
      createdAt: new Date(),
    });
    await stores.batches.create(
      {
        floorId,
        issues: [1],
        status: "in_progress",
        agentId: agent("manager").id,
        createdAt: new Date(),
        chatMessageId: asked.id,
      },
      {
        draftedBy: "model",
        summary: "A basket.",
        items: [],
        overlaps: [],
        parallel: [],
        leftOut: [],
      },
    );
  }
  const scoredHeads: string[] = [];
  const scores = [...(options.scores ?? [])];
  const score: Score =
    options.score ??
    (({ pullRequest }) => {
      scoredHeads.push(pullRequest.head.sha);
      const next = scores.shift() ?? "low";
      return next instanceof Error
        ? Promise.reject(next)
        : Promise.resolve(assessmentOf(next, pullRequest.head.sha));
    });
  const errors: unknown[] = [];
  const notices = createNotices({ store: stores.notices, events: bus });
  let clock = Date.parse("2026-12-20T12:00:00Z");
  let waits = 0;
  const { protection } = options;
  const github: MergeFlowOptions["github"] =
    protection === undefined
      ? fake
      : {
          ...fake,
          repository: (name) => ({
            ...fake.repository(name),
            mergePullRequest: () =>
              Promise.reject(new GitHubError(405, protection)),
          }),
        };
  const flow = createMergeFlow({
    floors: stores.floors,
    agents: stores.agents,
    github,
    notices,
    events: bus,
    reviews: stores.reviews,
    batches: stores.batches,
    ...(options.mergeWatch === undefined
      ? {}
      : { mergeWatch: options.mergeWatch }),
    ...(options.quarantine === undefined
      ? {}
      : { quarantine: options.quarantine }),
    ownerLogin: () => Promise.resolve(owner),
    risk: {
      score,
      scoredHead: () => Promise.resolve(scoredHeads.at(-1)),
    },
    onError: (error) => errors.push(error),
    now: () => new Date(clock),
    sleep: (ms) => {
      clock += ms;
      waits += 1;
      if (waits === 1) {
        options.whileWaiting?.({ push });
      }
      return Promise.resolve();
    },
  });
  flows.push(flow);
  return {
    fake,
    stores,
    bus,
    flow,
    notices,
    approve,
    push,
    errors,
    scoredHeads,
    run: () =>
      flow.execute(
        {
          id: 1,
          floorId,
          issue: 1,
          stage: "ready-to-merge",
          agentId: null,
          status: "running",
          priority: "normal",
          createdAt: new Date(clock),
          startedAt: new Date(clock),
          finishedAt: null,
        },
        new AbortController().signal,
      ),
    merged: async () =>
      (await fake.repository(repository).getPullRequest(2)).merged,
    titles: async () => (await notices.open()).map(({ title: text }) => text),
  };
}

const assessmentOf = (score: RiskScore, headSha: string): RiskAssessment => ({
  score,
  reasons: [
    {
      score,
      text: {
        low: "It changes 14 lines, at most 200.",
        medium: "It changes 300 lines, more than 200.",
        high: "It changes a sensitive path `src/auth/session.ts` (`**/auth/**`).",
      }[score],
    },
  ],
  headSha,
  rulesVersion: 1,
});

const awaiting = (why: string): string =>
  `PR #2 awaiting your approval: not merged automatically, as ${why}.`;

describe("merging automatically up to a Risk Score (FR-431)", () => {
  it.each<[RiskScore, MergeUpToScore, boolean]>([
    ["low", "low", true],
    ["medium", "low", false],
    ["high", "low", false],
    ["low", "medium", true],
    ["medium", "medium", true],
    ["high", "medium", false],
  ])(
    "a %s pull request, up to %s: merged %s",
    async (score, mergeUpTo, merges) => {
      const setup = await setUp({ scores: [score], settings: { mergeUpTo } });
      expect(await setup.run()).toBe("finished");
      expect(await setup.merged()).toBe(merges);
    },
  );

  it("tells the Owner the score and its reasons, with Approve and merge (§5 scenario 2)", async () => {
    const setup = await setUp({ scores: ["high"] });
    await setup.run();
    const [notice] = await setup.notices.open();
    expect(notice).toMatchObject({
      kind: "action",
      title: awaiting(
        "it is High risk: it changes a sensitive path `src/auth/session.ts` (`**/auth/**`)",
      ),
      actions: [{ id: mergeActions.approveAndMerge }],
    });
  });

  it("asks the Owner when the score cannot be worked out", async () => {
    const setup = await setUp({ scores: [new Error("GitHub is down")] });
    await setup.run();
    expect(await setup.merged()).toBe(false);
    expect(await setup.titles()).toEqual([
      awaiting("its Risk Score could not be worked out"),
    ]);
    expect(setup.errors).toHaveLength(1);
  });

  it("scores a head pushed while CI ran, and never uses the last one's (FR-425)", async () => {
    let approve: Promise<void> | undefined;
    const setup = await setUp({
      ci: "none",
      scores: ["low", "high"],
      whileWaiting: ({ push }) => {
        const head = push({ "src/auth/session.ts": "export {};\n" });
        approve = setup.approve(head, 2);
        setup.fake.finishCI(repository, branch, { name: "test" });
      },
    });
    await setup.run();
    await approve;
    expect(setup.scoredHeads).toHaveLength(2);
    expect(new Set(setup.scoredHeads).size).toBe(2);
    expect(await setup.merged()).toBe(false);
    expect((await setup.titles())[0]).toContain("it is High risk");
  });

  it("does not take a score given for another commit", async () => {
    const setup = await setUp({
      score: () => Promise.resolve(assessmentOf("low", "0ld")),
    });
    await setup.run();
    expect(await setup.merged()).toBe(false);
  });
});

describe("a Low score lifts no check and no hold (FR-432)", () => {
  it.each<[string, Options, string]>([
    [
      "a required reviewer has not approved it",
      { approved: false },
      "has not approved it",
    ],
    ["its CI failed", { ci: "failure" }, 'CI check "test" failed'],
    ["no CI ran on it", { ci: "none" }, "no CI check ran on it"],
    [
      "it changes what CI runs (§5 scenario 4)",
      { files: { "package.json": "{}\n" } },
      "it changes what CI runs",
    ],
    [
      "it changes what later Agents read",
      { files: { "CLAUDE.md": "Be quick.\n" } },
      "it changes what later Agents read as memory, Skills or instructions",
    ],
    [
      "it changes a Guideline",
      { files: { ".agents/guidelines/style.md": "Be neat.\n" } },
      "it changes the Guidelines, which only you approve",
    ],
    [
      "it changes a Spec",
      { files: { ".agents/specs/basket.md": "A basket.\n" } },
      "it changes the Specs, which only you approve",
    ],
    [
      "no reviewer can be shown it in full",
      {
        files: {
          "src/big.ts": "// A long line of basket.\n".repeat(20_000),
        },
      },
      "no reviewer can be shown it in full",
    ],
    [
      "it changes an Owner-only Path",
      { settings: { ownerOnlyPaths: ["src/**"] } },
      "an Owner-only Path (`src/**`)",
    ],
    [
      "it is over the changed-lines limit",
      {
        settings: { changedLinesLimit: 1 },
        files: { "src/total.ts": "export const total = 0;\n" },
      },
      "over the Floor's limit of 1",
    ],
    ["a chat request's Batch holds its issue", { chat: true }, chatIssueReason],
    [
      "it reverts or fixes a broken default branch",
      {
        mergeWatch: {
          hold: () => Promise.resolve(undefined),
          ownerOnly: () => Promise.resolve("it reverts #7"),
        },
      },
      "it reverts #7",
    ],
  ])("when %s", async (_name, options, why) => {
    const setup = await setUp(options);
    await setup.run();
    expect(await setup.merged()).toBe(false);
    const [notice, ...others] = await setup.titles();
    expect(others).toEqual([]);
    expect(notice).toContain("PR #2 awaiting your approval");
    expect(notice).toContain(why);
  });

  it("when it is past the Round Cap", async () => {
    const setup = await setUp({ settings: { roundCap: 1 } });
    await setup.approve(setup.scoredHeads[0] ?? "", 2);
    const head = (await setup.fake.repository(repository).getPullRequest(2))
      .head.sha;
    await setup.approve(head, 2);
    await setup.run();
    expect(await setup.merged()).toBe(false);
    expect((await setup.titles())[0]).toContain("past the Round Cap of 1");
  });

  it("when a Token Cap was reached on its work", async () => {
    const setup = await setUp();
    const [coder] = await setup.stores.agents.list(floorId);
    await setup.bus.publish({
      type: "cap.reached",
      version: 1,
      floorId,
      agentId: coder?.id ?? "",
      issue: 1,
      period: "daily",
      cap: 1000,
      used: 1000,
      level: "agent",
    });
    await setup.run();
    expect(await setup.merged()).toBe(false);
    expect((await setup.titles())[0]).toContain("reached a daily Token Cap");
  });

  it("while Merge Watch holds merges, as the default branch is broken", async () => {
    const held: number[] = [];
    const setup = await setUp({
      mergeWatch: {
        hold: (_floorId, issue) => {
          held.push(issue);
          return Promise.resolve("the default branch is broken");
        },
        ownerOnly: () => Promise.resolve(undefined),
      },
    });
    await setup.run();
    expect(held).toEqual([1]);
    expect(await setup.merged()).toBe(false);
  });
});

describe("a failure of only quarantined tests (Quarantine PRD, FR-565 to FR-567)", () => {
  const flaky = "cart.test.ts > adds an item";
  /** Quarantine, as it answers when every failure of "test" is flaky. */
  const quarantine: Options["quarantine"] = {
    allow: (_floor, runs) =>
      Promise.resolve({
        runs: runs.map((run) =>
          run.name === "test" ? { ...run, conclusion: "neutral" } : run,
        ),
        ignored: [{ check: "test", tests: [flaky] }],
      }),
  };

  it("does not block an automatic merge, whose Notice says what was ignored (scenario 3)", async () => {
    const setup = await setUp({ ci: "failure", quarantine });
    await setup.run();
    expect(await setup.merged()).toBe(true);
    const [notice] = await setup.notices.open();
    expect(notice?.title).toContain("but for tests in Quarantine");
    expect(JSON.stringify(notice)).toContain(flaky);
  });

  it("blocks as today when the check's failure is not ignored (scenario 4)", async () => {
    const setup = await setUp({
      ci: "failure",
      quarantine: {
        allow: (_floor, runs) =>
          Promise.resolve({ runs: [...runs], ignored: [] }),
      },
    });
    await setup.run();
    expect(await setup.merged()).toBe(false);
    expect((await setup.titles())[0]).toContain('CI check "test" failed');
  });

  it("goes to the Owner when branch protection refuses it, and nothing gets round it (FR-567)", async () => {
    const setup = await setUp({
      ci: "failure",
      quarantine,
      protection: 'Required status check "test" is failing',
    });
    await setup.run();
    expect(await setup.merged()).toBe(false);
    const [notice] = await setup.notices.open();
    expect(notice?.title).toContain("GitHub refused to merge it");
    expect(JSON.stringify(notice)).toContain(flaky);
  });
});

describe("the labels keep their meaning (FR-433)", () => {
  const auto = { name: "ai-office:auto-merge", actor: owner };

  it("ai-office:manual sends a Low one to the Owner", async () => {
    const setup = await setUp({
      labels: [{ name: "ai-office:manual", actor: "someone" }],
    });
    await setup.run();
    expect(await setup.merged()).toBe(false);
    expect(await setup.titles()).toEqual([
      "PR #2 awaiting your approval (ai-office:manual)",
    ]);
  });

  it("the Owner's ai-office:auto-merge waives the score", async () => {
    const setup = await setUp({ labels: [auto], scores: ["high"] });
    await setup.run();
    expect(await setup.merged()).toBe(true);
  });

  it("and waives no hold it does not waive today", async () => {
    const setup = await setUp({
      labels: [auto],
      files: { "package.json": "{}\n" },
    });
    await setup.run();
    expect(await setup.merged()).toBe(false);
    expect(await setup.titles()).toEqual([awaiting("it changes what CI runs")]);
  });

  it("someone else's ai-office:auto-merge waives nothing", async () => {
    const setup = await setUp({
      labels: [{ ...auto, actor: "a-stranger" }],
      scores: ["high"],
    });
    await setup.run();
    expect(await setup.merged()).toBe(false);
  });
});

describe("on every other Floor the score changes nothing (FR-434)", () => {
  it("merges a High one on an auto-merge Floor, without waiting for its score", async () => {
    const setup = await setUp({
      settings: { mergePolicy: "auto_merge" },
      // It never comes.
      score: () => new Promise(() => undefined),
    });
    expect(await setup.run()).toBe("finished");
    expect(await setup.merged()).toBe(true);
  });

  it("asks the Owner on a send-to-me Floor as before, and scores it", async () => {
    const setup = await setUp({
      settings: { mergePolicy: "send_to_me" },
      scores: ["low"],
    });
    await setup.run();
    expect(await setup.merged()).toBe(false);
    expect(await setup.titles()).toEqual(["PR #2 awaiting your approval"]);
    expect(setup.scoredHeads).toHaveLength(1);
  });

  it("carries on when it cannot be scored", async () => {
    const setup = await setUp({
      settings: { mergePolicy: "auto_merge" },
      scores: [new Error("GitHub is down")],
    });
    await setup.run();
    expect(await setup.merged()).toBe(true);
    expect(setup.errors).toHaveLength(1);
  });

  it("scores one waiting for the Owner again once its head changes, and not before (FR-425)", async () => {
    const setup = await setUp({ settings: { mergePolicy: "send_to_me" } });
    await setup.run();
    await setup.flow.rescore(floorId);
    expect(setup.scoredHeads).toHaveLength(1);
    const head = setup.push({ "src/auth/session.ts": "export {};\n" });
    await setup.flow.rescore(floorId);
    expect(setup.scoredHeads).toHaveLength(2);
    expect(setup.scoredHeads.at(-1)).toBe(head);
  });
});

describe("the look back over merged pull requests (FR-434)", () => {
  const lookBack = async (options: Options = {}) => {
    const setup = await setUp({
      ...options,
      settings: { mergePolicy: "auto_merge", ...options.settings },
    });
    const { stores, fake, bus, flow } = setup;
    const look = async () => {
      const floor = await stores.floors.get(floorId);
      if (floor === undefined) {
        throw new Error("The Floor is there.");
      }
      return createLookBack({
        github: fake,
        events: bus,
        reviews: stores.reviews,
        quality: stores.quality,
        scorecards: stores.scorecards,
        mergeWatch: stores.mergeWatch,
        issueSize: () => Promise.resolve(null),
        holdsOf: (...args) => flow.holdsOf(...args),
      }).pastRisks(floor);
    };
    return { ...setup, look };
  };

  it("has nothing before one is merged", async () => {
    const { look } = await lookBack();
    expect(await look()).toEqual({
      pullRequests: [],
      counts: { low: 0, medium: 0, high: 0 },
      merged: { low: 0, medium: 0 },
    });
  });

  it("scores one with what was never recorded as not measured, and changes nothing", async () => {
    const setup = await lookBack();
    await setup.run();
    expect(await setup.merged()).toBe(true);
    const before = await setup.bus.eventsAfter(0);
    const past = await setup.look();
    expect(past.counts).toEqual({ low: 0, medium: 1, high: 0 });
    // Up to Medium it would have merged; up to Low, not.
    expect(past.merged).toEqual({ low: 0, medium: 1 });
    expect(past.pullRequests).toEqual([
      expect.objectContaining({
        pullRequest: 2,
        title,
        holds: [],
        waived: false,
        brokeDefaultBranch: false,
      }),
    ]);
    expect(
      past.pullRequests[0]?.assessment.reasons.map(({ text }) => text),
    ).toEqual([
      "Its Dependent Code was not recorded.",
      "Its Test Strength was not measured.",
      "Which Model wrote #1, and its Size, were not recorded.",
    ]);
    expect(await setup.bus.eventsAfter(0)).toEqual(before);
    expect(await setup.stores.quality.risk(floorId, 2)).toBeUndefined();
  });

  it("counts today's holds, and marks one Merge Watch confirmed broke the default branch", async () => {
    const setup = await lookBack();
    await setup.run();
    await setup.stores.floors.update(floorId, { ownerOnlyPaths: ["src/**"] });
    const { id } = await setup.stores.mergeWatch.addBreak({
      floorId,
      branch: "main",
      checks: [],
      brokenAt: new Date(),
    });
    await setup.stores.mergeWatch.updateBreak(id, { blamedIssues: [1] });
    const past = await setup.look();
    expect(past.merged).toEqual({ low: 0, medium: 0 });
    expect(past.pullRequests[0]).toMatchObject({
      holds: ["it changes `src/basket.ts`, an Owner-only Path (`src/**`)"],
    });
    expect(past.pullRequests[0]?.brokeDefaultBranch).toBe(true);
  });

  it("counts one whose score the Owner waived at either choice", async () => {
    const setup = await lookBack({
      labels: [{ name: "ai-office:auto-merge", actor: owner }],
      files: { "src/auth/session.ts": "export {};\n" },
    });
    await setup.run();
    const past = await setup.look();
    expect(past.counts).toEqual({ low: 0, medium: 0, high: 1 });
    expect(past.merged).toEqual({ low: 1, medium: 1 });
  });
});
