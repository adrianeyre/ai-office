import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import type { Setup } from "@ai-office/shared";
import { expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import type { AttemptRecord, CheckRecord, UseRecord } from "./store.ts";

// Where Coder Trials are kept, in memory and in Postgres alike.

const at = (day: number) => new Date(Date.UTC(2026, 11, day));
const setup: Setup = {
  aiProvider: "Claude",
  model: "claude-haiku-5-5",
  instructions: "Be brief.",
  skills: ["tests"],
};
const check = (issue: number, qualifies = true): CheckRecord => ({
  issue,
  key: "k",
  startSha: "a",
  headSha: "b",
  title: `Part ${String(issue)}`,
  url: "https://github.com/x",
  size: issue % 2 === 0 ? "small" : null,
  pullRequest: issue + 1,
  mergedAt: at(issue),
  qualifies,
  reason: qualifies ? "" : "No tests.",
  checkedAt: at(20),
});
const attempt = (
  issue: number,
  number: number,
  passed: boolean,
): AttemptRecord => ({
  issue,
  setup: number,
  title: `Part ${String(issue)}`,
  size: "small",
  passed,
  unfair: false,
  tokens: 5_000_000_000,
  cost: number === 0 ? 0.5 : null,
  milliseconds: 1000,
  diff: "+one",
  output: "out",
});

async function keepsTrials(stores: OfficeStores): Promise<void> {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  await createFloors({
    store: stores.floors,
    github,
    events: createEventBus({ store: memoryEventStore() }),
  }).add("adrianeyre/web-shop");
  const store = stores.coderTrials;

  await store.keepChecks("web-shop", [check(1), check(3, false), check(2)]);
  expect((await store.checks("web-shop")).map(({ issue }) => issue)).toEqual([
    3, 2, 1,
  ]);
  await store.keepChecks("web-shop", [check(2)]);
  expect(await store.checks("web-shop")).toEqual([check(2)]);

  const given = {
    floorId: "web-shop",
    agentId: "ada",
    agentName: "Ada",
    setups: [setup, { ...setup, skills: null }],
    issues: [1, 2, 3, 4, 5],
    tokenLimit: 2_000_000,
    startedAt: at(21),
  };
  const trial = await store.start(given);
  if (trial === undefined) {
    throw new Error("The trial starts.");
  }
  expect(trial).toMatchObject({ ...given, status: "running", leftOut: [] });
  // One at a time on a Floor, and a running one is not deleted.
  expect(await store.start(given)).toBeUndefined();
  expect(await store.delete("web-shop", trial.id)).toBe(false);
  expect(await store.running()).toEqual([trial]);

  await store.recordAttempts(
    trial.id,
    [attempt(1, 0, true), attempt(1, 1, false)],
    10_000,
  );
  await store.leaveOut(trial.id, { issue: 2, reason: "It broke." }, 11_000);
  await store.leaveOut(trial.id, { issue: 3, reason: 'So "did" it.' }, 12_000);
  expect(await store.get("web-shop", trial.id)).toMatchObject({
    tokensUsed: 12_000,
    leftOut: [
      { issue: 2, reason: "It broke." },
      { issue: 3, reason: 'So "did" it.' },
    ],
  });
  expect(await store.markUnfair(trial.id, 1, 0, true)).toBe(false);
  expect(await store.markUnfair(trial.id, 1, 1, true)).toBe(true);
  expect(await store.attempts(trial.id)).toEqual([
    attempt(1, 0, true),
    { ...attempt(1, 1, false), unfair: true },
  ]);

  const end = {
    status: "finished",
    reason: "",
    tokensUsed: 12_000,
    endedAt: at(22),
  } as const;
  expect(await store.end(trial.id, end)).toMatchObject(end);
  expect(await store.end(trial.id, end)).toBeUndefined();
  const use: UseRecord = {
    setup: 1,
    sizes: ["small"],
    usedAt: at(23).toISOString(),
    putBackAt: null,
    before: { setups: {} },
    after: { setups: { small: setup } },
  };
  await store.setUse(trial.id, use);
  expect((await store.trials("web-shop"))[0]).toMatchObject({ use });
  expect(await store.delete("web-shop", trial.id)).toBe(true);
  expect(await store.trials("web-shop")).toEqual([]);
  expect(await store.attempts(trial.id)).toEqual([]);
}

it("keeps Coder Trials in memory", () => keepsTrials(memoryStores()));

postgresTest("keeps Coder Trials in Postgres", ({ database }) =>
  keepsTrials(databaseStores(database.db)),
);
