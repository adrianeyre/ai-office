import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import { createRedactor, type FloorSettings } from "@ai-office/shared";

import type { AgentRecord } from "../agents/store.ts";
import { createFloors } from "../floors/floors.ts";
import { createFakeModel, type FakeModel } from "../models/fake-model.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import {
  fakePreviewHost,
  type FakePreviewHost,
} from "../previews/fake-host.ts";
import type { FloorSecretValue } from "../sandbox/environment.ts";
import { gitBackedGitHub, gitIn } from "../sandbox/git-backed-github.ts";
import { memoryStores, type OfficeStores } from "../stores.ts";
import {
  createExploratoryQa,
  type ExploratoryQa,
  type ExploratoryQaOptions,
} from "./exploratory-qa.ts";
import {
  standInBrowser,
  type StandInApp,
  type StandInBrowser,
} from "./fake-explorer.ts";

// For tests: a Floor whose Owner turned Exploratory QA on, with a pull
// request, a real Git remote, a stand-in for Docker, and a stand-in browser
// and Model.

export const floorId = "web-shop";
const repository = "adrianeyre/web-shop";

export interface ExploredFloor {
  readonly exploratoryQa: ExploratoryQa;
  readonly stores: OfficeStores;
  readonly fake: FakeGitHub;
  readonly model: FakeModel;
  readonly host: FakePreviewHost;
  readonly notices: Notices;
  readonly events: OfficeEvent[];
  readonly errors: unknown[];
  readonly qa: AgentRecord;
  /** The browser of each app run, oldest first. */
  readonly browsers: StandInBrowser[];
  /** Commits a file to the pull request's branch; its SHA. */
  push(file: string): Promise<string>;
  /** QA passes (or fails) the pull request at its head now. */
  report(result?: "pass" | "fail"): Promise<void>;
  /** The same, and waits until nothing is explored. */
  passes(): Promise<void>;
  close(): Promise<void>;
}

export async function exploredFloor(
  options: {
    readonly app?: StandInApp;
    readonly settings?: Partial<FloorSettings>;
    readonly stores?: OfficeStores;
    readonly secrets?: readonly FloorSecretValue[];
    readonly capped?: () => boolean;
    readonly host?: FakePreviewHost;
    readonly timeLimit?: ExploratoryQaOptions["timeLimit"];
  } = {},
): Promise<ExploredFloor> {
  const directory = await mkdtemp(join(tmpdir(), "ai-office-explored-"));
  const remote = join(directory, "remote.git");
  const seed = join(directory, "seed");
  await gitIn(directory, "init", "--quiet", "--bare", "-b", "main", remote);
  await gitIn(directory, "clone", "--quiet", remote, seed);
  await gitIn(seed, "checkout", "--quiet", "-b", "main");
  const commit = async (branch: string, file: string): Promise<string> => {
    await writeFile(join(seed, file), `${file}\n`);
    await gitIn(seed, "add", ".");
    await gitIn(seed, "commit", "--quiet", "-m", `Add ${file}`);
    await gitIn(seed, "push", "--quiet", "origin", branch);
    return gitIn(seed, "rev-parse", "HEAD");
  };
  await commit("main", "README.md");
  await gitIn(seed, "checkout", "--quiet", "-b", "basket");
  await commit("basket", "basket.ts");

  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const github = gitBackedGitHub(fake, remote);
  const stores = options.stores ?? memoryStores();
  const bus: EventBus = createEventBus({ store: memoryEventStore() });
  const events: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    events.push(event);
  });
  await createFloors({ store: stores.floors, github, events: bus }).add(
    repository,
  );
  await stores.floors.update(floorId, {
    setupCommand: "pnpm install",
    previewCommand: "pnpm dev",
    previewPort: 5173,
    exploratoryQa: true,
    ...options.settings,
  });
  fake.createIssue(repository, { title: "A basket", body: "", labels: [] });
  await github.repository(repository).createPullRequest({
    title: "A basket",
    body: "Closes #1",
    head: "basket",
    base: "main",
  });
  const qa = (await stores.agents.list(floorId)).find(
    ({ role }) => role === "qa",
  );
  if (qa === undefined) {
    throw new Error("A new Floor has a QA Agent.");
  }
  const model = createFakeModel();
  const host = options.host ?? fakePreviewHost();
  const notices = createNotices({ store: stores.notices, events: bus });
  const errors: unknown[] = [];
  const browsers: StandInBrowser[] = [];
  const exploratoryQa = createExploratoryQa({
    store: stores.explorations,
    floors: stores.floors,
    agents: stores.agents,
    reviews: stores.reviews,
    github,
    events: bus,
    notices,
    models: model,
    host,
    floorSecrets: () => Promise.resolve(options.secrets ?? []),
    capped: options.capped ?? (() => false),
    officeUrl: "http://localhost:3045",
    workDir: join(directory, "explorations"),
    cloneUrl: () => remote,
    redactor: createRedactor({ secrets: ["hunter2-hunter2"] }),
    openBrowser: () => {
      const browser = standInBrowser(options.app ?? (() => ({})));
      browsers.push(browser);
      return browser;
    },
    ...(options.timeLimit === undefined
      ? {}
      : { timeLimit: options.timeLimit }),
    probeMs: 5,
    retryMs: 1,
    onError: (error) => errors.push(error),
  });
  await exploratoryQa.start();
  let round = 0;
  const report = async (result: "pass" | "fail" = "pass"): Promise<void> => {
    round += 1;
    const headSha = (await github.repository(repository).getPullRequest(2)).head
      .sha;
    const about = { floorId, issue: 1, pullRequest: 2, round, agentId: qa.id };
    await stores.reviews.recordQaReport({
      ...about,
      headSha,
      result,
      summary: "Looked.",
      steps: "",
      commentUrl: `https://github.com/${repository}/pull/2#qa`,
      createdAt: new Date(),
    });
    await bus.publish({
      type: "qa.reported",
      version: 1,
      ...about,
      result,
      url: `https://github.com/${repository}/pull/2#qa`,
    });
  };
  return {
    exploratoryQa,
    stores,
    fake,
    model,
    host,
    notices,
    events,
    errors,
    qa,
    browsers,
    push: (file) => commit("basket", file),
    report,
    passes: async () => {
      await report();
      await exploratoryQa.idle();
    },
    close: async () => {
      await exploratoryQa.stop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
