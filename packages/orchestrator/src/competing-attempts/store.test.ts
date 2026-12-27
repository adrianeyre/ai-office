import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import type { AttemptRecord } from "./store.ts";
import { createCompetitionViews } from "./views.ts";

// Where Competing Attempts are kept (its PRD, FR-645), in memory and in the
// database alike; and the Floor's own setting (FR-637).

const webShop = "adrianeyre/web-shop";
const at = new Date("2026-12-27T09:00:00.000Z");
const later = new Date("2026-12-27T10:00:00.000Z");

const started = (issue: number, startedAt = at) => ({
  floorId: "web-shop",
  issue,
  issueTitle: "Add a basket",
  issueUrl: `https://github.com/${webShop}/issues/${String(issue)}`,
  size: "large" as const,
  agentId: "agt_coder",
  startedAt,
});

const attempt = (
  letter: AttemptRecord["letter"],
  changes: Partial<AttemptRecord> = {},
): AttemptRecord => ({
  letter,
  aiProvider: "Claude",
  model: `model-${letter}`,
  status: "finished",
  tests: "passed",
  failingTests: 0,
  changedLines: 12,
  tokens: 5000,
  cost: 0.25,
  chosen: false,
  problem: "",
  diff: "+basket",
  testOutput: "ok",
  ...changes,
});

const end = {
  chosenBy: "reviewer",
  reviewer: "Grace",
  reason: "A is simpler.",
  choosingTokens: 100,
  choosingCost: 0.01,
  endedAt: later,
} as const;

type Case = [name: string, run: (stores: OfficeStores) => Promise<void>];

const cases: Case[] = [
  [
    "keeps each attempt as it goes, the one that carried on, and what they cost together",
    async (stores) => {
      const store = stores.competitions;
      const id = await store.start(started(4));
      await store.saveAttempt(id, attempt("B", { status: "running" }));
      await store.saveAttempt(id, attempt("A"));
      await store.saveAttempt(id, attempt("B", { tokens: 7000 }));
      expect(await store.running()).toEqual([id]);
      expect(await store.decided("web-shop", 4)).toBeUndefined();
      await store.end(id, { ...end, status: "chosen", chosen: "A" });
      expect(await store.running()).toEqual([]);
      const { choosingTokens, choosingCost, endedAt, ...rest } = end;
      expect(await store.decided("web-shop", 4)).toEqual({
        ...started(4),
        ...rest,
        choosingTokens,
        choosingCost,
        endedAt,
        id,
        status: "chosen",
        attempts: [
          attempt("A", { chosen: true }),
          attempt("B", { tokens: 7000 }),
        ],
      });

      const views = createCompetitionViews({
        store,
        floors: stores.floors,
        choices: () => Promise.resolve([]),
      });
      const [shown] = (await views.list("web-shop")).competitions;
      expect(shown).toMatchObject({ tokens: 12_100 });
      expect(shown?.cost).toBeCloseTo(0.51);
      expect(shown?.attempts[0]).not.toHaveProperty("diff");
      expect((await views.get("web-shop", id))?.attempts[0]).toMatchObject({
        diff: "+basket",
        testOutput: "ok",
      });
      expect(await views.get("web-shop", id + 1)).toBeUndefined();
      await expect(views.list("elsewhere")).rejects.toThrow("no Floor");
    },
  ],
  [
    "throws away the attempts of one cut short, which decided nothing",
    async (stores) => {
      const store = stores.competitions;
      const id = await store.start(started(4));
      await store.saveAttempt(id, attempt("A"));
      await store.interrupt(id, later);
      expect(await store.get("web-shop", id)).toMatchObject({
        status: "interrupted",
        endedAt: later,
        attempts: [],
      });
      expect(await store.decided("web-shop", 4)).toBeUndefined();
    },
  ],
  [
    "lists a Floor's newest first, and forgets those begun before a time",
    async (stores) => {
      const store = stores.competitions;
      const old = await store.start(started(4));
      await store.saveAttempt(old, attempt("A"));
      const recent = await store.start(started(5, later));
      expect((await store.list("web-shop", 10)).map(({ id }) => id)).toEqual([
        recent,
        old,
      ]);
      expect(await store.list("web-shop", 1)).toHaveLength(1);
      expect(await store.deleteBefore(later)).toBe(1);
      expect((await store.list("web-shop", 10)).map(({ id }) => id)).toEqual([
        recent,
      ]);
    },
  ],
  [
    "keeps the Floor's setting, off on a new Floor",
    async (stores) => {
      expect((await stores.floors.get("web-shop"))?.competingAttempts).toEqual({
        mode: "off",
        attempts: 2,
        models: [],
      });
      const competingAttempts = {
        mode: "large" as const,
        attempts: 2,
        models: [
          { aiProvider: "Claude", model: "one" },
          { aiProvider: "ChatGPT", model: "two" },
        ],
      };
      await stores.floors.update("web-shop", { competingAttempts });
      expect((await stores.floors.get("web-shop"))?.competingAttempts).toEqual(
        competingAttempts,
      );
    },
  ],
];

const withFloor = async (stores: OfficeStores): Promise<OfficeStores> => {
  const github = createFakeGitHub();
  github.installRepository(webShop);
  const events = createEventBus({ store: memoryEventStore() });
  await createFloors({ store: stores.floors, github, events }).add(webShop);
  return stores;
};

describe("Competing Attempts, kept in memory", () => {
  for (const [name, run] of cases) {
    it(name, async () => run(await withFloor(memoryStores())));
  }
});

describe("Competing Attempts, kept in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, async ({ database }) =>
      run(await withFloor(databaseStores(database.db))),
    );
  }
});
