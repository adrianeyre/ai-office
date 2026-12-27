import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  type EventBus,
} from "@ai-office/events";
import { campaignErrorCodes, intakeLabel } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { databaseStores, type OfficeStores } from "../stores.ts";
import {
  campaignFloor,
  paths,
  shop,
  type CampaignFloor,
} from "./campaign-floor.ts";
import { checksStartMs, countAgain, sampleMergeReason } from "./campaigns.ts";
import type { CampaignPlaceRecord } from "./store.ts";

// Migration Campaigns end to end (its PRD, §5 and FR-661 to FR-673): each
// scenario, with a restart at each point of a group.

const running = async (floor: CampaignFloor, id: number) =>
  (await floor.board(id)).groups.map(({ number, status, files }) => [
    number,
    status,
    files.length,
  ]);
const filed = async (floor: CampaignFloor) =>
  (await floor.client.listIssues({ state: "all" })).filter(({ labels }) =>
    labels.includes("campaign"),
  );

async function renaming(stores?: OfficeStores, bus?: EventBus) {
  const floor = await campaignFloor({
    files: 143,
    ...(stores === undefined ? {} : { stores }),
    ...(bus === undefined ? {} : { bus }),
  });
  const { campaigns } = floor;
  const created = await campaigns.create("web-shop", {
    name: "Rename oldName",
    instructions: "Call newName in place of oldName.",
    pattern: "oldName\\(",
    globs: [],
    groupSize: 10,
  });
  // The Owner sees every file, and nothing begins before they confirm.
  expect(created).toMatchObject({ status: "confirming", groups: [] });
  expect(created.places.map(({ path }) => path)).toEqual(paths(143));
  await campaigns.look();
  expect(await filed(floor)).toEqual([]);

  const { id } = created;
  await campaigns.confirm("web-shop", id, []);
  await campaigns.look();
  const sample = await floor.issue(id, 1);
  expect(sample).toMatchObject({
    title: "Rename oldName: the sample, 5 files",
    byApp: true,
  });
  expect(sample.labels).toEqual(
    expect.arrayContaining(["campaign", intakeLabel, "needs-work"]),
  );
  expect(sample.body).toContain("Call newName in place of oldName.");
  expect(sample.body).toContain(paths(5).join("\n"));
  expect(floor.queue.items).toHaveLength(1);
  // Nothing else begins until the Owner has merged it.
  const pull = await floor.codes(id, 1);
  await campaigns.look();
  expect(await running(floor, id)).toEqual([[1, "working", 5]]);
  expect(await campaigns.ownerOnly("web-shop", [sample.number], 999)).toBe(
    sampleMergeReason,
  );
  expect(await campaigns.ownerOnly("web-shop", [], pull)).toBe(
    sampleMergeReason,
  );
  floor.github.mergePullRequest(shop, pull);
  await campaigns.look();
  expect(floor.eventsOf("campaign.sample_approved")).toHaveLength(1);

  // 14 groups of up to 10, one at a time, each with the sample to follow.
  const second = await floor.issue(id, 2);
  expect(second.title).toBe("Rename oldName: group 2, 10 files");
  expect(second.body).toContain("## The sample to follow");
  expect(second.body).toContain("+newName();");
  expect(
    await campaigns.ownerOnly("web-shop", [second.number], 999),
  ).toBeUndefined();
  expect(await floor.board(id)).toMatchObject({
    counts: { done: 5, under_way: 10, left: 128 },
    sampleApproved: true,
  });
  for (let group = 2; group <= 15; group += 1) {
    expect(await filed(floor)).toHaveLength(group);
    await floor.merges(id, group);
  }
  const board = await floor.board(id);
  expect(board).toMatchObject({
    status: "finished",
    counts: { done: 143, under_way: 0, left: 0 },
  });
  expect(board.groups.map(({ files }) => files.length)).toEqual([
    5,
    ...Array.from({ length: 13 }, () => 10),
    8,
  ]);
  expect(
    (await floor.notices.open()).map(({ kind, title }) => [kind, title]),
  ).toEqual([
    ["info", 'The Campaign "Rename oldName" has finished: 143 done.'],
  ]);
  expect(floor.eventsOf("campaign.ended")).toEqual([
    expect.objectContaining({ outcome: "finished", done: 143, left: 0 }),
  ]);
  expect(floor.errors).toEqual([]);
}

describe("renaming an API (scenario 1)", () => {
  it("makes a sample of 5, then 14 groups of up to 10", async () => {
    await renaming();
  });

  postgresTest("does so in Postgres 18", async ({ database: { db } }) => {
    await renaming(
      databaseStores(db),
      createEventBus({ store: databaseEventStore(db) }),
    );
  });

  it("leaves out the files the Owner leaves out, however often it counts", async () => {
    const floor = await campaignFloor({ files: 7 });
    const { id } = await floor.campaigns.create("web-shop", {
      name: "Rename",
      instructions: "Rename it.",
      pattern: "oldName",
      globs: [],
      groupSize: 10,
    });
    await floor.campaigns.confirm("web-shop", id, ["src/001.ts"]);
    await floor.campaigns.look();
    await floor.merges(id, 1);
    await floor.merges(id, 2);
    expect(await floor.board(id)).toMatchObject({
      status: "finished",
      counts: { done: 6, left_out: 1 },
    });
  });
});

describe("the sample is wrong (scenario 2)", () => {
  it("starts nothing else while the Owner has it sent back", async () => {
    const floor = await campaignFloor();
    const id = await floor.begin();
    await floor.codes(id, 1);
    const { number } = await floor.issue(id, 1);
    const at = { id: "web-shop", repository: shop };
    await floor.pipeline.move(at, number, "needs-review");
    await floor.campaigns.look();
    await floor.pipeline.move(at, number, "needs-work");
    await floor.campaigns.look();
    expect(await running(floor, id)).toEqual([[1, "working", 5]]);
    expect(await filed(floor)).toHaveLength(1);
  });

  it("makes another sample when the first failed", async () => {
    const floor = await campaignFloor();
    const id = await floor.begin();
    await floor.client.closeIssue((await floor.issue(id, 1)).number);
    await floor.campaigns.look();
    const board = await floor.board(id);
    expect(board.groups).toMatchObject([
      {
        sample: true,
        status: "failed",
        reason: "Its issue was closed without being merged.",
      },
      { sample: true, status: "working", files: paths(12).slice(5, 10) },
    ]);
    // The failed one's files are at the back of what is left.
    expect(
      board.places
        .filter(({ state }) => state === "left")
        .map(({ path }) => path),
    ).toEqual([...paths(12).slice(10), ...paths(5)]);
  });
});

describe("two fail in a row (scenario 3)", () => {
  it("stops, tells the Owner, and goes on once resumed with new instructions", async () => {
    const floor = await campaignFloor({ files: 40 });
    const id = await floor.begin();
    await floor.merges(id, 1);
    // One fails, one merges, one fails: not two in a row.
    const pull = await floor.codes(id, 2);
    await floor.blocks(id, 2);
    expect((await floor.client.getPullRequest(pull)).state).toBe("closed");
    expect((await floor.issue(id, 2)).state).toBe("closed");
    await floor.merges(id, 3);
    await floor.blocks(id, 4);
    expect((await floor.board(id)).status).toBe("running");
    await floor.blocks(id, 5);
    const stopped = await floor.board(id);
    expect(stopped).toMatchObject({
      status: "stopped",
      waiting:
        "Two groups failed in a row. The last: It was handed to you as blocked.",
      counts: { under_way: 0, done: 15, left: 25 },
    });
    expect(await floor.notices.open()).toEqual([
      expect.objectContaining({
        kind: "action",
        title:
          'The Campaign "Rename oldName" stopped: two of its groups failed in a row.',
      }),
    ]);
    expect(floor.eventsOf("campaign.stopped")).toHaveLength(1);
    await floor.campaigns.look();
    expect(await filed(floor)).toHaveLength(5);

    await floor.campaigns.update("web-shop", id, {
      instructions: "Import newName first.",
      groupSize: 3,
    });
    await floor.campaigns.resume("web-shop", id);
    await floor.campaigns.look();
    expect(await floor.notices.open()).toEqual([]);
    const sixth = await floor.issue(id, 6);
    expect(sixth.title).toBe("Rename oldName: group 6, 3 files");
    expect(sixth.body).toContain("Import newName first.");
    // Two more in a row stop it again, not one.
    await floor.blocks(id, 6);
    expect((await floor.board(id)).status).toBe("running");
    expect(floor.errors).toEqual([]);
  });
});

describe("paused, and ended (scenario 4)", () => {
  it("finishes the group under way, and begins the next once resumed", async () => {
    const floor = await campaignFloor();
    const id = await floor.begin();
    await floor.campaigns.pause("web-shop", id);
    await floor.merges(id, 1);
    expect(await running(floor, id)).toEqual([[1, "done", 5]]);
    await floor.campaigns.look();
    expect(await filed(floor)).toHaveLength(1);
    await floor.campaigns.resume("web-shop", id);
    await floor.campaigns.look();
    expect(await running(floor, id)).toEqual([
      [1, "done", 5],
      [2, "working", 7],
    ]);
    expect(floor.eventsOf("campaign.paused")).toHaveLength(1);
    expect(floor.eventsOf("campaign.resumed")).toHaveLength(1);
  });

  it("begins nothing more once ended, and lets another begin", async () => {
    const floor = await campaignFloor();
    const id = await floor.begin();
    await expect(floor.begin({ name: "Another" })).rejects.toMatchObject({
      code: campaignErrorCodes.notNow,
      message:
        'The Campaign "Rename oldName" is under way on this Floor. One runs at a time.',
    });
    await floor.campaigns.end("web-shop", id);
    await floor.merges(id, 1);
    expect(await floor.board(id)).toMatchObject({
      status: "ended",
      groups: [{ status: "done" }],
      counts: { done: 5, left: 7 },
    });
    for (const change of ["pause", "resume", "end"] as const) {
      await expect(
        floor.campaigns[change]("web-shop", id),
      ).rejects.toMatchObject({ code: campaignErrorCodes.notNow });
    }
    await floor.campaigns.confirm("web-shop", 2, []);
    await floor.campaigns.look();
    expect((await floor.board(2)).status).toBe("running");
  });
});

describe("a restart (scenario 5)", () => {
  it("carries on with the same group, filing none twice", async () => {
    let stopping = true;
    const floor = await campaignFloor({
      client: (client) => ({
        ...client,
        async createIssue(issue) {
          const created = await client.createIssue(issue);
          if (stopping) {
            throw new Error("AI Office stopped.");
          }
          return created;
        },
      }),
    });
    const id = await floor.begin();
    expect(await running(floor, id)).toEqual([[1, "filing", 5]]);
    expect(await filed(floor)).toHaveLength(1);
    stopping = false;
    const after = await campaignFloor({ before: floor });
    await after.campaigns.look();
    expect(await running(after, id)).toEqual([[1, "working", 5]]);
    expect(await filed(after)).toHaveLength(1);
    // Again while it is worked, and once it has merged.
    const later = await campaignFloor({ before: after });
    await later.campaigns.look();
    const pull = await later.codes(id, 1);
    later.github.mergePullRequest(shop, pull);
    const last = await campaignFloor({ before: later });
    await last.campaigns.look();
    expect(await running(last, id)).toEqual([
      [1, "done", 5],
      [2, "working", 7],
    ]);
    expect(await filed(last)).toHaveLength(2);
    expect(last.errors).toEqual([]);
  });
});

describe("the default branch's checks (scenario 6)", () => {
  it("must pass before the next group begins", async () => {
    const floor = await campaignFloor();
    floor.github.finishCI(shop, "main", { name: "test" });
    const id = await floor.begin();
    await floor.merges(id, 1);
    // They have not started, then run, then fail.
    expect(await floor.board(id)).toMatchObject({
      waiting: "Waiting for the default branch's checks.",
      groups: [{ status: "merged" }],
    });
    floor.github.startCI(shop, "main", { name: "test" });
    await floor.campaigns.look();
    floor.github.finishCI(shop, "main", {
      name: "test",
      conclusion: "failure",
    });
    floor.pass(checksStartMs * 2);
    await floor.campaigns.look();
    expect(await floor.board(id)).toMatchObject({
      waiting:
        "The default branch's checks fail (test). The next group waits until they pass.",
      groups: [{ status: "merged" }],
    });
    // Mended by a later commit.
    floor.github.pushCommit(shop, "main", { files: { "fix.ts": "" } });
    floor.github.finishCI(shop, "main", { name: "test" });
    await floor.campaigns.look();
    expect(await floor.board(id)).toMatchObject({
      waiting: "",
      groups: [{ status: "done" }, { status: "working" }],
    });
  });

  it("are not waited for for ever when they never start", async () => {
    const floor = await campaignFloor();
    floor.github.finishCI(shop, "main", { name: "nightly" });
    const id = await floor.begin();
    await floor.merges(id, 1);
    expect((await floor.board(id)).groups).toHaveLength(1);
    floor.pass(checksStartMs);
    await floor.campaigns.look();
    expect((await floor.board(id)).groups).toHaveLength(2);
  });
});

describe("counting again (FR-670)", () => {
  const place = (
    path: string,
    state: CampaignPlaceRecord["state"],
    groupNumber: number | null = null,
    position = 0,
  ): CampaignPlaceRecord => ({ path, state, groupNumber, position });

  it("moves each file to where it is now", () => {
    expect(
      countAgain(
        [
          place("merged", "under_way", 2),
          place("unfinished", "under_way", 2),
          place("someone-did-it", "left"),
          place("still-left", "left"),
          place("left-out", "left_out"),
          place("back", "done"),
          place("back-after-its-group", "done", 1),
          place("mended", "still_matches", 1),
          place("other-group", "under_way", 3, 9),
        ],
        [
          "unfinished",
          "still-left",
          "left-out",
          "back",
          "back-after-its-group",
          "new",
        ],
        2,
      ),
    ).toEqual([
      place("merged", "done", 2),
      place("unfinished", "still_matches", 2),
      place("someone-did-it", "done"),
      place("back", "left"),
      place("back-after-its-group", "still_matches", 1),
      place("mended", "done", 1),
      place("new", "left", null, 10),
    ]);
  });

  it("does not try again a file its group merged without changing", async () => {
    const floor = await campaignFloor({ files: 5 });
    const id = await floor.begin();
    floor.github.mergePullRequest(
      shop,
      await floor.codes(id, 1, paths(5).slice(1)),
    );
    await floor.campaigns.look();
    expect(await floor.board(id)).toMatchObject({
      status: "finished",
      counts: { done: 4, still_matches: 1 },
    });
    expect((await floor.notices.open())[0]?.title).toBe(
      'The Campaign "Rename oldName" has finished: 4 done, 1 still matching.',
    );
  });
});

describe("the pattern and the changes", () => {
  it("is proposed by the Manager, asked again once, and never more than proposed", async () => {
    const floor = await campaignFloor();
    const manager = (await floor.stores.agents.list("web-shop")).find(
      ({ role }) => role === "manager",
    );
    const says = (...answers: string[]) => {
      floor.model.answer(manager?.id ?? "", ...answers);
    };
    says(
      "I think you should search for oldName.",
      '```json\n{"pattern": "oldName\\\\(", "globs": ["src/**"]}\n```',
    );
    expect(
      await floor.campaigns.propose("web-shop", "Rename oldName to newName."),
    ).toEqual({ pattern: "oldName\\(", globs: ["src/**"] });
    expect(await floor.campaigns.list("web-shop")).toEqual([]);
    says("No.", "No.");
    await expect(
      floor.campaigns.propose("web-shop", "Rename it."),
    ).rejects.toMatchObject({ code: campaignErrorCodes.proposal });
  });

  it("refuses a pattern that finds nothing, and a change while it runs", async () => {
    const floor = await campaignFloor();
    await expect(floor.begin({ pattern: "nowhere" })).rejects.toMatchObject({
      code: campaignErrorCodes.search,
    });
    const id = await floor.begin();
    await expect(
      floor.campaigns.update("web-shop", id, { groupSize: 2 }),
    ).rejects.toMatchObject({ code: campaignErrorCodes.notNow });
    await expect(floor.campaigns.get("web-shop", 99)).rejects.toMatchObject({
      code: campaignErrorCodes.notFound,
    });
  });
});
