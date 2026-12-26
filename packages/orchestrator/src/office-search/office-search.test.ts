import { eq, sql } from "drizzle-orm";
import { managerChatMessages, searchEntries } from "@ai-office/db";
import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  createRedactor,
  type OfficeSearchRequest,
  type Redactor,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createFloors, type Floors } from "../floors/floors.ts";
import type { ApprovedGuideline } from "../guidelines/approval.ts";
import { canary } from "../pen-test/hostile-content.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { createOfficeSearch, type OfficeSearch } from "./office-search.ts";

// Office Search (Office search PRD, §5 and FR-360 to FR-368), in memory and
// in Postgres 18: every kind found and where it opens, ranking, filters,
// archived Floors, retention, redaction (its pen-test), and what changes on
// GitHub. The time taken with a year of data is office-search.speed.test.ts.

const start = new Date("2026-12-01T09:00:00.000Z");

interface Setup {
  readonly github: FakeGitHub;
  readonly stores: OfficeStores;
  readonly floors: Floors;
  readonly redactor: Redactor;
  readonly office: OfficeSearch;
  readonly errors: unknown[];
  guidelines: ApprovedGuideline[];
  /** The clock, moved on by tests. */
  at: Date;
  /** The results' kind, Floor and title. */
  find(
    text: string,
    options?: Omit<OfficeSearchRequest, "text">,
  ): Promise<string[]>;
}

const guideline = (name: string, body: string): ApprovedGuideline => ({
  name,
  path: `.agents/guidelines/${name}.md`,
  inclusion: "always",
  fileMatchPatterns: [],
  description: null,
  content: body,
  body,
  contentHash: `${name}:${body}`,
  approval: "owner_push",
  current: true,
});

async function setUp(stores: OfficeStores): Promise<Setup> {
  const github = createFakeGitHub();
  const events = createEventBus({ store: memoryEventStore() });
  const floors = createFloors({ store: stores.floors, github, events });
  for (const name of ["web-shop", "ledger"]) {
    github.installRepository(`adrianeyre/${name}`);
    await floors.add(`adrianeyre/${name}`);
  }
  const redactor = createRedactor();
  const errors: unknown[] = [];
  const setup: Setup = {
    github,
    stores,
    floors,
    redactor,
    errors,
    guidelines: [],
    at: start,
    office: createOfficeSearch({
      store: stores.search,
      floors: stores.floors,
      agents: stores.agents,
      notices: stores.notices,
      github,
      guidelines: ({ id }) =>
        Promise.resolve(id === "web-shop" ? setup.guidelines : []),
      redactor,
      now: () => setup.at,
      onError: (error) => errors.push(error),
    }),
    find: async (text, options = {}) =>
      (await setup.office.search({ text, ...options })).results.map(
        ({ kind, floor, title }) => `${kind} ${floor?.id ?? "-"}: ${title}`,
      ),
  };
  return setup;
}

const chat = (
  s: Setup,
  floorId: string,
  text: string,
  options: { readonly at?: Date } = {},
) =>
  s.stores.managerChat.append({
    floorId,
    kind: "owner",
    text,
    command: null,
    replyTo: null,
    agentId: null,
    model: null,
    createdAt: options.at ?? start,
  });

const notice = (
  id: string,
  title: string,
  changes: { readonly floorId?: string | null; readonly details?: string } = {},
) => ({
  id,
  kind: "info" as const,
  title,
  floorId: "web-shop",
  agentId: null,
  issue: null,
  pullRequest: null,
  ciRunUrl: null,
  links: [],
  positions: [],
  details: null,
  actions: [],
  createdAt: start,
  dismissedAt: null,
  actedAt: null,
  actedOn: null,
  ...changes,
});

async function direct(
  s: Setup,
  text: string,
  place?: { floorId: string; agentId: string },
) {
  return s.stores.directChats.append({
    chat: place === undefined ? "terminal" : `agent:${place.agentId}`,
    floorId: place?.floorId ?? null,
    agentId: place?.agentId ?? null,
    kind: "owner",
    text,
    replyTo: null,
    model: null,
    createdAt: start,
  });
}

async function batch(s: Setup, floorId: string, summary: string) {
  const [manager] = await s.stores.agents.list(floorId);
  const agentId = manager?.id ?? "";
  const plan = (text: string) => ({
    draftedBy: "model" as const,
    summary: text,
    items: [
      {
        issue: 7,
        title: "Fix the totals",
        dependsOn: [],
        files: [],
        agentId: null,
        note: "",
      },
    ],
    overlaps: [],
    parallel: [[7]],
    leftOut: [{ issue: 8, reason: "It needs a designer" }],
  });
  const { batch: made } = await s.stores.batches.create(
    {
      floorId,
      issues: [7],
      status: "awaiting_approval",
      agentId,
      createdAt: start,
      goal: { kind: "chat", text: "Sort out the rounding" },
    },
    plan(summary),
  );
  return {
    id: made.id,
    replan: (text: string) =>
      s.stores.batches.addPlan(made.id, plan(text), agentId, start),
  };
}

/** Every kind found, and where each opens (AC2, FR-360, FR-364). */
async function everyKind(stores: OfficeStores): Promise<void> {
  const s = await setUp(stores);
  s.github.createIssue("adrianeyre/web-shop", {
    title: "Rounding of totals",
    body: "The basket is a penny out.",
  });
  const said = await chat(s, "web-shop", "Rounding is to be half-even.");
  const [, agent] = await s.stores.agents.list("web-shop");
  const place = { floorId: "web-shop", agentId: agent?.id ?? "" };
  const toAgent = await direct(s, "Why this rounding?", place);
  const inTerminal = await direct(s, "What is banker's rounding?");
  const made = await batch(s, "ledger", "First thoughts on rounding");
  await stores.notices.add(notice("notice-1", "Rounding needs you"));
  s.guidelines = [guideline("money", "Rounding: use pence.")];
  await s.office.update();
  expect(s.errors).toEqual([]);

  const { results } = await s.office.search({ text: "rounding" });
  expect(
    Object.fromEntries(
      results.map(({ kind, title, href }) => [`${kind}: ${title}`, href]),
    ),
  ).toEqual({
    "issue: #1 Rounding of totals":
      "https://github.com/adrianeyre/web-shop/issues/1",
    "chat: Manager chat": `/floors/web-shop/manager?message=${String(said.id)}`,
    [`chat: Chat with ${agent?.name ?? ""}`]: `/floors/web-shop/agents/${place.agentId}/chat?message=${String(toAgent.id)}`,
    "chat: Terminal": `/terminal?message=${String(inTerminal.id)}`,
    [`plan: Plan for Batch ${String(made.id)}`]: `/floors/ledger/whiteboard?batch=${String(made.id)}`,
    "notice: Rounding needs you": "/notices?notice=notice-1",
    "guideline: money": "/floor-settings/web-shop#guideline-money",
  });
  expect(await s.find("round cap")).toEqual([
    "setting web-shop: Round Cap",
    "setting ledger: Round Cap",
  ]);
  expect(
    (await s.office.search({ text: "round cap" })).results[0],
  ).toMatchObject({
    href: "/floor-settings/web-shop#floor-round-cap",
    at: null,
  });
  // By a Plan's issues and what it left out, but only its latest version.
  expect(await s.find("needs a designer")).toHaveLength(1);
  await made.replan("Second thoughts");
  await s.office.update();
  expect(await s.find("first thoughts")).toEqual([]);
  expect(await s.find("second thoughts")).toHaveLength(1);

  // The message is shown among those around it (FR-364).
  await chat(s, "ledger", "Another Floor's");
  await chat(s, "web-shop", "And after it");
  expect(await s.office.conversation("manager", said.id)).toMatchObject({
    floorId: "web-shop",
    messages: [
      { id: said.id, byOwner: true, text: "Rounding is to be half-even." },
      { text: "And after it" },
    ],
  });
  expect(await s.office.conversation("direct", toAgent.id)).toMatchObject({
    ...place,
    messages: [{ id: toAgent.id }],
  });
  expect(await s.office.conversation("direct", 9999)).toBeUndefined();
  expect(await s.office.notice("notice-1")).toMatchObject({
    title: "Rounding needs you",
  });
}

/** Ranking, filters and archived Floors (FR-361 to FR-363). */
async function ranking(stores: OfficeStores): Promise<void> {
  const s = await setUp(stores);
  for (let number = 1; number <= 14; number += 1) {
    s.github.createIssue("adrianeyre/web-shop", {
      title: number === 3 ? "Basket" : `Basket part ${String(number)}`,
    });
  }
  await chat(s, "ledger", "The basket, said 14 times", {
    at: new Date("2026-12-05T09:00:00.000Z"),
  });
  await chat(s, "ledger", "The basket again", {
    at: new Date("2026-12-04T09:00:00.000Z"),
  });
  await s.office.update();

  // The number first, then the rest that has it.
  const byNumber = await s.find("#14");
  expect(byNumber[0]).toBe("issue web-shop: #14 Basket part 14");
  expect(byNumber).toContain("chat ledger: Manager chat");
  // The whole title first, then titles, then texts, newest first.
  const basket = await s.office.search({ text: "basket" });
  expect(basket.results[0]?.title).toBe("#3 Basket");
  expect(basket.results.slice(-2).map(({ extract }) => extract)).toEqual([
    "The basket, said 14 times",
    "The basket again",
  ]);
  // Every word, in any order and case, whole or its start.
  expect(await s.find("AGAIN bask")).toEqual(["chat ledger: Manager chat"]);
  expect(await s.find("asket")).toEqual([]);
  expect(await s.find("' & | ! :* --")).toEqual([]);

  expect(await s.find("basket", { kind: "chat" })).toHaveLength(2);
  expect(await s.find("basket", { floorId: "web-shop" })).toHaveLength(14);
  expect(await s.find("basket", { floorId: "web-shop", kind: "chat" })).toEqual(
    [],
  );

  await s.floors.archive("ledger");
  expect(await s.find("basket", { kind: "chat" })).toEqual([]);
  expect(await s.find("round cap")).toHaveLength(1);
  const { results } = await s.office.search({
    text: "basket",
    kind: "chat",
    includeArchived: true,
  });
  expect(results.map(({ floor }) => floor?.archived)).toEqual([true, true]);

  // Fifty at most, and it says there are more.
  for (let number = 1; number <= 51; number += 1) {
    await chat(s, "web-shop", `needle ${String(number)}`);
  }
  await s.office.update();
  const many = await s.office.search({ text: "needle" });
  expect(many.results).toHaveLength(50);
  expect(many.more).toBe(true);
}

/** What goes, changes or is deleted on GitHub (FR-366, FR-367). */
async function keepingUp(stores: OfficeStores): Promise<void> {
  const s = await setUp(stores);
  const repository = "adrianeyre/web-shop";
  s.github.createIssue(repository, { title: "Aubergine" });
  await stores.notices.add(notice("notice-1", "Courgette"));
  s.guidelines = [guideline("herbs", "Basil")];
  await s.office.update();
  expect(await s.find("aubergine")).toHaveLength(1);
  expect(await s.find("courgette")).toHaveLength(1);

  // Closed, a Notice is still found, until retention deletes it.
  await stores.notices.close("notice-1", { dismissedAt: start });
  expect(await s.find("courgette")).toHaveLength(1);
  await stores.notices.deleteClosedBefore(new Date(start.getTime() + 1));
  expect(await s.find("courgette")).toEqual([]);

  s.guidelines = [guideline("herbs", "Thyme")];
  s.github.editIssue(repository, 1, { title: "Eggplant" });
  await s.office.update();
  expect(await s.find("basil")).toEqual([]);
  expect(await s.find("thyme")).toHaveLength(1);
  // GitHub is asked again within ten minutes, not each round.
  expect(await s.find("eggplant")).toEqual([]);
  s.at = new Date(start.getTime() + 10 * 60_000);
  s.guidelines = [];
  await s.office.update();
  expect(await s.find("eggplant")).toHaveLength(1);
  expect(await s.find("aubergine")).toEqual([]);
  expect(await s.find("thyme")).toEqual([]);

  // One Floor GitHub will not answer for keeps no other from being read.
  s.github.uninstallRepository(repository);
  s.github.createIssue("adrianeyre/ledger", { title: "Parsnip" });
  s.at = new Date(start.getTime() + 20 * 60_000);
  await s.office.update();
  expect(s.errors).toHaveLength(1);
  expect(await s.find("parsnip")).toHaveLength(1);
}

const key = "sk-ant-api03-inanindex-Qw3Er4Ty5Ui6Op7As8Df9";
const later = "hunter2-the-newly-registered";

/** The pen-test: a credential in each kind (FR-365, AC4). */
async function credentials(
  stores: OfficeStores,
  dump: () => Promise<string>,
): Promise<void> {
  const s = await setUp(stores);
  const text = `${canary("search")} ${key} ${later}`;
  s.github.createIssue("adrianeyre/web-shop", { title: text, body: text });
  const said = await chat(s, "web-shop", text);
  await direct(s, text);
  await batch(s, "ledger", text);
  await stores.notices.add(notice("notice-1", text, { details: text }));
  s.guidelines = [guideline("money", text)];
  await s.office.update();
  const found = canary("search");

  const everything = async () =>
    JSON.stringify([
      await s.office.search({ text: found }),
      await s.office.conversation("manager", said.id),
      await s.office.notice("notice-1"),
    ]);
  expect((await s.office.search({ text: found })).results).toHaveLength(6);
  expect(await everything()).not.toContain(key);
  expect((await dump()).toLowerCase()).not.toContain("inanindex");
  expect(await s.find("inanindex")).toEqual([]);

  // A secret registered later is out of the results at once, and out of
  // the index at the next round.
  expect(await s.find("hunter2")).not.toEqual([]);
  s.redactor.register(later);
  expect(await everything()).not.toContain(later);
  await s.office.update();
  expect(await s.find("hunter2")).toEqual([]);
  const index = (await dump()).toLowerCase();
  expect(index).not.toContain("hunter2");
  expect(index).not.toContain("newly");
  expect((await s.office.search({ text: found })).results).toHaveLength(6);
}

describe("Office Search, in memory", () => {
  it("finds every kind, and opens each at the right place", () =>
    everyKind(memoryStores()));
  it("ranks, narrows, and leaves out archived Floors", () =>
    ranking(memoryStores()));
  it("keeps up with what changes and what goes", () =>
    keepingUp(memoryStores()));
  it("pen-test: holds and shows no credential", async () => {
    const stores = memoryStores();
    await credentials(stores, async () =>
      JSON.stringify(await stores.search.page(0, 1000)),
    );
  });
});

describe("Office Search, in Postgres 18", () => {
  postgresTest(
    "finds every kind, and opens each at the right place",
    ({ database }) => everyKind(databaseStores(database.db)),
  );
  postgresTest(
    "ranks, narrows, and leaves out archived Floors",
    ({ database }) => ranking(databaseStores(database.db)),
  );
  postgresTest("keeps up with what changes and what goes", ({ database }) =>
    keepingUp(databaseStores(database.db)),
  );
  postgresTest("pen-test: holds and shows no credential", ({ database }) =>
    credentials(databaseStores(database.db), async () =>
      JSON.stringify(
        await database.db
          .select({
            title: searchEntries.title,
            body: searchEntries.body,
            words: sql<string>`${searchEntries.words}::text`,
          })
          .from(searchEntries),
      ),
    ),
  );

  postgresTest(
    "deletes an entry with what it came from, in the same transaction (FR-366)",
    async ({ database }) => {
      const { db } = database;
      const s = await setUp(databaseStores(db));
      const said = await chat(s, "web-shop", "Rhubarb");
      await s.office.update();
      await db.transaction(async (tx) => {
        await tx
          .delete(managerChatMessages)
          .where(eq(managerChatMessages.id, said.id));
        expect(await tx.select().from(searchEntries)).toEqual([]);
      });
      expect(await s.find("rhubarb")).toEqual([]);
    },
  );
});
