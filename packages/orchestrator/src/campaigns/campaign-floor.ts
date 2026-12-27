import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import type { Issue, RepositoryClient } from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import type { Campaign, CampaignInput } from "@ai-office/shared";

import { createFloors } from "../floors/floors.ts";
import { memoryIntakeQueue } from "../intake/intake.ts";
import { createFakeModel, type FakeModel } from "../models/fake-model.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import { createPipeline, type Pipeline } from "../pipeline/pipeline.ts";
import { issueBranch } from "../sandbox/branch.ts";
import { memoryStores, type OfficeStores } from "../stores.ts";
import { createCampaigns, type Campaigns } from "./campaigns.ts";

// For tests: a Floor with files that use an old name, for a Campaign to
// change, against the fake GitHub. The search reads the fake's default
// branch; `search.ts` has tests of its own, with Git.

export const shop = "adrianeyre/web-shop";

export interface CampaignFloor {
  readonly github: FakeGitHub;
  readonly client: RepositoryClient;
  readonly stores: OfficeStores;
  readonly bus: EventBus;
  readonly notices: Notices;
  readonly pipeline: Pipeline;
  readonly model: FakeModel;
  readonly queue: ReturnType<typeof memoryIntakeQueue>;
  readonly published: OfficeEvent[];
  readonly errors: unknown[];
  readonly campaigns: Campaigns;
  pass(ms: number): void;
  /** Creates a Campaign and confirms every Place. */
  begin(input?: Partial<CampaignInput>): Promise<number>;
  board(id: number): Promise<Campaign>;
  /** A group's issue. */
  issue(id: number, group: number): Promise<Issue>;
  /** The coder changes `files` for a group and opens its pull request. */
  codes(id: number, group: number, files?: readonly string[]): Promise<number>;
  /** It is worked, merged and looked at. */
  merges(id: number, group: number): Promise<void>;
  /** It is handed to the Owner as blocked. */
  blocks(id: number, group: number): Promise<void>;
  eventsOf(type: string): OfficeEvent[];
}

export const paths = (count: number, folder = "src"): string[] =>
  Array.from(
    { length: count },
    (_, index) => `${folder}/${String(index + 1).padStart(3, "0")}.ts`,
  );

export async function campaignFloor(
  options: {
    readonly stores?: OfficeStores;
    readonly bus?: EventBus;
    readonly files?: number;
    readonly client?: (client: RepositoryClient) => RepositoryClient;
    /** As before a restart: the same GitHub and stores. */
    readonly before?: CampaignFloor;
  } = {},
): Promise<CampaignFloor> {
  const { before } = options;
  const stores = before?.stores ?? options.stores ?? memoryStores();
  const bus =
    before?.bus ?? options.bus ?? createEventBus({ store: memoryEventStore() });
  const github = before?.github ?? createFakeGitHub();
  if (before === undefined) {
    github.installRepository(shop);
    github.pushCommit(shop, "main", {
      files: Object.fromEntries(
        paths(options.files ?? 12).map((path) => [path, "oldName();\n"]),
      ),
    });
    await createFloors({ store: stores.floors, github, events: bus }).add(shop);
  }
  const client = github.repository(shop);
  let clock = Date.parse("2026-12-28T09:00:00Z");
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  const errors: unknown[] = [];
  const queue = memoryIntakeQueue();
  const notices = createNotices({ store: stores.notices, events: bus });
  const pipeline = createPipeline({ github, events: bus });
  const model = createFakeModel();
  const { client: changed = (each: RepositoryClient) => each } = options;
  const campaigns = createCampaigns({
    store: stores.campaigns,
    floors: stores.floors,
    agents: stores.agents,
    github: {
      ...github,
      repository: (name) => changed(github.repository(name)),
    },
    events: bus,
    notices,
    pipeline,
    queue,
    models: model,
    search: {
      async find({ branch, pattern }) {
        const found: string[] = [];
        for (const path of await client.listFiles(branch)) {
          const text = await client.getFileContent(path, branch);
          if (new RegExp(pattern).test(text ?? "")) {
            found.push(path);
          }
        }
        return found.sort();
      },
    },
    now: () => new Date(clock),
    onError: (error) => {
      errors.push(error);
    },
  });
  const groupOf = async (id: number, group: number) => {
    const found = (await campaigns.get("web-shop", id)).groups.find(
      ({ number }) => number === group,
    );
    if (found === undefined) {
      throw new Error(`There is no group ${String(group)}.`);
    }
    return found;
  };
  const floor: CampaignFloor = {
    github,
    client,
    stores,
    bus,
    notices,
    pipeline,
    model,
    queue,
    published,
    errors,
    campaigns,
    pass(ms) {
      clock += ms;
    },
    async begin(input = {}) {
      const { id } = await campaigns.create("web-shop", {
        name: "Rename oldName",
        instructions: "Call newName in place of oldName.",
        pattern: "oldName\\(",
        globs: [],
        groupSize: 10,
        ...input,
      });
      await campaigns.confirm("web-shop", id, []);
      await campaigns.look();
      return id;
    },
    board: (id) => campaigns.get("web-shop", id),
    async issue(id, group) {
      return client.getIssue((await groupOf(id, group)).issue ?? 0);
    },
    async codes(id, group, given) {
      const issue = await floor.issue(id, group);
      const files = given ?? (await groupOf(id, group)).files;
      const head = issueBranch(issue.number, issue.title);
      github.pushCommit(shop, head, {
        files: Object.fromEntries(files.map((path) => [path, "newName();\n"])),
      });
      const { number } = await client.createPullRequest({
        title: issue.title,
        body: `Closes #${String(issue.number)}`,
        head,
        base: "main",
      });
      return number;
    },
    async merges(id, group) {
      github.mergePullRequest(shop, await floor.codes(id, group));
      await campaigns.look();
    },
    async blocks(id, group) {
      const issue = await floor.issue(id, group);
      await pipeline.move(
        { id: "web-shop", repository: shop },
        issue.number,
        "needs-human",
      );
      await campaigns.look();
    },
    eventsOf: (type) => published.filter((event) => event.type === type),
  };
  return floor;
}
