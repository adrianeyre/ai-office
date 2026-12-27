import { randomUUID } from "node:crypto";

import { postgresTest } from "@ai-office/db/testing";
import { describe, expect, it } from "vitest";

import {
  databaseRunnerStore,
  memoryRunnerStore,
  type RunnerRecord,
  type RunnerStore,
} from "./store.ts";

const now = new Date("2026-12-27T10:00:00.000Z");
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

const runner = (name: string): RunnerRecord => ({
  id: randomUUID(),
  name,
  keyHash: `hash of ${name}`,
  capacity: 2,
  enrolledAt: now,
  lastSeenAt: null,
  online: false,
});

const code = (codeHash: string, expiresAt = later(15)) => ({
  codeHash,
  name: codeHash,
  capacity: 2,
  expiresAt,
});

async function codesWorkOnce(store: RunnerStore): Promise<void> {
  expect(await store.addCode(code("a"), 2, now)).toBe(true);
  expect(await store.addCode(code("b", later(1)), 2, now)).toBe(true);
  expect(await store.addCode(code("c"), 2, now)).toBe(false);
  // Of many asking at once, one gets it.
  const asked = await Promise.all(
    Array.from({ length: 5 }, () => store.takeCode("a", now)),
  );
  expect(asked.filter((found) => found !== undefined)).toEqual([code("a")]);
  expect(await store.takeCode("never", now)).toBeUndefined();
  // At the moment it expires, it has.
  expect(await store.takeCode("b", later(1))).toBeUndefined();
  // Expired ones take no room.
  expect(await store.addCode(code("d"), 1, later(2))).toBe(true);
}

async function keepsRunnersAndLeases(store: RunnerStore): Promise<void> {
  const loft = runner("loft");
  expect(await store.add(loft)).toBe(true);
  expect(await store.add({ ...runner("loft"), keyHash: "other" })).toBe(false);
  expect(await store.byKey("hash of loft")).toEqual(loft);
  expect(
    await store.change(loft.id, { capacity: 4, online: true }),
  ).toMatchObject({ capacity: 4, online: true });
  expect(await store.change(randomUUID(), { capacity: 1 })).toBeUndefined();

  const lease = {
    runnerId: loft.id,
    floorId: "web-shop",
    issue: 1,
    agentId: "ada",
    stage: "work" as const,
    startedAt: now,
  };
  const first = await store.startLease(lease);
  expect(await store.endLease(first, "lost", now)).toBe(true);
  // It ends once, however late the Runner says it finished.
  expect(await store.endLease(first, "finished", now)).toBe(false);
  const second = await store.startLease(lease);
  expect(second).toBeGreaterThan(first);
  await store.endAllLeases(now);
  expect(await store.endLease(second, "finished", now)).toBe(false);

  expect(await store.remove(loft.id)).toBe(true);
  expect(await store.remove(loft.id)).toBe(false);
  expect(await store.byKey("hash of loft")).toBeUndefined();
  expect(await store.list()).toEqual([]);
  // A number is never given again, even once its Runner has gone.
  await store.add({ ...loft, name: "attic" });
  expect(await store.startLease(lease)).toBeGreaterThan(second);
}

describe("where Runners are kept", () => {
  it("gives a code once, in memory", () => codesWorkOnce(memoryRunnerStore()));
  it("keeps Runners and their leases, in memory", () =>
    keepsRunnersAndLeases(memoryRunnerStore()));
  postgresTest("gives a code once, in Postgres 18", ({ database }) =>
    codesWorkOnce(databaseRunnerStore(database.db)),
  );
  postgresTest(
    "keeps Runners and their leases, in Postgres 18",
    ({ database }) => keepsRunnersAndLeases(databaseRunnerStore(database.db)),
  );
});
