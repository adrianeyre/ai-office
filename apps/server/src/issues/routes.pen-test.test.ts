import {
  createEventBus,
  memoryEventStore,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createAssignedAgents,
  createAssignedLookup,
  createHandOvers,
  createNotices,
  createOwnerSendBacks,
  createPipeline,
  createWorkTurns,
  memoryIntakeQueue,
  memoryStores,
  memoryWorkQueueStore,
} from "@ai-office/orchestrator";
import type { IssueDetail, IssueList, IssueRow } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// The Issues page's API (its PRD, FR-798, FR-802, FR-813), attacked: markup,
// links and images in another person's issue; starting or assigning one that
// was not adopted; choosing an Agent without a session, from another site,
// for another Floor's Agent or for a reviewer; and acting on an issue that
// has changed since the page was read.

const shop = "adrianeyre/web-shop";
const markup =
  '<script>alert(1)</script><img src="https://evil.example/x.png"> [go](javascript:alert(1)) ![x](https://evil.example/y.png)';

async function setUp() {
  const github = createFakeGitHub();
  github.installRepository(shop);
  github.installRepository("adrianeyre/blog");
  const stores = memoryStores();
  const events = createEventBus({ store: memoryEventStore() });
  const notices = createNotices({ store: stores.notices, events });
  const work = memoryWorkQueueStore(stores.floors);
  const turns = createWorkTurns({ store: stores.workTurns });
  const assignedAgents = createAssignedAgents({
    store: stores.assignedAgents,
    lookup: createAssignedLookup({ store: stores.assignedAgents, turns }),
    floors: stores.floors,
    agents: stores.agents,
    github,
    work,
    wake: () => undefined,
    batches: stores.batches,
    plans: { giveIssue: () => Promise.resolve() },
    triage: stores.triage,
    turns,
    handOvers: createHandOvers(),
    roles: stores.roles,
    notices,
    events,
    ownerLogin: () => Promise.resolve("adrianeyre"),
    adopted: (floorId) => stores.requestInbox.adopted(floorId),
  });
  const sendBacks = createOwnerSendBacks({
    floors: stores.floors,
    github,
    pipeline: createPipeline({ github, events }),
    notices,
    events,
    reviews: stores.reviews,
    queue: memoryIntakeQueue(),
  });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    stores,
    github,
    notices,
    workQueue: work,
    assignedAgents,
    sendBacks,
  });
  const owner = await signIn(server);
  const send = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    payload?: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) =>
    server.inject({
      method,
      url,
      headers: { ...owner.headers, ...headers },
      ...(payload === undefined ? {} : { payload }),
    });
  for (const repository of [shop, "adrianeyre/blog"]) {
    expect((await send("POST", "/api/floors", { repository })).statusCode).toBe(
      201,
    );
  }
  const agentOf = async (role: string, floorId = "web-shop") =>
    (await stores.agents.list(floorId)).find((each) => each.role === role)
      ?.id ?? "";
  const row = async (issue: number): Promise<IssueRow> => {
    await send("POST", "/api/issues/refresh", {});
    const response = await send(
      "GET",
      `/api/floors/web-shop/issues/${String(issue)}`,
    );
    expect(response.statusCode).toBe(200);
    return response.json<IssueDetail>().issue;
  };
  const chosen = async (): Promise<OfficeEvent[]> =>
    (await events.eventsAfter(0))
      .map(({ event }) => event)
      .filter(({ type }) => type.startsWith("issue.agent_"));
  return { github, stores, server, owner, send, agentOf, row, chosen };
}

const agentUrl = (issue: number, floorId = "web-shop") =>
  `/api/floors/${floorId}/issues/${String(issue)}/agent`;

describe("the Issues page, attacked", () => {
  it("answers another person's markup as plain text, marked as theirs, and never starts it", async () => {
    const { github, send, row, agentOf, stores } = await setUp();
    github.createIssue(shop, {
      title: markup,
      body: markup,
      author: "mallory",
      labels: ["needs-work"],
    });
    const { title, fromSomeoneElse, cannotStart, mark } = await row(1);
    // JSON text, which the page shows as text: nothing here makes HTML.
    expect(title).toBe(markup);
    expect(fromSomeoneElse).toBe(true);
    expect(cannotStart).toContain("Request Inbox");
    const refused = await send("PUT", agentUrl(1), {
      agentId: await agentOf("coder"),
      mark,
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "issue_refused" });
    expect(await stores.assignedAgents.list("web-shop")).toEqual([]);
  });

  it("refuses choosing without a session, or without its CSRF token", async () => {
    const { github, server, owner, row, agentOf, chosen } = await setUp();
    github.createIssue(shop, { title: "Ours", labels: ["needs-work"] });
    const { mark } = await row(1);
    const payload = { agentId: await agentOf("coder"), mark };
    for (const [method, url, body] of [
      ["PUT", agentUrl(1), payload],
      ["DELETE", agentUrl(1), { mark }],
      ["POST", "/api/issues/list", {}],
      ["GET", "/api/floors/web-shop/issues/1", undefined],
      ["GET", "/api/floors/web-shop/issues/1/agents", undefined],
    ] as const) {
      const response = await server.inject({
        method,
        url,
        ...(body === undefined ? {} : { payload: body }),
      });
      expect([401, 403], `${method} ${url}`).toContain(response.statusCode);
    }
    const forged = await server.inject({
      method: "PUT",
      url: agentUrl(1),
      headers: { cookie: owner.headers["cookie"] ?? "" },
      payload,
    });
    expect(forged.statusCode).toBe(403);
    expect(await chosen()).toEqual([]);
  });

  it("refuses another Floor's Agent, a reviewer and the Manager", async () => {
    const { github, send, row, agentOf, chosen } = await setUp();
    github.createIssue(shop, { title: "Ours", labels: ["needs-work"] });
    const { mark } = await row(1);
    for (const agentId of [
      await agentOf("coder", "blog"),
      await agentOf("reviewer"),
      await agentOf("manager"),
      "../../blog",
    ]) {
      const response = await send("PUT", agentUrl(1), { agentId, mark });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: "agent_refused" });
    }
    // Nor through another Floor's address.
    const elsewhere = await send("PUT", agentUrl(1, "blog"), {
      agentId: await agentOf("coder"),
      mark,
    });
    expect(elsewhere.statusCode).toBe(404);
    expect(await chosen()).toEqual([]);
  });

  it("chooses, says so in an event of the Owner's, and lets the Manager choose again", async () => {
    const { github, send, row, agentOf, chosen } = await setUp();
    github.createIssue(shop, { title: "Ours", labels: ["needs-work"] });
    const agentId = await agentOf("coder");
    const { mark } = await row(1);
    const response = await send("PUT", agentUrl(1), { agentId, mark });
    expect(response.statusCode).toBe(200);
    const now = response.json<IssueRow>();
    expect(now.assigned?.id).toBe(agentId);
    expect(await chosen()).toMatchObject([
      { type: "issue.agent_chosen", agentId, by: "owner" },
    ]);
    // The mark it was chosen with no longer holds.
    const stale = await send("DELETE", agentUrl(1), { mark });
    expect(stale.statusCode).toBe(409);
    const undone = await send("DELETE", agentUrl(1), { mark: now.mark });
    expect(undone.json<IssueRow>().assigned).toBeNull();
    // No assignee is set on GitHub, and no label changed.
    expect((await github.repository(shop).getIssue(1)).labels).toEqual([
      "needs-work",
    ]);
  });

  it("does nothing to an issue that changed since the page was read, on the routes elsewhere too", async () => {
    const { github, send, row } = await setUp();
    github.createIssue(shop, { title: "Ours", labels: ["needs-human"] });
    const { mark } = await row(1);
    github.removeLabel(shop, 1, "needs-human");
    github.setLabel(shop, 1, "needs-qa");
    for (const [path, payload] of [
      ["send-back", { note: "Again, please." }],
      ["start-anyway", {}],
      ["answer", { text: "Yes." }],
    ] as const) {
      const response = await send(
        "POST",
        `/api/floors/web-shop/issues/1/${path}`,
        payload,
        { "if-match": mark },
      );
      expect(response.statusCode, path).toBe(409);
      expect(response.json()).toMatchObject({
        error: "issue_changed",
        message: expect.stringContaining("It is now Waiting") as string,
      });
    }
    expect((await github.repository(shop).getIssue(1)).labels).toEqual([
      "needs-qa",
    ]);
  });

  it("answers the list for one Floor or all, and refuses what is not a request", async () => {
    const { github, send } = await setUp();
    github.createIssue(shop, { title: "Add a basket" });
    github.createIssue("adrianeyre/blog", { title: "A post" });
    await send("POST", "/api/issues/refresh", {});
    const all = (await send("POST", "/api/issues/list", {})).json<IssueList>();
    expect(all.floors).toHaveLength(2);
    const found = (
      await send("POST", "/api/issues/list", {
        floorId: "web-shop",
        filters: { text: "bask", state: "not_started" },
      })
    ).json<IssueList>();
    expect(found.groups.map(({ count }) => count)).toEqual([0, 0, 0, 1, 0]);
    for (const payload of [
      { filters: { text: "x".repeat(500) } },
      { filters: { state: "done" } },
      { show: { closed: 1_000_000 } },
      { sort: "1; DROP TABLE floor_issues" },
    ]) {
      expect((await send("POST", "/api/issues/list", payload)).statusCode).toBe(
        400,
      );
    }
    expect(
      (await send("POST", "/api/issues/list", { floorId: "nowhere" }))
        .statusCode,
    ).toBe(404);
  });
});
