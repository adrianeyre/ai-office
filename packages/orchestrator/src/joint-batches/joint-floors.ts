import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type EventOfType,
  type EventType,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  createRedactor,
  defaultIntakeSettings,
  type JointBatch,
  type JointRead,
} from "@ai-office/shared";

import type { AgentRecord } from "../agents/store.ts";
import { createBatches, type Batches } from "../batches/batches.ts";
import { whyThisWorkOf, type WhyThisWorkOf } from "../batches/why.ts";
import { createFloors } from "../floors/floors.ts";
import { memoryIntakeQueue } from "../intake/intake.ts";
import { managerChatIssues } from "../manager/authority.ts";
import { createManagerChat, type ManagerChat } from "../manager/chat.ts";
import { createChatRepositoryFiles } from "../manager/repository-files.ts";
import {
  createMergeWatch,
  type MergeWatch,
} from "../merge-watch/merge-watch.ts";
import { createFakeModel, type FakeModel } from "../models/fake-model.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import type { NoticeRecord } from "../notices/store.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import { memoryStores, type OfficeStores } from "../stores.ts";
import { memoryWorkQueueStore } from "../work/store.ts";
import {
  createJointBatches,
  withMergedWork,
  type JointBatches,
} from "./joint-batches.ts";

// For tests: three Floors on one fake GitHub, `api`, `web-shop` and
// `mobile`, each with CI passed on its default branch and watched. Their
// Managers' answers are scripted; the Agents are not run, so a test moves,
// merges and closes their issues itself, as the pipeline would.

export const api = "adrianeyre/api";
export const webShop = "adrianeyre/web-shop";
export const mobile = "adrianeyre/mobile";
export const secretInRepository = "sk-live-9999888877776666";

export type FloorId = "api" | "web-shop" | "mobile";
const repositories: Record<FloorId, string> = {
  api,
  "web-shop": webShop,
  mobile,
};

/** One issue of a drafted Plan, with what a test need not say filled in. */
export interface PlannedIssue {
  readonly id: string;
  readonly floor: string;
  readonly dependsOn?: readonly string[];
  readonly title?: string;
  readonly body?: string;
}

/** The leading Manager's Plan, as its Model answers it. */
export const planAnswer = (
  issues: readonly PlannedIssue[],
  more: { readonly summary?: string; readonly suggestion?: string } = {},
): string =>
  JSON.stringify({
    decision: "plan",
    summary: more.summary ?? "The API first, then the page that uses it.",
    ...(more.suggestion === undefined ? {} : { suggestion: more.suggestion }),
    issues: issues.map(({ id, floor, dependsOn = [], title, body }) => ({
      id,
      floor,
      title: title ?? `Do ${id}`,
      body: body ?? `Build ${id}.`,
      acceptanceCriteria: [`${id} works.`],
      dependsOn,
      files: [],
    })),
  });

export const readAnswer = (...reads: readonly JointRead[]): string =>
  JSON.stringify({ decision: "read", reads });

export const checkAnswer = (...concerns: readonly string[]): string =>
  JSON.stringify({ decision: "check", concerns });

export interface JointFloorsSetup {
  readonly github: FakeGitHub;
  readonly bus: EventBus;
  readonly stores: OfficeStores;
  readonly model: FakeModel;
  readonly notices: Notices;
  readonly chat: ManagerChat;
  readonly batches: Batches;
  readonly joint: JointBatches;
  readonly watch: MergeWatch;
  readonly whyOf: WhyThisWorkOf;
  /** Each Floor's Manager: Ada of `api`, and so on, by Floor id. */
  readonly managers: Record<FloorId, AgentRecord>;
  readonly errors: unknown[];
  /** Fails the next issues filed, as when GitHub is away. */
  failFiling(times: number): void;
  /** A new instance on the same stores, as after a restart. */
  restart(): Promise<JointBatches>;
  /** The Owner types `text` on `api`, and the Manager's reply is written. */
  say(text: string, floorId?: FloorId): Promise<string>;
  /** The newest Joint Batch, as `api`'s whiteboard shows it. */
  latest(floorId?: FloorId): Promise<JointBatch>;
  /** The Owner approves the version shown, and its issues are filed. */
  approve(): Promise<void>;
  /** A minute passes: each Joint Batch, then each Batch, is looked at. */
  round(): Promise<void>;
  /** The issues whose work has started, such as `web-shop #1`. */
  started(): Promise<string[]>;
  /** Merges a pull request for the issue; CI has not run on it yet. */
  merge(
    floorId: FloorId,
    issue: number,
    pull?: { readonly title?: string; readonly body?: string },
  ): Promise<number>;
  /** CI finishes on a Floor's default branch. */
  ci(floorId: FloorId, conclusion?: "success" | "failure"): Promise<void>;
  /** The issue is handed to the Owner. */
  needsHuman(floorId: FloorId, issue: number): Promise<void>;
  /** The open Notice a Joint Batch raised, if any. */
  notice(): Promise<NoticeRecord | undefined>;
  events<Type extends EventType>(type: Type): Promise<EventOfType<Type>[]>;
}

export async function jointFloors(
  options: { readonly stores?: OfficeStores; readonly bus?: EventBus } = {},
): Promise<JointFloorsSetup> {
  const github = createFakeGitHub();
  const bus = options.bus ?? createEventBus({ store: memoryEventStore() });
  const stores = options.stores ?? memoryStores();
  const floors = createFloors({ store: stores.floors, github, events: bus });
  for (const repository of Object.values(repositories)) {
    github.installRepository(repository);
    github.pushCommit(repository, "main", {
      files: {
        "README.md": `# ${repository}\n`,
        "src/index.ts": "export {};\n",
        "config/keys.txt": `key=${secretInRepository}\n`,
      },
    });
    github.finishCI(repository, "main");
    await floors.add(repository);
  }
  const managerOf = async (floorId: FloorId): Promise<AgentRecord> => {
    const manager = (await stores.agents.list(floorId)).find(
      ({ role }) => role === "manager",
    );
    if (manager === undefined) {
      throw new Error(`${floorId} has no Manager.`);
    }
    return manager;
  };
  const managers = {
    api: await managerOf("api"),
    "web-shop": await managerOf("web-shop"),
    mobile: await managerOf("mobile"),
  };

  const redactor = createRedactor();
  redactor.register(secretInRepository);
  const model = createFakeModel();
  const notices = createNotices({ store: stores.notices, events: bus });
  const queue = memoryIntakeQueue();
  const pipeline = createPipeline({ github, events: bus });
  const errors: unknown[] = [];
  const onError = (error: unknown): void => {
    errors.push(error);
  };
  const watch = createMergeWatch({
    store: stores.mergeWatch,
    floors: stores.floors,
    github,
    notices,
    events: bus,
    pipeline,
    queue,
    gitIdentity: () =>
      Promise.resolve({ name: "Sam Owner", email: "sam@company.example" }),
    scratchDir: tmpdir(),
    // No remote: a revert cannot be prepared, and none is needed here.
    pushUrl: () => join(tmpdir(), "no-such-remote.git"),
    redactor,
  });
  let failures = 0;
  const filer = managerChatIssues(github);
  // Each made knowing the other, as the server does.
  let joint: JointBatches;
  const batches = createBatches({
    floors: stores.floors,
    agents: stores.agents,
    github,
    models: model,
    store: stores.batches,
    work: memoryWorkQueueStore(stores.floors),
    pipeline,
    queue,
    events: bus,
    notices,
    settings: () => Promise.resolve(defaultIntakeSettings),
    joint: {
      mayStart: (...args) => joint.mayStart(...args),
      holdsOpen: (...args) => joint.holdsOpen(...args),
    },
    redactor,
  });
  const make = () =>
    createJointBatches({
      store: stores.jointBatches,
      floors: stores.floors,
      agents: stores.agents,
      github,
      files: createChatRepositoryFiles({ floors: stores.floors, github }),
      models: model,
      issues: {
        file(repository, issue) {
          if (failures > 0) {
            failures -= 1;
            return Promise.reject(new Error("GitHub is away"));
          }
          return filer.file(repository, issue);
        },
      },
      batches,
      batchStore: stores.batches,
      mergeWatch: watch,
      notices,
      events: bus,
      chat: (floorId, text, replyTo) =>
        chat.postReport(floorId, text, replyTo ?? undefined),
      redactor,
      onError,
    });
  joint = make();
  const chat = createManagerChat({
    store: stores.managerChat,
    floors: stores.floors,
    agents: stores.agents,
    models: model,
    redactor,
    // A Goal needs the Manager's requests; none is made here.
    requests: {} as NonNullable<
      Parameters<typeof createManagerChat>[0]["requests"]
    >,
    jointBatches: {
      prepare: (...args) => joint.prepare(...args),
      propose: (input) => joint.propose(input),
    },
    onError,
  });

  const setup: JointFloorsSetup = {
    github,
    bus,
    stores,
    model,
    notices,
    chat,
    batches,
    get joint() {
      return joint;
    },
    watch,
    whyOf: (floorId, issue) =>
      withMergedWork(whyThisWorkOf(stores.batches, redactor), joint)(
        floorId,
        issue,
      ),
    managers,
    errors,
    failFiling(times) {
      failures = times;
    },
    async restart() {
      await joint.stop();
      joint = make();
      await joint.start();
      return joint;
    },
    async say(text, floorId = "api") {
      const { message, reply } = await chat.send(floorId, text);
      if (reply !== undefined) {
        return reply.text;
      }
      while (chat.working().length > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      return (
        (await chat.after(floorId, message.id))
          .filter(({ replyTo }) => replyTo === message.id)
          .at(-1)?.text ?? ""
      );
    },
    async latest(floorId = "api") {
      const [newest] = await joint.list(floorId);
      if (newest === undefined) {
        throw new Error("There is no Joint Batch.");
      }
      return newest;
    },
    async approve() {
      const { id, version } = await setup.latest();
      await joint.approve("api", id, version ?? 0);
      await joint.settled();
    },
    async round() {
      await joint.check();
      await batches.check();
    },
    async started() {
      const started: string[] = [];
      for (const floorId of Object.keys(repositories)) {
        for (const batch of (
          await stores.batches.list(floorId, 50)
        ).toReversed()) {
          for (const { issue } of await stores.batches.started(batch.id)) {
            started.push(`${floorId} #${String(issue)}`);
          }
        }
      }
      return started;
    },
    async merge(floorId, issue, { title, body } = {}) {
      const repository = repositories[floorId];
      const client = github.repository(repository);
      const branch = `ai-office/${String(issue)}`;
      github.pushCommit(repository, branch, {
        files: { "src/gift-cards.ts": "export const giftCards = true;\n" },
      });
      const { number, htmlUrl } = await client.createPullRequest({
        title: title ?? `feat: issue ${String(issue)}`,
        body: `${body ?? "It does it."}\n\nCloses #${String(issue)}`,
        head: branch,
        base: "main",
      });
      await bus.publish({
        type: "pull_request.opened",
        version: 1,
        floorId,
        agentId: managers[floorId].id,
        issue,
        pullRequest: number,
        url: htmlUrl,
        branch,
      });
      github.mergePullRequest(repository, number);
      return number;
    },
    async ci(floorId, conclusion = "success") {
      github.finishCI(repositories[floorId], "main", { conclusion });
      await watch.look(floorId);
    },
    async needsHuman(floorId, issue) {
      const floor = await stores.floors.get(floorId);
      if (floor !== undefined) {
        await pipeline.move(floor, issue, "needs-human");
      }
    },
    notice: async () =>
      (await notices.open()).find(({ title }) => title.includes("Joint Batch")),
    events: async <Type extends EventType>(type: Type) =>
      (await bus.eventsAfter(0, { types: [type] })).flatMap(({ event }) =>
        event.type === type ? [event as EventOfType<Type>] : [],
      ),
  };
  for (const floorId of Object.keys(repositories)) {
    await watch.look(floorId);
  }
  return setup;
}
