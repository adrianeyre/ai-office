import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import type { PlanCheck } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import type { AgentRecord } from "../agents/store.ts";
import { attemptOutcomes } from "../competing-attempts/views.ts";
import { createFloors } from "../floors/floors.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { agentScorecardOf, scorecardOf } from "./aggregate.ts";
import {
  createScorecardRecorder,
  type IssueUsage,
  type ScorecardRecorder,
} from "./recorder.ts";
import type { ScorecardEntry } from "./store.ts";

// Recording how each piece of work turned out, for the Scorecard
// (Scorecards PRD, FR-126, FR-127): as it ends, with the Agents that
// worked it, the Model that served each, its course through the Review
// Loop and QA, and what its Gateway requests used.

const repository = "adrianeyre/web-shop";
const url = `https://github.com/${repository}/pull/12`;
const sha = "0123456789abcdef0123456789abcdef01234567";

interface Setup {
  readonly fake: FakeGitHub;
  readonly bus: EventBus;
  readonly stores: OfficeStores;
  readonly recorder: ScorecardRecorder;
  readonly coder: AgentRecord;
  readonly reviewer: AgentRecord;
  /** What the request history holds of each issue's Gateway requests. */
  /** Production Errors the Owner says each issue caused. */
  readonly caused: Map<number, number>;
  readonly usage: Map<number, IssueUsage[]>;
  /** Each issue's Batch's Plan Check, and whether it is the Batch's first. */
  readonly planChecks: Map<number, { first: boolean; check: PlanCheck }>;
  /** The clock, which the test moves on. */
  readonly clock: { now: Date };
  publish(event: OfficeEvent): Promise<void>;
  /** Every record, once recording has caught up. */
  recorded(): Promise<ScorecardEntry[]>;
}

let current: Setup | undefined;

afterEach(async () => {
  await current?.recorder.stop();
  current = undefined;
});

/** Every record kept, oldest first. */
const allRecords = (stores: OfficeStores) =>
  stores.scorecards.list(new Date(0), new Date("2100-01-01T00:00:00Z"));

async function setUp(
  stores: OfficeStores = memoryStores(),
  bus: EventBus = createEventBus({ store: memoryEventStore() }),
): Promise<Setup> {
  const fake = createFakeGitHub();
  fake.installRepository(repository);
  await createFloors({ store: stores.floors, github: fake, events: bus }).add(
    repository,
  );
  const team = await stores.agents.list("web-shop");
  const coder = team.find(({ role }) => role === "coder");
  const reviewer = team.find(({ role }) => role === "reviewer");
  if (coder === undefined || reviewer === undefined) {
    throw new Error("A new Floor has a coder and a reviewer.");
  }
  const usage = new Map<number, IssueUsage[]>();
  const caused = new Map<number, number>();
  const planChecks = new Map<number, { first: boolean; check: PlanCheck }>();
  const clock = { now: new Date("2026-11-20T10:00:00.000Z") };
  const recorder = createScorecardRecorder({
    store: stores.scorecards,
    floors: stores.floors,
    agents: stores.agents,
    roles: stores.roles,
    events: bus,
    reviews: stores.reviews,
    usage: (_floorId, issue) => Promise.resolve(usage.get(issue) ?? []),
    sizeOf: async (floorId, issue) =>
      (await stores.triage.get(floorId, issue))?.size ?? null,
    planCheckOf: (_floorId, issue) => Promise.resolve(planChecks.get(issue)),
    defaultBranchBreaks: (floorId, issue) =>
      stores.mergeWatch.blamedFor(floorId, issue),
    testStrengths: (floorId, issue) =>
      stores.quality.testStrengths(floorId, issue),
    attemptsAt: attemptOutcomes(stores.competitions),
    productionErrors: (_floorId, issue) =>
      Promise.resolve(caused.get(issue) ?? 0),
    github: fake,
    now: () => clock.now,
  });
  recorder.start();
  return {
    caused,
    fake,
    bus,
    stores,
    recorder,
    coder,
    reviewer,
    usage,
    planChecks,
    clock,
    publish: async (event) => {
      await bus.publish(event);
    },
    async recorded() {
      // Recording runs after the event, in order: stopping waits for it.
      await recorder.stop();
      recorder.start();
      return allRecords(stores);
    },
  };
}

/** The events of an issue worked by the coder and reviewed. */
const worked = (setup: Setup, issue: number): OfficeEvent[] => [
  {
    type: "sandbox.started",
    version: 1,
    floorId: "web-shop",
    agentId: setup.coder.id,
    issue,
    sandboxId: "sandbox-1",
    branch: `ai-office/${String(issue)}-add-a-basket`,
  },
  {
    type: "review.posted",
    version: 1,
    floorId: "web-shop",
    agentId: setup.reviewer.id,
    issue,
    pullRequest: 12,
    round: 1,
    verdict: "changes_requested",
    blocking: 2,
    nits: 0,
    url,
  },
];

const merged = (issue: number): OfficeEvent => ({
  type: "pull_request.merged",
  version: 1,
  floorId: "web-shop",
  issue,
  pullRequest: 12,
  url,
  sha,
  by: "app",
});

/** The reviewer's verdicts on issue 4: changes in round 1, then approval. */
const reviewTwice = async (setup: Setup): Promise<void> => {
  const verdict = (
    round: number,
    approve: boolean,
  ): Parameters<typeof setup.stores.reviews.recordVerdict>[0] => ({
    floorId: "web-shop",
    issue: 4,
    pullRequest: 12,
    round,
    agentId: setup.reviewer.id,
    headSha: sha,
    verdict: approve
      ? { verdict: "approve", summary: "Good.", comments: [] }
      : {
          verdict: "changes_requested",
          summary: "Two problems.",
          comments: [
            {
              severity: "blocking",
              path: "src/basket.ts",
              line: 1,
              body: "Total is wrong.",
            },
            {
              severity: "blocking",
              path: "src/basket.ts",
              line: 2,
              body: "No test.",
            },
            {
              severity: "nit",
              path: "src/basket.ts",
              line: 3,
              body: "Name it total.",
            },
          ],
        },
    reviewUrl: `${url}#review-${String(round)}`,
    createdAt: new Date(`2026-11-20T0${String(round)}:00:00.000Z`),
  });
  await setup.stores.reviews.recordVerdict(verdict(1, false));
  await setup.stores.reviews.recordVerdict(verdict(2, true));
};

type Case = [
  name: string,
  run: (stores: OfficeStores, bus: EventBus) => Promise<void>,
];

const cases: Case[] = [
  [
    "records a merged issue worked by two Agents for both, each with the Model that served it, and its course",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      const { coder, reviewer } = current;
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      await reviewTwice(current);
      await current.stores.reviews.recordQaReport({
        floorId: "web-shop",
        issue: 4,
        pullRequest: 12,
        round: 1,
        agentId: coder.id,
        headSha: sha,
        result: "fail",
        summary: "The total is off by one.",
        steps: "Add two items.",
        commentUrl: `${url}#qa-1`,
        createdAt: new Date("2026-11-20T05:00:00.000Z"),
      });
      // The coder's requests were served by two Models (a Combo, say): each
      // is its own row, the coder's own counts on the one that served most.
      current.usage.set(4, [
        {
          agentId: coder.id,
          model: "claude-opus-5-5",
          inputTokens: 90_000,
          outputTokens: 10_000,
          estimatedCostUsd: 0.9,
        },
        {
          agentId: coder.id,
          model: "claude-sonnet-5-5",
          inputTokens: 20_000,
          outputTokens: 1_000,
          estimatedCostUsd: 0.07,
        },
        {
          agentId: reviewer.id,
          model: "gpt-5.5",
          inputTokens: 30_000,
          outputTokens: 2_000,
          estimatedCostUsd: 0.12,
        },
      ]);
      await current.publish(merged(4));

      const recorded = await current.recorded();
      const common = {
        floorId: "web-shop",
        issue: 4,
        outcome: "merged",
        size: null,
        roundsToApproval: 2,
        qaRoundsFailed: 1,
        contractor: false,
        unprovenComments: 0,
        proofsHeld: 0,
        planFindingsRaised: 0,
        planFindingsAccepted: 0,
        premiseRounds: 0,
        premiseRoundsResolved: 0,
        ownerRounds: 0,
        defaultBranchBreaks: 0,
        breaksNoticed: null,
        breaksTried: null,
        attemptsWon: 0,
        attemptsLost: 0,
        productionErrors: 0,
        endedAt: current.clock.now,
      };
      expect(recorded).toEqual([
        {
          ...common,
          agentId: coder.id,
          agentName: coder.name,
          role: "coder",
          stage: "work",
          model: "claude-opus-5-5",
          stalls: 0,
          failures: 0,
          roundsReviewed: 0,
          blockingComments: 0,
          inputTokens: 90_000,
          outputTokens: 10_000,
          estimatedCostUsd: 0.9,
        },
        {
          ...common,
          agentId: coder.id,
          agentName: coder.name,
          role: "coder",
          stage: "work",
          model: "claude-sonnet-5-5",
          stalls: 0,
          failures: 0,
          roundsReviewed: 0,
          blockingComments: 0,
          inputTokens: 20_000,
          outputTokens: 1_000,
          estimatedCostUsd: 0.07,
        },
        {
          ...common,
          agentId: reviewer.id,
          agentName: reviewer.name,
          role: "reviewer",
          stage: "review",
          model: "gpt-5.5",
          stalls: 0,
          failures: 0,
          roundsReviewed: 2,
          blockingComments: 2,
          inputTokens: 30_000,
          outputTokens: 2_000,
          estimatedCostUsd: 0.12,
        },
      ]);
    },
  ],

  [
    "counts a Competing Attempt that lost as lost, never as a failure, whatever its Model used (Competing attempts PRD, FR-646)",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      const { coder } = current;
      const id = await stores.competitions.start({
        floorId: "web-shop",
        issue: 4,
        issueTitle: "Add a basket",
        issueUrl: url,
        size: "large",
        agentId: coder.id,
        startedAt: current.clock.now,
      });
      for (const [letter, model] of [
        ["A", "claude-opus-5-6"],
        ["B", "gpt-5.5"],
        ["C", "claude-haiku-5-5"],
      ] as const) {
        await stores.competitions.saveAttempt(id, {
          letter,
          aiProvider: "Claude",
          model,
          status: "finished",
          tests: "passed",
          failingTests: 0,
          changedLines: 1,
          tokens: 1,
          cost: null,
          chosen: false,
          problem: "",
          diff: "",
          testOutput: "",
        });
      }
      await stores.competitions.end(id, {
        status: "chosen",
        chosen: "B",
        chosenBy: "reviewer",
        reviewer: "Grace",
        reason: "B is simpler.",
        choosingTokens: 0,
        choosingCost: 0,
        endedAt: current.clock.now,
      });
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      // The coder's work failed after B was chosen. A, which lost, used the
      // most, and C is one the request history holds nothing of.
      await current.publish({
        type: "manager.decision",
        version: 1,
        floorId: "web-shop",
        issue: 4,
        agentId: coder.id,
        action: "retry",
        trigger: "failing",
        stage: "needs-work",
        fromAgentId: coder.id,
      });
      await stores.quality.recordTestStrength({
        floorId: "web-shop",
        issue: 4,
        pullRequest: 5,
        round: 1,
        headSha: "a".repeat(40),
        checkedSha: "a".repeat(40),
        result: {
          outcome: "measured",
          reason: "",
          noticed: 6,
          tried: 10,
          notCompiled: 0,
          notTried: 0,
          gaps: [],
          languages: [],
          rulesVersion: 1,
        },
        createdAt: current.clock.now,
      });
      const used = (model: string, inputTokens: number, cost: number) => ({
        agentId: coder.id,
        model,
        inputTokens,
        outputTokens: 1_000,
        estimatedCostUsd: cost,
      });
      current.usage.set(4, [
        used("claude-opus-5-6", 90_000, 0.9),
        used("gpt-5.5", 20_000, 0.1),
      ]);
      await current.publish(merged(4));
      const recorded = (await current.recorded()).filter(
        ({ agentId }) => agentId === coder.id,
      );
      const names = {
        floor: (floorId: string) => floorId,
        role: (role: string) => role,
      };
      // The tests are those of the attempt carried on, B's.
      expect(
        Object.fromEntries(
          recorded.map(({ model, breaksTried }) => [model, breaksTried]),
        ),
      ).toEqual({
        "gpt-5.5": 10,
        "claude-opus-5-6": null,
        "claude-haiku-5-5": null,
      });
      const byModel = scorecardOf(recorded, "model", names).work;
      expect(
        byModel
          .map((item) => [
            item.key,
            item.attemptsWon,
            item.attemptsLost,
            item.issues,
            item.issuesMerged,
            item.failures,
          ])
          .toSorted(),
      ).toEqual([
        ["claude-haiku-5-5", 0, 1, 0, 0, 0],
        ["claude-opus-5-6", 0, 1, 0, 0, 0],
        ["gpt-5.5", 1, 0, 1, 1, 1],
      ]);
      // What losers used is in what the issue cost.
      expect(scorecardOf(recorded, "agent", names).work).toMatchObject([
        {
          issues: 1,
          issuesMerged: 1,
          attemptsWon: 1,
          attemptsLost: 2,
          tokens: 112_000,
          costPerMergedIssue: 1,
        },
      ]);
    },
  ],

  [
    "records Proofs that held and Unproven comments, Premise Rounds and whether they ended without a second stall, and a Batch's Plan Check findings on its first issue alone",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      const { coder, reviewer } = current;
      for (const issue of [4, 5]) {
        for (const event of worked(current, issue)) {
          await current.publish(event);
        }
      }
      // Round 1 on #4: one blocking comment whose Proof held, one posted
      // Unproven as a nit.
      await current.stores.reviews.recordVerdict({
        floorId: "web-shop",
        issue: 4,
        pullRequest: 12,
        round: 1,
        agentId: reviewer.id,
        headSha: sha,
        verdict: {
          verdict: "changes_requested",
          summary: "One problem.",
          comments: [
            {
              severity: "blocking",
              path: "src/basket.ts",
              line: 1,
              body: "Total is wrong.",
              proof: {
                kind: "command",
                command: "pnpm test",
                expected: "expected 90",
              },
              proofResult: { outcome: "held", output: "expected 90" },
            },
            {
              severity: "nit",
              path: "src/basket.ts",
              line: 2,
              body: "No test.",
              unproven: "missing",
            },
          ],
        },
        reviewUrl: `${url}#review-1`,
        createdAt: new Date("2026-11-20T01:00:00.000Z"),
      });
      // #4 had a Premise Round, and stalled no more; #5 stalled again.
      const premise = (
        issue: number,
        outcome: "tested" | "stalled_again",
      ): OfficeEvent => ({
        type: "review.premise_round",
        version: 1,
        floorId: "web-shop",
        agentId: coder.id,
        issue,
        pullRequest: 12,
        round: 3,
        outcome,
        premise: "save() is called once per request.",
        command: "pnpm test probe",
        output: "save called twice",
      });
      await current.publish(premise(4, "tested"));
      await current.publish(premise(5, "tested"));
      await current.publish(premise(5, "stalled_again"));
      // #4 and #5 were one Batch, #4 first: its findings count on #4.
      const check: PlanCheck = {
        reviewers: [
          { agentId: reviewer.id, name: reviewer.name, answered: true },
        ],
        findings: [
          {
            agentId: reviewer.id,
            reviewer: reviewer.name,
            kind: "order",
            text: "#5 builds on #4.",
            accepted: true,
            reason: "Reordered.",
          },
          {
            agentId: reviewer.id,
            reviewer: reviewer.name,
            kind: "smaller",
            text: "#5 could go.",
            accepted: false,
            reason: "It is needed.",
          },
        ],
        unchecked: false,
      };
      current.planChecks.set(4, { first: true, check });
      current.planChecks.set(5, { first: false, check });
      await current.publish(merged(4));
      await current.publish(merged(5));

      const recorded = await current.recorded();
      const counts = (issue: number, agentId: string) => {
        const entry = recorded.find(
          (row) => row.issue === issue && row.agentId === agentId,
        );
        return {
          unprovenComments: entry?.unprovenComments,
          proofsHeld: entry?.proofsHeld,
          planFindingsRaised: entry?.planFindingsRaised,
          planFindingsAccepted: entry?.planFindingsAccepted,
          premiseRounds: entry?.premiseRounds,
          premiseRoundsResolved: entry?.premiseRoundsResolved,
        };
      };
      expect(counts(4, reviewer.id)).toEqual({
        unprovenComments: 1,
        proofsHeld: 1,
        planFindingsRaised: 2,
        planFindingsAccepted: 1,
        premiseRounds: 0,
        premiseRoundsResolved: 0,
      });
      expect(counts(5, reviewer.id)).toMatchObject({
        planFindingsRaised: 0,
        planFindingsAccepted: 0,
      });
      expect(counts(4, coder.id)).toMatchObject({
        premiseRounds: 1,
        premiseRoundsResolved: 1,
      });
      expect(counts(5, coder.id)).toMatchObject({
        premiseRounds: 1,
        premiseRoundsResolved: 0,
      });
    },
  ],

  [
    "records the round the Owner sent back as a hand-back from the Owner to the coder, left out of the rounds to approval",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      const { coder } = current;
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      // Round 1 asked for changes, and round 2 approved; round 1 was the
      // Owner's: it reviewed what the coder did for the Owner's comment.
      await reviewTwice(current);
      const sentBack = await current.stores.reviews.addOwnerSendBack({
        floorId: "web-shop",
        issue: 4,
        source: "comment",
        text: "use the existing formatPrice helper",
        createdAt: new Date("2026-11-20T00:30:00.000Z"),
      });
      await current.stores.reviews.updateOwnerSendBacks([sentBack.id], {
        status: "taken",
        fromStage: "needs-work",
        takenBy: coder.id,
        takenAt: new Date("2026-11-20T00:45:00.000Z"),
        round: 1,
      });
      await current.publish(merged(4));

      const recorded = await current.recorded();
      const ofAgent = (agentId: string) =>
        recorded.find((row) => row.agentId === agentId);
      expect(ofAgent(coder.id)).toMatchObject({
        ownerRounds: 1,
        roundsToApproval: 1,
      });
      expect(ofAgent(current.reviewer.id)).toMatchObject({ ownerRounds: 0 });
    },
  ],

  [
    "charges a stall and a failure to the Agent holding the work then",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      const { coder } = current;
      const other: AgentRecord = {
        ...coder,
        id: "web-shop-coder-2",
        // Not one of the names a new Floor's Agents are given at random
        // (agents/names.ts), which a second Agent may not share.
        name: "Second coder",
        createdAt: new Date("2026-11-20T00:00:00.000Z"),
      };
      expect(await stores.agents.create(other)).toBe("created");
      const manager = (await stores.agents.list("web-shop")).find(
        ({ role }) => role === "manager",
      );
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      // The coder's work stalled, so the watchdog gave it to the second
      // coder, whose work then failed once.
      await current.publish({
        type: "manager.decision",
        version: 1,
        floorId: "web-shop",
        issue: 4,
        agentId: manager?.id ?? "",
        action: "reassign",
        trigger: "stalled",
        stage: "needs-work",
        fromAgentId: coder.id,
        toAgentId: other.id,
      });
      await current.publish({
        type: "sandbox.started",
        version: 1,
        floorId: "web-shop",
        agentId: other.id,
        issue: 4,
        sandboxId: "sandbox-2",
        branch: "ai-office/4-add-a-basket",
      });
      await current.publish({
        type: "manager.decision",
        version: 1,
        floorId: "web-shop",
        issue: 4,
        agentId: manager?.id ?? "",
        action: "retry",
        trigger: "failing",
        stage: "needs-work",
        fromAgentId: other.id,
      });
      await current.publish(merged(4));

      const recorded = await current.recorded();
      const of = (agentId: string) =>
        recorded.find((entry) => entry.agentId === agentId);
      expect(of(coder.id)).toMatchObject({ stalls: 1, failures: 0 });
      expect(of(other.id)).toMatchObject({ stalls: 0, failures: 1 });
      expect(of(current.reviewer.id)).toMatchObject({ stalls: 0, failures: 0 });
      // The Manager, which decided, worked no Stage.
      expect(recorded.map(({ agentId }) => agentId)).not.toContain(manager?.id);
    },
  ],

  [
    "records an issue handed to the Owner as such, and the same issue merged later in its place",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      await current.publish({
        type: "issue.label_changed",
        version: 1,
        floorId: "web-shop",
        issue: 4,
        from: "needs-review",
        to: "needs-human",
      });
      expect(
        (await current.recorded()).map(({ agentId, outcome }) => [
          agentId,
          outcome,
        ]),
      ).toEqual([
        [current.coder.id, "handed_to_owner"],
        [current.reviewer.id, "handed_to_owner"],
      ]);
      expect(await current.stores.scorecards.outcomeOf("web-shop", 4)).toBe(
        "handed_to_owner",
      );

      // The Owner approves and merges it: recorded again, as merged.
      current.clock.now = new Date("2026-11-21T10:00:00.000Z");
      await current.publish(merged(4));
      const again = await current.recorded();
      expect(again.map(({ outcome }) => outcome)).toEqual(["merged", "merged"]);
      expect(again.map(({ endedAt }) => endedAt.toISOString())).toEqual([
        "2026-11-21T10:00:00.000Z",
        "2026-11-21T10:00:00.000Z",
      ]);
    },
  ],

  [
    "records a Contractor as one, with its Role, though it has left the Floor since",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      const { coder } = current;
      const contractor: AgentRecord = {
        ...coder,
        id: "web-shop-contractor-1",
        name: "Hopper",
        modelOverride: "claude-haiku-5-5",
        contractor: { kind: "research", batchId: null, oneOffRole: false },
        createdAt: new Date("2026-11-20T00:00:00.000Z"),
      };
      expect(await stores.agents.create(contractor)).toBe("created");
      await current.publish({
        type: "agent.created",
        version: 1,
        floorId: "web-shop",
        agentId: contractor.id,
        name: contractor.name,
        role: "coder",
        aiProvider: contractor.aiProvider,
        model: "claude-haiku-5-5",
      });
      await current.publish({
        type: "contractor.added",
        version: 1,
        floorId: "web-shop",
        agentId: contractor.id,
        name: contractor.name,
        role: "coder",
        roleName: "Coder",
        oneOff: false,
        kind: "research",
        managerId: "web-shop-manager",
      });
      await current.publish({
        type: "sandbox.started",
        version: 1,
        floorId: "web-shop",
        agentId: contractor.id,
        issue: 7,
        sandboxId: "sandbox-7",
        branch: "ai-office/7-fix-a-typo",
      });
      expect(
        await stores.agents.remove("web-shop", contractor.id, new Date()),
      ).toBe(true);
      await current.publish(merged(7));

      expect(await current.recorded()).toEqual([
        expect.objectContaining({
          agentId: contractor.id,
          agentName: "Hopper",
          role: "coder",
          stage: "work",
          contractor: true,
          // It made no request: its own Model stands for it.
          model: "claude-haiku-5-5",
          outcome: "merged",
        }),
      ]);
    },
  ],

  [
    "keeps the issue's Size from its triage",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      await current.stores.triage.put({
        floorId: "web-shop",
        issue: 4,
        status: "clear",
        priority: "normal",
        size: "small",
        judgedBy: "model",
        agentId: null,
        fingerprint: "f".repeat(64),
        noticeId: null,
        role: "coder",
        candidates: [],
        triagedAt: new Date("2026-11-20T00:00:00.000Z"),
      });
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      await current.publish(merged(4));
      expect((await current.recorded()).map(({ size }) => size)).toEqual([
        "small",
        "small",
      ]);
    },
  ],

  [
    "counts a merge that broke the default branch once the Owner says so, on each of the issue's rows, and keeps it when recorded afresh (Merge Watch PRD, FR-214)",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      await current.publish(merged(4));
      const breaks = async () =>
        (await current?.recorded())?.map(
          ({ defaultBranchBreaks }) => defaultBranchBreaks,
        );
      expect(await breaks()).toEqual([0, 0]);
      const { id } = await stores.mergeWatch.addBreak({
        floorId: "web-shop",
        branch: "main",
        checks: [],
        brokenAt: current.clock.now,
      });
      await stores.mergeWatch.updateBreak(id, { blamedIssues: [4] });
      await stores.scorecards.setDefaultBranchBreaks("web-shop", 4, 1);
      await stores.scorecards.setDefaultBranchBreaks("web-shop", 5, 1);
      expect(await breaks()).toEqual([1, 1]);
      await current.publish(merged(4));
      expect(await breaks()).toEqual([1, 1]);
    },
  ],

  [
    "records the first round's Test Strength on the coder's rows alone, before QA added any test (Test Strength PRD, FR-424)",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      const measured = {
        floorId: "web-shop",
        issue: 4,
        pullRequest: 5,
        headSha: "a".repeat(40),
        checkedSha: "a".repeat(40),
        createdAt: current.clock.now,
      };
      const result = {
        reason: "",
        notCompiled: 0,
        notTried: 0,
        gaps: [],
        languages: [],
        rulesVersion: 1,
      };
      // Not measured, then 6 of 10, then 10 of 10 with QA's own tests.
      for (const [round, outcome, noticed, tried] of [
        [1, "not_measured", 0, 0],
        [2, "measured", 6, 10],
        [3, "measured", 10, 10],
      ] as const) {
        await stores.quality.recordTestStrength({
          ...measured,
          round,
          result: { ...result, outcome, noticed, tried },
        });
      }
      await current.publish(merged(4));
      expect(
        (await current.recorded()).map(
          ({ stage, breaksNoticed, breaksTried }) => [
            stage,
            breaksNoticed,
            breaksTried,
          ],
        ),
      ).toEqual([
        ["work", 6, 10],
        ["review", null, null],
      ]);
    },
  ],

  [
    "counts a Production Error the Owner says it caused, on each of the issue's rows, and keeps it when recorded afresh (Production Watch PRD, FR-459)",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      for (const event of worked(current, 4)) {
        await current.publish(event);
      }
      await current.publish(merged(4));
      const errors = async () =>
        (await current?.recorded())?.map(
          ({ productionErrors }) => productionErrors,
        );
      expect(await errors()).toEqual([0, 0]);
      current.caused.set(4, 2);
      await stores.scorecards.setProductionErrors("web-shop", 4, 2);
      await stores.scorecards.setProductionErrors("web-shop", 5, 1);
      expect(await errors()).toEqual([2, 2]);
      await current.publish(merged(4));
      expect(await errors()).toEqual([2, 2]);
    },
  ],

  [
    "finds an issue closed without being merged, once an hour",
    async (stores, bus) => {
      current = await setUp(stores, bus);
      const { fake } = current;
      const issue = fake.createIssue(repository, {
        title: "Add a basket",
        body: "Shoppers need a basket.",
        labels: ["ai-office", "needs-work"],
      });
      await current.publish({
        type: "issue.picked_up",
        version: 1,
        floorId: "web-shop",
        issue: issue.number,
        title: issue.title,
        url: issue.htmlUrl,
      });
      for (const event of worked(current, issue.number)) {
        await current.publish(event);
      }
      // Still open: nothing to record.
      expect(await current.recorder.sweep()).toBe(0);
      await fake.repository(repository).closeIssue(issue.number);
      expect(await current.recorder.sweep()).toBe(1);
      expect(
        (await allRecords(current.stores)).map(({ outcome }) => outcome),
      ).toEqual(["closed", "closed"]);
      // Recorded once: the next sweep leaves it alone.
      expect(await current.recorder.sweep()).toBe(0);
    },
  ],
];

describe("recording a piece of work for the Scorecard, in memory", () => {
  for (const [name, run] of cases) {
    it(name, () =>
      run(memoryStores(), createEventBus({ store: memoryEventStore() })),
    );
  }
});

describe("recording a piece of work for the Scorecard, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, ({ database }) =>
      run(
        databaseStores(database.db),
        createEventBus({ store: databaseEventStore(database.db) }),
      ),
    );
  }
});

describe("the Scorecard's records", () => {
  it("are deleted by retention, by when their work ended", async () => {
    const stores = memoryStores();
    const entry = (issue: number, endedAt: string): ScorecardEntry => ({
      floorId: "web-shop",
      issue,
      agentId: "ada",
      agentName: "Ada",
      role: "coder",
      stage: "work",
      contractor: false,
      model: "claude-opus-5-5",
      size: null,
      outcome: "merged",
      roundsToApproval: 1,
      qaRoundsFailed: 0,
      stalls: 0,
      failures: 0,
      roundsReviewed: 0,
      blockingComments: 0,
      unprovenComments: 0,
      proofsHeld: 0,
      planFindingsRaised: 0,
      planFindingsAccepted: 0,
      premiseRounds: 0,
      premiseRoundsResolved: 0,
      inputTokens: 1,
      outputTokens: 1,
      estimatedCostUsd: 0,
      endedAt: new Date(endedAt),
    });
    await stores.scorecards.record("web-shop", 1, [
      entry(1, "2025-10-01T00:00:00.000Z"),
    ]);
    await stores.scorecards.record("web-shop", 2, [
      entry(2, "2026-11-01T00:00:00.000Z"),
    ]);
    expect(
      await stores.scorecards.deleteBefore(new Date("2026-01-01T00:00:00Z")),
    ).toBe(1);
    expect(stores.scorecards.entries.map(({ issue }) => issue)).toEqual([2]);
  });
});

describe("adding the records up", () => {
  const names = {
    floor: (id: string) => (id === "web-shop" ? "Web shop" : id),
    role: (id: string) => ({ coder: "Coder", reviewer: "Reviewer" })[id] ?? id,
  };
  const at = new Date("2026-11-20T00:00:00.000Z");
  const row = (
    fields: Partial<ScorecardEntry> &
      Pick<ScorecardEntry, "issue" | "agentId" | "model">,
  ): ScorecardEntry => ({
    floorId: "web-shop",
    agentName: fields.agentId === "ada" ? "Ada" : "Grace",
    role: "coder",
    stage: "work",
    contractor: false,
    size: "medium",
    outcome: "merged",
    roundsToApproval: 1,
    qaRoundsFailed: 0,
    stalls: 0,
    failures: 0,
    roundsReviewed: 0,
    blockingComments: 0,
    unprovenComments: 0,
    proofsHeld: 0,
    planFindingsRaised: 0,
    planFindingsAccepted: 0,
    premiseRounds: 0,
    premiseRoundsResolved: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    endedAt: at,
    ...fields,
  });
  const rows = [
    // Ada merged #1 in 1 round and #2 in 2 (one QA failure, one stall),
    // and handed #3 to the Owner; #2's requests went to two Models.
    row({
      issue: 1,
      agentId: "ada",
      model: "opus",
      size: "small",
      inputTokens: 900,
      outputTokens: 100,
      estimatedCostUsd: 0.5,
    }),
    row({
      issue: 2,
      agentId: "ada",
      model: "opus",
      roundsToApproval: 2,
      qaRoundsFailed: 1,
      stalls: 1,
      // A Premise Round, after which it did not stall again.
      premiseRounds: 1,
      premiseRoundsResolved: 1,
      inputTokens: 1800,
      outputTokens: 200,
      estimatedCostUsd: 1,
    }),
    row({
      issue: 2,
      agentId: "ada",
      model: "sonnet",
      roundsToApproval: 2,
      qaRoundsFailed: 1,
      inputTokens: 500,
      outputTokens: 0,
      estimatedCostUsd: 0.1,
    }),
    row({
      issue: 3,
      agentId: "ada",
      model: "opus",
      outcome: "handed_to_owner",
      roundsToApproval: null,
      size: "large",
      failures: 2,
      inputTokens: 400,
      outputTokens: 100,
      estimatedCostUsd: 0.2,
    }),
    // Grace reviewed #1 once and #2 twice, with three blocking comments.
    row({
      issue: 1,
      agentId: "grace",
      model: "gpt",
      role: "reviewer",
      stage: "review",
      roundsReviewed: 1,
      inputTokens: 100,
      estimatedCostUsd: 0.05,
    }),
    row({
      issue: 2,
      agentId: "grace",
      model: "gpt",
      role: "reviewer",
      stage: "review",
      roundsReviewed: 2,
      blockingComments: 3,
      // Three blocking comments whose Proofs held, and one Unproven; two
      // Plan Check findings, one accepted.
      proofsHeld: 3,
      unprovenComments: 1,
      planFindingsRaised: 2,
      planFindingsAccepted: 1,
      inputTokens: 200,
      estimatedCostUsd: 0.1,
    }),
  ];

  it("gives work Agents their issues merged, rounds, QA failures, stalls, failures, hand-offs and cost per merged issue", () => {
    const { work, review } = scorecardOf(rows, "agent", names);
    expect(work).toEqual([
      {
        key: "ada",
        label: "Ada",
        floorId: "web-shop",
        issues: 3,
        issuesMerged: 2,
        meanRoundsToApproval: 1.5,
        // #2's failure counts once, though two rows hold it.
        qaRoundsFailed: 1,
        stalls: 1,
        failures: 2,
        handedToOwner: 1,
        premiseRounds: 1,
        premiseRoundsResolved: 1,
        ownerRounds: 0,
        defaultBranchBreaks: 0,
        meanTestStrength: null,
        attemptsWon: 0,
        attemptsLost: 0,
        productionErrors: 0,
        tokens: 4000,
        estimatedCostUsd: 1.8,
        tokensPerMergedIssue: 2000,
        costPerMergedIssue: 0.9,
      },
    ]);
    expect(review).toEqual([
      {
        key: "grace",
        label: "Grace",
        floorId: "web-shop",
        issues: 2,
        roundsReviewed: 3,
        blockingComments: 3,
        blockingPerRound: 1,
        unprovenComments: 1,
        unprovenPerRound: 0.33,
        proofsHeld: 3,
        proofsHeldShare: 0.75,
        planFindingsRaised: 2,
        planFindingsAccepted: 1,
        defaultBranchBreaks: 0,
        productionErrors: 0,
        tokens: 300,
        estimatedCostUsd: 0.15,
      },
    ]);
  });

  it("breaks the Proof, Premise Round and Plan Check counts down by Role, Model, Floor and Size like the rest", () => {
    for (const by of ["role", "model", "floor", "size"] as const) {
      const { work, review } = scorecardOf(rows, by, names);
      expect(work.reduce((total, item) => total + item.premiseRounds, 0)).toBe(
        1,
      );
      expect(review.reduce((total, item) => total + item.proofsHeld, 0)).toBe(
        3,
      );
      expect(
        review.reduce((total, item) => total + item.planFindingsAccepted, 0),
      ).toBe(1);
    }
    expect(
      scorecardOf(rows, "size", names).work.map(({ key, premiseRounds }) => [
        key,
        premiseRounds,
      ]),
    ).toEqual([
      ["small", 0],
      ["medium", 1],
      ["large", 0],
    ]);
  });

  it("means the Test Strength of each issue measured, once whatever its rows (Test Strength PRD, FR-424)", () => {
    // Issue 1 noticed 9 of 10, and issue 2 half of 30; issue 3 was not
    // measured, so counts for nothing.
    const measured = rows.map((each) =>
      each.stage !== "work" || each.issue > 2
        ? each
        : {
            ...each,
            breaksNoticed: each.issue === 1 ? 9 : 15,
            breaksTried: each.issue === 1 ? 10 : 30,
          },
    );
    expect(
      scorecardOf(measured, "floor", names).work.map(
        ({ meanTestStrength }) => meanTestStrength,
      ),
    ).toEqual([0.7]);
    expect(
      scorecardOf(rows, "floor", names).work.map(
        ({ meanTestStrength }) => meanTestStrength,
      ),
    ).toEqual([null]);
  });

  it("counts a Production Error once for each it is broken down by (Production Watch PRD, FR-459)", () => {
    const caused = rows.map((each) =>
      each.issue === 2 ? { ...each, productionErrors: 1 } : each,
    );
    for (const by of ["agent", "role", "floor", "size"] as const) {
      const { work, review } = scorecardOf(caused, by, names);
      for (const items of [work, review]) {
        expect(
          items.reduce((sum, item) => sum + item.productionErrors, 0),
        ).toBe(1);
      }
    }
  });

  it("counts a break of the default branch once for each it is broken down by, for its work Agents and its reviewers (Merge Watch PRD, FR-214)", () => {
    // Issue 2 broke it: its three rows are one break.
    const broke = rows.map((each) =>
      each.issue === 2 ? { ...each, defaultBranchBreaks: 1 } : each,
    );
    for (const by of ["agent", "role", "floor", "size"] as const) {
      const { work, review } = scorecardOf(broke, by, names);
      for (const items of [work, review]) {
        expect(
          items.reduce((sum, item) => sum + item.defaultBranchBreaks, 0),
        ).toBe(1);
      }
    }
    expect(
      scorecardOf(broke, "model", names).work.map(
        ({ key, defaultBranchBreaks }) => [key, defaultBranchBreaks],
      ),
    ).toEqual([
      ["opus", 1],
      ["sonnet", 1],
    ]);
  });

  it("counts work toward the Model that served it", () => {
    const { work } = scorecardOf(rows, "model", names);
    expect(
      work.map(({ key, issues, issuesMerged, tokens }) => [
        key,
        issues,
        issuesMerged,
        tokens,
      ]),
    ).toEqual([
      ["opus", 3, 2, 3500],
      ["sonnet", 1, 1, 500],
    ]);
  });

  it("breaks down by Role, by Floor and by Size, smallest first", () => {
    expect(
      scorecardOf(rows, "role", names).work.map(({ label }) => label),
    ).toEqual(["Coder"]);
    expect(
      scorecardOf(rows, "role", names).review.map(({ label }) => label),
    ).toEqual(["Reviewer"]);
    expect(
      scorecardOf(rows, "floor", names).work.map(({ label }) => label),
    ).toEqual(["Web shop"]);
    expect(
      scorecardOf(rows, "size", names).work.map(({ key, label, issues }) => [
        key,
        label,
        issues,
      ]),
    ).toEqual([
      ["small", "Small", 1],
      ["medium", "Medium", 1],
      ["large", "Large", 1],
    ]);
  });

  it("says nothing per merged issue when none merged, and nothing per round when none was reviewed", () => {
    const { work, review } = scorecardOf(
      [
        row({ issue: 9, agentId: "ada", model: "opus", outcome: "closed" }),
        row({
          issue: 9,
          agentId: "grace",
          model: "gpt",
          stage: "review",
          role: "reviewer",
        }),
      ],
      "agent",
      names,
    );
    expect(work[0]).toMatchObject({
      issuesMerged: 0,
      tokensPerMergedIssue: null,
      costPerMergedIssue: null,
    });
    expect(review[0]).toMatchObject({
      roundsReviewed: 0,
      blockingPerRound: null,
      unprovenPerRound: null,
      proofsHeldShare: null,
      planFindingsRaised: 0,
      planFindingsAccepted: 0,
    });
    expect(work[0]).toMatchObject({
      premiseRounds: 0,
      premiseRoundsResolved: 0,
    });
  });

  it("gives an Agent's card its one line: merged, rounds and cost an issue", () => {
    expect(agentScorecardOf("ada", rows, 30)).toEqual({
      agentId: "ada",
      days: 30,
      stage: "work",
      issues: 3,
      issuesMerged: 2,
      meanRoundsToApproval: 1.5,
      costPerMergedIssue: 0.9,
      roundsReviewed: 0,
      blockingPerRound: null,
    });
    expect(agentScorecardOf("nobody", rows, 30)).toMatchObject({
      issues: 0,
      issuesMerged: 0,
      stage: null,
    });
  });
});
