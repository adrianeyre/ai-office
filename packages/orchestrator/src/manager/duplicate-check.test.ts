import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  defaultIntakeSettings,
  triageActions,
  type IssueSize,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import type { AgentRecord } from "../agents/store.ts";
import { createFloors } from "../floors/floors.ts";
import {
  createIntake,
  memoryIntakeQueue,
  type Intake,
} from "../intake/intake.ts";
import { createFakeModel, type FakeModel } from "../models/fake-model.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { closest, createDuplicateCheck, wordsOf } from "./duplicate-check.ts";
import { createTriage } from "./triage.ts";

// The duplicate check at triage (Duplicate check PRD, FR-309 to FR-315), as
// the server runs it: intake, triage and the check over the fake GitHub,
// with a fake model standing in for the Manager's. Its key scenarios (§6),
// from memory and from Postgres 18.

const webShop = "adrianeyre/web-shop";

const criteria = "\n\n## Acceptance criteria\n\n- [ ] It works";
const darkTheme = {
  title: "Add a dark theme",
  body: `A dark theme for the whole site, with a switch in the header.${criteria}`,
};
const nightColours = {
  title: "Let people switch the site to night colours",
  body: `Shoppers want dark colours at night: a theme switch.${criteria}`,
  labels: ["ai-office"],
};
const discount = {
  title: "Totals ignore the discount",
  body: `The basket total ignores a discount code.${criteria}`,
  labels: ["ai-office"],
};

const clear = JSON.stringify({
  clear: true,
  priority: "normal",
  size: "small",
  reason: "It is clear.",
  questions: [],
});
const matches = (match: string | null, reason = "Same outcome."): string =>
  JSON.stringify({ match, reason });

interface Setup {
  readonly github: FakeGitHub;
  readonly stores: OfficeStores;
  readonly bus: EventBus;
  readonly model: FakeModel;
  readonly notices: Notices;
  readonly intake: Intake;
  readonly manager: AgentRecord;
  readonly related: Map<number, readonly number[]>;
  readonly specIssues: Map<number, IssueSize | null>;
  readonly errors: unknown[];
  /** The issues picked up by one intake round. */
  poll(): Promise<number[]>;
}

async function setUp(stores: OfficeStores, bus: EventBus): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository(webShop);
  await createFloors({ store: stores.floors, github, events: bus }).add(
    webShop,
  );
  const manager = (await stores.agents.list("web-shop")).find(
    ({ role }) => role === "manager",
  );
  if (manager === undefined) {
    throw new Error("The Floor has no Manager.");
  }
  const model = createFakeModel();
  const notices = createNotices({ store: stores.notices, events: bus });
  const related = new Map<number, readonly number[]>();
  const specIssues = new Map<number, IssueSize | null>();
  const errors: unknown[] = [];
  const triage = createTriage({
    floors: stores.floors,
    agents: stores.agents,
    github,
    models: model,
    notices,
    events: bus,
    store: stores.triage,
    specIssues: () => Promise.resolve(specIssues),
    duplicates: createDuplicateCheck({
      github,
      models: model,
      triage: stores.triage,
      dismissed: stores.dismissedMatches,
      related: (_, issue) => Promise.resolve(new Set(related.get(issue) ?? [])),
      onError: (error) => errors.push(error),
    }),
  });
  const intake = createIntake({
    floors: stores.floors,
    github,
    pipeline: createPipeline({ github, events: bus }),
    queue: memoryIntakeQueue(),
    events: bus,
    settings: () => Promise.resolve(defaultIntakeSettings),
    triage,
  });
  return {
    github,
    stores,
    bus,
    model,
    notices,
    intake,
    manager,
    related,
    specIssues,
    errors,
    poll: async () => {
      const report = await intake.poll();
      expect(report.failed).toEqual([]);
      return report.pickedUp.map(({ issue }) => issue);
    },
  };
}

/** The one open Notice, and how to take its one action. */
const openNotice = async ({ notices }: Setup) => {
  const open = await notices.open();
  expect(open).toHaveLength(1);
  const [notice] = open;
  const action = notice?.actions[0];
  if (notice === undefined || action === undefined) {
    throw new Error("There is no Notice with an action.");
  }
  return { ...notice, take: () => notices.act(notice.id, action.id) };
};

/** Merges a pull request on the default branch, as the Owner might. */
const mergeFix = async (
  { github }: Setup,
  input: { title: string; body: string },
) => {
  const client = github.repository(webShop);
  const main = await client.getBranch("main");
  await client.createBranch("fix", main?.sha ?? "");
  github.pushCommit(webShop, "fix", {
    files: { "total.ts": "fixed" },
    message: input.title,
  });
  const pull = await client.createPullRequest({
    ...input,
    head: "fix",
    base: "main",
  });
  await client.mergePullRequest(pull.number, { method: "merge" });
  return pull;
};

type Case = [name: string, run: (setup: Setup) => Promise<void>];

const cases: Case[] = [
  [
    "holds an issue that asks for the same outcome as an open one, with a link and the reason (AC2)",
    async (setup) => {
      const { github, model, manager, bus } = setup;
      const first = github.createIssue(webShop, darkTheme);
      const second = github.createIssue(webShop, nightColours);
      model.answer(
        manager.id,
        matches(`issue-${String(first.number)}`, "Both ask for a dark theme."),
      );

      expect(await setup.poll()).toEqual([]);
      const notice = await openNotice(setup);
      expect(notice).toMatchObject({
        kind: "action",
        title: `#${String(second.number)} looks like a duplicate of #${String(first.number)}: ${nightColours.title}`,
        issue: { number: second.number },
        positions: [
          {
            label: `#${String(first.number)} ${darkTheme.title}`,
            text: "Both ask for a dark theme.",
            url: first.htmlUrl,
          },
        ],
        actions: [
          { id: triageActions.notADuplicate, label: "Not a duplicate" },
        ],
      });
      expect(
        (await bus.eventsAfter(0))
          .map(({ event }) => event)
          .filter(({ type }) => type === "issue.flagged"),
      ).toMatchObject([
        {
          issue: second.number,
          kind: "issue",
          ref: String(first.number),
          reason: "Both ask for a dark theme.",
        },
      ]);

      // It waits, asking no model again, and GitHub is left alone (AC4).
      expect(await setup.poll()).toEqual([]);
      expect(model.requests).toHaveLength(1);
      const client = github.repository(webShop);
      for (const { number } of [first, second]) {
        expect((await client.getIssue(number)).state).toBe("open");
        expect(await client.listComments(number)).toEqual([]);
      }
      expect((await client.getIssue(second.number)).labels).toEqual([
        "ai-office",
      ]);
    },
  ],
  [
    "is not flagged for that pair again once the Owner says so, from either side (AC5)",
    async (setup) => {
      const { github, model, manager } = setup;
      const first = github.createIssue(webShop, darkTheme);
      const second = github.createIssue(webShop, nightColours);
      model.answer(manager.id, matches(`issue-${String(first.number)}`));
      await setup.poll();
      await (await openNotice(setup)).take();

      // Triaged at the next check, with no question of duplicates left.
      model.answer(manager.id, clear);
      expect(await setup.poll()).toEqual([second.number]);
      expect(model.requests).toHaveLength(2);

      // The other of the two, picked up later, is not compared either.
      github.setLabel(webShop, first.number, "ai-office");
      model.answer(manager.id, clear);
      expect(await setup.poll()).toEqual([first.number]);
      expect(model.requests).toHaveLength(3);
      expect(await setup.notices.open()).toEqual([]);
    },
  ],
  [
    "holds an issue that a merged pull request has fixed, until the Owner says it has not (AC3)",
    async (setup) => {
      const { github, model, manager } = setup;
      const pull = await mergeFix(setup, {
        title: "Take the discount off basket totals",
        body: "A discount code now lowers the basket total.",
      });
      const issue = github.createIssue(webShop, discount);
      model.answer(
        manager.id,
        matches(`pull-request-${String(pull.number)}`, "It fixed the total."),
      );
      expect(await setup.poll()).toEqual([]);
      const notice = await openNotice(setup);
      expect(notice).toMatchObject({
        title: `#${String(issue.number)} looks already fixed by pull request #${String(pull.number)}: ${discount.title}`,
        positions: [{ text: "It fixed the total.", url: pull.htmlUrl }],
        actions: [{ id: triageActions.notFixedYet, label: "Not fixed yet" }],
      });
      await notice.take();
      model.answer(manager.id, clear);
      expect(await setup.poll()).toEqual([issue.number]);
    },
  ],
  [
    "holds an issue that a commit pushed to the default branch has fixed (AC3)",
    async (setup) => {
      const { github, model, manager } = setup;
      const sha = github.pushCommit(webShop, "main", {
        files: { "total.ts": "fixed" },
        message: "Take the discount off the basket total",
      });
      github.createIssue(webShop, discount);
      model.answer(manager.id, matches(`commit-${sha.slice(0, 12)}`));
      expect(await setup.poll()).toEqual([]);
      const notice = await openNotice(setup);
      expect(notice.title).toContain(`by commit ${sha.slice(0, 7)}`);
      expect(notice.positions[0]?.url).toContain(sha);
    },
  ],
  [
    "carries on with triage when nothing matches, or the answer names something not listed",
    async (setup) => {
      const { github, model, manager } = setup;
      const first = github.createIssue(webShop, darkTheme);
      const second = github.createIssue(webShop, nightColours);
      model.answer(manager.id, matches("issue-999"), clear);
      expect(await setup.poll()).toEqual([second.number]);
      github.setLabel(webShop, first.number, "ai-office");
      model.answer(manager.id, matches(null), clear);
      expect(await setup.poll()).toEqual([first.number]);
      expect(setup.errors).toEqual([]);
    },
  ],
  [
    "never compares issues made together, or one filed from a Spec (AC6)",
    async (setup) => {
      const { github, model, manager, related, specIssues } = setup;
      const first = github.createIssue(webShop, darkTheme);
      const second = github.createIssue(webShop, nightColours);
      related.set(second.number, [first.number]);
      model.answer(manager.id, clear);
      expect(await setup.poll()).toEqual([second.number]);
      expect(model.requests).toHaveLength(1);

      const fromSpec = github.createIssue(webShop, nightColours);
      specIssues.set(fromSpec.number, null);
      expect(await setup.poll()).toEqual([fromSpec.number]);
      expect(model.requests).toHaveLength(1);
    },
  ],
  [
    "does not count a pull request that did a related issue's part as the fix",
    async (setup) => {
      const { github, model, manager, related } = setup;
      const part = github.createIssue(webShop, darkTheme);
      await mergeFix(setup, {
        title: "Take the discount off basket totals",
        body: `A discount code now lowers the basket total.\n\nCloses #${String(part.number)}`,
      });
      const issue = github.createIssue(webShop, discount);
      related.set(issue.number, [part.number]);
      model.answer(manager.id, clear);
      expect(await setup.poll()).toEqual([issue.number]);
      expect(model.requests).toHaveLength(1);
    },
  ],
  [
    "never has two copies wait on each other: the older goes on",
    async (setup) => {
      const { github, model, manager } = setup;
      const first = github.createIssue(webShop, {
        ...darkTheme,
        labels: ["ai-office"],
      });
      github.createIssue(webShop, nightColours);
      // The older is compared with nothing: the newer is not let through.
      model.answer(manager.id, clear, matches(`issue-${String(first.number)}`));
      expect(await setup.poll()).toEqual([first.number]);
      expect(await setup.notices.open()).toHaveLength(1);
    },
  ],
  [
    "flags an older issue against a newer one already being worked",
    async (setup) => {
      const { github, model, manager } = setup;
      const older = github.createIssue(webShop, darkTheme);
      const newer = github.createIssue(webShop, nightColours);
      model.answer(manager.id, matches(null), clear);
      expect(await setup.poll()).toEqual([newer.number]);
      github.setLabel(webShop, older.number, "ai-office");
      model.answer(manager.id, matches(`issue-${String(newer.number)}`));
      expect(await setup.poll()).toEqual([]);
      expect((await openNotice(setup)).title).toContain(
        `duplicate of #${String(newer.number)}`,
      );
    },
  ],
  [
    "triages a flagged issue again once the other is closed, and closes its Notice",
    async (setup) => {
      const { github, model, manager } = setup;
      const first = github.createIssue(webShop, darkTheme);
      const second = github.createIssue(webShop, nightColours);
      model.answer(manager.id, matches(`issue-${String(first.number)}`));
      await setup.poll();
      await github.repository(webShop).closeIssue(first.number);
      model.answer(manager.id, clear);
      expect(await setup.poll()).toEqual([second.number]);
      expect(await setup.notices.open()).toEqual([]);
    },
  ],
  [
    "carries on when the Model cannot be asked, or gives no valid answer twice (AC7)",
    async (setup) => {
      const { github, model, manager, errors } = setup;
      github.createIssue(webShop, darkTheme);
      const second = github.createIssue(webShop, nightColours);
      model.answer(manager.id, new Error("The Gateway is down."), clear);
      expect(await setup.poll()).toEqual([second.number]);
      expect(errors).toHaveLength(1);

      const third = github.createIssue(webShop, nightColours);
      model.answer(manager.id, "No idea.", "Still none.", clear);
      expect(await setup.poll()).toEqual([third.number]);
      expect(errors).toHaveLength(2);
      expect(await setup.notices.open()).toEqual([]);
    },
  ],
];

describe("the duplicate check, in memory", () => {
  for (const [name, run] of cases) {
    it(name, async () => {
      await run(
        await setUp(
          memoryStores(),
          createEventBus({ store: memoryEventStore() }),
        ),
      );
    });
  }

  it("carries on when GitHub cannot be asked (AC7)", async () => {
    const setup = await setUp(
      memoryStores(),
      createEventBus({ store: memoryEventStore() }),
    );
    const { github, model, manager, errors } = setup;
    const check = createDuplicateCheck({
      github: {
        ...github,
        repository: (name) => ({
          ...github.repository(name),
          listIssues: () => Promise.reject(new Error("GitHub is down.")),
        }),
      },
      models: model,
      triage: setup.stores.triage,
      dismissed: setup.stores.dismissedMatches,
      onError: (error) => errors.push(error),
    });
    const [floor] = await setup.stores.floors.list();
    if (floor === undefined) {
      throw new Error("There is no Floor.");
    }
    const issue = github.createIssue(webShop, nightColours);
    expect(await check.find(floor, manager, issue)).toBeUndefined();
    expect(errors).toEqual([new Error("GitHub is down.")]);
  });
});

describe("the duplicate check, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, async ({ database }) => {
      await run(
        await setUp(
          databaseStores(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
      );
    });
  }
});

describe("the shortlist (FR-310)", () => {
  it("puts the text that shares the rarer words first, and leaves out one that shares fewer than two", () => {
    const texts = [
      "Checkout button colour",
      "Add gift cards to the basket",
      "Pay with gift cards at checkout, and show the gift card balance",
      "Update the README",
    ];
    expect(
      closest("Gift card balance at checkout", texts, (text) => text),
    ).toEqual([
      "Pay with gift cards at checkout, and show the gift card balance",
      "Add gift cards to the basket",
    ]);
  });

  it("leaves out words every issue and commit has", () => {
    expect([
      ...wordsOf("Fix: add the acceptance criteria for this issue"),
    ]).toEqual([]);
    expect([...wordsOf("Night colours")]).toEqual(["night", "colour"]);
  });
});
