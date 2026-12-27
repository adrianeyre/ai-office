import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  chatRequestFence,
  createRedactor,
  defaultIntakeSettings,
  type ChatRequest,
} from "@ai-office/shared";
import { describe, expect, it, vi } from "vitest";

import { createAgents } from "../agents/agents.ts";
import type { AgentRecord } from "../agents/store.ts";
import { createBatches, type Batches } from "../batches/batches.ts";
import { createFloors } from "../floors/floors.ts";
import type { FactFinder } from "../grilling/fact-finding.ts";
import { createIntake, type Intake } from "../intake/intake.ts";
import { managerChatIssues, managerOpenIssues } from "../manager/authority.ts";
import { modelRequestBindingCheck } from "../manager/request-binding.ts";
import {
  createChatRequests,
  parseChatRequest,
  type ChatRequests,
} from "../manager/requests.ts";
import { createFakeModel, type FakeModel } from "../models/fake-model.ts";
import { createNotices } from "../notices/notices.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import {
  createRecurringGoals,
  type RecurringGoals,
} from "../recurring-goals/recurring-goals.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { createSweeps } from "../sweeps/sweeps.ts";
import { createWallBoard, type WallBoard } from "../wall-board/wall-board.ts";
import { createWorkQueue, type WorkQueue } from "./queue.ts";
import {
  databaseWorkQueueStore,
  memoryWorkQueueStore,
  type WorkItem,
  type WorkQueueStore,
} from "./store.ts";

// The Owner's work first (Steering work in flight PRD, FR-175 to FR-177;
// §5 scenario 2), end to end: two Floors on the fake GitHub, a Recurring
// Goal whose run the Manager's Model (scripted) answers, the Batches, the
// pipeline, intake and the work queue, whose work a fake sandbox holds
// until the test ends it. A Recurring Goal's Batch stays scheduled work
// once the Owner approves its Plan; the Owner's bug, labelled later on
// another Floor, takes the next free sandbox ahead of the Batch's
// remaining issue; nothing running is stopped for it. A chat request's,
// a `/goal`'s and a command's Batch, and an issue the Owner labels, are
// the Owner's work. Each case runs in memory and in Postgres 18.

const webShop = "adrianeyre/web-shop";
const blog = "adrianeyre/blog";
/** Monday, 09:00 in London. */
const start = new Date("2026-11-30T09:00:00.000Z");

/** A decision, as the Manager's Model writes it. */
const decision = (value: ChatRequest): string =>
  `${chatRequestFence}\n${JSON.stringify(value, null, 2)}\n\`\`\``;

/** A Batch decision filing an issue for each title. */
const filing = (...titles: string[]): ChatRequest => ({
  decision: "batch",
  message: "One issue each.",
  roles: [],
  issues: titles.map((title) => ({
    title,
    body: `${title}, end to end.`,
    acceptanceCriteria: [`${title} has tests.`],
    dependsOn: [],
    files: [],
    role: "coder",
  })),
  onePullRequest: false,
});

interface Setup {
  readonly github: FakeGitHub;
  readonly stores: OfficeStores;
  readonly work: WorkQueueStore;
  readonly model: FakeModel;
  readonly batches: Batches;
  readonly requests: ChatRequests;
  readonly goals: RecurringGoals;
  readonly intake: Intake;
  readonly queue: WorkQueue;
  readonly board: WallBoard;
  readonly manager: AgentRecord;
  readonly clock: { at: number };
  /** Issues whose work started in a sandbox, in the order it started. */
  readonly started: string[];
  /** Issues whose work was stopped (aborted), in order. */
  readonly aborted: string[];
  /** Ends the running work on an issue, `floor#issue`. */
  finish(key: string): void;
  /** The work queued or running, as `floor#issue` to whether it is scheduled. */
  scheduled(): Promise<Record<string, boolean>>;
}

const keyOf = (item: Pick<WorkItem, "floorId" | "issue">): string =>
  `${item.floorId}#${String(item.issue)}`;

async function setUp(
  stores: OfficeStores,
  work: WorkQueueStore,
  bus: EventBus,
): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository(webShop);
  github.installRepository(blog);
  const clock = { at: start.getTime() };
  const now = () => new Date((clock.at += 10));
  const floors = createFloors({
    store: stores.floors,
    github,
    events: bus,
    now,
  });
  await floors.add(webShop);
  await floors.add(blog);
  // The web-shop ranks higher than the blog.
  await floors.updateSettings("web-shop", { priority: 5 });
  const agents = createAgents({
    store: stores.agents,
    floors: stores.floors,
    events: bus,
    roles: stores.roles,
    work,
    now,
  });
  // The web-shop has three coders, the blog one.
  await agents.add("web-shop", { role: "coder" });
  await agents.add("web-shop", { role: "coder" });
  const [manager] = (await stores.agents.list("web-shop")).filter(
    ({ role }) => role === "manager",
  );
  if (manager === undefined) {
    throw new Error("The Floor has no Manager.");
  }
  const model = createFakeModel({ otherwise: '{"findings": []}' });
  const binder = createFakeModel({ otherwise: '{"bound": true}' });
  const redactor = createRedactor();
  const notices = createNotices({
    store: stores.notices,
    events: bus,
    redactor,
    now,
  });

  // The fake sandbox: each piece of work runs until the test ends it.
  const started: string[] = [];
  const aborted: string[] = [];
  const running = new Map<string, () => void>();
  const queue = createWorkQueue({
    store: work,
    agents: stores.agents,
    events: bus,
    limit: () => Promise.resolve(3),
    execute: (item, signal) =>
      new Promise((resolve) => {
        const key = keyOf(item);
        started.push(key);
        running.set(key, () => {
          resolve("finished");
        });
        signal.addEventListener("abort", () => {
          aborted.push(key);
          resolve("failed");
        });
      }),
    scheduledIssue: (floorId, issue) =>
      stores.batches.scheduledIssue(floorId, issue),
    now,
  });
  const pipeline = createPipeline({ github, events: bus });
  const batches = createBatches({
    floors: stores.floors,
    agents: stores.agents,
    github,
    models: model,
    store: stores.batches,
    work,
    pipeline,
    queue,
    events: bus,
    notices,
    settings: () => Promise.resolve(defaultIntakeSettings),
    publicUrl: "https://office.example",
    redactor,
    now,
  });
  const facts: FactFinder = {
    find: () => Promise.resolve({ status: "found", answer: "Nothing." }),
  };
  const requests = createChatRequests({
    agents,
    binding: modelRequestBindingCheck({ models: binder }),
    agentStore: stores.agents,
    roles: stores.roles,
    issues: managerChatIssues(github),
    openIssues: managerOpenIssues(github, {
      ownerLogin: () => Promise.resolve("adrianeyre"),
    }),
    batches,
    work,
    sandboxLimit: () => Promise.resolve(3),
    facts,
    now,
  });
  const sweeps = createSweeps({
    models: model,
    github,
    issues: managerChatIssues(github),
    requests,
    events: bus,
  });
  const keep = (floorId: string, text: string) =>
    stores.managerChat.append({
      floorId,
      kind: "owner",
      text,
      command: null,
      replyTo: null,
      agentId: null,
      model: null,
      createdAt: now(),
    });
  const goals = createRecurringGoals({
    sweeps,
    store: stores.recurringGoals,
    floors: stores.floors,
    agents: stores.agents,
    batches: stores.batches,
    requests,
    release: (floorId, agentId) => agents.release(floorId, agentId),
    models: model,
    github,
    chat: {
      keep,
      say: async (floorId, kind, text, replyTo) => {
        await stores.managerChat.append({
          floorId,
          kind,
          text,
          command: null,
          replyTo,
          agentId: manager.id,
          model: null,
          createdAt: now(),
        });
      },
    },
    notices,
    events: bus,
    timeZone: () => Promise.resolve("Europe/London"),
    officeTokenCap: () => Promise.resolve(5_000_000),
    tokensUsed: () => Promise.resolve(0),
    capPollMs: 5,
    now,
  });
  const intake = createIntake({
    floors: stores.floors,
    github,
    pipeline,
    queue,
    events: bus,
    settings: () => Promise.resolve(defaultIntakeSettings),
    held: (floorId) => batches.held(floorId),
  });
  const board = createWallBoard({
    floors: stores.floors,
    agents: stores.agents,
    work,
    reviews: stores.reviews,
    events: bus,
  });
  await queue.start();
  return {
    github,
    stores,
    work,
    model,
    batches,
    requests,
    goals,
    intake,
    queue,
    board,
    manager,
    clock,
    started,
    aborted,
    finish(key) {
      running.get(key)?.();
      running.delete(key);
    },
    async scheduled() {
      return Object.fromEntries(
        (await work.active()).map((item) => [
          keyOf(item),
          item.scheduled === true,
        ]),
      );
    },
  };
}

type Case = [name: string, run: (setup: Setup) => Promise<void>];

/** Runs a Recurring Goal filing `titles`, and approves its Plan. */
const approvedRecurringBatch = async (
  setup: Setup,
  titles: readonly string[],
): Promise<number> => {
  const { goals, model, manager, stores, batches } = setup;
  const { id } = await goals.create("web-shop", {
    name: "Weekly test gaps",
    words: "Find modules without tests and file an issue for each.",
    schedule: { frequency: "weekly", days: [1], time: "09:00" },
    tokenCap: null,
    enabled: true,
    sweep: null,
  });
  model.answer(manager.id, decision(filing(...titles)));
  await goals.runNow("web-shop", id);
  await goals.idle();
  const [batch] = await stores.batches.open("web-shop");
  if (batch === undefined) {
    throw new Error("The run proposed a Batch.");
  }
  expect(batch.status).toBe("awaiting_approval");
  expect(batch.scheduled).toBe(true);
  // 09:05: the Owner approves its Plan.
  setup.clock.at = start.getTime() + 5 * 60_000;
  const plan = await stores.batches.latestPlan(batch.id);
  await batches.approve("web-shop", batch.id, plan?.version ?? 1);
  return batch.id;
};

/** The Owner's chat request (or `/goal`) on the web-shop, filing `titles`. */
const ownerRequest = async (
  setup: Setup,
  text: string,
  titles: readonly string[],
): Promise<number | undefined> => {
  const { stores, requests, manager } = setup;
  const floor = await stores.floors.get("web-shop");
  if (floor === undefined) {
    throw new Error("The web-shop is a Floor.");
  }
  const message = await stores.managerChat.append({
    floorId: "web-shop",
    kind: "owner",
    text,
    command: null,
    replyTo: null,
    agentId: null,
    model: null,
    createdAt: new Date(setup.clock.at),
  });
  const parsed = parseChatRequest(
    decision(filing(...titles)),
    await requests.workRoles("web-shop"),
  );
  if (!parsed.ok || parsed.value.decision !== "batch") {
    throw new Error("A Batch decision.");
  }
  const checked = parsed.value;
  const result = await requests.batch({
    floor,
    manager,
    message: { id: message.id, text },
    decision: checked,
    say: () => Promise.resolve(),
    signal: new AbortController().signal,
  });
  return result?.batchId;
};

const cases: Case[] = [
  [
    "Monday morning: the Owner's bug on another Floor takes the next free sandbox, ahead of the Recurring Goal's Batch, and nothing running stops",
    async (setup) => {
      const { github, queue, intake, stores, board } = setup;
      const batchId = await approvedRecurringBatch(setup, [
        "Test the basket",
        "Test the prices",
        "Test the footer",
        "Test the header",
      ]);
      const batch = await stores.batches.get(batchId);
      const [first, second, third, fourth] = batch?.issues ?? [];
      const key = (issue: number | undefined) =>
        `web-shop#${String(issue ?? 0)}`;
      // Three sandboxes busy with the Batch; its fourth issue waits.
      await vi.waitFor(() => {
        expect(setup.started).toEqual([key(first), key(second), key(third)]);
      });
      expect(await setup.scheduled()).toEqual({
        [key(first)]: true,
        [key(second)]: true,
        [key(third)]: true,
        [key(fourth)]: true,
      });
      // Approved, the Batch is still scheduled work.
      expect((await stores.batches.get(batchId))?.status).toBe("in_progress");

      // 09:30: the Owner labels a bug ai-office on the blog.
      setup.clock.at = start.getTime() + 30 * 60_000;
      const bug = github.createIssue(blog, {
        title: "The archive page 500s",
        body: "Opening /archive fails.",
        labels: ["ai-office"],
      });
      const { pickedUp } = await intake.poll();
      expect(pickedUp.map(({ floorId, issue }) => [floorId, issue])).toEqual([
        ["blog", bug.number],
      ]);
      const bugKey = `blog#${String(bug.number)}`;
      expect((await setup.scheduled())[bugKey]).toBe(false);

      // Waiting: the bug and the Batch's fourth issue. The wall board says
      // the fourth waits behind the Owner's work.
      queue.wake();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(setup.started).toHaveLength(3);
      const shop = await board.floorBoard("web-shop");
      const waiting = shop.issues.find(({ issue }) => issue === fourth);
      expect(waiting).toMatchObject({
        status: "waiting",
        scheduled: true,
        waitingBehindOwner: true,
      });
      expect(
        shop.issues.find(({ issue }) => issue === first),
      ).not.toHaveProperty("waitingBehindOwner");
      const blogBoard = await board.floorBoard("blog");
      expect(blogBoard.issues[0]).not.toHaveProperty("scheduled");

      // Running scheduled work is never stopped for it.
      expect(setup.aborted).toEqual([]);
      expect(
        (await setup.work.active())
          .filter(({ status }) => status === "running")
          .map(keyOf)
          .sort(),
      ).toEqual([key(first), key(second), key(third)].sort());

      // A sandbox frees: the bug takes it, ahead of the fourth issue,
      // older and on the higher-priority Floor though that is.
      setup.finish(key(second));
      await vi.waitFor(() => {
        expect(setup.started.at(-1)).toBe(bugKey);
      });
      expect(
        (await board.floorBoard("web-shop")).issues.find(
          ({ issue }) => issue === fourth,
        ),
      ).not.toHaveProperty("waitingBehindOwner");
      // The next goes to the Batch's fourth.
      setup.finish(key(first));
      await vi.waitFor(() => {
        expect(setup.started.at(-1)).toBe(key(fourth));
      });
      expect(setup.aborted).toEqual([]);
      for (const each of [third, fourth]) {
        setup.finish(key(each));
      }
      setup.finish(bugKey);
      await queue.idle();
      await queue.stop();
    },
  ],
  [
    "a chat request's, a /goal's and a command's Batch, and an issue the Owner labels, are the Owner's work",
    async (setup) => {
      const { github, queue, intake, batches } = setup;
      const chat = await ownerRequest(setup, "Add guest checkout", [
        "Guest session",
      ]);
      const goal = await ownerRequest(setup, "/goal Show prices in GBP", [
        "Prices in GBP",
      ]);
      for (const id of [chat, goal]) {
        expect((await setup.stores.batches.get(id ?? 0))?.scheduled).toBe(
          undefined,
        );
      }
      const handed = github.createIssue(webShop, {
        title: "Tidy the footer",
        labels: [],
      });
      await batches.command("web-shop", [handed.number]);
      // The Floor's plan approval holds a command's Plan for the Owner.
      const commanded = (await setup.stores.batches.open("web-shop")).find(
        ({ issues }) => issues.includes(handed.number),
      );
      expect(commanded?.status).toBe("awaiting_approval");
      await batches.approve(
        "web-shop",
        commanded?.id ?? 0,
        (await setup.stores.batches.latestPlan(commanded?.id ?? 0))?.version ??
          1,
      );
      const labelled = github.createIssue(blog, {
        title: "Fix the RSS feed",
        labels: ["ai-office"],
      });
      await intake.poll();
      await vi.waitFor(async () => {
        expect(Object.keys(await setup.scheduled())).toHaveLength(4);
      });
      const scheduled = await setup.scheduled();
      expect(Object.values(scheduled)).toEqual([false, false, false, false]);
      expect(scheduled).toHaveProperty(`blog#${String(labelled.number)}`);
      expect(scheduled).toHaveProperty(`web-shop#${String(handed.number)}`);
      await queue.stop();
    },
  ],
];

describe("the Owner's work first, in memory", () => {
  for (const [name, run] of cases) {
    it(name, async () => {
      const stores = memoryStores();
      await run(
        await setUp(
          stores,
          memoryWorkQueueStore(stores.floors),
          createEventBus({ store: memoryEventStore() }),
        ),
      );
    });
  }
});

describe("the Owner's work first, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, async ({ database }) => {
      await run(
        await setUp(
          databaseStores(database.db),
          databaseWorkQueueStore(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
      );
    });
  }
});
