import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  addTokens,
  headroomActions,
  noTokens,
  type IssueSize,
  type PipelineStage,
  type TokenUsageRow,
  type WorkHours,
} from "@ai-office/shared";
import { describe, expect, it, vi } from "vitest";

import { createAgents, type Agents } from "../agents/agents.ts";
import type { AgentRecord } from "../agents/store.ts";
import { createTokenCaps, type TokenCapService } from "../caps/token-caps.ts";
import { createFloors, type Floors } from "../floors/floors.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { createWallBoard, type WallBoard } from "../wall-board/wall-board.ts";
import { createWorkQueue, type WorkQueue } from "../work/queue.ts";
import {
  databaseWorkQueueStore,
  memoryWorkQueueStore,
  type WorkQueueStore,
} from "../work/store.ts";
import { createCapacity, type Capacity } from "./capacity.ts";
import type { AgentAvailability } from "./headroom.ts";

// Capacity end to end (Capacity and forecasts PRD, §5 scenarios 1 to 3): a
// Floor on the fake GitHub, whose past issues, Token Caps and Work Hours
// are its own, and the work queue, whose work a fake sandbox holds until
// the test ends it. Every case runs in memory and in Postgres 18.

/** Saturday 26 December 2026, noon in London (and UTC). */
const start = new Date("2026-12-26T12:00:00.000Z");
const hour = 60 * 60_000;
const floorId = "web-shop";

interface Request {
  readonly at: Date;
  readonly agentId: string;
  readonly issue: number;
  readonly tokens: number;
}

interface Setup {
  readonly stores: OfficeStores;
  readonly work: WorkQueueStore;
  readonly bus: EventBus;
  readonly floors: Floors;
  readonly agents: Agents;
  readonly caps: TokenCapService;
  readonly notices: Notices;
  readonly capacity: Capacity;
  readonly queue: WorkQueue;
  readonly board: WallBoard;
  readonly clock: { at: number };
  readonly sizes: Map<number, IssueSize>;
  readonly settings: { headroomCheck: boolean };
  /** What the AI Accounts say. */
  readonly accounts: { answer: AgentAvailability };
  /** The Floor's coder. */
  readonly ada: AgentRecord;
  /** What started, as `issue at stage`, in order. */
  readonly started: string[];
  /** Records a request of `agentId`'s, now. */
  use(agentId: string, issue: number, tokens: number): void;
  /** Ends the work on an issue, which moves on to `next` first. */
  finish(issue: number, next?: PipelineStage): Promise<void>;
  /** Queues an issue's work, and lets the queue look. */
  hand(issue: number, size?: IssueSize): Promise<void>;
  /** Lets the queue look for work to start, and waits until it has. */
  look(): Promise<void>;
  /** Titles of the open Notices. */
  titles(): Promise<string[]>;
}

async function setUp(
  stores: OfficeStores,
  work: WorkQueueStore,
  bus: EventBus,
): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const clock = { at: start.getTime() };
  const now = () => new Date((clock.at += 10));
  const floors = createFloors({
    store: stores.floors,
    github,
    events: bus,
    now,
  });
  await floors.add("adrianeyre/web-shop");
  const agents = createAgents({
    store: stores.agents,
    floors: stores.floors,
    events: bus,
    roles: stores.roles,
    work,
    now,
  });
  const [ada] = (await stores.agents.list(floorId)).filter(
    ({ stage }) => stage === "work",
  );
  if (ada === undefined) {
    throw new Error("The Floor has a coder.");
  }
  const requests: Request[] = [];
  const usage = (from: Date, to: Date): Promise<TokenUsageRow[]> => {
    const rows = new Map<string, TokenUsageRow>();
    for (const { at, agentId, issue, tokens } of requests) {
      if (at < from || at >= to) {
        continue;
      }
      const caller = { floorId, agentId, issue, ownerTool: null };
      const key = JSON.stringify(caller);
      rows.set(key, {
        ...caller,
        totals: addTokens(rows.get(key)?.totals ?? noTokens, {
          ...noTokens,
          requests: 1,
          inputTokens: tokens,
          tokens,
        }),
      });
    }
    return Promise.resolve([...rows.values()]);
  };
  const caps = createTokenCaps({
    store: stores.tokenCaps,
    floors: stores.floors,
    agents: stores.agents,
    events: bus,
    usage,
    now: () => new Date(clock.at),
  });
  const notices = createNotices({ store: stores.notices, events: bus, now });

  // Ten small issues of up to 200,000 tokens and ten large of up to
  // 900,000 at the 80% level, merged over the last weeks.
  const past = (size: IssueSize, high: number, from: number) =>
    Array.from({ length: 10 }, (_, index) => ({
      issue: from + index,
      size,
      tokens: Math.round((high * (index + 1)) / 8),
      at: new Date(start.getTime() - (20 - index) * 24 * hour),
    }));
  for (const each of [
    ...past("small", 200_000, 900),
    ...past("large", 900_000, 950),
  ]) {
    const item = await work.add(
      {
        floorId,
        issue: each.issue,
        stage: "needs-work",
        agentId: ada.id,
        priority: "normal",
      },
      each.at,
    );
    await work.claimNext(3, each.at, [], [], { only: item?.id ?? 0 });
    const ended = new Date(each.at.getTime() + hour);
    await work.end(item?.id ?? 0, "finished", ended);
    requests.push({
      at: each.at,
      agentId: ada.id,
      issue: each.issue,
      tokens: each.tokens,
    });
    await stores.scorecards.record(floorId, each.issue, [
      {
        floorId,
        issue: each.issue,
        agentId: ada.id,
        agentName: ada.name,
        role: ada.role,
        stage: "work",
        contractor: false,
        model: "claude-opus-5-5",
        size: each.size,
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
        inputTokens: each.tokens,
        outputTokens: 0,
        estimatedCostUsd: 0,
        endedAt: ended,
      },
    ]);
  }

  const sizes = new Map<number, IssueSize>();
  const settings = { headroomCheck: true };
  const accounts: Setup["accounts"] = { answer: { available: true } };
  const capacity = createCapacity({
    store: stores.capacity,
    floors: stores.floors,
    agents: stores.agents,
    work,
    scorecards: stores.scorecards,
    batches: stores.batches,
    triage: {
      size: (_floorId, issue) => Promise.resolve(sizes.get(issue) ?? null),
      role: () => Promise.resolve(null),
    },
    caps,
    usage,
    available: () => Promise.resolve(accounts.answer),
    headroomCheck: () => Promise.resolve(settings.headroomCheck),
    timeZone: () => Promise.resolve("Europe/London"),
    notices,
    events: bus,
    wake: () => {
      queue.wake();
    },
    now: () => new Date(clock.at),
  });

  const searches = { begun: 0, ended: 0 };
  const started: string[] = [];
  const running = new Map<number, () => void>();
  const queue = createWorkQueue({
    store: work,
    agents: stores.agents,
    events: bus,
    limit: () => Promise.resolve(3),
    execute: (item, signal) =>
      new Promise((resolve) => {
        started.push(`${String(item.issue)} at ${item.stage}`);
        running.set(item.issue, () => {
          resolve("finished");
        });
        signal.addEventListener("abort", () => {
          resolve("failed");
        });
      }),
    issueSize: (_floorId, issue) => Promise.resolve(sizes.get(issue) ?? null),
    gate: () => {
      const pass = capacity.gate.pass();
      searches.begun += 1;
      return {
        ...pass,
        async end() {
          await pass.end();
          searches.ended += 1;
        },
      };
    },
    now,
  });
  await queue.start();

  /** Resolves once a search begun after now has ended. */
  const look = async () => {
    const before = searches.begun;
    queue.wake();
    await vi.waitFor(() => {
      expect(searches.ended).toBeGreaterThan(before);
      expect(searches.ended).toBe(searches.begun);
    }, 10_000);
  };
  return {
    stores,
    work,
    bus,
    floors,
    agents,
    caps,
    notices,
    capacity,
    queue,
    board: createWallBoard({
      floors: stores.floors,
      agents: stores.agents,
      work,
      reviews: stores.reviews,
      events: bus,
      capacity,
    }),
    clock,
    sizes,
    settings,
    accounts,
    ada,
    started,
    use(agentId, issue, tokens) {
      requests.push({ at: new Date(clock.at), agentId, issue, tokens });
    },
    async finish(issue, next) {
      // What comes next may start before this ends.
      const end = running.get(issue);
      running.delete(issue);
      if (next !== undefined) {
        await queue.enqueue({ floorId, issue, stage: next });
      }
      end?.();
      // Its end is recorded before the queue looks again by itself.
      await vi.waitFor(async () => {
        expect(
          (await work.active()).filter(
            (item) => item.issue === issue && item.status === "running",
          ).length,
        ).toBeLessThanOrEqual(next === undefined ? 0 : 1);
      }, 10_000);
      await look();
    },
    async hand(issue, size) {
      if (size !== undefined) {
        sizes.set(issue, size);
      }
      await queue.enqueue({ floorId, issue, stage: "needs-work" });
      await look();
    },
    look,
    async titles() {
      return (await notices.open()).map(({ title }) => title);
    },
  };
}

/** Work Hours of 19:00 to 07:00, every day. */
const overnight: WorkHours = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
  day,
  from: "19:00",
  to: "07:00",
}));

type Case = [name: string, run: (setup: Setup) => Promise<void>];

const cases: Case[] = [
  [
    "Scenario 1, no room today: a large issue waits, a small one goes ahead, and the large one starts by itself after the reset",
    async (setup) => {
      const { ada, caps, clock, started, board, notices } = setup;
      await caps.setOfficeCaps({ daily: 1_000_000, monthly: 50_000_000 });
      // 300,000 left today.
      setup.use(ada.id, 800, 700_000);

      await setup.hand(1, "large");
      expect(started).toEqual([]);
      const [notice] = await notices.open();
      expect(notice).toMatchObject({
        kind: "info",
        title: `#1 may need 900,000 tokens, and ${ada.name}'s (the office's) daily Token Cap has 300,000 left: it waits until that resets on 27 Dec at 00:00`,
        actions: [{ id: headroomActions.startAnyway, label: "Start anyway" }],
      });
      expect((await board.floorBoard(floorId)).issues).toMatchObject([
        { issue: 1, status: "waiting", held: { by: "headroom" } },
      ]);

      // A later issue that fits goes ahead.
      await setup.hand(2, "small");
      expect(started).toEqual(["2 at needs-work"]);
      setup.use(ada.id, 2, 100_000);
      await setup.finish(2);
      expect(started).toEqual(["2 at needs-work"]);
      // Still the one Notice.
      expect(await notices.open()).toHaveLength(1);

      // The day is over: no one touches anything.
      clock.at = Date.parse("2026-12-27T00:00:30.000Z");
      await setup.look();
      expect(started).toEqual(["2 at needs-work", "1 at needs-work"]);
      expect(await notices.open()).toEqual([]);
      expect((await board.floorBoard(floorId)).issues[0]).not.toHaveProperty(
        "held",
      );
    },
  ],
  [
    "Scenario 2, never enough: an action Notice offers Raise cap and Start anyway, and Raise cap starts the issue",
    async (setup) => {
      const { ada, caps, notices, started, stores } = setup;
      await caps.setOfficeCaps({ daily: 500_000, monthly: 50_000_000 });
      await setup.hand(1, "large");
      expect(started).toEqual([]);
      const [notice] = await notices.open();
      expect(notice).toMatchObject({
        kind: "action",
        title: `#1 may need 900,000 tokens, more than ${ada.name}'s (the office's) daily Token Cap of 500,000, so waiting cannot help`,
        issue: { number: 1 },
        actions: [
          { id: headroomActions.raiseCap, label: "Raise cap" },
          { id: headroomActions.startAnyway, label: "Start anyway" },
        ],
      });
      await notices.act(notice?.id ?? "", headroomActions.raiseCap);
      await setup.look();
      expect(started).toEqual(["1 at needs-work"]);
      expect(await notices.open()).toEqual([]);
      // The Agent has its own cap now; the office's is as it was.
      expect(
        (await stores.agents.list(floorId)).find(({ id }) => id === ada.id)
          ?.tokenCaps,
      ).toEqual({ daily: 1_000_000, monthly: null });
      expect((await caps.officeCaps()).daily).toBe(500_000);
    },
  ],
  [
    "Start anyway starts that issue once, and changes no setting",
    async (setup) => {
      const { ada, caps, notices, started, stores } = setup;
      await caps.setOfficeCaps({ daily: 500_000, monthly: 50_000_000 });
      await setup.hand(1, "large");
      await setup.hand(2, "large");
      expect(await notices.open()).toHaveLength(2);
      const first = (await notices.open()).find(
        ({ issue }) => issue?.number === 1,
      );
      await notices.act(first?.id ?? "", headroomActions.startAnyway);
      await setup.look();
      expect(started).toEqual(["1 at needs-work"]);
      expect(await stores.capacity.startedAnyway()).toEqual([]);
      expect((await caps.officeCaps()).daily).toBe(500_000);
      expect(
        (await stores.agents.list(floorId)).find(({ id }) => id === ada.id)
          ?.tokenCaps,
      ).toEqual({ daily: null, monthly: null });
      // The other still waits, once the Agent is free again.
      await setup.finish(1);
      expect(started).toEqual(["1 at needs-work"]);
      expect((await notices.open()).map(({ issue }) => issue?.number)).toEqual([
        2,
      ]);
    },
  ],
  [
    "two issues never claim the same room, one under way is never held, and work finishing makes room",
    async (setup) => {
      const { ada, agents, caps, clock, started } = setup;
      const ben = await agents.add(floorId, { role: "coder" });
      // Room for one large issue each today, and for one and a half a month.
      await caps.setOfficeCaps({ daily: 1_000_000, monthly: 50_000_000 });
      await setup.hand(1, "large");
      await setup.hand(2, "large");
      expect([...started].sort()).toEqual([
        "1 at needs-work",
        "2 at needs-work",
      ]);
      // Issue 1 used all it needed and more, and comes back from review.
      const first = (await setup.work.active()).find(
        ({ issue }) => issue === 1,
      );
      expect([ada.id, ben.id]).toContain(first?.agentId);
      setup.use(first?.agentId ?? "", 1, 990_000);
      await setup.finish(1, "needs-review");
      expect(started.at(-1)).toBe("1 at needs-review");
      await setup.finish(1, "needs-work");
      // Under way, it goes on, though nothing would fit.
      expect(started.at(-1)).toBe("1 at needs-work");

      // The one Agent whose issue is under way has only what that leaves.
      clock.at = Date.parse("2026-12-27T00:01:00.000Z");
      await setup.finish(1);
      const second = (await setup.work.active()).find(
        ({ issue }) => issue === 2,
      );
      await setup.finish(2, "needs-review");
      // Issue 2 is under way at review: its Agent keeps 900,000 for it.
      setup.sizes.set(3, "small");
      await setup.queue.enqueue({
        floorId,
        issue: 3,
        stage: "needs-work",
        agentId: second?.agentId ?? "",
      });
      const other = first?.agentId ?? "";
      const held = await setup.capacity.gate.waiting();
      // Whichever starts it, it is not the Agent without room.
      await setup.look();
      const third = (await setup.work.active()).find(
        ({ issue }) => issue === 3,
      );
      expect(held.map(({ issue }) => issue)).not.toContain(2);
      expect(third).toMatchObject({ status: "running", agentId: other });

      // With only that Agent, a fourth waits until issue 2 is done.
      await setup.hand(4, "small");
      expect(started.at(-1)).toBe("3 at needs-work");
      expect(await setup.capacity.gate.waiting()).toMatchObject([
        {
          issue: 4,
          wait: { lacks: "tokens", estimate: 200_000, left: 100_000 },
        },
      ]);
      await setup.finish(2);
      expect(started.at(-1)).toBe("4 at needs-work");
    },
  ],
  [
    "an issue's own Token Cap must hold its whole estimate, and raising it starts the issue",
    async (setup) => {
      const { caps, started } = setup;
      await caps.setIssueCaps(floorId, 1, { daily: 600_000, monthly: null });
      await setup.hand(1, "large");
      expect(started).toEqual([]);
      expect(await setup.titles()).toEqual([
        "#1 may need 900,000 tokens, more than #1's own daily Token Cap of 600,000, so waiting cannot help",
      ]);
      await caps.setIssueCaps(floorId, 1, { daily: 900_000, monthly: null });
      await setup.look();
      expect(started).toEqual(["1 at needs-work"]);
      expect(await setup.titles()).toEqual([]);
    },
  ],
  [
    "waits when no AI Account can serve its Agent's Model, and with no estimate checks only that",
    async (setup) => {
      const { ada, accounts, caps, started } = setup;
      // Smaller than anything, but no medium issue has finished.
      await caps.setOfficeCaps({ daily: 1000, monthly: 1000 });
      accounts.answer = {
        available: false,
        why: "Every AI Account that can serve this request is rate-limited.",
        until: new Date("2026-12-26T14:30:00Z"),
      };
      await setup.hand(1, "medium");
      expect(started).toEqual([]);
      expect(await setup.titles()).toEqual([
        `#1 waits for headroom: no AI Account can serve ${ada.name}'s Model now. One is expected on 26 Dec at 14:30.`,
      ]);
      accounts.answer = { available: true };
      await setup.look();
      expect(started).toEqual(["1 at needs-work"]);
      expect(await setup.titles()).toEqual([]);
    },
  ],
  [
    "with the Headroom Check off, work starts as before",
    async (setup) => {
      setup.settings.headroomCheck = false;
      setup.accounts.answer = { available: false, why: "None." };
      await setup.caps.setOfficeCaps({ daily: 1000, monthly: 1000 });
      await setup.hand(1, "large");
      expect(setup.started).toEqual(["1 at needs-work"]);
      expect(await setup.titles()).toEqual([]);
    },
  ],
  [
    "Scenario 3, overnight only: at 07:00 a coder finishes, and its review waits until 19:00",
    async (setup) => {
      const { ada, board, clock, floors, started } = setup;
      await floors.updateSettings(floorId, { workHours: overnight });
      clock.at = Date.parse("2026-12-27T06:30:00.000Z");
      await setup.hand(1, "small");
      expect(started).toEqual(["1 at needs-work"]);

      // Past 07:00 it runs on, and what comes after it waits.
      clock.at = Date.parse("2026-12-27T07:05:00.000Z");
      await setup.finish(1, "needs-review");
      await setup.hand(2, "small");
      expect(started).toEqual(["1 at needs-work"]);
      const shown = await board.floorBoard(floorId);
      expect(shown.opens).toEqual({
        at: "2026-12-27T19:00:00.000Z",
        timeZone: "Europe/London",
      });
      expect(shown.issues).toMatchObject([
        {
          issue: 1,
          stage: "needs-review",
          status: "waiting",
          held: { by: "work_hours", opens: "2026-12-27T19:00:00.000Z" },
        },
        { issue: 2, held: { by: "work_hours" } },
      ]);
      expect(
        shown.agents.find(({ agentId }) => agentId === ada.id),
      ).toMatchObject({ offShift: true, capped: false });
      // Waiting for the hours is no Notice's business.
      expect(await setup.titles()).toEqual([]);

      clock.at = Date.parse("2026-12-27T19:00:05.000Z");
      await setup.look();
      expect(started.slice(1).sort()).toEqual([
        "1 at needs-review",
        "2 at needs-work",
      ]);
      expect((await board.floorBoard(floorId)).opens).toBeUndefined();
    },
  ],
  [
    "outside Work Hours no Stage starts, but the Merge Policy still merges",
    async (setup) => {
      const { floors, queue, started } = setup;
      await floors.updateSettings(floorId, { workHours: overnight });
      for (const [issue, stage] of [
        [1, "needs-work"],
        [2, "needs-review"],
        [3, "needs-qa"],
        [4, "needs-docs"],
        [5, "ready-to-merge"],
      ] as const) {
        await queue.enqueue({ floorId, issue, stage });
      }
      await setup.look();
      expect(started).toEqual(["5 at ready-to-merge"]);
      // Turned off, everything that has an Agent starts.
      await floors.updateSettings(floorId, { workHours: null });
      await setup.look();
      expect(started).toContain("1 at needs-work");
      expect(started).toContain("2 at needs-review");
      expect(started).toContain("3 at needs-qa");
    },
  ],
  [
    "Start anyway carries an issue, or a Batch, through every Stage until it ends",
    async (setup) => {
      const { bus, capacity, floors, queue, started, stores } = setup;
      await floors.updateSettings(floorId, { workHours: overnight });
      const { batch } = await stores.batches.create(
        {
          floorId,
          status: "in_progress",
          issues: [2, 3],
          agentId: setup.ada.id,
          createdAt: start,
        },
        {
          draftedBy: "model",
          items: [],
          overlaps: [],
          parallel: [],
          leftOut: [],
          summary: "Two issues.",
        },
      );
      for (const issue of [1, 2, 9]) {
        await setup.hand(issue, "small");
      }
      expect(started).toEqual([]);

      await capacity.gate.startIssue({ floorId, issue: 1 });
      await setup.look();
      expect(started).toEqual(["1 at needs-work"]);
      await setup.finish(1, "needs-review");
      await setup.finish(1, "needs-work");
      expect(started).toEqual([
        "1 at needs-work",
        "1 at needs-review",
        "1 at needs-work",
      ]);
      await setup.finish(1);

      await capacity.gate.startBatch(floorId, batch.id);
      await setup.look();
      expect(started.at(-1)).toBe("2 at needs-work");
      await setup.finish(2, "needs-qa");
      expect(started.at(-1)).toBe("2 at needs-qa");

      // Each ends with its issue, or its Batch; issue 9 waits all along.
      await bus.publish({
        type: "pull_request.merged",
        version: 1,
        floorId,
        issue: 1,
        pullRequest: 11,
        url: "https://github.com/adrianeyre/web-shop/pull/11",
        sha: "a".repeat(40),
        by: "app",
      });
      await bus.publish({
        type: "batch.finished",
        version: 1,
        floorId,
        batchId: batch.id,
        agentId: setup.ada.id,
        agentIds: [],
        issues: [2, 3],
        merged: 2,
        closed: 0,
        blocked: 0,
        notStarted: 0,
        tokens: 0,
      });
      await capacity.gate.idle();
      expect(await stores.capacity.startedAnyway()).toEqual([]);
      await queue.enqueue({ floorId, issue: 1, stage: "needs-work" });
      await setup.look();
      expect(started.at(-1)).toBe("2 at needs-qa");
      expect(started).not.toContain("9 at needs-work");
    },
  ],
];

const run = async (setup: Setup, test: Case[1]) => {
  try {
    await test(setup);
  } finally {
    setup.capacity.gate.stop();
    await setup.queue.stop();
  }
};

describe("capacity, in memory", () => {
  for (const [name, test] of cases) {
    it(name, async () => {
      const stores = memoryStores();
      await run(
        await setUp(
          stores,
          memoryWorkQueueStore(stores.floors),
          createEventBus({ store: memoryEventStore() }),
        ),
        test,
      );
    });
  }
});

describe("capacity, in Postgres 18", () => {
  for (const [name, test] of cases) {
    postgresTest(name, async ({ database }) => {
      await run(
        await setUp(
          databaseStores(database.db),
          databaseWorkQueueStore(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
        test,
      );
    });
  }
});
