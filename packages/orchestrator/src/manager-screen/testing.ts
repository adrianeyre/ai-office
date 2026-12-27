import {
  createEventBus,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  createRedactor,
  defaultIntakeSettings,
  mergeActions,
  type StartAnswers,
  type StartSummary,
} from "@ai-office/shared";
import { vi } from "vitest";

import type { AgentRecord } from "../agents/store.ts";
import { createBatches, type Batches } from "../batches/batches.ts";
import { createFloors, type Floors } from "../floors/floors.ts";
import { createChatReports } from "../manager/chat-reports.ts";
import { createManagerChat, type ManagerChat } from "../manager/chat.ts";
import { createStatusReports } from "../manager/report.ts";
import { createTriage, type Triage } from "../manager/triage.ts";
import { createFakeModel, type FakeModel } from "../models/fake-model.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import {
  createOwnerSendBacks,
  type OwnerSendBacks,
} from "../owner-comments/send-back.ts";
import { createPipeline, type Pipeline } from "../pipeline/pipeline.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { createWorkQueue } from "../work/queue.ts";
import { createWorkTurns } from "../work/turns.ts";
import { memoryWorkQueueStore, type WorkQueueStore } from "../work/store.ts";
import { createManagerScreen, type ManagerScreen } from "./manager-screen.ts";

// For tests: the Manager Screen over a Floor on the fake GitHub, with its
// Batches, triage, Notices, chat and reports wired as the server wires them.
// Work that starts goes on until the test ends it.

export { databaseStores };

export const webShop = "adrianeyre/web-shop";

export interface ScreenSetup {
  readonly bus: EventBus;
  readonly github: FakeGitHub;
  readonly stores: OfficeStores;
  readonly floors: Floors;
  readonly work: WorkQueueStore;
  readonly model: FakeModel;
  readonly manager: AgentRecord;
  readonly notices: Notices;
  readonly batches: Batches;
  readonly triage: Triage;
  readonly pipeline: Pipeline;
  readonly sendBacks: OwnerSendBacks;
  readonly chat: ManagerChat;
  readonly screen: ManagerScreen;
  /** Issues of `titles`, opened by the Owner; answers their numbers. */
  issues(...titles: readonly string[]): number[];
  /** Waits until the Manager has done with the Owner's message `id`. */
  answered(id: number | null): Promise<void>;
  /** Reads the summary, then presses **Start** on it. */
  start(
    answers: StartAnswers,
    id?: string,
  ): Promise<{
    readonly summary: StartSummary;
    readonly made: Awaited<ReturnType<ManagerScreen["start"]>>;
  }>;
}

export async function screenSetup(
  options: {
    readonly stores?: OfficeStores;
    readonly work?: WorkQueueStore;
    readonly bus?: EventBus;
    readonly cannotRun?: () => string | undefined;
    /** Takes a Notice's action. */
    readonly act?: () => Promise<void>;
    readonly now?: () => Date;
  } = {},
): Promise<ScreenSetup> {
  const stores = options.stores ?? memoryStores();
  const work = options.work ?? memoryWorkQueueStore(stores.floors);
  const github = createFakeGitHub();
  github.installRepository(webShop);
  let clock = Date.parse("2026-12-20T10:00:00.000Z");
  const now = options.now ?? (() => new Date((clock += 10)));
  const bus = options.bus ?? createEventBus({ store: memoryEventStore(), now });
  const floors = createFloors({
    store: stores.floors,
    github,
    events: bus,
    agents: stores.agents,
    now,
  });
  await floors.add(webShop);
  const manager = (await stores.agents.list("web-shop")).find(
    ({ role }) => role === "manager",
  );
  if (manager === undefined) {
    throw new Error("The Floor has no Manager.");
  }
  const redactor = createRedactor();
  const model = createFakeModel();
  const notices = createNotices({
    store: stores.notices,
    events: bus,
    redactor,
    now,
  });
  // Taken in tests that merge; there only to be offered in the others.
  for (const id of [mergeActions.approveAndMerge, "acknowledge"]) {
    notices.registerAction(id, options.act ?? (() => Promise.resolve()));
  }
  const triage = createTriage({
    floors: stores.floors,
    agents: stores.agents,
    github,
    models: model,
    notices,
    events: bus,
    store: stores.triage,
    roles: stores.roles,
    redactor,
    now,
  });
  const queue = createWorkQueue({
    store: work,
    agents: stores.agents,
    events: bus,
    limit: () => Promise.resolve(3),
    execute: (_work, signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          resolve("failed");
        });
      }),
    issuePriority: (floorId, issue) => triage.priority(floorId, issue),
    issueRole: (floorId, issue) => triage.role(floorId, issue),
    now,
  });
  await queue.start();
  const pipeline = createPipeline({ github, events: bus });
  const settings = () => Promise.resolve(defaultIntakeSettings);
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
    triage,
    settings,
    publicUrl: "https://office.example",
    redactor,
    now,
  });
  const sendBacks = createOwnerSendBacks({
    floors: stores.floors,
    github,
    pipeline,
    notices,
    events: bus,
    reviews: stores.reviews,
    queue,
    turns: createWorkTurns({ store: stores.workTurns }),
    redactor,
  });
  const chat = createManagerChat({
    store: stores.managerChat,
    floors: stores.floors,
    agents: stores.agents,
    models: model,
    grilling: stores.grilling,
    redactor,
    now,
    carryOut: async (floorId, command) => {
      if (command.kind !== "complete") {
        return undefined;
      }
      const outcome = await batches.create(floorId, command.issues, undefined, {
        onePullRequest: command.onePullRequest === true,
      });
      return {
        text: await batches.describe(floorId, outcome),
        ...(outcome.batch === undefined
          ? {}
          : { about: { kind: "batch" as const, batchId: outcome.batch.id } }),
      };
    },
  });
  createChatReports({
    events: bus,
    batches: stores.batches,
    chat,
    notice: (id) => notices.get(id).catch(() => undefined),
    publicUrl: "https://office.example",
  }).start();
  const reports = createStatusReports({
    floors: stores.floors,
    agents: stores.agents,
    work,
    github,
    notices,
    chat,
    chatStore: stores.managerChat,
    usage: () => Promise.resolve([]),
    publicUrl: "https://office.example",
    redactor,
  });
  const screen = createManagerScreen({
    floors: stores.floors,
    agents: stores.agents,
    store: stores.managerScreen,
    chat,
    messages: stores.managerChat,
    batches,
    batchStore: stores.batches,
    grilling: stores.grilling,
    notices,
    triage,
    triageStore: stores.triage,
    sendBacks,
    reports,
    work,
    github,
    settings,
    events: bus,
    ...(options.cannotRun === undefined
      ? {}
      : { cannotRun: options.cannotRun }),
    now,
  });
  /** Waits until the Manager has done with the message `id`. */
  const answered = async (id: number | null): Promise<void> => {
    await vi.waitFor(
      async () => {
        const messages = await stores.managerChat.latest("web-shop", 200);
        if (
          !messages.some(({ replyTo }) => replyTo === id) ||
          (await chat.history("web-shop")).pending.length > 0
        ) {
          throw new Error("The Manager is still at it.");
        }
      },
      { timeout: 10_000, interval: 10 },
    );
  };
  return {
    bus,
    github,
    stores,
    floors,
    work,
    model,
    manager,
    notices,
    batches,
    triage,
    pipeline,
    sendBacks,
    chat,
    screen,
    answered,
    issues: (...titles) =>
      titles.map((title) => github.createIssue(webShop, { title }).number),
    async start(answers, id = crypto.randomUUID()) {
      const summary = await screen.summary("web-shop", answers);
      const made = await screen.start("web-shop", {
        id,
        digest: summary.digest,
        answers,
      });
      await answered(made.start.messageId);
      return { summary, made };
    },
  };
}
