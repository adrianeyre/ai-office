import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventStore,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createRedactor,
  type IssueList,
  type IssueListRequest,
  type IssueRow,
  type WorkState,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createAssignedLookup } from "../assigned-agents/lookup.ts";
import { createFloors } from "../floors/floors.ts";
import { createOpenDecisions } from "../manager-screen/decisions.ts";
import { createNotices } from "../notices/notices.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import {
  databaseWorkQueueStore,
  memoryWorkQueueStore,
  type WorkQueueStore,
} from "../work/store.ts";
import { createIssueCopy } from "./copy.ts";
import { createIssues, type Issues } from "./issues.ts";

// The list behind the Issues page (its PRD, FR-791 to FR-800), over AI
// Office's own copy of the issues: which there are, their Work State, order,
// search, filters, freshness, one issue's panel, and what is refused as out
// of date. Every case runs in memory and in Postgres 18.

const shop = "adrianeyre/web-shop";
const start = new Date("2026-12-01T09:00:00.000Z");
const secret = "shop-secret-1234567890";

async function setUp(
  stores: OfficeStores,
  work: WorkQueueStore,
  eventStore: EventStore,
) {
  const events = createEventBus({ store: eventStore });
  let minutes = 0;
  const now = () => new Date(start.getTime() + minutes * 60_000);
  const github = createFakeGitHub({ now });
  github.installRepository(shop);
  github.installRepository("adrianeyre/blog");
  const floors = createFloors({
    store: stores.floors,
    github,
    events,
    now: () => start,
  });
  await floors.add(shop);
  await floors.add("adrianeyre/blog");
  let down = false;
  const redactor = createRedactor();
  redactor.register(secret);
  const copy = createIssueCopy({
    store: stores.issueCopy,
    floors: stores.floors,
    github: {
      ...github,
      repository: (name) => {
        if (down) {
          throw new Error("connect ECONNREFUSED");
        }
        return github.repository(name);
      },
    },
    events,
    ownerLogin: () => Promise.resolve("adrianeyre"),
    adopted: (floorId) => stores.requestInbox.adopted(floorId),
    redactor,
    now,
  });
  const notices = createNotices({ store: stores.notices, events, now });
  const issues = createIssues({
    store: stores.issueCopy,
    copy,
    floors: stores.floors,
    agents: stores.agents,
    work,
    batches: stores.batches,
    triage: stores.triage,
    stops: stores.floorStops,
    decisions: createOpenDecisions({
      floors: stores.floors,
      notices,
      batches: stores.batches,
      grilling: stores.grilling,
      triage: stores.triage,
      events,
      now,
    }),
    notices,
    events,
    assigned: stores.assignedAgents,
    lookup: createAssignedLookup({
      store: stores.assignedAgents,
      turns: stores.workTurns,
    }),
    previewRunning: (_floorId, pullRequest) => pullRequest === 90,
    activityDays: () => Promise.resolve(365),
    now,
  });
  const agent = async (role: string, floorId = "web-shop") => {
    const found = (await stores.agents.list(floorId)).find(
      (each) => each.role === role,
    );
    if (found === undefined) {
      throw new Error(`There is no ${role}.`);
    }
    return found;
  };
  return {
    github,
    floors,
    stores,
    work,
    events,
    eventStore,
    copy,
    issues,
    notices,
    redactor,
    agent,
    now,
    later: (by: number) => {
      minutes += by;
    },
    setDown: (is: boolean) => {
      down = is;
    },
  };
}
type Setup = Awaited<ReturnType<typeof setUp>>;

const group = (list: IssueList, state: WorkState): IssueRow[] =>
  list.groups.find((each) => each.state === state)?.issues ?? [];
const numbers = (list: IssueList, state: WorkState) =>
  group(list, state).map(({ issue }) => issue);
const rowOf = (list: IssueList, issue: number): IssueRow => {
  const row = list.groups
    .flatMap(({ issues }) => issues)
    .find((each) => each.issue === issue);
  if (row === undefined) {
    throw new Error(`#${String(issue)} is not listed.`);
  }
  return row;
};
const all = async (issues: Issues, request: IssueListRequest = {}) =>
  (await issues.list(request)).groups
    .flatMap((each) => each.issues.map(({ issue }) => issue))
    .sort((a, b) => a - b);

const cases: [string, (setup: Setup) => Promise<void>][] = [
  [
    "lists every issue of the Floors in use, and no pull request",
    async ({ github, copy, issues, floors }) => {
      github.createIssue(shop, { title: "Add a basket" });
      github.createIssue(shop, { title: "Closed one" });
      await github.repository(shop).closeIssue(2);
      github.createIssue("adrianeyre/blog", { title: "A post" });
      github.pushCommit(shop, "topic");
      await github.repository(shop).createPullRequest({
        title: "Topic",
        body: "",
        head: "topic",
        base: "main",
      });
      await copy.refresh();
      const list = await issues.list({});
      expect(list.groups.map(({ state, count }) => [state, count])).toEqual([
        ["working", 0],
        ["needs_you", 0],
        ["waiting", 0],
        ["not_started", 2],
        ["closed", 1],
      ]);
      expect(list.floors.map(({ readAt }) => readAt)).toEqual([
        start.toISOString(),
        start.toISOString(),
      ]);
      await floors.archive("blog");
      const left = await issues.list({});
      expect(left.floors.map(({ id }) => id)).toEqual(["web-shop"]);
      expect(await all(issues)).toEqual([1, 2]);
    },
  ],
  [
    "gives each issue one Work State, marks the one worked on that needs the Owner, and says why one waits",
    async ({ github, copy, issues, work, notices, agent, later, stores }) => {
      for (const title of ["One", "Two", "Three", "Four", "Five"]) {
        github.createIssue(shop, { title });
      }
      github.setLabel(shop, 1, "needs-work");
      github.setLabel(shop, 2, "needs-work");
      github.setLabel(shop, 3, "needs-human");
      const coder = await agent("coder");
      for (const issue of [1, 2]) {
        await work.add(
          {
            floorId: "web-shop",
            issue,
            stage: "needs-work",
            agentId: coder.id,
            priority: "normal",
          },
          start,
        );
      }
      await work.claimNext(3, start);
      await stores.assignedAgents.put({
        floorId: "web-shop",
        issue: 2,
        stage: "work",
        turnRole: "",
        agentId: coder.id,
        chosenAt: start,
      });
      notices.registerAction("answer", () => Promise.resolve());
      await notices.raise({
        kind: "action",
        title: "#1 needs an answer",
        floorId: "web-shop",
        issue: { number: 1, url: `https://github.com/${shop}/issues/1` },
        actions: [{ id: "answer", label: "Answer" }],
      });
      later(1);
      await copy.refresh();
      const list = await issues.list({ floorId: "web-shop" });
      expect(numbers(list, "working")).toEqual([1]);
      expect(rowOf(list, 1)).toMatchObject({
        needsYou: true,
        agents: [{ id: coder.id, name: coder.name }],
        since: start.toISOString(),
        stage: "needs-work",
        links: {
          liveView: `/floors/web-shop/agents/${coder.id}`,
          notices: [{ title: "#1 needs an answer" }],
        },
        cannotStart: "It is being worked on.",
      });
      expect(numbers(list, "needs_you")).toEqual([3]);
      expect(numbers(list, "waiting")).toEqual([2]);
      expect(rowOf(list, 2).reason).toBe(
        `Waiting for ${coder.name} (your choice)`,
      );
      expect(numbers(list, "not_started")).toEqual([5, 4]);
      expect(rowOf(list, 5).cannotStart).toBeNull();
      // "Needs you" finds the one with its badge too.
      expect(await all(issues, { filters: { state: "needs_you" } })).toEqual([
        1, 3,
      ]);
    },
  ],
  [
    "searches number, title and description, and filters by each thing, over every issue",
    async ({ github, copy, issues, agent, work, stores }) => {
      for (let each = 1; each <= 60; each += 1) {
        github.createIssue(shop, {
          title: each === 7 ? "Add a Basket" : `Issue number ${String(each)}`,
          body: each === 8 ? "The basket is empty." : "",
          labels: each % 2 === 0 ? ["even", "size:large"] : [],
        });
      }
      github.createIssue(shop, { title: "Other", author: "sam" });
      const coder = await agent("coder");
      await work.add(
        {
          floorId: "web-shop",
          issue: 3,
          stage: "needs-work",
          agentId: coder.id,
          priority: "normal",
        },
        start,
      );
      await stores.triage.put({
        floorId: "web-shop",
        issue: 5,
        status: "clear",
        priority: "normal",
        judgedBy: "rules",
        agentId: null,
        fingerprint: "x",
        noticeId: null,
        role: null,
        candidates: [],
        size: "small",
        triagedAt: start,
      });
      await copy.refresh();
      const first = await issues.list({});
      expect(numbers(first, "not_started")).toHaveLength(50);
      expect(
        first.groups.find(({ state }) => state === "not_started")?.count,
      ).toBe(60);
      expect(
        numbers(
          await issues.list({ show: { not_started: 100 } }),
          "not_started",
        ),
      ).toHaveLength(60);
      const show = { not_started: 100 };
      const found = (filters: IssueListRequest["filters"]) =>
        all(issues, { show, ...(filters === undefined ? {} : { filters }) });
      expect(await found({ text: "bask" })).toEqual([7, 8]);
      expect(await found({ text: "basket EMPTY" })).toEqual([8]);
      expect(await found({ text: "#61" })).toEqual([61]);
      expect(await found({ text: "' | :* &" })).toEqual([]);
      expect(await found({ text: "basket", size: "large" })).toEqual([8]);
      expect(await found({ size: "small" })).toEqual([5]);
      expect(await found({ label: "even" })).toHaveLength(30);
      expect(await found({ openedBy: "Sam" })).toEqual([61]);
      expect(await found({ agent: coder.id })).toEqual([3]);
      expect(await found({ state: "waiting" })).toEqual([3]);
      expect(await found({ stage: "needs-work" })).toEqual([3]);
      expect(first.choices.labels).toEqual(["even", "size:large"]);
      expect(first.choices.openedBy).toEqual(["adrianeyre", "sam"]);
    },
  ],
  [
    "sorts by a column within each group, and never across them",
    async ({ github, copy, issues }) => {
      for (const title of ["Pears", "apples", "Figs"]) {
        github.createIssue(shop, { title });
      }
      github.createIssue(shop, { title: "Aardvark" });
      await github.repository(shop).closeIssue(4);
      await copy.refresh();
      const list = await issues.list({ sort: "title" });
      expect(numbers(list, "not_started")).toEqual([2, 3, 1]);
      expect(numbers(list, "closed")).toEqual([4]);
      expect(
        numbers(
          await issues.list({ sort: "title", descending: true }),
          "not_started",
        ),
      ).toEqual([1, 3, 2]);
    },
  ],
  [
    "reads what changed, and shows the last copy with its time while GitHub is down",
    async ({ github, copy, issues, later, setDown, events }) => {
      github.createIssue(shop, { title: "Add a basket" });
      await copy.refresh();
      later(1);
      github.editIssue(shop, 1, { title: "Add a trolley" });
      await github.repository(shop).closeIssue(1);
      const readAt = new Date(start.getTime() + 60_000).toISOString();
      await copy.refresh();
      const list = await issues.list({ floorId: "web-shop" });
      expect(rowOf(list, 1)).toMatchObject({
        title: "Add a trolley",
        state: "closed",
      });
      expect(
        (await events.eventsAfter(0)).map(({ event }) => event.type),
      ).toEqual(
        expect.arrayContaining(["issue.closed", "repository.issues_changed"]),
      );
      later(5);
      setDown(true);
      await issues.refresh();
      const kept = await issues.list({ floorId: "web-shop" });
      expect(rowOf(kept, 1).title).toBe("Add a trolley");
      expect(kept.floors).toMatchObject([
        { readAt, problem: "GitHub could not be read." },
      ]);
      setDown(false);
      await issues.refresh("web-shop");
      expect(
        (await issues.list({ floorId: "web-shop" })).floors[0]?.problem,
      ).toBeNull();
    },
  ],
  [
    "redacts every text, again when a secret is new, and marks another person's issue",
    async ({ github, copy, issues, redactor, stores, later }) => {
      github.createIssue(shop, {
        title: `Token ${secret}`,
        body: `It is ${secret}, or another-secret-value-99.`,
      });
      github.createIssue(shop, {
        title: "<img src=x onerror=alert(1)>",
        author: "sam",
      });
      await copy.refresh();
      const detail = await issues.detail("web-shop", 1);
      expect(JSON.stringify(detail)).not.toContain(secret);
      expect(detail.body).toContain("another-secret-value-99");
      redactor.register("another-secret-value-99");
      later(1);
      await copy.refresh();
      expect((await issues.detail("web-shop", 1)).body).not.toContain(
        "another-secret-value-99",
      );
      const stranger = await issues.row("web-shop", 2);
      expect(stranger).toMatchObject({
        title: "<img src=x onerror=alert(1)>",
        fromSomeoneElse: true,
        cannotStart:
          "Someone else opened it. Adopt it in the Request Inbox first.",
      });
      // Labelled by the Owner, it is theirs.
      later(1);
      github.setLabel(shop, 2, "ai-office");
      await copy.refresh();
      expect((await issues.row("web-shop", 2)).fromSomeoneElse).toBe(false);
      expect((await stores.issueCopy.get("web-shop", 1))?.title).not.toContain(
        secret,
      );
    },
  ],
  [
    "shows one issue's links and its story, and whether Retention has deleted some",
    async ({ github, copy, issues, events, eventStore, agent, later }) => {
      github.createIssue(shop, { title: "Add a basket", body: "Please." });
      await copy.refresh();
      const coder = await agent("coder");
      const about = { version: 1, floorId: "web-shop", issue: 1 } as const;
      const url = `https://github.com/${shop}/pull/90`;
      await events.publish({
        ...about,
        type: "issue.picked_up",
        title: "Add a basket",
        url: `https://github.com/${shop}/issues/1`,
      });
      await events.publish({
        ...about,
        type: "sandbox.started",
        agentId: coder.id,
        sandboxId: "one",
        branch: "ai-office/1-basket",
      });
      await events.publish({
        ...about,
        type: "branch.pushed",
        agentId: coder.id,
        branch: "ai-office/1-basket",
        sha: "a".repeat(40),
        commits: 1,
      });
      await events.publish({
        ...about,
        type: "pull_request.opened",
        agentId: coder.id,
        pullRequest: 90,
        url,
        branch: "ai-office/1-basket",
      });
      for (const round of [1, 2]) {
        await events.publish({
          ...about,
          type: "review.posted",
          agentId: (await agent("reviewer")).id,
          pullRequest: 90,
          round,
          verdict: round === 1 ? "changes_requested" : "approve",
          blocking: round === 1 ? 2 : 0,
          nits: 0,
          url,
        });
      }
      await events.publish({
        ...about,
        type: "pull_request.merged",
        pullRequest: 90,
        url,
        sha: "b".repeat(40),
        by: "owner",
      });
      const detail = await issues.detail("web-shop", 1);
      expect(detail.issue).toMatchObject({
        reviewRounds: 2,
        links: {
          pullRequest: { number: 90, url },
          preview: "/floors/web-shop/pull-requests/90/preview",
          branch: {
            name: "ai-office/1-basket",
            url: `https://github.com/${shop}/tree/ai-office/1-basket`,
          },
        },
      });
      expect(detail.body).toBe("Please.");
      expect(detail.timeline.map(({ kind }) => kind)).toEqual([
        "picked_up",
        "work",
        "pull_request",
        "review",
        "review",
        "merged",
      ]);
      expect(detail.timeline[1]).toMatchObject({
        who: coder.name,
        text: "Started work on it.",
        href: `/floors/web-shop/agents/${coder.id}`,
      });
      expect(detail.timeline[3]?.text).toBe(
        "Review round 1: asked for changes, 2 to fix.",
      );
      expect(detail.timeline.at(-1)?.who).toBe("You");
      expect(detail.olderDeleted).toBe(false);
      await eventStore.deleteBefore(new Date(Date.now() + 60_000));
      later(400 * 24 * 60);
      expect(await issues.detail("web-shop", 1)).toMatchObject({
        timeline: [],
        olderDeleted: true,
      });
    },
  ],
  [
    "refuses what was read before an issue changed, and says what is true now",
    async ({ github, copy, issues, later }) => {
      github.createIssue(shop, { title: "Add a basket" });
      await copy.refresh();
      const { mark } = await issues.row("web-shop", 1);
      await expect(
        issues.unchanged("web-shop", 1, mark),
      ).resolves.toBeUndefined();
      later(1);
      // Only GitHub knows of it yet: it is read again before anything is done.
      await github.repository(shop).closeIssue(1);
      await expect(issues.unchanged("web-shop", 1, mark)).rejects.toMatchObject(
        {
          code: "issue_changed",
          message:
            "#1 has changed since you read it, so nothing was done. It is now Closed.",
        },
      );
      await expect(issues.row("web-shop", 99)).rejects.toMatchObject({
        code: "issue_not_found",
      });
      await expect(issues.list({ floorId: "nowhere" })).rejects.toMatchObject({
        code: "floor_not_found",
      });
    },
  ],
];

describe("the Issues page's list, in memory", () => {
  it.each(cases)("%s", async (_name, run) => {
    const stores = memoryStores();
    await run(
      await setUp(
        stores,
        memoryWorkQueueStore(stores.floors),
        memoryEventStore(),
      ),
    );
  });
});

describe("the Issues page's list, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, { timeout: 120_000 }, async ({ database }) => {
      await run(
        await setUp(
          databaseStores(database.db),
          databaseWorkQueueStore(database.db),
          databaseEventStore(database.db),
        ),
      );
    });
  }
});
