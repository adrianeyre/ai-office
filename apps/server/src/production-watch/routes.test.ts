import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createProductionWatch,
  createNotices,
  createServiceTokens,
  memoryStores,
} from "@ai-office/orchestrator";
import { createFakeSentry } from "@ai-office/orchestrator/testing";
import {
  allowedInternalHosts,
  allowInternalHosts,
  connectionTestSchema,
  createRedactor,
  floorSchema,
  productionWatchOverviewSchema,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, testEncryptor } from "../test-support.ts";

// Production Watch over the API (its PRD, FR-449 to FR-459): the project
// and its token, **Test**, the errors filed, the Owner's word on a cause,
// and nobody but the Owner doing any of it. The token goes in and is in no
// answer, no event and no log line.

const repository = "adrianeyre/web-shop";
const base = "/api/floors/web-shop";
const testsAllow = allowedInternalHosts();

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  allowInternalHosts(testsAllow);
  await Promise.all(closing.splice(0).map((close) => close()));
});

async function setUp() {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const events = createEventBus({ store: memoryEventStore() });
  const stores = memoryStores();
  const sentry = createFakeSentry();
  const redactor = createRedactor();
  const serviceTokens = createServiceTokens({
    store: stores.serviceTokens,
    floors: stores.floors,
    encryptor: testEncryptor,
    events,
    onSecret: (value) => {
      redactor.register(value);
    },
  });
  const productionWatch = createProductionWatch({
    store: stores.productionWatch,
    floors: stores.floors,
    tokens: serviceTokens,
    deployments: stores.deployments,
    github,
    events,
    notices: createNotices({ store: stores.notices, events }),
    fetch: sentry.fetch,
    redactor,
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
    productionWatch,
  });
  closing.push(
    () => productionWatch.stop(),
    () => server.close(),
  );
  const owner = await signIn(server);
  const send = (
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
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
  const settings = {
    address: sentry.address,
    organization: sentry.organization,
    project: sentry.project,
    environment: "production",
    dailyLimit: 5,
  };
  return { server, send, sentry, github, events, stores, lines, settings };
}

describe("Production Watch over the API", () => {
  it("is off until the Owner saves a project and a token, which is never given back", async () => {
    const { send, sentry, events, stores, lines, settings } = await setUp();
    const overview = async () =>
      productionWatchOverviewSchema.parse(
        (await send("GET", `${base}/production-watch`)).json(),
      );
    expect(await overview()).toMatchObject({ state: "off", hasToken: false });
    // The token is kept for an address: there is none yet.
    const early = await send("PUT", `${base}/service-tokens/sentry`, {
      token: sentry.token,
    });
    expect(early.statusCode).toBe(409);
    expect(
      (await send("POST", `${base}/production-watch/test`)).statusCode,
    ).toBe(409);

    const answers = [
      await send("PATCH", base, { productionWatch: settings }),
      await send("PUT", `${base}/service-tokens/sentry`, {
        token: sentry.token,
      }),
      await send("GET", `${base}/production-watch`),
      await send("POST", `${base}/production-watch/test`),
      await send("GET", base),
    ];
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([
      200, 204, 200, 200, 200,
    ]);
    expect(connectionTestSchema.parse(answers[3]?.json()).works).toBe(true);
    // Saved, it is read at once.
    await vi.waitFor(async () => {
      expect(await overview()).toMatchObject({
        state: "reading",
        hasToken: true,
      });
    });
    for (const said of [
      ...answers.map(({ body }) => body),
      JSON.stringify(await events.eventsAfter(0)),
      JSON.stringify(await stores.serviceTokens.get("web-shop", "sentry")),
      lines.join("\n"),
    ]) {
      expect(said).not.toContain(sentry.token);
    }

    // With another address the token is not used: it is given again.
    await send("PATCH", base, {
      productionWatch: { ...settings, address: "https://other.example" },
    });
    expect(await overview()).toMatchObject({
      state: "no_token",
      hasToken: false,
    });
    expect(
      (await send("DELETE", `${base}/service-tokens/sentry`)).statusCode,
    ).toBe(204);
    expect(
      (await send("DELETE", `${base}/service-tokens/sentry`)).statusCode,
    ).toBe(404);
  });

  it("refuses what is no project, limit, token or service", async () => {
    const { send, settings } = await setUp();
    allowInternalHosts([]);
    for (const wrong of [
      { dailyLimit: 0 },
      { dailyLimit: 21 },
      { dailyLimit: 1.5 },
      { organization: "../secrets" },
      { project: "" },
      { address: "http://169.254.169.254" },
      { address: "" },
      { token: "in the settings" },
    ]) {
      expect(
        (
          await send("PATCH", base, {
            productionWatch: { ...settings, ...wrong },
          })
        ).statusCode,
      ).toBe(400);
    }
    await send("PATCH", base, { productionWatch: settings });
    for (const [service, token] of [
      ["sentry", "has a space in it"],
      ["sentry", ""],
      ["jira", "long-enough-token"],
    ] as const) {
      const refused = await send("PUT", `${base}/service-tokens/${service}`, {
        token,
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.body).not.toContain("has a space");
    }
  });

  it("keeps the settings when they name a host that is allowed no longer", async () => {
    const { send, settings } = await setUp();
    allowInternalHosts(["sentry"]);
    await send("PATCH", base, {
      productionWatch: { ...settings, address: "http://sentry:9000" },
    });
    allowInternalHosts([]);
    expect(
      floorSchema.parse((await send("GET", base)).json()).productionWatch
        ?.address,
    ).toBe("http://sentry:9000");
  });

  it("files an error, and takes the Owner's word on its cause", async () => {
    const { send, sentry, github, settings } = await setUp();
    await send("PATCH", base, { productionWatch: settings });
    await send("PUT", `${base}/service-tokens/sentry`, { token: sentry.token });
    const overview = async () =>
      productionWatchOverviewSchema.parse(
        (await send("GET", `${base}/production-watch`)).json(),
      );
    await vi.waitFor(async () => {
      expect((await overview()).state).toBe("reading");
    });
    sentry.add();
    // Another look: its limit changes.
    await send("PATCH", base, {
      productionWatch: { ...settings, dailyLimit: 6 },
    });
    await vi.waitFor(async () => {
      expect((await overview()).errors).toHaveLength(1);
    });
    const [error] = (await overview()).errors;
    const cause = (pullRequest: unknown) =>
      send("PUT", `${base}/production-watch/errors/${error?.id ?? ""}/cause`, {
        pullRequest,
      });
    expect((await cause("31")).statusCode).toBe(400);
    expect((await cause(999)).json()).toMatchObject({
      error: "production_watch_not_merged",
    });
    github.pushCommit(repository, "topic", { files: { a: "1" } });
    const client = github.repository(repository);
    const pull = await client.createPullRequest({
      title: "Totals",
      body: "",
      head: "topic",
      base: "main",
    });
    github.mergePullRequest(repository, pull.number);
    const confirmed = await cause(pull.number);
    expect(confirmed.statusCode).toBe(200);
    expect(
      productionWatchOverviewSchema.parse(confirmed.json()).errors[0]
        ?.confirmed,
    ).toBe(pull.number);
    expect(
      (
        await send("PUT", `${base}/production-watch/errors/none/cause`, {
          pullRequest: null,
        })
      ).statusCode,
    ).toBe(404);
  });

  it("answers nobody but the Owner", async () => {
    const { server } = await setUp();
    for (const [method, path] of [
      ["GET", "/production-watch"],
      ["POST", "/production-watch/test"],
      ["PUT", "/production-watch/errors/x/cause"],
      ["PUT", "/service-tokens/sentry"],
      ["DELETE", "/service-tokens/sentry"],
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
