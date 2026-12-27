import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import type { IssueSize, ScorecardOutcome } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createAgents } from "../agents/agents.ts";
import { withSetup } from "../agents/any-ai-provider.ts";
import { createFloors } from "../floors/floors.ts";
import type { ScorecardEntry } from "../scorecard/store.ts";
import { memoryStores } from "../stores.ts";
import { talliesOf, type Estimate } from "./advise.ts";
import { createModelRecommendations } from "./model-recommendations.ts";

// Model Recommendations (their own PRD, §5 and §7): the five scenarios, and
// the limits at, above and below 20 issues, 5 points and 30%.

const floorId = "web-shop";
const live = "claude-opus-5-6";
const cheap = "claude-haiku-5-5";
const prices: Record<string, number> = {
  [live]: 10,
  "claude-sonnet-5-6": 6,
  [cheap]: 1,
  "claude-dear-1": 9,
};
const estimate: Estimate = (model, { input, output }) => {
  const price = prices[model];
  return price === undefined
    ? null
    : ((input + output * 5) * price) / 1_000_000;
};

let issue = 0;
const entry = (more: Partial<ScorecardEntry> = {}): ScorecardEntry => ({
  floorId,
  issue: (issue += 1),
  agentId: "someone",
  agentName: "Ada",
  role: "coder",
  stage: "work",
  contractor: false,
  model: live,
  size: "small",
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
  inputTokens: 10_000,
  outputTokens: 1000,
  estimatedCostUsd: 0.9,
  endedAt: new Date("2026-12-01T09:00:00Z"),
  ...more,
});

/** `merged` of `finished` issues by `model`, a merged one costing `each`. */
const did = (
  model: string,
  merged: number,
  finished: number,
  each: number,
  size: IssueSize = "small",
): ScorecardEntry[] =>
  Array.from({ length: finished }, (_, at) => {
    const lost: ScorecardOutcome = at % 2 === 0 ? "closed" : "handed_to_owner";
    return entry({
      model,
      size,
      outcome: at < merged ? "merged" : lost,
      estimatedCostUsd: (each * merged) / finished,
    });
  });

async function setUp(
  entries: readonly ScorecardEntry[],
  models: readonly string[] = [live, cheap],
) {
  const stores = memoryStores();
  const events = createEventBus({ store: memoryEventStore() });
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  await createFloors({
    store: stores.floors,
    github,
    events,
    agents: stores.agents,
  }).add("adrianeyre/web-shop");
  const agents = createAgents({
    store: stores.agents,
    floors: stores.floors,
    events,
    roles: stores.roles,
    defaultModels: () => Promise.resolve({ Claude: live }),
    catalogue: () => Promise.resolve([...models]),
  });
  const coder = (await stores.agents.list(floorId)).find(
    ({ role }) => role === "coder",
  );
  const agentId = coder?.id ?? "";
  await agents.update(floorId, agentId, { aiProvider: "Claude" });
  const byIssue = Map.groupBy(entries, (each) => each.issue);
  for (const [number, rows] of byIssue) {
    await stores.scorecards.record(floorId, number, rows);
  }
  const published: unknown[] = [];
  events.subscribe(({ event }) => {
    published.push(event);
  });
  const service = createModelRecommendations({
    floors: stores.floors,
    agents: stores.agents,
    update: (floor, id, changes) => agents.update(floor, id, changes),
    availability: () =>
      Promise.resolve({ defaults: { Claude: live }, accounts: [] }),
    scorecards: stores.scorecards,
    choices: () =>
      Promise.resolve(models.map((model) => ({ aiProvider: "Claude", model }))),
    estimate,
    events,
  });
  const of = async (size: IssueSize = "small") => {
    const { recommendations } = await service.list(floorId);
    const found = recommendations.find(
      (each) => each.agentId === agentId && each.size === size,
    );
    if (found === undefined) {
      throw new Error("The coder takes every Size.");
    }
    return found;
  };
  const read = async () =>
    (await stores.agents.list(floorId)).find(({ id }) => id === agentId);
  return { stores, agents, service, agentId, of, read, published };
}

describe("Model Recommendations", () => {
  it("scenario 1: recommends a clear saving, and changes that Size alone once approved", async () => {
    const s = await setUp([
      ...did(live, 38, 40, 0.9),
      ...did(cheap, 23, 25, 0.31),
    ]);
    const found = await s.of();
    expect(found).toMatchObject({
      today: { model: live, finished: 40, merged: 38 },
      others: [{ model: cheap, finished: 25, merged: 23 }],
      advice: {
        kind: "change",
        aiProvider: "Claude",
        record: { model: cheap },
        points: -3,
        percentCheaper: 65.6,
      },
    });
    // Reading it changed nothing.
    expect((await s.read())?.setups ?? {}).toEqual({});
    expect(s.published).toEqual([]);

    const approved = {
      agentId: s.agentId,
      size: "small",
      model: cheap,
    } as const;
    await s.service.approve(floorId, approved);
    const agent = await s.read();
    expect(agent?.setups).toEqual({
      small: { aiProvider: "Claude", model: cheap },
    });
    expect(agent?.modelOverride).toBeNull();
    expect(s.published).toMatchObject([
      { type: "config.changed", changes: [{ key: "setups" }] },
      {
        type: "model_recommendation.approved",
        size: "small",
        from: live,
        to: cheap,
      },
    ]);
    // It keeps the Agent's own instructions, whatever they become.
    expect(
      agent === undefined
        ? undefined
        : withSetup(
            { ...agent, extraInstructions: "Later.", skills: ["tests"] },
            agent.setups?.small,
          ),
    ).toMatchObject({
      modelOverride: cheap,
      extraInstructions: "Later.",
      skills: ["tests"],
    });
    expect((await s.of()).today.model).toBe(cheap);
    // Approved twice, it no longer holds.
    await expect(s.service.approve(floorId, approved)).rejects.toThrow(
      /Nothing was changed/,
    );
  });

  it("scenario 2: recommends nothing that does much worse, however cheap", async () => {
    const s = await setUp([
      ...did(live, 38, 40, 0.9),
      ...did(cheap, 33, 40, 0.18),
    ]);
    expect((await s.of()).advice).toEqual({ kind: "none", why: "no_better" });
    await expect(
      s.service.approve(floorId, {
        agentId: s.agentId,
        size: "small",
        model: cheap,
      }),
    ).rejects.toThrow(/Nothing was changed/);
    expect((await s.read())?.setups ?? {}).toEqual({});
  });

  it("scenario 3: suggests a Coder Trial for a cheaper Model with little record, or none", async () => {
    const s = await setUp([
      ...did(live, 38, 40, 0.9),
      ...did(cheap, 4, 4, 0.2),
    ]);
    expect((await s.of()).advice).toMatchObject({
      kind: "trial",
      record: { model: cheap, finished: 4 },
    });
    // Never used here: the least step down in price that saves enough.
    const none = await setUp(did(live, 38, 40, 0.9), Object.keys(prices));
    expect((await none.of()).advice).toMatchObject({
      kind: "trial",
      record: { model: "claude-sonnet-5-6", finished: 0 },
    });
  });

  it("scenario 4: with too little evidence recommends nothing, and says how much more is needed", async () => {
    const s = await setUp([
      ...did(live, 9, 9, 2, "large"),
      ...did(cheap, 30, 30, 0.1, "large"),
    ]);
    expect((await s.of("large")).advice).toEqual({
      kind: "too_few",
      model: live,
      needed: 11,
    });
  });

  it.each([
    // Issues behind the other Model.
    [19, 19, 0.3, "trial"],
    [20, 20, 0.3, "change"],
    // 5 points below 100% is good enough; 6 is not.
    [95, 100, 0.3, "change"],
    [94, 100, 0.3, "none"],
    // 30% cheaper is enough; 29% is not.
    [20, 20, 0.7, "change"],
    [20, 20, 0.71, "none"],
  ])(
    "%i of %i merged at $%f, beside 20 of 20 at $1: %s",
    async (merged, finished, each, kind) => {
      const s = await setUp([
        ...did(live, 20, 20, 1),
        ...did(cheap, merged, finished, each),
      ]);
      expect((await s.of()).advice.kind).toBe(kind);
    },
  );

  it("never recommends a Model without a price, nor compares with one", async () => {
    const free = "claude-unpriced";
    const s = await setUp(
      [...did(live, 20, 20, 1), ...did(free, 20, 20, 0)],
      [live, free],
    );
    expect((await s.of()).advice).toEqual({ kind: "none", why: "no_better" });
    const today = await setUp([], [live, free]);
    await today.agents.update(floorId, today.agentId, { modelOverride: free });
    for (const row of did(free, 20, 20, 0)) {
      await today.stores.scorecards.record(floorId, row.issue, [row]);
    }
    expect((await today.of()).advice).toEqual({
      kind: "none",
      why: "no_price",
    });
  });

  it("only offers a Model that can still be chosen, and the cheapest of those that qualify", async () => {
    const entries = [
      ...did(live, 20, 20, 1),
      ...did(cheap, 20, 20, 0.1),
      ...did("claude-sonnet-5-6", 20, 20, 0.5),
    ];
    const both = await setUp(entries, [live, cheap, "claude-sonnet-5-6"]);
    expect((await both.of()).advice).toMatchObject({
      record: { model: cheap },
    });
    const one = await setUp(entries, [live, "claude-sonnet-5-6"]);
    expect((await one.of()).advice).toMatchObject({
      record: { model: "claude-sonnet-5-6" },
    });
  });
});

describe("a Model's record", () => {
  it("counts an issue once, for the Model that did most of it, with all it cost", () => {
    const shared = { issue: 900_001 };
    const rows = [
      entry({ ...shared, estimatedCostUsd: 0.8 }),
      // An agent tool's small helper calls are not that Model's work.
      entry({
        ...shared,
        model: cheap,
        inputTokens: 500,
        outputTokens: 10,
        estimatedCostUsd: 0.01,
      }),
    ];
    expect(talliesOf(rows, estimate)).toMatchObject([
      { model: live, finished: 1, merged: 1, costPerMerged: 0.81 },
    ]);
  });

  it("leaves out Competing Attempts that lost", () => {
    const shared = { issue: 900_002 };
    expect(
      talliesOf(
        [
          entry({ ...shared, model: cheap, attemptsWon: 1 }),
          entry({ ...shared, attemptsLost: 1, inputTokens: 900_000 }),
        ],
        estimate,
      ),
    ).toMatchObject([{ model: cheap, finished: 1, costPerMerged: 0.9 }]);
  });
});
