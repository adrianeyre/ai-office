import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import type { Issue, RepositoryClient } from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import { createRedactor } from "@ai-office/shared";

import { createFloors } from "../floors/floors.ts";
import { memoryIntakeQueue } from "../intake/intake.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import { issueBranch } from "../sandbox/branch.ts";
import { memoryStores, type OfficeStores } from "../stores.ts";
import {
  createDependencyUpkeep,
  type DependencyUpkeep,
} from "./dependency-upkeep.ts";
import type { PackageRegistry } from "./registry.ts";

// For tests: a Floor whose packages Dependency Upkeep looks after, against
// the fake GitHub and a stand-in for npm's registry. It is Monday morning.

export const shop = "adrianeyre/web-shop";
export const secret = "sk-live-5555444433332222";
const day = 86_400_000;

export interface UpkeepFloor {
  readonly github: FakeGitHub;
  readonly client: RepositoryClient;
  readonly stores: OfficeStores;
  readonly bus: EventBus;
  readonly queue: ReturnType<typeof memoryIntakeQueue>;
  readonly published: OfficeEvent[];
  readonly errors: unknown[];
  readonly upkeep: DependencyUpkeep;
  /** A package on npm, its versions by how many days ago each came out. */
  publish(
    name: string,
    versions: Readonly<Record<string, number>>,
    notes?: string,
  ): void;
  pass(days: number): void;
  issues(): Promise<Issue[]>;
  /** The coder pushes the upgrades it made, and says what it did. */
  codes(
    issue: Issue,
    manifests: Readonly<Record<string, string>>,
    said: string,
  ): Promise<number>;
}

export async function upkeepFloor(
  options: {
    readonly stores?: OfficeStores;
    readonly bus?: EventBus;
    readonly manifests?: Readonly<Record<string, object | string>>;
    readonly client?: (client: RepositoryClient) => RepositoryClient;
    /** As before a restart: the same GitHub, stores and clock. */
    readonly before?: UpkeepFloor;
    readonly at?: Date;
  } = {},
): Promise<UpkeepFloor> {
  const { before } = options;
  const stores = before?.stores ?? options.stores ?? memoryStores();
  const bus =
    before?.bus ?? options.bus ?? createEventBus({ store: memoryEventStore() });
  const github = before?.github ?? createFakeGitHub();
  if (before === undefined) {
    github.installRepository(shop);
    github.grantPermissions(shop, { vulnerability_alerts: "read" });
    github.pushCommit(shop, "main", {
      files: Object.fromEntries(
        Object.entries(
          options.manifests ?? {
            "package.json": { dependencies: { lodash: "^4.17.1" } },
          },
        ).map(([path, manifest]) => [
          path,
          typeof manifest === "string" ? manifest : JSON.stringify(manifest),
        ]),
      ),
    });
    await createFloors({ store: stores.floors, github, events: bus }).add(shop);
  }
  let clock = (options.at ?? new Date("2026-12-28T08:00:00Z")).getTime();
  const packages = new Map<
    string,
    { readonly versions: Readonly<Record<string, number>>; notes: string }
  >();
  const registry: PackageRegistry = {
    facts(name) {
      const found = packages.get(name);
      return Promise.resolve(
        found && {
          versions: Object.entries(found.versions).map(([version, at]) => ({
            version,
            publishedAt: new Date(at),
            deprecated: false,
          })),
          repository: "someone/packages",
          directory: undefined,
        },
      );
    },
    notes: (name) => Promise.resolve(packages.get(name)?.notes ?? ""),
  };
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  const errors: unknown[] = [];
  const queue = memoryIntakeQueue();
  const redactor = createRedactor();
  redactor.register(secret);
  const { client: changed = (each: RepositoryClient) => each } = options;
  const upkeep = createDependencyUpkeep({
    store: stores.dependencyUpkeep,
    floors: stores.floors,
    github: {
      ...github,
      repository: (name) => changed(github.repository(name)),
    },
    events: bus,
    pipeline: createPipeline({ github, events: bus }),
    queue,
    alerts: stores.securityAlerts,
    registry,
    timeZone: () => Promise.resolve("UTC"),
    redactor,
    now: () => new Date(clock),
    onError: (error) => {
      errors.push(error);
    },
  });
  const client = github.repository(shop);
  return {
    github,
    client,
    stores,
    bus,
    queue,
    published,
    errors,
    upkeep,
    publish(name, versions, notes = "") {
      packages.set(name, {
        versions: Object.fromEntries(
          Object.entries(versions).map(([version, days]) => [
            version,
            clock - days * day,
          ]),
        ),
        notes,
      });
    },
    pass(days) {
      clock += days * day;
    },
    issues: async () =>
      (await client.listIssues({ state: "all" })).sort(
        (a, b) => a.number - b.number,
      ),
    async codes(issue, manifests, said) {
      const head = issueBranch(issue.number, issue.title);
      github.pushCommit(shop, head, { files: manifests });
      const [open] = await client.listPullRequests({ head });
      const { number } =
        open ??
        (await client.createPullRequest({
          title: issue.title,
          body: `Closes #${String(issue.number)}`,
          head,
          base: "main",
        }));
      await upkeep.delivered({
        floorId: "web-shop",
        issue: issue.number,
        pullRequest: number,
        text: said,
      });
      return number;
    },
  };
}
