import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import type { RepositoryClient } from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  defaultIntakeSettings,
  floorErrorCodes,
  intakeLabel,
  requestInboxErrorCodes,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createFloors, type Floors } from "../floors/floors.ts";
import { createIntake, memoryIntakeQueue } from "../intake/intake.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import {
  createRequestInbox,
  type RequestInboxService,
} from "./request-inbox.ts";

// The Request Inbox (Request inbox PRD, §5 and FR-347 to FR-354), against
// the fake GitHub: what is in it, scenarios 1 and 3 in memory and in
// Postgres 18, and what goes wrong. Scenario 2 is the pen-test's.

const repository = "adrianeyre/web-shop";
const owner = defaultIntakeSettings.ownerLogin;

interface Setup {
  readonly github: FakeGitHub;
  readonly floors: Floors;
  readonly inbox: RequestInboxService;
  readonly published: OfficeEvent[];
  readonly errors: unknown[];
  numbers(): Promise<number[]>;
  /** Intake's round: the issues it takes into the pipeline. */
  intake(): Promise<number[]>;
}

async function setUp(
  options: {
    stores?: OfficeStores;
    bus?: EventBus;
    client?: (client: RepositoryClient) => RepositoryClient;
  } = {},
): Promise<Setup> {
  const stores = options.stores ?? memoryStores();
  const bus = options.bus ?? createEventBus({ store: memoryEventStore() });
  const github = createFakeGitHub();
  github.installRepository(repository);
  const floors = createFloors({ store: stores.floors, github, events: bus });
  await floors.add(repository);
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  const errors: unknown[] = [];
  const { client = (each: RepositoryClient) => each } = options;
  const inbox = createRequestInbox({
    store: stores.requestInbox,
    floors: stores.floors,
    github: {
      ...github,
      repository: (name) => client(github.repository(name)),
    },
    events: bus,
    ownerLogin: () => Promise.resolve(owner),
    onError: (error) => errors.push(error),
  });
  const intake = createIntake({
    floors: stores.floors,
    github,
    pipeline: createPipeline({ github, events: bus }),
    queue: memoryIntakeQueue(),
    events: bus,
    settings: () => Promise.resolve(defaultIntakeSettings),
    adopted: (floorId) => stores.requestInbox.adopted(floorId),
  });
  return {
    github,
    floors,
    inbox,
    published,
    errors,
    numbers: async () =>
      (await inbox.list("web-shop")).requests.map(({ issue }) => issue),
    intake: async () =>
      (await intake.poll()).pickedUp.map(({ issue }) => issue),
  };
}

const words = {
  title: "Round the basket total to two places",
  body: "The total shows 10.000001. Show 10.00.",
  tellReporter: true,
};

async function aBugReport(
  stores?: OfficeStores,
  bus?: EventBus,
): Promise<void> {
  const s = await setUp({
    ...(stores === undefined ? {} : { stores }),
    ...(bus === undefined ? {} : { bus }),
  });
  s.github.createIssue(repository, {
    title: "Basket total is wrong",
    body: "See **here**",
    author: "sam",
  });
  expect((await s.inbox.list("web-shop")).requests).toEqual([
    {
      issue: 1,
      url: "https://github.com/adrianeyre/web-shop/issues/1",
      title: "Basket total is wrong",
      body: "See **here**",
      cut: false,
      author: "sam",
      createdAt: expect.any(String) as string,
    },
  ]);
  expect(await s.intake()).toEqual([]);

  // Asked twice at once: one issue, in the Owner's words exactly.
  const [first, second] = await Promise.allSettled([
    s.inbox.adopt("web-shop", 1, words),
    s.inbox.adopt("web-shop", 1, words),
  ]);
  expect(first).toMatchObject({
    status: "fulfilled",
    value: { issue: 2, reporterTold: true },
  });
  expect(second).toMatchObject({
    status: "rejected",
    reason: { code: requestInboxErrorCodes.notFound },
  });
  const client = s.github.repository(repository);
  expect(await client.getIssue(2)).toMatchObject({
    title: words.title,
    body: words.body,
    labels: [intakeLabel],
  });
  // The original is as it was, but for one comment.
  expect(await client.getIssue(1)).toMatchObject({
    title: "Basket total is wrong",
    body: "See **here**",
    labels: [],
    state: "open",
  });
  expect((await client.listComments(1)).map(({ body }) => body)).toEqual([
    "Thank you for this. It has been taken up as #2.",
  ]);
  expect((await client.listComments(2)).map(({ body }) => body)).toEqual([
    "The Owner adopted this from #1, in their own words.",
  ]);
  expect(s.published).toMatchObject([
    { type: "request.adopted", issue: 2, from: 1, reporterTold: true },
  ]);
  expect(JSON.stringify(s.published)).not.toContain("Basket total is wrong");

  expect(await s.numbers()).toEqual([]);
  expect(await s.intake()).toEqual([2]);
}

async function spam(stores?: OfficeStores, bus?: EventBus): Promise<void> {
  const s = await setUp({
    ...(stores === undefined ? {} : { stores }),
    ...(bus === undefined ? {} : { bus }),
  });
  for (let number = 1; number <= 7; number += 1) {
    s.github.createIssue(repository, {
      title: `Buy now ${String(number)}`,
      author: "mallory",
    });
  }
  expect(await s.numbers()).toEqual([7, 6, 5, 4, 3, 2, 1]);
  await s.inbox.dismiss("web-shop", [1, 2, 3, 4, 5, 6, 6]);
  expect(await s.numbers()).toEqual([7]);
  // Nothing was posted, and they stay open.
  const client = s.github.repository(repository);
  expect(await client.listComments(1)).toEqual([]);
  expect((await client.getIssue(1)).state).toBe("open");
  // Edited, commented on and labelled by its author, one stays away.
  s.github.editIssue(
    repository,
    1,
    { title: "Look again" },
    { actor: "mallory" },
  );
  s.github.setLabel(repository, 1, intakeLabel, { actor: "mallory" });
  expect(await s.numbers()).toEqual([7]);
  // Dismissed again, there is nothing to say.
  await s.inbox.dismiss("web-shop", [1, 2]);
  expect(s.published).toMatchObject([
    { type: "request.dismissed", issues: [1, 2, 3, 4, 5, 6] },
  ]);
  await expect(s.inbox.adopt("web-shop", 1, words)).rejects.toMatchObject({
    code: requestInboxErrorCodes.notFound,
  });
}

describe("the Request Inbox, in memory", () => {
  it("scenario 1: a bug report is adopted in the Owner's words, and worked", () =>
    aBugReport());
  it("scenario 3: spam is dismissed together and does not come back", () =>
    spam());
});

describe("the Request Inbox, in Postgres 18", () => {
  postgresTest("scenarios 1 and 3", async ({ database }) => {
    await aBugReport(
      databaseStores(database.db),
      createEventBus({ store: databaseEventStore(database.db) }),
    );
  });
  postgresTest("scenario 3", async ({ database }) => {
    await spam(
      databaseStores(database.db),
      createEventBus({ store: databaseEventStore(database.db) }),
    );
  });
});

describe("what is in the inbox (FR-347)", () => {
  it("holds others' open issues, and no Owner's, App's, closed or Owner-labelled one", async () => {
    const s = await setUp();
    const client = s.github.repository(repository);
    s.github.createIssue(repository, { title: "The Owner's" }); // 1
    await client.createIssue({ title: "The App's", body: "" }); // 2
    s.github.createIssue(repository, { title: "Sam's", author: "sam" }); // 3
    s.github.createIssue(repository, { title: "Closed", author: "sam" }); // 4
    await client.closeIssue(4);
    s.github.createIssue(repository, { title: "Labelled", author: "sam" }); // 5
    s.github.setLabel(repository, 5, intakeLabel, { actor: owner });
    s.github.createIssue(repository, { title: "By its author", author: "sam" }); // 6
    s.github.setLabel(repository, 6, intakeLabel, { actor: "sam" });
    expect(await s.numbers()).toEqual([6, 3]);
  });

  it("cuts a long body, and says so", async () => {
    const s = await setUp();
    s.github.createIssue(repository, {
      title: "Long",
      body: "a ".repeat(20_000),
      author: "sam",
    });
    const [request] = (await s.inbox.list("web-shop")).requests;
    expect(request).toMatchObject({ cut: true });
    expect(request?.body).toHaveLength(20_000);
  });
});

describe("adopting", () => {
  it("tells the reporter nothing when the Owner switches it off", async () => {
    const s = await setUp();
    s.github.createIssue(repository, { title: "A bug", author: "sam" });
    expect(
      await s.inbox.adopt("web-shop", 1, { ...words, tellReporter: false }),
    ).toMatchObject({ reporterTold: null });
    expect(await s.github.repository(repository).listComments(1)).toEqual([]);
  });

  it("stands when the comment cannot be posted, and says so", async () => {
    const s = await setUp({
      client: (client) => ({
        ...client,
        createComment: () => Promise.reject(new Error("locked")),
      }),
    });
    s.github.createIssue(repository, { title: "A bug", author: "sam" });
    expect(await s.inbox.adopt("web-shop", 1, words)).toMatchObject({
      issue: 2,
      reporterTold: false,
    });
    expect(s.errors).toHaveLength(2);
    expect(await s.numbers()).toEqual([]);
    expect(await s.intake()).toEqual([2]);
  });

  it("refuses words that hold a credential, an issue that is not there, and an archived Floor", async () => {
    const s = await setUp();
    s.github.createIssue(repository, { title: "A bug", author: "sam" });
    s.github.createIssue(repository, { title: "The Owner's" });
    await expect(
      s.inbox.adopt("web-shop", 1, {
        ...words,
        body: "Use sk-ant-api03-inanadoption-Qw3Er4Ty5Ui6Op7As8Df9",
      }),
    ).rejects.toMatchObject({ code: requestInboxErrorCodes.credential });
    for (const issue of [2, 99]) {
      await expect(
        s.inbox.adopt("web-shop", issue, words),
      ).rejects.toMatchObject({ code: requestInboxErrorCodes.notFound });
    }
    await expect(s.inbox.list("nowhere")).rejects.toMatchObject({
      code: floorErrorCodes.floorNotFound,
    });
    await s.floors.archive("web-shop");
    await expect(s.inbox.adopt("web-shop", 1, words)).rejects.toMatchObject({
      code: floorErrorCodes.floorArchived,
    });
    await expect(s.inbox.dismiss("web-shop", [1])).rejects.toMatchObject({
      code: floorErrorCodes.floorArchived,
    });
    expect(
      s.published.filter(({ type }) => type.startsWith("request")),
    ).toEqual([]);
  });
});
