import { memoryEventStore, createEventBus } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import { outcomeCheckSchema, outcomeListSchema } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";

// Outcome Checks over the API (their PRD, FR-519 to FR-522): what each Spec
// was to change, the Owner's word that it is live, and their figures.

const repository = "adrianeyre/web-shop";
const base = "/api/floors/web-shop/outcomes";
let server: FastifyInstance | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const setUp = async () => {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const stores = memoryStores();
  server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: createEventBus({ store: memoryEventStore() }),
    stores,
    github,
  });
  const app = server;
  const owner = await signIn(app);
  const send = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });
  await send("POST", "/api/floors", { repository });
  await stores.outcomes.add({
    id: "one",
    floorId: "web-shop",
    sessionId: 1,
    slug: "saved-cards",
    title: "saved cards",
    outcome: {
      measure: "Checkouts finished",
      direction: "at_least",
      target: 60,
      unit: "%",
      days: 14,
    },
    issues: [4],
    state: "not_live",
    ownerSays: true,
    liveAt: null,
    dueAt: null,
    askedAt: null,
    before: null,
    after: null,
    result: null,
    noticeId: null,
    createdAt: new Date(),
  });
  return { app, send, stores };
};

describe("Outcome Checks over the API", () => {
  it("takes the Owner's word that it is live, and their figures once they are asked for", async () => {
    const { send, stores } = await setUp();
    const early = await send("POST", `${base}/one/figures`, {
      before: null,
      after: 63,
    });
    expect(early.statusCode).toBe(409);
    const live = await send("POST", `${base}/one/live`);
    expect(outcomeCheckSchema.parse(live.json()).state).toBe("counting");
    expect((await send("POST", `${base}/one/live`)).statusCode).toBe(409);
    await stores.outcomes.update("one", {
      state: "asked",
      askedAt: new Date(),
    });
    for (const wrong of [{ after: "63" }, { before: 1 }, {}]) {
      expect(
        (await send("POST", `${base}/one/figures`, wrong)).statusCode,
      ).toBe(400);
    }
    const done = await send("POST", `${base}/one/figures`, {
      before: 52,
      after: 63,
    });
    expect(outcomeCheckSchema.parse(done.json())).toMatchObject({
      state: "done",
      result: "met",
    });
    expect(
      outcomeListSchema.parse((await send("GET", base)).json()).outcomes,
    ).toHaveLength(1);
    expect((await send("POST", `${base}/two/live`)).statusCode).toBe(404);
  });

  it("answers nobody but the Owner", async () => {
    const { app } = await setUp();
    for (const [method, path] of [
      ["GET", ""],
      ["POST", "/one/live"],
      ["POST", "/one/figures"],
    ] as const) {
      expect(
        (
          await app.inject({
            method,
            url: `${base}${path}`,
            ...(method === "GET" ? {} : { payload: {} }),
          })
        ).statusCode,
      ).toBe(401);
    }
  });
});
