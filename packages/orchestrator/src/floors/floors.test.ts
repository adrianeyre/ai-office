import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import {
  createLiveGitHub,
  GitHubError,
  type GitHubApp,
} from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  defaultQualitySettings,
  defaultAlertSeverities,
  defaultCompetingAttempts,
  floorErrorCodes,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { FloorError } from "./errors.ts";
import { createFloors, floorSlug, type Floors } from "./floors.ts";
import {
  databaseRepositoryStore,
  memoryRepositoryStore,
  type RepositoryStore,
} from "./repositories.ts";
import {
  databaseFloorStore,
  memoryFloorStore,
  type FloorStore,
} from "./store.ts";
import { memoryStores } from "../stores.ts";

// Floors against the fake GitHub (PRD FR-6, FR-7, FR-9). Every case runs
// twice: with the Floors in memory, and in Postgres 18.

interface Setup {
  readonly floors: Floors;
  readonly fake: FakeGitHub;
  readonly store: FloorStore;
  readonly bus: EventBus;
  /** Every event published so far. */
  readonly events: () => Promise<OfficeEvent[]>;
}

const start = new Date("2026-10-08T12:00:00.000Z");

function setUp(store: FloorStore, bus: EventBus, github?: GitHubApp): Setup {
  const fake = createFakeGitHub();
  fake.installRepository("adrianeyre/web-shop");
  fake.installRepository("adrianeyre/Blog_2026", { defaultBranch: "trunk" });
  fake.installRepository("acme/web-shop");
  let tick = 0;
  return {
    floors: createFloors({
      store,
      github: github ?? fake,
      events: bus,
      // Each Floor a second after the one before.
      now: () => new Date(start.getTime() + 1000 * tick++),
    }),
    fake,
    store,
    bus,
    events: async () => (await bus.eventsAfter(0)).map(({ event }) => event),
  };
}

const refusal = async (promise: Promise<unknown>): Promise<FloorError> => {
  const error = await promise.then(
    () => undefined,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(FloorError);
  return error as FloorError;
};

type Case = [name: string, run: (setup: Setup) => Promise<void>];

const cases: Case[] = [
  [
    "adds a Floor from an installed repository, with the default settings",
    async ({ floors, events }) => {
      const floor = await floors.add("adrianeyre/web-shop");
      expect(floor).toEqual({
        id: "web-shop",
        githubRepositoryId: expect.any(Number) as unknown,
        repository: "adrianeyre/web-shop",
        name: "web-shop",
        defaultBranch: "main",
        setupCommand: "",
        testCommand: "",
        mergePolicy: "send_to_me",
        roundCap: 10,
        stallDetection: true,
        // Proofs (FR-152): off without a template that turns them on.
        proofsRequired: false,
        mergeWatch: true,
        ownerOnlyPaths: [],
        changedLinesLimit: null,
        ...defaultQualitySettings,
        previewCommand: "",
        previewPort: null,
        briefOutput: false,
        tokenCaps: { daily: null, monthly: null },
        concurrencyLimit: null,
        // Queued work starts in age order with other Floors' (#25).
        priority: 0,
        // Its reviewer Agent (#21).
        requiredReviewerAgentIds: [expect.any(String)],
        planApproval: true,
        mostAgents: 8,
        spinOffFromChat: true,
        hourlyStatusUpdates: true,
        workHours: null,
        freshStartThreshold: 85,
        // The office's Git identity (#23).
        learnFromCorrections: true,
        correctionsDay: 1,
        correctionsTime: "09:00",
        correctionsTokenCap: null,
        skillProposals: false,
        skillProposalsTokenCap: null,
        alertSeverities: ["critical", "high"],
        competingAttempts: { mode: "off", attempts: 2, models: [] },
        deployments: null,
        productionWatch: null,
        stagedRollouts: null,
        gitIdentity: null,
        // Added without a choice, it counts as Development (#147).
        template: { id: "development", name: "Development" },
        // Development's office, the 3D theme every Floor had before themes (#153).
        theme: "office",
        createdAt: start,
        archivedAt: null,
      });
      expect(await floors.get("web-shop")).toEqual(floor);
      expect(await floors.list()).toEqual([floor]);
      const [created, ...team] = await events();
      expect(created).toEqual({
        type: "floor.created",
        version: 1,
        floorId: "web-shop",
        name: "web-shop",
        repository: "adrianeyre/web-shop",
        template: { id: "development", name: "Development" },
      });
      // Then its four Agents (#21).
      expect(team.map(({ type }) => type)).toEqual(
        Array(4).fill("agent.created"),
      );
    },
  ],
  [
    "lists the installed repositories, with the Floor each one has",
    async ({ floors }) => {
      await floors.add("adrianeyre/Blog_2026");
      expect(await floors.installedRepositories()).toEqual([
        {
          fullName: "acme/web-shop",
          defaultBranch: "main",
          private: true,
          htmlUrl: "https://github.com/acme/web-shop",
          floorId: null,
        },
        {
          fullName: "adrianeyre/Blog_2026",
          defaultBranch: "trunk",
          private: true,
          htmlUrl: "https://github.com/adrianeyre/Blog_2026",
          floorId: "blog-2026",
        },
        {
          fullName: "adrianeyre/web-shop",
          defaultBranch: "main",
          private: true,
          htmlUrl: "https://github.com/adrianeyre/web-shop",
          floorId: null,
        },
      ]);
    },
  ],
  [
    "turns Test Strength on only with a QA Agent and a Test command, at Report only first (Test Strength PRD, FR-423)",
    async ({ floors }) => {
      await floors.add("adrianeyre/web-shop");
      const refused = await refusal(
        floors.updateSettings("web-shop", { testStrength: "report" }),
      );
      expect(refused.code).toBe(floorErrorCodes.settingNeedsMore);
      expect(refused.message).toBe(
        "Test Strength needs a QA Agent and a Test command.",
      );
      // The rest of the change is refused with it.
      await refusal(
        floors.updateSettings("web-shop", {
          testCommand: "pnpm test",
          testStrength: "required",
        }),
      );
      expect(await floors.get("web-shop")).toMatchObject({
        testCommand: "",
        testStrength: "off",
      });
    },
  ],
  [
    "finds one installed repository by its name, with its Floor, without listing them all",
    async ({ floors }) => {
      await floors.add("adrianeyre/Blog_2026");
      expect(await floors.installedRepository("adrianeyre/Blog_2026")).toEqual({
        fullName: "adrianeyre/Blog_2026",
        defaultBranch: "trunk",
        private: true,
        htmlUrl: "https://github.com/adrianeyre/Blog_2026",
        floorId: "blog-2026",
      });
      expect(
        (await floors.installedRepository("acme/web-shop")).floorId,
      ).toBeNull();
      const error = await refusal(
        floors.installedRepository("adrianeyre/secret"),
      );
      expect(error.code).toBe(floorErrorCodes.notInstalled);
      expect(error.message).toBe(
        "The GitHub App is not installed on adrianeyre/secret. Install it there first.",
      );
    },
  ],
  [
    "refuses a repository that is already a Floor",
    async ({ floors, events }) => {
      await floors.add("adrianeyre/web-shop");
      for (const name of ["adrianeyre/web-shop", "AdrianEyre/Web-Shop"]) {
        const error = await refusal(floors.add(name));
        expect(error.code).toBe(floorErrorCodes.floorExists);
        expect(error.message).toBe(
          'adrianeyre/web-shop is already a Floor ("web-shop").',
        );
      }
      expect(await floors.list()).toHaveLength(1);
      // floor.created and its four agent.created, once.
      expect(await events()).toHaveLength(5);
    },
  ],
  [
    "refuses the same repository added twice at once",
    async ({ floors, store }) => {
      const results = await Promise.allSettled([
        floors.add("adrianeyre/web-shop"),
        floors.add("adrianeyre/web-shop"),
      ]);
      expect(results.map(({ status }) => status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(await store.list({ includeArchived: true })).toHaveLength(1);
    },
  ],
  [
    "refuses an archived Floor's repository: it is still that Floor",
    async ({ floors }) => {
      await floors.add("adrianeyre/web-shop");
      await floors.archive("web-shop");
      const error = await refusal(floors.add("adrianeyre/web-shop"));
      expect(error.code).toBe(floorErrorCodes.floorExists);
    },
  ],
  [
    "refuses a repository the App is not installed on",
    async ({ floors }) => {
      const error = await refusal(floors.add("adrianeyre/secret"));
      expect(error.code).toBe(floorErrorCodes.notInstalled);
      expect(error.message).toBe(
        "The GitHub App is not installed on adrianeyre/secret. Install it there first.",
      );
      expect(await floors.list()).toEqual([]);
    },
  ],
  [
    "gives Floors of repositories with the same name different ids",
    async ({ floors }) => {
      await floors.add("adrianeyre/web-shop");
      const second = await floors.add("acme/web-shop");
      expect(second.id).toBe("web-shop-2");
      expect((await floors.list()).map(({ id }) => id)).toEqual([
        "web-shop",
        "web-shop-2",
      ]);
    },
  ],
  [
    "changes settings, recording which ones changed",
    async ({ floors, events }) => {
      await floors.add("adrianeyre/web-shop");
      const updated = await floors.updateSettings("web-shop", {
        name: "Web shop",
        mergePolicy: "auto_merge",
        roundCap: 5,
        stallDetection: true,
        setupCommand: "pnpm install",
        testCommand: "pnpm test",
        tokenCaps: { daily: 2_000_000, monthly: null },
        concurrencyLimit: 2,
        planApproval: false,
        freshStartThreshold: 70,
        // Unchanged, so not recorded as a change.
        defaultBranch: "main",
      });
      expect(updated).toMatchObject({
        name: "Web shop",
        mergePolicy: "auto_merge",
        roundCap: 5,
        stallDetection: true,
        setupCommand: "pnpm install",
        testCommand: "pnpm test",
        tokenCaps: { daily: 2_000_000, monthly: null },
        concurrencyLimit: 2,
        planApproval: false,
        freshStartThreshold: 70,
        defaultBranch: "main",
      });
      expect(await floors.get("web-shop")).toEqual(updated);
      // Each before and after: a Token Cap by its period.
      const [recorded] = (await events()).filter(
        ({ type }) => type === "config.changed",
      );
      expect(recorded).toMatchObject({
        changes: expect.arrayContaining([
          { key: "name", before: "web-shop", after: "Web shop" },
          { key: "tokenCaps.daily", before: null, after: 2_000_000 },
          { key: "planApproval", before: true, after: false },
        ]) as unknown,
      });

      // Changing nothing records nothing.
      await floors.updateSettings("web-shop", { roundCap: 5 });
      expect(
        (await events()).filter(({ type }) => type === "config.changed"),
      ).toEqual([
        expect.objectContaining({
          type: "config.changed",
          version: 1,
          scope: "floor",
          floorId: "web-shop",
          keys: [
            "name",
            "mergePolicy",
            "roundCap",
            "setupCommand",
            "testCommand",
            "tokenCaps.daily",
            "concurrencyLimit",
            "planApproval",
            "freshStartThreshold",
          ],
        }),
      ]);
    },
  ],
  [
    "renames a Floor to a name unique among the Floors in use, whatever its case, keeping its id",
    async ({ floors, events }) => {
      await floors.add("adrianeyre/web-shop");
      await floors.add("adrianeyre/Blog_2026");
      await floors.add("acme/web-shop");
      await floors.archive("web-shop-2");
      const renamed = await floors.updateSettings("web-shop", {
        name: "Storefront",
      });
      expect(renamed).toMatchObject({
        id: "web-shop",
        repository: "adrianeyre/web-shop",
        name: "Storefront",
      });
      expect((await floors.get("web-shop")).name).toBe("Storefront");
      expect((await floors.list()).map(({ name }) => name)).toEqual([
        "Storefront",
        "Blog_2026",
      ]);

      // Another Floor in use has it, whatever its case.
      const clash = await refusal(
        floors.updateSettings("blog-2026", { name: "STOREFRONT" }),
      );
      expect(clash.code).toBe(floorErrorCodes.floorNameTaken);
      expect(clash.message).toBe(
        'Another Floor is called "Storefront". Choose another name.',
      );
      expect((await floors.get("blog-2026")).name).toBe("Blog_2026");
      // An archived Floor's name is free; a Floor may change its own case.
      await floors.updateSettings("blog-2026", { name: "Web-Shop" });
      await floors.updateSettings("web-shop", { name: "storefront" });

      const renames = (await events()).filter(
        ({ type }) => type === "floor.renamed",
      );
      expect(renames).toEqual([
        {
          type: "floor.renamed",
          version: 1,
          floorId: "web-shop",
          name: "Storefront",
          previousName: "web-shop",
        },
        {
          type: "floor.renamed",
          version: 1,
          floorId: "blog-2026",
          name: "Web-Shop",
          previousName: "Blog_2026",
        },
        {
          type: "floor.renamed",
          version: 1,
          floorId: "web-shop",
          name: "storefront",
          previousName: "Storefront",
        },
      ]);
      // Each rename is a settings change too, which open pages read again on.
      expect(
        (await events())
          .filter(
            (event) =>
              event.type === "config.changed" && event.floorId === "web-shop",
          )
          .map((event) => event.type === "config.changed" && event.keys),
      ).toEqual([["name"], ["name"]]);
    },
  ],
  [
    "changes the default branch only to a branch the repository has",
    async ({ floors, fake }) => {
      await floors.add("adrianeyre/web-shop");
      const error = await refusal(
        floors.updateSettings("web-shop", { defaultBranch: "develop" }),
      );
      expect(error.code).toBe(floorErrorCodes.branchNotFound);
      expect((await floors.get("web-shop")).defaultBranch).toBe("main");

      fake.pushCommit("adrianeyre/web-shop", "develop");
      expect(
        (await floors.updateSettings("web-shop", { defaultBranch: "develop" }))
          .defaultBranch,
      ).toBe("develop");
    },
  ],
  [
    "archives a Floor: hidden, its intake stopped, its record kept",
    async ({ floors, events }) => {
      await floors.add("adrianeyre/web-shop");
      await floors.add("adrianeyre/Blog_2026");
      const archived = await floors.archive("web-shop");
      expect(archived.archivedAt).toBeInstanceOf(Date);
      expect((await floors.list()).map(({ id }) => id)).toEqual(["blog-2026"]);
      expect((await floors.active()).map(({ id }) => id)).toEqual([
        "blog-2026",
      ]);
      expect(await floors.get("web-shop")).toEqual(archived);
      expect((await events()).at(-1)).toEqual({
        type: "floor.archived",
        version: 1,
        floorId: "web-shop",
      });
      // Its row is still marked as a Floor in the repository list.
      expect(
        (await floors.installedRepositories()).find(
          ({ fullName }) => fullName === "adrianeyre/web-shop",
        )?.floorId,
      ).toBe("web-shop");
    },
  ],
  [
    "refuses to change or archive an archived Floor",
    async ({ floors, events }) => {
      await floors.add("adrianeyre/web-shop");
      await floors.archive("web-shop");
      const before = (await events()).length;
      for (const attempt of [
        () => floors.updateSettings("web-shop", { roundCap: 4 }),
        () => floors.archive("web-shop"),
      ]) {
        expect((await refusal(attempt())).code).toBe(
          floorErrorCodes.floorArchived,
        );
      }
      expect((await floors.get("web-shop")).roundCap).toBe(10);
      expect(await events()).toHaveLength(before);
    },
  ],
  [
    "answers floor_not_found for a Floor that does not exist",
    async ({ floors }) => {
      for (const attempt of [
        () => floors.get("nowhere"),
        () => floors.updateSettings("nowhere", { roundCap: 4 }),
        () => floors.archive("nowhere"),
      ]) {
        expect((await refusal(attempt())).code).toBe(
          floorErrorCodes.floorNotFound,
        );
      }
    },
  ],
];

describe("Floors, kept in memory", () => {
  for (const [name, run] of cases) {
    it(name, () =>
      run(
        setUp(
          memoryFloorStore(),
          createEventBus({ store: memoryEventStore() }),
        ),
      ),
    );
  }
});

describe("Floors, kept in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, ({ database }) =>
      run(
        setUp(
          databaseFloorStore(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
      ),
    );
  }

  postgresTest(
    "allows one Floor per repository, archived or not",
    async ({ database }) => {
      const store = databaseFloorStore(database.db);
      const floor = {
        id: "web-shop",
        githubRepositoryId: 101,
        repository: "adrianeyre/web-shop",
        name: "web-shop",
        defaultBranch: "main",
        setupCommand: "",
        testCommand: "",
        mergePolicy: "send_to_me" as const,
        roundCap: 3,
        stallDetection: true,
        proofsRequired: false,
        mergeWatch: true,
        ownerOnlyPaths: [],
        changedLinesLimit: null,
        ...defaultQualitySettings,
        previewCommand: "",
        previewPort: null,
        briefOutput: false,
        tokenCaps: { daily: null, monthly: null },
        concurrencyLimit: null,
        priority: 0,
        requiredReviewerAgentIds: [],
        planApproval: true,
        mostAgents: 8,
        spinOffFromChat: true,
        hourlyStatusUpdates: true,
        workHours: null,
        freshStartThreshold: 85,
        learnFromCorrections: true,
        correctionsDay: 1,
        correctionsTime: "09:00",
        correctionsTokenCap: null,
        skillProposals: false,
        skillProposalsTokenCap: null,
        alertSeverities: [...defaultAlertSeverities],
        competingAttempts: defaultCompetingAttempts,
        deployments: null,
        productionWatch: null,
        stagedRollouts: null,
        gitIdentity: null,
        template: { id: "development", name: "Development" },
        theme: "office" as const,
        createdAt: start,
        archivedAt: null,
      };
      expect(await store.create(floor, [])).toBe("created");
      await store.archive("web-shop", start);
      expect(await store.create({ ...floor, id: "web-shop-2" }, [])).toBe(
        "repository_taken",
      );
      expect(
        await store.create({ ...floor, githubRepositoryId: 102 }, []),
      ).toBe("id_taken");
    },
  );
});

/** GitHub's answers to being asked for every repository, one after another. */
interface SavedSetup {
  readonly floors: Floors;
  readonly names: () => Promise<string[]>;
  answer: GitHubApp["repositories"];
}

function savedSetUp(
  store: FloorStore,
  repositories: RepositoryStore,
): SavedSetup {
  const fake = createFakeGitHub();
  const floors = createFloors({
    store,
    github: {
      installations: () => fake.installations(),
      repositories: (onMissed) => setup.answer(onMissed),
      repository: (fullName) => fake.repository(fullName),
    },
    repositories,
    events: createEventBus({ store: memoryEventStore() }),
  });
  fake.installRepository("adrianeyre/blog");
  const setup: SavedSetup = {
    floors,
    names: async () =>
      (await floors.savedRepositories()).map(({ fullName }) => fullName),
    answer: () => fake.repositories(),
  };
  return setup;
}

const listed = (id: number, fullName: string) => ({
  id,
  fullName,
  owner: fullName.split("/")[0] ?? "",
  name: fullName.split("/")[1] ?? "",
  defaultBranch: "main",
  private: true,
  htmlUrl: `https://github.com/${fullName}`,
});

const savedCases: [name: string, run: (setup: SavedSetup) => Promise<void>][] =
  [
    [
      "are none until GitHub is asked, then as it gave them, with their Floors now",
      async ({ floors }) => {
        expect(await floors.savedRepositories()).toEqual([]);
        const given = await floors.installedRepositories();
        expect(given).toHaveLength(1);
        expect(await floors.savedRepositories()).toEqual(given);
        await floors.add("adrianeyre/blog");
        expect(await floors.savedRepositories()).toEqual([
          { ...given[0], floorId: "blog" },
        ]);
      },
    ],
    [
      "gain the new, lose the gone and follow a rename when GitHub is asked again",
      async (setup) => {
        setup.answer = () =>
          Promise.resolve([
            listed(1, "acme/a"),
            listed(2, "acme/b"),
            listed(3, "acme/c"),
          ]);
        await setup.floors.installedRepositories();
        setup.answer = () =>
          Promise.resolve([
            listed(1, "acme/a"),
            listed(3, "acme/renamed"),
            listed(4, "acme/new"),
            // Listed twice, as the list changed while it was read.
            listed(4, "acme/new"),
          ]);
        await setup.floors.installedRepositories();
        expect(await setup.names()).toEqual([
          "acme/a",
          "acme/new",
          "acme/renamed",
        ]);
      },
    ],
    [
      "are more than one INSERT holds",
      async (setup) => {
        setup.answer = () =>
          Promise.resolve(
            Array.from({ length: 2500 }, (_, index) =>
              listed(index + 1, `acme/repo-${String(index)}`),
            ),
          );
        await setup.floors.installedRepositories();
        expect(await setup.names()).toHaveLength(2500);
      },
    ],
    [
      "are kept while GitHub, or one of the connections, cannot be asked",
      async (setup) => {
        setup.answer = () =>
          Promise.resolve([listed(1, "acme/a"), listed(2, "other/b")]);
        await setup.floors.installedRepositories();

        const down = new GitHubError(502, "Bad gateway");
        setup.answer = () => Promise.reject(down);
        await refusal(setup.floors.installedRepositories());
        expect(await setup.names()).toEqual(["acme/a", "other/b"]);

        setup.answer = (onMissed) => {
          onMissed?.(down);
          return Promise.resolve([listed(3, "acme/new")]);
        };
        await setup.floors.installedRepositories();
        expect(await setup.names()).toEqual(["acme/a", "acme/new", "other/b"]);

        // Its credentials refused, it reaches nothing any more.
        setup.answer = (onMissed) => {
          onMissed?.(new GitHubError(401, "Bad credentials"));
          return Promise.resolve([listed(3, "acme/new")]);
        };
        await setup.floors.installedRepositories();
        expect(await setup.names()).toEqual(["acme/new"]);
      },
    ],
    [
      "are none once no GitHub connection is left",
      async (setup) => {
        await setup.floors.installedRepositories();
        expect(await setup.names()).toHaveLength(1);
        setup.answer = () => createLiveGitHub().repositories();
        expect((await refusal(setup.floors.installedRepositories())).code).toBe(
          floorErrorCodes.githubNotConfigured,
        );
        expect(await setup.names()).toEqual([]);
      },
    ],
    [
      "are not replaced by an older answer that comes later",
      async (setup) => {
        const slow = Promise.withResolvers<ReturnType<typeof listed>[]>();
        setup.answer = () => slow.promise;
        const first = setup.floors.installedRepositories();
        setup.answer = () => Promise.resolve([listed(2, "acme/newer")]);
        await setup.floors.installedRepositories();
        slow.resolve([listed(1, "acme/older")]);
        await first;
        expect(await setup.names()).toEqual(["acme/newer"]);
      },
    ],
  ];

describe("a Floor with a QA Agent", () => {
  it("turns Test Strength on at Report only, then to Required", async () => {
    const stores = memoryStores();
    const github = createFakeGitHub();
    github.installRepository("adrianeyre/web-shop");
    const floors = createFloors({
      store: stores.floors,
      agents: stores.agents,
      github,
      events: createEventBus({ store: memoryEventStore() }),
    });
    await floors.add("adrianeyre/web-shop");
    const straight = await refusal(
      floors.updateSettings("web-shop", {
        testCommand: "pnpm test",
        testStrength: "required",
      }),
    );
    expect(straight.message).toBe(
      "Test Strength starts at Report only. Choose Required after that.",
    );
    await floors.updateSettings("web-shop", {
      testCommand: "pnpm test",
      testStrength: "report",
    });
    const floor = await floors.updateSettings("web-shop", {
      testStrength: "required",
    });
    expect(floor.testStrength).toBe("required");
  });
});

describe("the repositories saved", () => {
  for (const [name, run] of savedCases) {
    it(`${name}, in memory`, () =>
      run(savedSetUp(memoryFloorStore(), memoryRepositoryStore())));
    postgresTest(`${name}, in Postgres 18`, ({ database }) =>
      run(
        savedSetUp(
          databaseFloorStore(database.db),
          databaseRepositoryStore(database.db),
        ),
      ),
    );
  }
});

describe("Floors without a working GitHub", () => {
  it("refuses to add a Floor while no GitHub App or access token is set up", async () => {
    // With no GitHub at all, and with the live GitHub of no connection.
    for (const github of [undefined, createLiveGitHub()]) {
      const floors = createFloors({
        store: memoryFloorStore(),
        github,
        events: createEventBus({ store: memoryEventStore() }),
      });
      for (const attempt of [
        () => floors.add("adrianeyre/web-shop"),
        () => floors.installedRepositories(),
        () => floors.installedRepository("adrianeyre/web-shop"),
      ]) {
        const error = await refusal(attempt());
        expect(error.code).toBe(floorErrorCodes.githubNotConfigured);
        expect(error.message).toBe(
          "GitHub is not set up: add a GitHub App or an access token in Floor Settings.",
        );
      }
    }
  });

  it("says when GitHub cannot be reached", async () => {
    const down = new GitHubError(
      0,
      "GitHub could not be reached: ECONNREFUSED",
    );
    const unreachable: GitHubApp = {
      installations: () => Promise.reject(down),
      repositories: () => Promise.reject(down),
      repository: (fullName) => ({
        ...createFakeGitHub().repository(fullName),
        get: () => Promise.reject(down),
      }),
    };
    const { floors } = setUp(
      memoryFloorStore(),
      createEventBus({ store: memoryEventStore() }),
      unreachable,
    );
    for (const attempt of [
      () => floors.add("adrianeyre/web-shop"),
      () => floors.installedRepositories(),
      () => floors.installedRepository("adrianeyre/web-shop"),
    ]) {
      expect((await refusal(attempt())).code).toBe(
        floorErrorCodes.githubUnavailable,
      );
    }
  });
});

describe("a Floor's id", () => {
  it("is tried a bounded number of times", async () => {
    const fake = createFakeGitHub();
    fake.installRepository("adrianeyre/web-shop");
    const store = memoryFloorStore();
    let attempts = 0;
    const floors = createFloors({
      store: {
        ...store,
        create: () => {
          attempts += 1;
          return Promise.resolve("id_taken");
        },
      },
      github: fake,
      events: createEventBus({ store: memoryEventStore() }),
    });
    await expect(floors.add("adrianeyre/web-shop")).rejects.toThrow(
      "No free Floor id for adrianeyre/web-shop after 100 tries.",
    );
    expect(attempts).toBe(100);
  });

  it("is a slug of the repository's name", () => {
    expect(floorSlug("web-shop")).toBe("web-shop");
    expect(floorSlug("Blog_2026")).toBe("blog-2026");
    expect(floorSlug("my.site.io")).toBe("my-site-io");
    expect(floorSlug("--Ünïcode--")).toBe("n-code");
    expect(floorSlug("___")).toBe("floor");
    expect(floorSlug("a".repeat(60))).toHaveLength(40);
  });
});
