import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";

// Where Owner Comments are remembered (ADR 0022): each claimed once, by
// Floor, kind and id, however many ask at once; and each Floor's last poll.

const webShop = "adrianeyre/web-shop";

type Case = [name: string, run: (stores: OfficeStores) => Promise<void>];

const withFloor = async (stores: OfficeStores): Promise<string> => {
  const github = createFakeGitHub();
  github.installRepository(webShop);
  const events = createEventBus({ store: memoryEventStore() });
  return (
    await createFloors({ store: stores.floors, github, events }).add(webShop)
  ).id;
};

const cases: Case[] = [
  [
    "claims a comment once, by its kind and id, however many ask at once",
    async (stores) => {
      const floorId = await withFloor(stores);
      const at = new Date("2026-12-15T09:00:00.000Z");
      // GitHub's ids outgrow an integer.
      const claim = {
        floorId,
        kind: "comment",
        commentId: 3_456_789_012,
        issue: 4,
      } as const;
      expect(
        await Promise.all([
          stores.ownerComments.claim(claim, at),
          stores.ownerComments.claim(claim, at),
        ]),
      ).toEqual(expect.arrayContaining([true, false]));
      expect(await stores.ownerComments.claim(claim, at)).toBe(false);
      // A review numbered the same is another comment.
      expect(
        await stores.ownerComments.claim({ ...claim, kind: "review" }, at),
      ).toBe(true);
    },
  ],
  [
    "keeps when each Floor was last polled",
    async (stores) => {
      const floorId = await withFloor(stores);
      expect(await stores.ownerComments.polledAt(floorId)).toBeUndefined();
      const first = new Date("2026-12-15T09:00:00.000Z");
      const second = new Date("2026-12-15T09:01:00.000Z");
      await stores.ownerComments.setPolledAt(floorId, first);
      expect(await stores.ownerComments.polledAt(floorId)).toEqual(first);
      await stores.ownerComments.setPolledAt(floorId, second);
      expect(await stores.ownerComments.polledAt(floorId)).toEqual(second);
    },
  ],
];

describe("Owner Comments, kept in memory", () => {
  for (const [name, run] of cases) {
    it(name, () => run(memoryStores()));
  }
});

describe("Owner Comments, kept in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, ({ database }) => run(databaseStores(database.db)));
  }
});
