import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createNotices,
  createServiceTokens,
  createStagedRollouts,
  memoryStores,
} from "@ai-office/orchestrator";
import { createFakeUnleash } from "@ai-office/orchestrator/testing";
import {
  connectionTestSchema,
  rolloutOverviewSchema,
  rolloutSchema,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, testEncryptor } from "../test-support.ts";

// Staged Rollouts over the API (their PRD, FR-506 to FR-517): the Unleash
// and its token, one started, changed and ended, and nobody but the Owner
// doing any of it.

const repository = "adrianeyre/web-shop";
const base = "/api/floors/web-shop";
const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(closing.splice(0).map((close) => close()));
});

async function setUp() {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const events = createEventBus({ store: memoryEventStore() });
  const stores = memoryStores();
  const unleash = createFakeUnleash();
  const serviceTokens = createServiceTokens({
    store: stores.serviceTokens,
    floors: stores.floors,
    encryptor: testEncryptor,
    events,
  });
  const stagedRollouts = createStagedRollouts({
    store: stores.rollouts,
    floors: stores.floors,
    tokens: serviceTokens,
    errors: stores.productionWatch,
    github,
    events,
    notices: createNotices({ store: stores.notices, events }),
    fetch: unleash.fetch,
  });
  const lines: string[] = [];
  const server: FastifyInstance = await buildApp({
    logger: createLogger({
      level: "trace",
      secrets: [],
      destination: { write: (line) => lines.push(line) },
    }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    stores,
    github,
    serviceTokens,
    stagedRollouts,
  });
  closing.push(
    () => stagedRollouts.stop(),
    () => server.close(),
  );
  const owner = await signIn(server);
  const send = (
    method: "GET" | "POST" | "PATCH" | "PUT",
    url: string,
    payload?: object,
  ) =>
    server.inject({
      method,
      url,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });
  expect((await send("POST", "/api/floors", { repository })).statusCode).toBe(
    201,
  );
  return { server, send, unleash, events, lines };
}

const rollout = {
  flag: "new-checkout",
  issue: 40,
  steps: [5, 100],
  hours: 24,
};

describe("Staged Rollouts over the API", () => {
  it("starts, widens and ends one, and gives the token to nobody", async () => {
    const { send, unleash, events, lines } = await setUp();
    expect((await send("POST", `${base}/rollouts`, rollout)).statusCode).toBe(
      409,
    );
    const answers = [
      await send("PATCH", base, {
        stagedRollouts: {
          address: unleash.address,
          project: "default",
          environment: "production",
        },
      }),
      await send("PUT", `${base}/service-tokens/unleash`, {
        token: unleash.token,
      }),
      await send("POST", `${base}/rollouts/test`),
      await send("POST", `${base}/rollouts`, rollout),
    ];
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([
      200, 204, 200, 200,
    ]);
    expect(connectionTestSchema.parse(answers[2]?.json()).works).toBe(true);
    const { id } = rolloutSchema.parse(answers[3]?.json());

    const change = (body: object) =>
      send("POST", `${base}/rollouts/${id}/change`, body);
    expect((await change({ from: 0, to: 5 })).statusCode).toBe(200);
    expect(unleash.percent("new-checkout")).toBe(5);
    expect((await change({ from: 0, to: 5 })).statusCode).toBe(409);
    expect((await change({ from: 5, to: 50 })).statusCode).toBe(400);
    expect((await change({ to: 100 })).statusCode).toBe(400);
    unleash.failsChanges = 500;
    expect((await change({ from: 5, to: 0 })).statusCode).toBe(502);
    expect(
      (await send("POST", `${base}/rollouts/none/change`, { from: 5, to: 0 }))
        .statusCode,
    ).toBe(404);
    expect((await send("POST", `${base}/rollouts/${id}/end`)).statusCode).toBe(
      204,
    );
    const overview = await send("GET", `${base}/rollouts`);
    expect(rolloutOverviewSchema.parse(overview.json())).toMatchObject({
      configured: true,
      hasToken: true,
      rollouts: [{ flag: "new-checkout", percent: 5, state: "ended" }],
    });
    for (const said of [
      ...answers.map(({ body }) => body),
      overview.body,
      JSON.stringify(await events.eventsAfter(0)),
      lines.join("\n"),
    ]) {
      expect(said).not.toContain(unleash.token);
    }
  });

  it("refuses steps that do not widen to 100%", async () => {
    const { send } = await setUp();
    for (const wrong of [
      { steps: [] },
      { steps: [50, 25, 100] },
      { steps: [5, 25] },
      { steps: [0, 100] },
      { hours: 0 },
      { flag: "../x" },
    ]) {
      expect(
        (await send("POST", `${base}/rollouts`, { ...rollout, ...wrong }))
          .statusCode,
      ).toBe(400);
    }
  });

  it("answers nobody but the Owner", async () => {
    const { server } = await setUp();
    for (const [method, path] of [
      ["GET", "/rollouts"],
      ["POST", "/rollouts"],
      ["POST", "/rollouts/test"],
      ["POST", "/rollouts/x/change"],
      ["POST", "/rollouts/x/end"],
    ] as const) {
      expect(
        (
          await server.inject({
            method,
            url: `${base}${path}`,
            ...(method === "GET" ? {} : { payload: {} }),
          })
        ).statusCode,
      ).toBe(401);
    }
  });
});
