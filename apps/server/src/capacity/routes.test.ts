import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores, type Capacity } from "@ai-office/orchestrator";
import { batchDetailSchema, type BatchForecast } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, type SignedIn } from "../test-support.ts";

// The Headroom Check's switch, "Start anyway" for an issue and for a Batch,
// and a Batch's Forecast (Capacity and forecasts PRD, FR-234, FR-235, FR-238,
// FR-240): the Owner's alone. What they do is tested in the orchestrator's
// scenarios; here a stand-in records what it was asked.

const at = new Date("2026-10-09T10:00:00.000Z");
const forecast: BatchForecast = {
  forecast: {
    known: false,
    why: "little_history",
    sizes: ["large"],
  },
  owner: { waitedMs: 60_000, waiting: [1] },
};

let server: FastifyInstance;
let owner: SignedIn;
let batchId: number;
let finishedId: number;
const startIssue = vi.fn(() => Promise.resolve());
const startBatch = vi.fn(() => Promise.resolve());

beforeEach(async () => {
  startIssue.mockClear();
  startBatch.mockClear();
  const stores = memoryStores();
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    stores,
    github,
    capacity: {
      gate: { startIssue, startBatch },
      forecasts: { ofBatch: () => Promise.resolve(forecast) },
    } as unknown as Capacity,
  });
  owner = await signIn(server);
  await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository: "adrianeyre/web-shop" },
  });
  const make = async () =>
    (
      await stores.batches.create(
        {
          floorId: "web-shop",
          issues: [1],
          status: "in_progress",
          agentId: "manager",
          createdAt: at,
        },
        {
          draftedBy: "model",
          summary: "",
          items: [],
          overlaps: [],
          parallel: [],
          leftOut: [],
        },
      )
    ).batch.id;
  finishedId = await make();
  await stores.batches.markFinished(finishedId, at, {
    planVersion: 1,
    issues: [],
    leftOut: [],
    totals: {
      merged: 0,
      closed: 0,
      blocked: 0,
      notStarted: 0,
      tokens: 0,
      estimatedCostUsd: 0,
    },
  });
  batchId = await make();
});
afterEach(() => server.close());

const send = (method: "GET" | "PUT" | "POST", url: string, payload?: object) =>
  server.inject({
    method,
    url,
    headers: owner.headers,
    ...(payload === undefined ? {} : { payload }),
  });

describe("the Headroom Check's switch", () => {
  const url = "/api/office/headroom-check";
  it("is on until the Owner turns it off, and off until turned on", async () => {
    expect((await send("GET", url)).json()).toEqual({ headroomCheck: true });
    const off = await send("PUT", url, { headroomCheck: false });
    expect(off.statusCode).toBe(200);
    expect((await send("GET", url)).json()).toEqual({ headroomCheck: false });
  });

  it("refuses anything but on or off", async () => {
    const refused = await send("PUT", url, { headroomCheck: "maybe" });
    expect(refused.statusCode).toBe(400);
  });
});

describe("Start anyway", () => {
  it("starts an issue on a Floor there is", async () => {
    const started = await send(
      "POST",
      "/api/floors/web-shop/issues/7/start-anyway",
      {},
    );
    expect(started.statusCode).toBe(204);
    expect(startIssue).toHaveBeenCalledExactlyOnceWith({
      floorId: "web-shop",
      issue: 7,
    });
    const missing = await send(
      "POST",
      "/api/floors/nowhere/issues/7/start-anyway",
      {},
    );
    expect(missing.statusCode).toBe(404);
    const invalid = await send(
      "POST",
      "/api/floors/web-shop/issues/none/start-anyway",
      {},
    );
    expect(invalid.statusCode).toBe(400);
    expect(startIssue).toHaveBeenCalledTimes(1);
  });

  it("starts a Batch under way on its own Floor only", async () => {
    const start = (floorId: string, id: number) =>
      send(
        "POST",
        `/api/floors/${floorId}/batches/${String(id)}/start-anyway`,
        {},
      );
    expect((await start("web-shop", batchId)).statusCode).toBe(204);
    expect(startBatch).toHaveBeenCalledExactlyOnceWith("web-shop", batchId);
    expect((await start("blog", batchId)).statusCode).toBe(404);
    expect((await start("web-shop", finishedId)).statusCode).toBe(404);
    expect((await start("web-shop", 999)).statusCode).toBe(404);
    expect(startBatch).toHaveBeenCalledTimes(1);
  });
});

it("gives a Batch with its Forecast", async () => {
  const detail = await send(
    "GET",
    `/api/floors/web-shop/batches/${String(batchId)}`,
  );
  expect(batchDetailSchema.parse(detail.json()).forecast).toEqual(forecast);
});

it("is the Owner's alone", async () => {
  for (const [method, url] of [
    ["GET", "/api/office/headroom-check"],
    ["PUT", "/api/office/headroom-check"],
    ["POST", "/api/floors/web-shop/issues/7/start-anyway"],
    ["POST", `/api/floors/web-shop/batches/${String(batchId)}/start-anyway`],
  ] as const) {
    const refused = await server.inject({ method, url });
    expect([401, 403]).toContain(refused.statusCode);
  }
  expect(startIssue).not.toHaveBeenCalled();
});
