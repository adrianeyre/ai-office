import { randomUUID } from "node:crypto";

import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import type { NewProductRecord } from "../new-products/store.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { staleClaimMs } from "./store.ts";

// What the Manager Screen and New Products keep, in memory and in Postgres:
// a start's id is claimed once, a message has one chosen Next Step, and a
// repository has one New Product at a time.

const at = new Date("2026-12-20T10:00:00.000Z");
const later = (ms: number) => new Date(at.getTime() + ms);

type Case = [name: string, run: (stores: OfficeStores) => Promise<void>];

const withFloor = async (stores: OfficeStores): Promise<string> => {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const events = createEventBus({ store: memoryEventStore() });
  return (
    await createFloors({ store: stores.floors, github, events }).add(
      "adrianeyre/web-shop",
    )
  ).id;
};

const withMessage = async (
  stores: OfficeStores,
  floorId: string,
): Promise<number> =>
  (
    await stores.managerChat.append({
      floorId,
      kind: "owner",
      text: "complete issues 3",
      command: null,
      replyTo: null,
      agentId: null,
      model: null,
      createdAt: at,
    })
  ).id;

const cases: Case[] = [
  [
    "claims a start's id once, however many press Start at once, until it is given back",
    async (stores) => {
      const floorId = await withFloor(stores);
      const start = {
        id: randomUUID(),
        floorId,
        choice: "existing",
        command: "complete issues 3",
        createdAt: at,
      } as const;
      const store = stores.managerScreen;
      expect(
        (
          await Promise.all([store.claim(start), store.claim(start)])
        ).toSorted(),
      ).toEqual([false, true]);
      await store.release(start.id);
      expect(await store.claim(start)).toBe(true);
      expect(await store.start(start.id)).toMatchObject({ messageId: null });
    },
  ],
  [
    "lets a claim that started nothing be claimed again once stale, but never one that started",
    async (stores) => {
      const floorId = await withFloor(stores);
      const id = randomUUID();
      const start = { id, floorId, choice: "build", command: null } as const;
      const store = stores.managerScreen;
      expect(await store.claim({ ...start, createdAt: at })).toBe(true);
      expect(
        await store.claim({ ...start, createdAt: later(staleClaimMs - 1) }),
      ).toBe(false);
      expect(
        await store.claim({ ...start, createdAt: later(staleClaimMs + 1) }),
      ).toBe(true);
      const messageId = await withMessage(stores, floorId);
      await store.started(id, messageId);
      expect(
        await store.claim({ ...start, createdAt: later(staleClaimMs * 9) }),
      ).toBe(false);
      expect(await store.startsOf([messageId])).toMatchObject([
        { id, choice: "build", messageId },
      ]);
      expect(await store.startsOf([])).toEqual([]);
    },
  ],
  [
    "keeps one Next Step on a message, until it could not be done",
    async (stores) => {
      const floorId = await withFloor(stores);
      const messageId = await withMessage(stores, floorId);
      const chosen = {
        messageId,
        step: "approve_plan",
        label: "Approve and start",
        command: null,
        chosenAt: at,
      } as const;
      const store = stores.managerScreen;
      expect(await store.choose(chosen)).toBe(true);
      expect(await store.choose({ ...chosen, step: "open_plan" })).toBe(false);
      expect(await store.chosen([messageId])).toEqual([chosen]);
      await store.unchoose(messageId);
      expect(await store.chosen([messageId])).toEqual([]);
      expect(await store.choose(chosen)).toBe(true);
    },
  ],
  [
    "keeps one New Product for a repository, whatever its case, until it is removed",
    async (stores) => {
      const startedOn = await withFloor(stores);
      const store = stores.newProducts;
      const product: NewProductRecord = {
        id: randomUUID(),
        startedOn,
        name: "recipe-box",
        idea: "Recipes",
        kind: "web-app",
        repository: "adrianeyre/recipe-box",
        step: "repository",
        floorId: null,
        sessionId: null,
        pullRequest: null,
        createdAt: at,
        readyAt: null,
        removedAt: null,
      };
      expect(await store.create(product)).toBe("created");
      expect(await store.create(product)).toBe("exists");
      const other = {
        ...product,
        id: randomUUID(),
        repository: "AdrianEyre/Recipe-Box",
      };
      expect(await store.create(other)).toBe("taken");
      const merging = {
        ...product,
        step: "merge",
        floorId: startedOn,
        pullRequest: 1,
      } as const;
      await store.save(merging);
      expect(await store.unfinished()).toEqual([merging]);
      expect(await store.ofFloor(startedOn)).toEqual(merging);
      await store.save({ ...merging, removedAt: later(1) });
      expect(await store.unfinished()).toEqual([]);
      expect(await store.ofFloor(startedOn)).toBeUndefined();
      expect(await store.create(other)).toBe("created");
      await store.save({ ...other, step: "ready", readyAt: later(2) });
      expect(await store.unfinished()).toEqual([]);
    },
  ],
];

describe("the Manager Screen's stores, in memory", () => {
  for (const [name, run] of cases) {
    it(name, () => run(memoryStores()));
  }
});

describe("the Manager Screen's stores, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, ({ database }) => run(databaseStores(database.db)));
  }
});
