import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { noBriefOutputTotals } from "@ai-office/shared";
import { expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";

// What Brief Output saved each Floor (its PRD, FR-786), kept as totals.

async function keepsTotals(stores: OfficeStores): Promise<void> {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  github.installRepository("adrianeyre/blog");
  const floors = createFloors({
    store: stores.floors,
    github,
    events: createEventBus({ store: memoryEventStore() }),
  });
  await floors.add("adrianeyre/web-shop");
  await floors.add("adrianeyre/blog");
  const { briefOutput } = stores;
  expect(await briefOutput.totals("web-shop")).toEqual(noBriefOutputTotals);
  const uses = { shortened: 2, tokensSaved: 5_000, opened: 1, runAgain: 0 };
  const first = new Date("2026-12-28T10:00:00.000Z");
  await briefOutput.add("web-shop", uses, first);
  await briefOutput.add(
    "web-shop",
    { ...uses, runAgain: 3 },
    new Date("2026-12-29T10:00:00.000Z"),
  );
  expect(await briefOutput.totals("web-shop")).toEqual({
    shortened: 4,
    tokensSaved: 10_000,
    opened: 2,
    runAgain: 3,
    since: first.toISOString(),
  });
  expect(await briefOutput.totals("blog")).toEqual(noBriefOutputTotals);
}

it("keeps each Floor's totals in memory", async () => {
  await keepsTotals(memoryStores());
});
postgresTest("keeps each Floor's totals in Postgres", ({ database }) =>
  keepsTotals(databaseStores(database.db)),
);
