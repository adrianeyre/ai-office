import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { spendCapActions, type SpendAmount } from "@ai-office/shared";
import { describe, expect, it, vi } from "vitest";

import type { AgentRecord } from "../agents/store.ts";
import { createFloors } from "../floors/floors.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { createWorkQueue } from "../work/queue.ts";
import { memoryWorkQueueStore } from "../work/store.ts";
import {
  createSpendCaps,
  SpendCapError,
  type SpendCapService,
} from "./spend-caps.ts";
import type { Spending } from "./spend-ledger.ts";

// Spend Caps (Capacity and forecasts PRD, FR-244 to FR-249): the Office's
// and each Floor's, counted in the Office's time zone from what requests
// billed by use cost; one warning and one action Notice per cap and period;
// Agents paused at one, and how they carry on. Every case runs with the
// stores in memory and in Postgres 18. Scenario 5 of the PRD is at the end.

const gbp = (amount: number): SpendAmount => ({ amount, currency: "GBP" });
const priced = "claude-opus-5-5";

interface Setup {
  readonly stores: OfficeStores;
  readonly bus: EventBus;
  readonly notices: Notices;
  readonly caps: SpendCapService;
  readonly clock: { now: Date };
  /** What a US dollar is worth, and the Office's currency and time zone. */
  readonly office: {
    currency: string;
    rate: number | undefined;
    timeZone: string;
  };
  readonly resumed: string[];
  readonly errors: unknown[];
  readonly ada: AgentRecord;
  readonly grace: AgentRecord;
  /** Spends on a request billed by use, by a Floor's work or by no Floor. */
  readonly spend: (
    usd: number,
    floorId?: string | null,
    uncounted?: number,
  ) => void;
  readonly events: () => Promise<OfficeEvent[]>;
  /** Another over the same stores: AI Office started again. */
  readonly restart: () => Promise<SpendCapService>;
}

const running = new Set<SpendCapService>();

async function setUp(stores: OfficeStores, bus: EventBus): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  github.installRepository("adrianeyre/api");
  const floors = createFloors({ store: stores.floors, github, events: bus });
  await floors.add("adrianeyre/web-shop");
  await floors.add("adrianeyre/api");
  const agents = await stores.agents.list("web-shop");
  const ada = agents.find(({ role }) => role === "coder");
  const grace = agents.find(({ role }) => role === "reviewer");
  if (ada === undefined || grace === undefined) {
    throw new Error("web-shop has no coder or no reviewer.");
  }
  // 16:00 in London, in summer time.
  const clock = { now: new Date("2026-10-09T15:00:00.000Z") };
  const office = {
    currency: "GBP",
    rate: 0.8 as number | undefined,
    timeZone: "Europe/London",
  };
  const resumed: string[] = [];
  const errors: unknown[] = [];
  const history: Spending[] = [];
  const notices = createNotices({
    store: stores.notices,
    events: bus,
    now: () => clock.now,
  });
  const make = async () => {
    const caps = createSpendCaps({
      store: stores.spendCaps,
      floors: stores.floors,
      notices,
      events: bus,
      spending: (since) =>
        Promise.resolve(history.filter(({ at }) => at >= since)),
      hasPrice: (model) => model === priced,
      timeZone: () => Promise.resolve(office.timeZone),
      currency: () =>
        Promise.resolve({ currency: office.currency, rate: office.rate }),
      now: () => clock.now,
      sweepMs: 5,
      onResume: (agentId) => resumed.push(agentId),
      onError: (error) => errors.push(error),
    });
    await caps.start();
    running.add(caps);
    return caps;
  };
  const current = { caps: await make() };
  return {
    stores,
    bus,
    notices,
    caps: current.caps,
    clock,
    office,
    resumed,
    errors,
    ada,
    grace,
    spend: (usd, floorId = "web-shop", uncounted = 0) => {
      const spending = { at: clock.now, floorId, usd, uncounted };
      history.push(spending);
      current.caps.record(spending);
    },
    events: async () => (await bus.eventsAfter(0)).map(({ event }) => event),
    restart: async () => {
      current.caps.stop();
      running.delete(current.caps);
      current.caps = await make();
      return current.caps;
    },
  };
}

const none = { daily: null, monthly: null };
const subject = (agent: AgentRecord, issue?: number) => ({
  floorId: agent.floorId,
  agentId: agent.id,
  ...(issue === undefined ? {} : { issue }),
});
const titles = async (notices: Notices) =>
  (await notices.open()).map(({ title }) => title).sort();
const noticeOf = async (notices: Notices, start: string) => {
  const found = (await notices.open()).filter(({ title }) =>
    title.startsWith(start),
  );
  expect(found).toHaveLength(1);
  const [notice] = found;
  if (notice === undefined) {
    throw new Error(`No "${start}" Notice.`);
  }
  return notice;
};
const reachedTitle =
  "Spend Cap reached: The Office's monthly Spend Cap is spent (about £100.80 of £100.00). Only subscriptions serve now";

type Case = [name: string, run: (setup: Setup) => Promise<void>];

const cases: Case[] = [
  [
    "keeps a cap in US dollars at the rate of the day it was set, which a later rate does not move",
    async ({ caps, office, events, restart }) => {
      expect(caps.gate("web-shop")).toBeUndefined();
      const set = await caps.setOffice({
        daily: null,
        monthly: gbp(100),
        unpricedModels: false,
      });
      expect(set.caps).toEqual([
        expect.objectContaining({
          floorId: null,
          period: "monthly",
          amount: 100,
          currency: "GBP",
          limitUsd: 125,
          // The month ends in winter time.
          resetsAt: "2026-11-01T00:00:00.000Z",
        }),
      ]);
      expect(await events()).toContainEqual(
        expect.objectContaining({
          type: "config.changed",
          scope: "office",
          keys: ["spendCaps.monthly"],
          changes: [
            {
              key: "spendCaps.monthly",
              before: null,
              after: { amount: 100, currency: "GBP", limitUsd: 125 },
            },
          ],
        }),
      );

      // The pound doubles: given back as it was, the cap stays.
      office.rate = 0.4;
      const again = await caps.setOffice({
        daily: gbp(10),
        monthly: gbp(100),
        unpricedModels: false,
      });
      expect(
        again.caps.map(({ period, limitUsd }) => [period, limitUsd]),
      ).toEqual([
        ["daily", 25],
        ["monthly", 125],
      ]);
      expect((await (await restart()).view()).caps).toEqual(again.caps);
    },
  ],
  [
    "takes the Office's currency or US dollars, and none while its rate is not known",
    async ({ caps, office }) => {
      await expect(
        caps.setFloor("web-shop", {
          daily: null,
          monthly: { amount: 100, currency: "EUR" },
        }),
      ).rejects.toThrow("Give the Spend Cap in the Office's currency (GBP).");
      office.rate = undefined;
      await expect(
        caps.setFloor("web-shop", {
          daily: { amount: 5, currency: "USD" },
          monthly: gbp(100),
        }),
      ).rejects.toThrow(SpendCapError);
      // Neither was set.
      expect((await caps.view()).caps).toEqual([]);
      const { caps: set } = await caps.setFloor("web-shop", {
        daily: { amount: 5, currency: "USD" },
        monthly: null,
      });
      expect(set).toEqual([
        expect.objectContaining({ floorId: "web-shop", limitUsd: 5 }),
      ]);
      await expect(caps.setFloor("nowhere", none)).rejects.toThrow(
        'There is no Floor "nowhere".',
      );
    },
  ],
  [
    "applies a Floor's cap to its own work and the Office's to everything, the Owner's tools included",
    async ({ caps, spend }) => {
      await caps.setOffice({
        ...none,
        daily: { amount: 10, currency: "USD" },
        unpricedModels: false,
      });
      await caps.setFloor("web-shop", {
        ...none,
        daily: { amount: 4, currency: "USD" },
      });
      spend(3.99, "web-shop");
      expect(caps.reached("web-shop")).toBeUndefined();
      expect(caps.gate("web-shop")?.(priced)).toBeUndefined();
      spend(0.01, "web-shop");
      // The Floor's own is reached: no one else's work stops.
      expect(caps.reached("web-shop")).toEqual({
        floorId: "web-shop",
        period: "daily",
        limitUsd: 4,
        spentUsd: 4,
        resetsAt: new Date("2026-10-09T23:00:00.000Z"),
      });
      expect(caps.gate("web-shop")?.(priced)).toMatchObject({
        kind: "reached",
        message: expect.stringContaining(
          "This Floor reached its daily Spend Cap (US$4.00)",
        ) as unknown,
      });
      expect(caps.reached("api")).toBeUndefined();
      expect(caps.reached(null)).toBeUndefined();
      // The Owner's tools take the Office's to its limit, for every Floor.
      spend(6, null);
      expect(caps.reached("api")).toMatchObject({ floorId: null });
      expect(caps.reached(null)).toMatchObject({ floorId: null });
      expect((await caps.view()).caps).toEqual([
        expect.objectContaining({
          floorId: null,
          spent: { usd: 10, uncounted: 0 },
        }),
        expect.objectContaining({
          floorId: "web-shop",
          spent: { usd: 4, uncounted: 0 },
        }),
      ]);
    },
  ],
  [
    "refuses a Model with no known price while a cap applies, unless the Owner allows it, and shows its use as uncounted",
    async ({ caps, spend, events, restart }) => {
      expect(caps.gate(null)).toBeUndefined();
      await caps.setFloor("web-shop", { ...none, daily: gbp(100) });
      // No cap applies to anyone else's work.
      expect(caps.gate(null)).toBeUndefined();
      expect(caps.gate("api")).toBeUndefined();
      expect(caps.gate("web-shop")?.(priced)).toBeUndefined();
      expect(caps.gate("web-shop")?.("my-own-model")).toEqual({
        kind: "unpriced",
        message:
          "my-own-model has no known price, so AI Office cannot count it against the Spend Cap, and refuses it. Add its price under Model prices in AI Settings, or allow Models with no price under Spend Caps.",
      });
      await caps.setOffice({ ...none, unpricedModels: true });
      expect(await events()).toContainEqual(
        expect.objectContaining({
          type: "config.changed",
          keys: ["spendCaps.unpricedModels"],
        }),
      );
      expect(caps.gate("web-shop")?.("my-own-model")).toBeUndefined();
      spend(0, "web-shop", 1);
      spend(0, "web-shop", 1);
      const view = await caps.view();
      expect(view.unpricedModels).toBe(true);
      expect(view.caps[0]?.spent).toEqual({ usd: 0, uncounted: 2 });
      expect(view.spent.monthly).toEqual({ usd: 0, uncounted: 2 });
      expect((await (await restart()).view()).unpricedModels).toBe(true);
    },
  ],
  [
    "starts again at midnight and on the first of the month, in the Office's time zone, and counts what was spent before a restart",
    async ({ caps, clock, spend, restart, stores }) => {
      clock.now = new Date("2026-10-30T22:59:00.000Z");
      await caps.setOffice({
        daily: { amount: 5, currency: "USD" },
        monthly: { amount: 12, currency: "USD" },
        unpricedModels: false,
      });
      spend(5);
      expect(caps.reached(null)?.period).toBe("daily");
      // 22:59 in London, back on winter time since the 25th: not yet.
      clock.now = new Date("2026-10-30T23:59:59.000Z");
      expect(caps.reached(null)?.period).toBe("daily");
      clock.now = new Date("2026-10-31T00:00:00.000Z");
      expect(caps.reached(null)).toBeUndefined();
      spend(7);
      // Both are reached: the month's lasts the longer.
      const again = await restart();
      expect(again.reached(null)).toMatchObject({
        period: "monthly",
        spentUsd: 12,
        resetsAt: new Date("2026-11-01T00:00:00.000Z"),
      });
      clock.now = new Date("2026-11-01T00:00:00.000Z");
      expect(again.reached(null)).toBeUndefined();
      expect((await again.view()).caps.map(({ spent }) => spent.usd)).toEqual([
        0, 0,
      ]);
      expect(await stores.spendCaps.caps()).toHaveLength(2);
    },
  ],
  [
    "moves its days when the Office's time zone changes",
    async ({ caps, clock, spend, office, bus }) => {
      await caps.setOffice({
        ...none,
        daily: { amount: 5, currency: "USD" },
        unpricedModels: false,
      });
      // 23:30 in London, and 07:30 the next day in Tokyo.
      clock.now = new Date("2026-10-09T22:30:00.000Z");
      spend(5);
      clock.now = new Date("2026-10-09T23:30:00.000Z");
      expect(caps.reached(null)).toBeUndefined();
      office.timeZone = "Asia/Tokyo";
      await bus.publish({
        type: "config.changed",
        version: 1,
        scope: "office",
        keys: ["ownerProfile.timeZone"],
      });
      await vi.waitFor(() => {
        expect(caps.reached(null)).toMatchObject({ spentUsd: 5 });
      });
    },
  ],
  [
    "warns once at 80%, raises one action Notice at 100%, and does so again only in the next period",
    async ({ caps, notices, spend, clock, restart }) => {
      await caps.setOffice({
        ...none,
        monthly: gbp(100),
        unpricedModels: false,
      });
      spend(99.9);
      expect(await titles(notices)).toEqual([]);
      spend(0.1);
      spend(1);
      spend(1);
      await vi.waitFor(async () => {
        expect((await titles(notices)).length).toBe(1);
      });
      expect((await titles(notices))[0]).toMatch(
        /^Spend Cap warning: 8[01]% of The Office's monthly Spend Cap is spent \(about £8\d\.\d\d of £100\.00\)$/,
      );

      spend(24);
      await vi.waitFor(async () => {
        expect(await titles(notices)).toContainEqual(reachedTitle);
      });
      spend(5);
      spend(5);
      const again = await restart();
      again.record({ at: clock.now, floorId: null, usd: 5, uncounted: 0 });
      // Once each, however much more is spent and however often it starts.
      await again.setOffice({
        ...none,
        monthly: gbp(100),
        unpricedModels: true,
      });
      expect(await titles(notices)).toHaveLength(2);
      const reached = await noticeOf(notices, "Spend Cap reached");
      expect(reached).toMatchObject({
        kind: "action",
        floorId: null,
        actions: [
          { id: spendCapActions.raiseCap, label: "Raise cap" },
          { id: spendCapActions.resumeNextMonth, label: "Resume next month" },
        ],
      });

      // The next month's is told of again, in place of the last.
      clock.now = new Date("2026-11-20T12:00:00.000Z");
      again.record({ at: clock.now, floorId: null, usd: 130, uncounted: 0 });
      await vi.waitFor(async () => {
        expect((await noticeOf(notices, "Spend Cap reached")).id).not.toBe(
          reached.id,
        );
      });
    },
  ],
  [
    "names a Floor's cap by its Floor, on its Notice Board",
    async ({ caps, notices, spend }) => {
      await caps.setFloor("web-shop", { ...none, daily: gbp(8) });
      spend(10);
      await vi.waitFor(async () => {
        expect(await notices.open({ floorId: "web-shop" })).toEqual([
          expect.objectContaining({
            title:
              "Spend Cap reached: web-shop's daily Spend Cap is spent (about £8.00 of £8.00). Only subscriptions serve now",
            actions: [
              { id: spendCapActions.raiseCap, label: "Raise cap" },
              { id: spendCapActions.resumeTomorrow, label: "Resume tomorrow" },
            ],
          }),
        ]);
      });
    },
  ],
  [
    "pauses an Agent whose call was refused, and Raise cap lets every one paused at it carry on",
    async ({ caps, notices, spend, ada, grace, events, resumed, restart }) => {
      // A call that is let through meanwhile pauses no one.
      await caps.refused(subject(ada, 4));
      expect(caps.isPaused(ada.id)).toBe(false);

      await caps.setOffice({
        ...none,
        monthly: gbp(100),
        unpricedModels: false,
      });
      spend(126);
      await caps.refused(subject(ada, 4));
      await caps.refused(subject(ada, 4));
      await caps.refused(subject(grace));
      expect(caps.isPaused(ada.id)).toBe(true);
      expect(caps.pausedAgents()).toEqual([ada.id, grace.id]);
      expect(
        (await events()).filter(
          (event) =>
            event.type === "agent.status_changed" && event.agentId === ada.id,
        ),
      ).toEqual([
        expect.objectContaining({
          status: "capped",
          issue: 4,
          reason: "Paused at the Office's monthly Spend Cap",
        }),
      ]);
      expect((await caps.view()).caps[0]?.pausedAgents).toBe(2);

      // The pauses outlast a restart.
      const again = await restart();
      expect([...again.pausedAgents()].sort()).toEqual(
        [ada.id, grace.id].sort(),
      );
      const notice = await noticeOf(notices, "Spend Cap reached");
      await notices.act(notice.id, spendCapActions.raiseCap);
      expect(again.pausedAgents()).toEqual([]);
      expect([...resumed].sort()).toEqual([ada.id, grace.id].sort());
      expect(again.reached("web-shop")).toBeUndefined();
      // 126 of 125 US dollars: raised to that and a cap's worth more.
      expect((await again.view()).caps[0]).toMatchObject({
        amount: 200.8,
        currency: "GBP",
        limitUsd: 251,
      });
      expect(await events()).toContainEqual(
        expect.objectContaining({
          type: "config.changed",
          keys: ["spendCaps.monthly"],
          changes: [
            {
              key: "spendCaps.monthly",
              before: { amount: 100, currency: "GBP", limitUsd: 125 },
              after: { amount: 200.8, currency: "GBP", limitUsd: 251 },
            },
          ],
        }),
      );
      expect((await events()).at(-1)).toMatchObject({
        type: "notice.acted_on",
      });
    },
  ],
  [
    "resumes tomorrow by itself once the Owner chose to, Agents paused after that included",
    async ({ caps, notices, spend, ada, grace, clock, resumed, restart }) => {
      await caps.setOffice({ ...none, daily: gbp(8), unpricedModels: false });
      spend(10);
      await caps.refused(subject(ada));
      const notice = await noticeOf(notices, "Spend Cap reached");
      await notices.act(notice.id, spendCapActions.resumeTomorrow);
      expect(caps.isPaused(ada.id)).toBe(true);
      // After a restart the Notice still says what the Owner chose.
      const again = await restart();
      await again.refused(subject(grace));
      expect(again.pausedAgents()).toHaveLength(2);
      expect(await titles(notices)).toEqual([]);
      clock.now = new Date("2026-10-09T22:59:59.000Z");
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(resumed).toEqual([]);
      clock.now = new Date("2026-10-09T23:00:00.000Z");
      await vi.waitFor(() => {
        expect([...resumed].sort()).toEqual([ada.id, grace.id].sort());
      });
      expect(again.pausedAgents()).toEqual([]);
    },
  ],
  [
    "waits for the Owner to choose, past the reset; a dismissed Notice leaves the Agents to the reset",
    async ({ caps, notices, spend, ada, clock }) => {
      await caps.setOffice({ ...none, daily: gbp(8), unpricedModels: false });
      spend(10);
      await caps.refused(subject(ada));
      clock.now = new Date("2026-10-10T09:00:00.000Z");
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(caps.isPaused(ada.id)).toBe(true);
      await notices.dismiss((await noticeOf(notices, "Spend Cap reached")).id);
      await vi.waitFor(() => {
        expect(caps.isPaused(ada.id)).toBe(false);
      });
    },
  ],
  [
    "keeps an Agent paused while another cap is reached, at the one that lasts longer",
    async ({ caps, notices, spend, ada, events }) => {
      await caps.setOffice({
        ...none,
        monthly: gbp(16),
        unpricedModels: false,
      });
      await caps.setFloor("web-shop", { ...none, daily: gbp(8) });
      spend(10);
      await caps.refused(subject(ada));
      spend(10);
      await vi.waitFor(async () => {
        expect(await notices.open()).toHaveLength(2);
      });
      const floors = await noticeOf(
        notices,
        "Spend Cap reached: web-shop's daily",
      );
      await notices.act(floors.id, spendCapActions.raiseCap);
      expect(caps.isPaused(ada.id)).toBe(true);
      expect(
        (await events())
          .filter(({ type }) => type === "agent.status_changed")
          .at(-1),
      ).toMatchObject({
        reason: "Paused at the Office's monthly Spend Cap",
      });
      const office = await noticeOf(notices, "Spend Cap reached: The Office's");
      await notices.act(office.id, spendCapActions.raiseCap);
      expect(caps.isPaused(ada.id)).toBe(false);
    },
  ],
  [
    "lets Agents carry on when the cap is raised or removed in settings, or by an import, and closes its Notice",
    async ({ caps, notices, spend, ada, stores, bus, clock }) => {
      const reach = async () => {
        await caps.setOffice({ ...none, daily: gbp(8), unpricedModels: false });
        await caps.refused(subject(ada));
        expect(caps.isPaused(ada.id)).toBe(true);
        return noticeOf(notices, "Spend Cap reached");
      };
      spend(10);
      await reach();
      await caps.setOffice({ ...none, daily: gbp(80), unpricedModels: false });
      expect(caps.isPaused(ada.id)).toBe(false);
      expect(await notices.open()).toEqual([]);

      await reach();
      await caps.setOffice({ ...none, unpricedModels: false });
      expect(caps.isPaused(ada.id)).toBe(false);
      expect(caps.gate(null)).toBeUndefined();

      const notice = await reach();
      await stores.spendCaps.putCap({
        floorId: null,
        period: "daily",
        amount: 80,
        currency: "GBP",
        limitUsd: 100,
        setAt: clock.now,
        warnedPeriod: null,
        reachedPeriod: null,
        noticeId: null,
      });
      await bus.publish({
        type: "config.changed",
        version: 1,
        scope: "office",
        keys: ["spendCaps.daily"],
      });
      await vi.waitFor(() => {
        expect(caps.isPaused(ada.id)).toBe(false);
      });
      // Its old Notice is out of date.
      await expect(
        notices.act(notice.id, spendCapActions.raiseCap),
      ).rejects.toThrow("changed or removed since");
    },
  ],
];

describe("Spend Caps, kept in memory", () => {
  for (const [name, run] of cases) {
    it(name, async () => {
      const setup = await setUp(
        memoryStores(),
        createEventBus({ store: memoryEventStore() }),
      );
      try {
        await run(setup);
        expect(setup.errors).toEqual([]);
      } finally {
        stopAll();
      }
    });
  }
});

describe("Spend Caps, kept in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, async ({ database }) => {
      const setup = await setUp(
        databaseStores(database.db),
        createEventBus({ store: databaseEventStore(database.db) }),
      );
      try {
        await run(setup);
        expect(setup.errors).toEqual([]);
      } finally {
        stopAll();
      }
    });
  }
});

function stopAll(): void {
  for (const caps of running) {
    caps.stop();
  }
  running.clear();
}

describe("Spend Caps that cannot be read", () => {
  it("refuse everything billed by use until they are, then count from what is stored", async () => {
    const { stores, bus, notices, caps } = await setUp(
      memoryStores(),
      createEventBus({ store: memoryEventStore() }),
    );
    await caps.setOffice({ ...none, daily: gbp(8), unpricedModels: false });
    caps.stop();
    let down = true;
    const again = createSpendCaps({
      store: stores.spendCaps,
      floors: stores.floors,
      notices,
      events: bus,
      spending: (since) =>
        down
          ? Promise.reject(new Error("The database is down."))
          : Promise.resolve([
              { at: since, floorId: null, usd: 5, uncounted: 0 },
            ]),
      hasPrice: () => true,
      timeZone: () => Promise.resolve("Europe/London"),
      currency: () => Promise.resolve({ currency: "GBP", rate: 0.8 }),
      sweepMs: 5,
    });
    running.add(again);
    try {
      await expect(again.start()).rejects.toThrow("The database is down.");
      expect(again.gate(null)?.(priced)?.kind).toBe("unread");
      down = false;
      // Tried again by itself.
      await vi.waitFor(() => {
        expect(again.gate(null)?.(priced)).toBeUndefined();
      });
      expect((await again.view()).caps).toHaveLength(1);
    } finally {
      stopAll();
    }
  });
});

describe("the Capacity and forecasts PRD §5 scenario 5: a monthly limit", () => {
  it("warns at £80, refuses API keys at £100 while subscriptions carry on, and works on once the cap is raised", async () => {
    const setup = await setUp(
      memoryStores(),
      createEventBus({ store: memoryEventStore() }),
    );
    const { caps, notices, stores, bus, spend, ada, resumed } = setup;
    await caps.setOffice({ ...none, monthly: gbp(100), unpricedModels: false });
    // Each issue's work makes calls of £20 until the AI Gateway, which asks
    // the gate as the real one does, refuses it: 5 calls an issue.
    const accounts = { apiKey: true, subscription: false };
    const served: string[] = [];
    const queue = createWorkQueue({
      store: memoryWorkQueueStore(stores.floors),
      agents: stores.agents,
      events: bus,
      limit: () => Promise.resolve(1),
      pausedAgents: () => caps.pausedAgents(),
      execute: async (work) => {
        for (let call = 0; call < 5; call += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          const refusal = caps.gate(work.floorId)?.(priced);
          if (refusal === undefined) {
            served.push(`#${String(work.issue)} API key`);
            spend(25, work.floorId);
          } else if (accounts.subscription) {
            served.push(`#${String(work.issue)} subscription`);
          } else {
            await caps.refused({
              floorId: work.floorId,
              agentId: work.agentId ?? "",
              issue: work.issue,
            });
            return "requeued";
          }
        }
        return "finished";
      },
    });
    const work = (issue: number) =>
      queue.enqueue({ floorId: "web-shop", issue, stage: "needs-work" });
    try {
      await queue.start();
      // £80: the Owner is warned.
      spend(75, null);
      expect(await notices.open()).toEqual([]);
      await work(1);
      await vi.waitFor(async () => {
        expect(await titles(notices)).toEqual([
          expect.stringContaining(
            "Spend Cap reached: The Office's monthly Spend Cap is spent (about £100.00 of £100.00)",
          ),
          expect.stringContaining("Spend Cap warning: 80%"),
        ]);
      });
      await queue.idle();
      // £100: the API key is refused, so the Agent stops and is paused.
      expect(served).toEqual(["#1 API key", "#1 API key"]);
      expect(caps.isPaused(ada.id)).toBe(true);

      // Raise cap: the paused Agent finishes its issue.
      const notice = await noticeOf(notices, "Spend Cap reached");
      await notices.act(notice.id, spendCapActions.raiseCap);
      queue.wake();
      await vi.waitFor(() => {
        expect(served).toHaveLength(7);
      });
      await queue.idle();
      expect(resumed).toEqual([ada.id]);

      // At the raised cap a subscription carries on for the next issue.
      accounts.subscription = true;
      await work(2);
      await vi.waitFor(() => {
        expect(
          served.filter((each) => each === "#2 subscription"),
        ).not.toHaveLength(0);
      });
      await queue.idle();
      expect(caps.isPaused(ada.id)).toBe(false);
      const view = await caps.view();
      expect(view.caps[0]).toMatchObject({ amount: 200, spent: { usd: 250 } });
    } finally {
      await queue.stop();
      stopAll();
    }
  });
});
