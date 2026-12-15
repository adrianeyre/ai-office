import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  memoryStores,
  memoryWorkQueueStore,
  type ManagerChat,
  type ManagerWorking,
} from "@ai-office/orchestrator";
import { workingNowSchema } from "@ai-office/shared";
import { describe, expect, it, vi } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// The Working now API: every Agent's work and Manager's answer on the
// Floors in use, and the Owner stopping any one of them.

async function setUp() {
  const fake = createFakeGitHub();
  fake.installRepository("adrianeyre/web-shop");
  const stores = memoryStores();
  const work = memoryWorkQueueStore(stores.floors);
  const answering: ManagerWorking[] = [];
  const managerChat = {
    working: () => [...answering],
    end: vi.fn((floorId: string) => {
      answering.splice(
        answering.findIndex((each) => each.floorId === floorId),
        1,
      );
      return Promise.resolve();
    }),
  };
  const events = createEventBus({ store: memoryEventStore() });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    stores,
    github: fake,
    workQueue: work,
    // Only what this API asks of it.
    managerChat: managerChat as unknown as ManagerChat,
  });
  const owner = await signIn(server);
  const call = (method: "GET" | "POST", url: string, payload?: object) =>
    server.inject({
      method,
      url,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });
  expect(
    (await call("POST", "/api/floors", { repository: "adrianeyre/web-shop" }))
      .statusCode,
  ).toBe(201);
  return { server, stores, work, events, answering, managerChat, call };
}

describe("the Working now API", () => {
  it("lists the Agents' work and the Managers answering, and stops each", async () => {
    const setup = await setUp();
    const team = await setup.stores.agents.list("web-shop");
    const coder = team.find(({ role }) => role === "coder");
    const manager = team.find(({ role }) => role === "manager");
    const queued = await setup.work.add(
      {
        floorId: "web-shop",
        issue: 7,
        stage: "needs-work",
        agentId: coder?.id ?? null,
        priority: "normal",
      },
      new Date("2026-10-16T09:00:00.000Z"),
    );
    await setup.events.publish({
      type: "issue.picked_up",
      version: 1,
      floorId: "web-shop",
      issue: 7,
      title: "Add a basket",
      url: "https://github.com/adrianeyre/web-shop/issues/7",
    });
    setup.answering.push({
      floorId: "web-shop",
      replyTo: 3,
      phase: "writing",
      since: new Date("2026-10-16T09:05:00.000Z"),
    });

    const listed = await setup.call("GET", "/api/working-now");
    expect(listed.statusCode).toBe(200);
    expect(workingNowSchema.parse(listed.json())).toEqual({
      work: [
        {
          id: queued?.id,
          floorId: "web-shop",
          floorName: "web-shop",
          repository: "adrianeyre/web-shop",
          issue: 7,
          issueTitle: "Add a basket",
          stage: "needs-work",
          status: "queued",
          agentId: coder?.id,
          agentName: coder?.name,
          role: "coder",
          queuedAt: "2026-10-16T09:00:00.000Z",
          startedAt: null,
          // Nothing yet: it has not started.
          latest: null,
        },
      ],
      managers: [
        {
          floorId: "web-shop",
          floorName: "web-shop",
          agentId: manager?.id,
          agentName: manager?.name,
          phase: "writing",
          since: "2026-10-16T09:05:00.000Z",
        },
      ],
    });

    const stopped = await setup.call(
      "POST",
      `/api/working-now/work/${String(queued?.id)}/stop`,
    );
    expect(stopped.statusCode).toBe(200);
    expect(workingNowSchema.parse(stopped.json()).work).toEqual([]);
    expect(await setup.work.recent("web-shop", 5)).toMatchObject([
      { issue: 7, status: "cancelled" },
    ]);

    const ended = await setup.call(
      "POST",
      "/api/working-now/managers/web-shop/stop",
    );
    expect(ended.statusCode).toBe(200);
    expect(setup.managerChat.end).toHaveBeenCalledWith("web-shop");
    expect(workingNowSchema.parse(ended.json()).managers).toEqual([]);
  });

  it("says what running work's sandbox did last", async () => {
    const setup = await setUp();
    const coder = (await setup.stores.agents.list("web-shop")).find(
      ({ role }) => role === "coder",
    );
    if (coder === undefined) {
      throw new Error("The Floor has no coder.");
    }
    await setup.work.add(
      {
        floorId: "web-shop",
        issue: 3,
        stage: "needs-work",
        agentId: coder.id,
        priority: "normal",
      },
      new Date(Date.now() - 60_000),
    );
    await setup.work.claimNext(1, new Date(Date.now() - 30_000));
    const subject = {
      version: 1,
      floorId: "web-shop",
      agentId: coder.id,
      issue: 3,
      sandboxId: "sbx-1",
    } as const;
    await setup.events.publish({
      type: "sandbox.text",
      ...subject,
      text: "Reading the basket.",
    });
    await setup.events.publish({
      type: "sandbox.tool_call",
      ...subject,
      name: "Bash",
      args: "pnpm test",
    });
    const [running] = workingNowSchema.parse(
      (await setup.call("GET", "/api/working-now")).json(),
    ).work;
    expect(running).toMatchObject({
      status: "running",
      issueTitle: null,
      latest: { kind: "tool", text: "Bash pnpm test" },
    });
  });

  it("marks scheduled work, and says when it waits behind the Owner's (FR-177)", async () => {
    const setup = await setUp();
    const coder = (await setup.stores.agents.list("web-shop")).find(
      ({ role }) => role === "coder",
    );
    const add = (issue: number, scheduled: boolean, minute: number) =>
      setup.work.add(
        {
          floorId: "web-shop",
          issue,
          stage: "needs-work",
          agentId: coder?.id ?? null,
          priority: "normal",
          ...(scheduled ? { scheduled: true } : {}),
        },
        new Date(`2026-10-16T09:0${String(minute)}:00.000Z`),
      );
    // A Recurring Goal's #1 runs, its #2 waits; the Owner's #3 waits too.
    const running = await add(1, true, 0);
    await setup.work.claimNext(3, new Date("2026-10-16T09:01:00.000Z"));
    await add(2, true, 2);
    await add(3, false, 3);
    const marks = async () =>
      Object.fromEntries(
        workingNowSchema
          .parse((await setup.call("GET", "/api/working-now")).json())
          .work.map(({ issue, scheduled, waitingBehindOwner }) => [
            issue,
            { scheduled, waitingBehindOwner },
          ]),
      );
    expect(await marks()).toEqual({
      1: { scheduled: true, waitingBehindOwner: undefined },
      2: { scheduled: true, waitingBehindOwner: true },
      3: { scheduled: undefined, waitingBehindOwner: undefined },
    });

    // The Owner's work started, nothing of theirs waits.
    await setup.work.end(running?.id ?? 0, "finished", new Date());
    await setup.work.claimNext(3, new Date("2026-10-16T09:04:00.000Z"));
    expect((await marks())[2]).toEqual({
      scheduled: true,
      waitingBehindOwner: undefined,
    });
  });

  it("answers 404 for work or a Manager no longer going on", async () => {
    const setup = await setUp();
    for (const url of [
      "/api/working-now/work/999/stop",
      "/api/working-now/work/nope/stop",
      "/api/working-now/managers/web-shop/stop",
    ]) {
      const response = await setup.call("POST", url);
      expect(response.statusCode).toBe(404);
    }
    expect(setup.managerChat.end).not.toHaveBeenCalled();
  });

  it("is the Owner's alone", async () => {
    const setup = await setUp();
    const response = await setup.server.inject({
      method: "GET",
      url: "/api/working-now",
    });
    expect(response.statusCode).toBe(401);
  });
});
