import { createFakeGitHub } from "@ai-office/github/testing";
import { JointBatchError, memoryStores } from "@ai-office/orchestrator";
import {
  jointBatchErrorCodes,
  jointBatchListSchema,
  type JointBatch,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, type SignedIn } from "../test-support.ts";
import type { JointBatchChoices } from "./routes.ts";

// A Floor's Joint Batches over the API (their PRD, FR-328, FR-332 to
// FR-335), as its whiteboard uses it: listed, and each of the Owner's
// choices passed on with the Floor it was made on, answering the Floor's
// Joint Batches after it. The orchestrator does the work (its own tests
// cover it), so a stand-in records what it was asked. A signed-in session
// only.

const servers: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const joint: JointBatch = {
  id: 4,
  leadFloorId: "web-shop",
  floors: [{ id: "web-shop", name: "web-shop" }],
  goal: "Add gift cards",
  status: "awaiting_approval",
  version: 2,
  approvedVersion: null,
  summary: "",
  suggestion: "",
  note: null,
  checks: [],
  issues: [],
  problem: null,
  createdAt: "2026-10-09T10:00:00.000Z",
};

async function setUp(refusal?: Error, without = false) {
  const asked: unknown[][] = [];
  const choice =
    (name: string) =>
    (...args: unknown[]): Promise<void> => {
      asked.push([name, ...args]);
      return refusal === undefined
        ? Promise.resolve()
        : Promise.reject(refusal);
    };
  const jointBatches: JointBatchChoices = {
    list: () => Promise.resolve([joint]),
    approve: choice("approve"),
    requestChanges: choice("requestChanges"),
    discard: choice("discard"),
    replan: choice("replan"),
    stopJoint: choice("stopJoint"),
  };
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    stores: memoryStores(),
    github,
    ...(without ? {} : { jointBatches }),
  });
  servers.push(server);
  const owner: SignedIn = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository: "adrianeyre/web-shop" },
  });
  expect(added.statusCode).toBe(201);
  const post = (path: string, payload: object = {}) =>
    server.inject({
      method: "POST",
      url: `/api/floors/web-shop/joint-batches/${path}`,
      headers: owner.headers,
      payload,
    });
  return { server, owner, asked, post };
}

const listUrl = "/api/floors/web-shop/joint-batches";

describe("a Floor's Joint Batches over the API", () => {
  it("lists them, and none without the GitHub App", async () => {
    for (const [without, expected] of [
      [false, [joint]],
      [true, []],
    ] as const) {
      const { server, owner } = await setUp(undefined, without);
      const listed = await server.inject({
        url: listUrl,
        headers: owner.headers,
      });
      expect(listed.statusCode).toBe(200);
      expect(jointBatchListSchema.parse(listed.json()).jointBatches).toEqual(
        expected,
      );
    }
  });

  it("answers 404 for a Floor there is not", async () => {
    const { server, owner } = await setUp();
    const listed = await server.inject({
      url: "/api/floors/nowhere/joint-batches",
      headers: owner.headers,
    });
    expect(listed.statusCode).toBe(404);
  });

  it("passes on each choice with its Floor, and answers the list after it", async () => {
    const { asked, post } = await setUp();
    const answers = [
      await post("4/approve", { version: 2 }),
      await post("4/request-changes", { version: 2, note: " Split it. " }),
      await post("4/discard", { version: 2 }),
      await post("4/replan"),
      await post("4/stop"),
    ];
    for (const answer of answers) {
      expect(answer.statusCode).toBe(200);
      expect(jointBatchListSchema.parse(answer.json()).jointBatches).toEqual([
        joint,
      ]);
    }
    expect(asked).toEqual([
      ["approve", "web-shop", 4, 2],
      ["requestChanges", "web-shop", 4, { version: 2, note: "Split it." }],
      ["discard", "web-shop", 4, 2],
      ["replan", "web-shop", 4],
      ["stopJoint", "web-shop", 4],
    ]);
  });

  it("refuses a choice without its version, or a note with nothing in it", async () => {
    const { asked, post } = await setUp();
    for (const answer of [
      await post("4/approve"),
      await post("4/discard", { version: 0 }),
      await post("4/request-changes", { version: 2, note: "  " }),
    ]) {
      expect(answer.statusCode).toBe(400);
    }
    expect(asked).toEqual([]);
  });

  it("answers 404 for one the Floor does not lead, and 409 for one that has moved on", async () => {
    for (const [code, status] of [
      [jointBatchErrorCodes.notFound, 404],
      [jointBatchErrorCodes.notNow, 409],
      [jointBatchErrorCodes.changed, 409],
    ] as const) {
      const { post } = await setUp(new JointBatchError(code, "No."));
      const answer = await post("4/approve", { version: 2 });
      expect(answer.statusCode).toBe(status);
      expect(answer.json()).toEqual({ error: code, message: "No." });
    }
    const { asked, post } = await setUp();
    expect((await post("four/stop")).statusCode).toBe(404);
    expect(asked).toEqual([]);
  });

  it("needs a signed-in session, and its CSRF token", async () => {
    const { server, owner, asked } = await setUp();
    expect((await server.inject({ url: listUrl })).statusCode).toBe(401);
    const stop = await server.inject({
      method: "POST",
      url: `${listUrl}/4/stop`,
      headers: { cookie: owner.headers["cookie"] },
      payload: {},
    });
    expect(stop.statusCode).toBe(403);
    expect(asked).toEqual([]);
  });
});
