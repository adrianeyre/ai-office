import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type EventOfType,
  type EventType,
} from "@ai-office/events";
import type {
  CheckOutput,
  CheckRunConclusion,
  GitHubApp,
} from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import { createRedactor } from "@ai-office/shared";

import {
  createQuarantine,
  type Quarantine,
} from "../flaky-tests/quarantine.ts";
import { createFloors } from "../floors/floors.ts";
import { memoryIntakeQueue } from "../intake/intake.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import type { NoticeRecord } from "../notices/store.ts";
import { createOfficeSettings } from "../office/settings.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import {
  gitBackedGitHub,
  gitIn,
  mergeOnRemote,
} from "../sandbox/git-backed-github.ts";
import { memoryStores, type OfficeStores } from "../stores.ts";
import { createMergeWatch, type MergeWatch } from "./merge-watch.ts";

// For tests: a Floor whose default branch Merge Watch looks at, on a local
// bare repository standing in for GitHub's remote, so its reverts are real
// ones. Its first commit is on `main` with CI passed, and watched.

export const shop = "adrianeyre/web-shop";
export const secretInOutput = "sk-live-5555444433332222";

export interface WatchedFloor {
  readonly fake: FakeGitHub;
  readonly github: GitHubApp;
  readonly now: () => Date;
  readonly remote: string;
  readonly bus: EventBus;
  readonly stores: OfficeStores;
  readonly notices: Notices;
  readonly watch: MergeWatch;
  /** The Floor's flaky tests, which Merge Watch asks. */
  readonly quarantine: Quarantine;
  readonly queue: ReturnType<typeof memoryIntakeQueue>;
  /** Errors Merge Watch reported. */
  readonly errors: unknown[];
  /** Moves its clock on. */
  pass(ms: number): void;
  /** Someone pushes a commit to `branch`, the default branch otherwise. */
  push(
    files: Readonly<Record<string, string | null>>,
    options?: { readonly branch?: string; readonly message?: string },
  ): Promise<string>;
  /** A pull request, AI Office's for `issue` or else another person's. */
  open(
    title: string,
    files: Readonly<Record<string, string | null>>,
    issue?: number,
  ): Promise<number>;
  /** Merges it on GitHub, and returns the merge commit. */
  merge(pullRequest: number): Promise<string>;
  /** Checks finish on a commit, or the default branch's head. */
  ci(
    conclusion: CheckRunConclusion,
    options?: {
      readonly name?: string;
      readonly sha?: string;
      readonly app?: string;
      readonly output?: Partial<CheckOutput>;
      /** What it uploaded, and the steps it ran, as the fake takes them. */
      readonly artifacts?: Readonly<Record<string, Uint8Array>>;
      readonly steps?: readonly {
        readonly name: string;
        readonly conclusion: CheckRunConclusion;
      }[];
    },
  ): void;
  look(): Promise<void>;
  /** Fails, is re-run, and fails again: broken, if it passed before. */
  breaks(options?: {
    readonly name?: string;
    readonly output?: Partial<CheckOutput>;
  }): Promise<void>;
  /** The open Notice that the branch is broken. */
  broken(): Promise<NoticeRecord | undefined>;
  act(action: string): Promise<unknown>;
  events<Type extends EventType>(type: Type): Promise<EventOfType<Type>[]>;
  close(): Promise<void>;
}

export async function watchedFloor(
  options: {
    readonly stores?: OfficeStores;
    readonly bus?: EventBus;
    /** Whether the Owner granted the App **Actions**; they did otherwise. */
    readonly actions?: boolean;
    /** Whether CI has passed on the first commit; it has otherwise. */
    readonly ci?: boolean;
    /** GitHub and the events go by the floor's clock, not this machine's. */
    readonly sameClock?: boolean;
  } = {},
): Promise<WatchedFloor> {
  const root = await mkdtemp(join(tmpdir(), "merge-watch-"));
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  await gitIn(root, "init", "--quiet", "--bare", "-b", "main", remote);
  await gitIn(root, "init", "--quiet", "-b", "main", seed);
  await gitIn(seed, "remote", "add", "origin", remote);

  let clock = Date.now();
  const now = () => new Date(clock);
  const clocked = options.sameClock === true ? { now } : {};
  const fake = createFakeGitHub(clocked);
  fake.installRepository(shop);
  if (options.actions !== false) {
    fake.grantPermissions(shop, { actions: "write" });
  }
  const github = gitBackedGitHub(fake, remote);
  const bus =
    options.bus ?? createEventBus({ store: memoryEventStore(), ...clocked });
  const stores = options.stores ?? memoryStores();
  const commit = async (
    branch: string,
    files: Readonly<Record<string, string | null>>,
    message: string,
  ) => {
    for (const [path, text] of Object.entries(files)) {
      const at = join(seed, path);
      if (text === null) {
        await rm(at, { force: true });
      } else {
        await mkdir(dirname(at), { recursive: true });
        await writeFile(at, text);
      }
    }
    await gitIn(seed, "add", "-A");
    await gitIn(seed, "commit", "--quiet", "--allow-empty", "-m", message);
    const sha = await gitIn(seed, "rev-parse", "HEAD");
    await gitIn(seed, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    fake.pushCommit(shop, branch, { sha, files, message });
    return sha;
  };
  const checkout = async (base: string) => {
    await gitIn(seed, "fetch", "--quiet", "origin");
    await gitIn(seed, "checkout", "--quiet", "--detach", base);
  };
  await commit("main", { "README.md": "# Web Shop\n" }, "chore: start");
  await createFloors({ store: stores.floors, github, events: bus }).add(shop);
  const [coder] = (await stores.agents.list("web-shop")).filter(
    ({ role }) => role === "coder",
  );

  const notices = createNotices({ store: stores.notices, events: bus });
  const queue = memoryIntakeQueue();
  const errors: unknown[] = [];
  const redactor = createRedactor();
  redactor.register(secretInOutput);
  const office = createOfficeSettings({
    store: stores.office,
    floors: stores.floors,
    events: bus,
  });
  await office.setGitIdentity({
    name: "Sam Owner",
    email: "sam@company.example",
  });
  const quarantine = createQuarantine({
    store: stores.flakyTests,
    floors: stores.floors,
    github,
    notices,
    events: bus,
    redactor,
    now,
    onError: (error) => {
      errors.push(error);
    },
  });
  const watch = createMergeWatch({
    quarantine,
    store: stores.mergeWatch,
    floors: stores.floors,
    github,
    notices,
    events: bus,
    pipeline: createPipeline({ github, events: bus }),
    queue,
    gitIdentity: (floorId) => office.floorGitIdentity(floorId),
    scratchDir: root,
    pushUrl: () => remote,
    onBlamed: (floorId, issue, breaks) =>
      stores.scorecards.setDefaultBranchBreaks(floorId, issue, breaks),
    redactor,
    now,
    onError: (error) => {
      errors.push(error);
    },
  });

  const floor: WatchedFloor = {
    fake,
    github,
    now,
    remote,
    bus,
    stores,
    notices,
    watch,
    quarantine,
    queue,
    errors,
    pass(ms) {
      clock += ms;
    },
    async push(files, { branch = "main", message = "fix: by hand" } = {}) {
      await checkout(`origin/${branch}`);
      return commit(branch, files, message);
    },
    async open(title, files, issue) {
      await checkout("origin/main");
      const branch = `${issue === undefined ? "topic" : `ai-office/${String(issue)}`}-${title.toLowerCase().replaceAll(/[^a-z]+/g, "-")}`;
      await commit(branch, files, title);
      const client = fake.repository(shop);
      const { number, htmlUrl } = await client.createPullRequest({
        title,
        body: issue === undefined ? "Mine." : `Closes #${String(issue)}`,
        head: branch,
        base: "main",
      });
      if (issue !== undefined) {
        await bus.publish({
          type: "pull_request.opened",
          version: 1,
          floorId: "web-shop",
          agentId: coder?.id ?? "ada",
          issue,
          pullRequest: number,
          url: htmlUrl,
          branch,
        });
      }
      return number;
    },
    merge: (pullRequest) => mergeOnRemote(fake, remote, shop, pullRequest),
    ci(
      conclusion,
      { name = "test", sha = "main", app, output, artifacts, steps } = {},
    ) {
      fake.finishCI(shop, sha, {
        ...(artifacts === undefined ? {} : { artifacts }),
        ...(steps === undefined ? {} : { steps }),
        name,
        conclusion,
        ...(app === undefined ? {} : { app }),
        ...(output === undefined ? {} : { output }),
      });
    },
    look: () => watch.look("web-shop"),
    async breaks({ name = "test", output } = {}) {
      const result = {
        name,
        ...(output === undefined ? {} : { output }),
      };
      floor.ci("failure", result);
      await floor.look();
      // Re-run by then.
      floor.ci("failure", result);
      await floor.look();
    },
    broken: async () =>
      (await notices.open({ floorId: "web-shop" })).find(
        ({ kind, title }) => kind === "action" && title.includes("is broken"),
      ),
    async act(action) {
      const notice = await floor.broken();
      return notices.act(notice?.id ?? "", action);
    },
    events: async <Type extends EventType>(type: Type) =>
      (await bus.eventsAfter(0, { types: [type] })).flatMap(({ event }) =>
        event.type === type ? [event as EventOfType<Type>] : [],
      ),
    async close() {
      await watch.stop();
      await quarantine.stop();
      await rm(root, { recursive: true, force: true });
    },
  };
  if (options.ci !== false) {
    floor.ci("success");
  }
  await floor.look();
  return floor;
}
