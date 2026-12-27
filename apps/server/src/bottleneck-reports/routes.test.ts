import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import {
  bottleneckReportErrorCodes,
  bottleneckReportsSchema,
  type BottleneckSuggestion,
} from "@ai-office/shared";
import { expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Bottleneck Reports through the API (its own PRD, FR-623): applied and put
// back by a signed-in Owner with their CSRF token, and nobody else. A setting
// goes back through the Activity Feed's own route.

const repository = "adrianeyre/web-shop";
const none = { medianMs: 0, totalMs: 0 };

async function setUp() {
  const github = createFakeGitHub();
  github.installRepository(repository);
  github.pushCommit(repository, "main", { files: { "README.md": "Shop\n" } });
  const stores = memoryStores();
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: createEventBus({ store: memoryEventStore() }),
    stores,
    github,
  });
  const owner = await signIn(server);
  const send = (
    method: "POST" | "GET",
    url: string,
    headers: Record<string, string> = owner.headers,
    payload: object = {},
  ) =>
    server.inject({
      method,
      url,
      headers,
      ...(method === "GET" ? {} : { payload }),
    });
  await send("POST", "/api/floors", owner.headers, { repository });
  const suggest = async (week: string, suggestion: BottleneckSuggestion) => {
    const written = await stores.bottleneckReports.write({
      floorId: "web-shop",
      week,
      writtenAt: new Date(),
      figures: {
        issues: 9,
        totalMs: 0,
        working: { work: none, review: none, qa: none, docs: none },
        waiting: {
          work: none,
          review: none,
          qa: none,
          docs: none,
          merge: none,
          owner: none,
        },
        unknownMs: 0,
        rework: {
          issues: 0,
          reviewRounds: 0,
          qaRounds: 0,
          designRounds: 0,
          ms: 0,
          tokens: 0,
          costUsd: 0,
        },
      },
      suggestion,
      noSuggestion: "",
      verdict: null,
    });
    return `/api/floors/web-shop/bottleneck-reports/${String(written?.id)}`;
  };
  const reports = async () =>
    bottleneckReportsSchema.parse(
      (await send("GET", "/api/floors/web-shop/bottleneck-reports")).json(),
    ).reports;
  return { owner, send, stores, suggest, reports };
}

const higherCap: BottleneckSuggestion = {
  kind: "round_cap",
  aimsAt: "owner",
  why: "",
  from: 10,
  to: 12,
};

it("is the signed-in Owner's alone", async () => {
  const { owner, send, suggest, stores } = await setUp();
  const report = await suggest("2026-12-21", higherCap);
  for (const [method, url] of [
    ["GET", "/api/floors/web-shop/bottleneck-reports"],
    ["POST", `${report}/apply`],
    ["POST", `${report}/put-back`],
  ] as const) {
    expect((await send(method, url, {})).statusCode).toBe(401);
    if (method === "POST") {
      expect(
        (await send(method, url, { cookie: owner.cookie })).statusCode,
      ).toBe(403);
    }
  }
  expect((await stores.floors.get("web-shop"))?.roundCap).toBe(10);
});

it("applies a setting, and puts it back through its event", async () => {
  const { send, suggest, reports, stores } = await setUp();
  const report = await suggest("2026-12-21", higherCap);
  expect((await send("POST", `${report}/apply`)).statusCode).toBe(200);
  expect((await stores.floors.get("web-shop"))?.roundCap).toBe(12);
  const [applied] = await reports();
  expect(applied?.applied).toMatchObject({ standing: true });
  const eventId = applied?.applied?.eventId;
  expect(eventId).toBeTypeOf("number");
  const back = await send("POST", `/api/events/${String(eventId)}/put-back`);
  expect(back.json()).toEqual({ putBack: ["roundCap"] });
  expect((await stores.floors.get("web-shop"))?.roundCap).toBe(10);
  expect((await reports())[0]?.applied?.standing).toBe(false);
  // It is a setting, so the report's own route has nothing to put back.
  expect((await send("POST", `${report}/put-back`)).statusCode).toBe(409);
});

it("lets an Agent take another Size, and adds one, and puts each back", async () => {
  const { send, suggest, reports, stores } = await setUp();
  const team = () => stores.agents.list("web-shop");
  const coder = (await team()).find(({ role }) => role === "coder");
  if (coder === undefined) {
    throw new Error("A new Floor has a coder.");
  }
  await send(
    "POST",
    "/api/floors/web-shop/agents",
    undefined,
    // Another coder, so its own Sizes can be fewer.
    { role: "coder", name: "Bo", aiProvider: "Claude" },
  );
  const report = await suggest("2026-12-14", {
    kind: "agent_sizes",
    aimsAt: "work",
    why: "",
    agentId: coder.id,
    agentName: coder.name,
    from: ["small", "medium", "large"],
    to: ["small", "medium"],
  });
  await send("POST", `${report}/apply`);
  const sizes = async () =>
    (await team()).find(({ id }) => id === coder.id)?.sizes;
  expect(await sizes()).toEqual(["small", "medium"]);
  const eventId = (await reports())[0]?.applied?.eventId;
  await send("POST", `/api/events/${String(eventId)}/put-back`);
  expect(await sizes()).toEqual(["small", "medium", "large"]);

  const adding = await suggest("2026-12-21", {
    kind: "add_agent",
    aimsAt: "qa",
    why: "",
    role: "qa",
    roleName: "QA",
    from: 1,
    to: 2,
  });
  const inQa = async () =>
    (await team()).filter(({ role }) => role === "qa").length;
  expect((await send("POST", `${adding}/apply`)).statusCode).toBe(200);
  expect(await inQa()).toBe(2);
  expect((await send("POST", `${adding}/put-back`)).statusCode).toBe(200);
  expect(await inQa()).toBe(1);
  expect((await send("POST", `${adding}/put-back`)).statusCode).toBe(409);
});

it("refuses a report that is not there, or whose setting changed since", async () => {
  const { send, suggest } = await setUp();
  const missing = "/api/floors/web-shop/bottleneck-reports";
  for (const id of ["99", "nought"]) {
    const answer = await send("POST", `${missing}/${id}/apply`);
    expect(answer.statusCode).toBe(404);
    expect(answer.json()).toMatchObject({
      error: bottleneckReportErrorCodes.notFound,
    });
  }
  const report = await suggest("2026-12-21", { ...higherCap, from: 7 });
  const refused = await send("POST", `${report}/apply`);
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toMatchObject({
    error: bottleneckReportErrorCodes.cannotApply,
  });
});
