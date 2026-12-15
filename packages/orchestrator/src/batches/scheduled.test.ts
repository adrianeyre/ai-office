import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import type { NewBatch, PlanContent } from "./store.ts";

// Scheduled work (Steering work in flight PRD, FR-175): an issue's work is
// scheduled while the issue is in a started Batch a Recurring Goal's run
// proposed, even once the Owner approved its Plan, and in no open Batch of
// the Owner's. Every case runs with the store in memory and in Postgres 18.

const at = (minute: number) =>
  new Date(`2026-11-30T09:${String(minute).padStart(2, "0")}:00.000Z`);

const plan = (issues: readonly number[]): PlanContent => ({
  draftedBy: "rules",
  summary: "One at a time.",
  items: issues.map((issue) => ({
    issue,
    title: `Issue ${String(issue)}`,
    dependsOn: [],
    files: [],
    agentId: null,
    note: "",
  })),
  overlaps: [],
  parallel: [],
  leftOut: [],
});

async function run(stores: OfficeStores, bus: EventBus): Promise<void> {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  await createFloors({ store: stores.floors, github, events: bus }).add(
    "adrianeyre/web-shop",
  );
  const [manager] = (await stores.agents.list("web-shop")).filter(
    ({ role }) => role === "manager",
  );
  const message = (text: string) =>
    stores.managerChat.append({
      floorId: "web-shop",
      kind: "owner",
      text,
      command: null,
      replyTo: null,
      agentId: null,
      model: null,
      createdAt: at(0),
    });
  const create = async (
    issues: readonly number[],
    batch: Partial<NewBatch> = {},
  ) =>
    (
      await stores.batches.create(
        {
          floorId: "web-shop",
          issues,
          status: "awaiting_approval",
          agentId: manager?.id ?? "",
          createdAt: at(1),
          ...batch,
        },
        plan(issues),
      )
    ).batch;
  const scheduled = (issue: number) =>
    stores.batches.scheduledIssue("web-shop", issue);

  // A Recurring Goal's run proposes #1 and #2, whose `/goal` it keeps as
  // the Owner's words: scheduled once the Owner approves the Plan.
  const recurring = await create([1, 2], {
    chatMessageId: (await message("/goal Find modules without tests.")).id,
    scheduled: true,
  });
  expect(recurring.scheduled).toBe(true);
  expect(await scheduled(1)).toBe(false);
  await stores.batches.markInProgress(recurring.id, at(5));
  expect((await stores.batches.get(recurring.id))?.scheduled).toBe(true);
  expect(await scheduled(1)).toBe(true);
  expect(await scheduled(2)).toBe(true);

  // The Owner's own: a chat request's, a `/goal`'s and a command's.
  const chat = await create([3], {
    status: "in_progress",
    chatMessageId: (await message("Add guest checkout.")).id,
  });
  const goal = await create([4], {
    status: "in_progress",
    chatMessageId: (await message("/goal Show prices in GBP.")).id,
  });
  const command = await create([5], { status: "in_progress" });
  for (const batch of [chat, goal, command]) {
    expect(batch).not.toHaveProperty("scheduled");
  }
  for (const issue of [3, 4, 5]) {
    expect(await scheduled(issue)).toBe(false);
  }
  // An issue the Owner labels, in no Batch.
  expect(await scheduled(9)).toBe(false);

  // The Owner hands over #2 as well: their work now.
  await create([2], { status: "awaiting_approval" });
  expect(await scheduled(2)).toBe(false);
  expect(await scheduled(1)).toBe(true);

  // Finished, the Batch holds nothing.
  await stores.batches.markFinished(recurring.id, at(30), {
    planVersion: 1,
    issues: [],
    leftOut: [],
    totals: {
      merged: 0,
      closed: 0,
      blocked: 0,
      notStarted: 0,
      tokens: 0,
      estimatedCostUsd: 0,
    },
  });
  expect(await scheduled(1)).toBe(false);
}

describe("scheduled work, in memory", () => {
  it("is a Recurring Goal's started Batch's, approved or not, and nothing of the Owner's", async () => {
    await run(memoryStores(), createEventBus({ store: memoryEventStore() }));
  });
});

describe("scheduled work, in Postgres 18", () => {
  postgresTest(
    "is a Recurring Goal's started Batch's, approved or not, and nothing of the Owner's",
    async ({ database }) => {
      await run(
        databaseStores(database.db),
        createEventBus({ store: databaseEventStore(database.db) }),
      );
    },
  );
});
