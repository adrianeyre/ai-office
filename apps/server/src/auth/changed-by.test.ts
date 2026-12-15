import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type EventOfType,
} from "@ai-office/events";
import { createGatewayKeys, memoryGatewayKeyStore } from "@ai-office/gateway";
import { createFakeGitHub } from "@ai-office/github/testing";
import { memoryStores } from "@ai-office/orchestrator";
import { sessionResponseSchema } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import {
  signIn,
  testAuth,
  testEncryptor,
  type SignedIn,
} from "../test-support.ts";
import { hashPassword } from "./password.ts";

// Who changed a setting (Steering work in flight PRD, FR-179): each
// `config.changed` a request makes records the label of the Owner password
// its session signed in with, or the name of its API key. A change made
// outside any request is AI Office's own.

const laptopPassword = "c0rrect-h0rse-battery-staple";

async function setUp() {
  const bus: EventBus = createEventBus({ store: memoryEventStore() });
  const fake = createFakeGitHub();
  fake.installRepository("adrianeyre/web-shop");
  const auth = await testAuth();
  await auth.store.addOwnerPassword({
    id: "laptop",
    name: "Adrian's laptop",
    nickname: "Adrian",
    timeZone: "Europe/London",
    passwordHash: await hashPassword(laptopPassword),
    createdAt: new Date(),
    lastUsedAt: null,
  });
  const gatewayKeys = createGatewayKeys({
    store: memoryGatewayKeyStore(),
    encryptor: testEncryptor,
    events: bus,
  });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth,
    events: bus,
    stores: memoryStores(),
    github: fake,
    gatewayKeys,
  });
  const owner = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository: "adrianeyre/web-shop" },
  });
  expect(added.statusCode).toBe(201);
  return { server, bus, owner, gatewayKeys };
}

/** Signs in with an API key that has UI access. */
async function signInWithKey(
  server: FastifyInstance,
  key: string,
): Promise<SignedIn> {
  const response = await server.inject({
    method: "POST",
    url: "/api/login/api-key",
    payload: { key },
  });
  expect(response.statusCode).toBe(200);
  const cookie = String(response.headers["set-cookie"]).split(";", 1)[0] ?? "";
  const { csrfToken, expiresAt } = sessionResponseSchema.parse(response.json());
  return {
    cookie,
    csrfToken,
    expiresAt,
    headers: { cookie, "x-csrf-token": csrfToken },
  };
}

const setCaps = (
  server: FastifyInstance,
  session: SignedIn,
  daily: number | null,
) =>
  server.inject({
    method: "PATCH",
    url: "/api/floors/web-shop",
    headers: session.headers,
    payload: { tokenCaps: { daily, monthly: null } },
  });

const configChanges = async (bus: EventBus) =>
  (await bus.eventsAfter(0))
    .map(({ event }) => event)
    .filter(
      (event): event is EventOfType<"config.changed"> =>
        event.type === "config.changed",
    );

describe("who changed a setting", () => {
  it("records a Token Cap's old and new values, and the label of the Owner password that changed it (scenario 3)", async () => {
    const { server, bus } = await setUp();
    const laptop = await signIn(server, laptopPassword);
    expect((await setCaps(server, laptop, 2_000_000)).statusCode).toBe(200);
    expect((await setCaps(server, laptop, 5_000_000)).statusCode).toBe(200);

    expect((await configChanges(bus)).at(-1)).toEqual({
      type: "config.changed",
      version: 1,
      scope: "floor",
      floorId: "web-shop",
      keys: ["tokenCaps.daily"],
      changes: [
        { key: "tokenCaps.daily", before: 2_000_000, after: 5_000_000 },
      ],
      by: { kind: "password", name: "Adrian's laptop" },
    });
  });

  it("records the first Owner password by the Owner's name", async () => {
    const { server, bus, owner } = await setUp();
    expect((await setCaps(server, owner, 1_000)).statusCode).toBe(200);
    expect((await configChanges(bus)).at(-1)?.by).toEqual({
      kind: "password",
      name: "Owner",
    });

    const profile = await server.inject({
      method: "PUT",
      url: "/api/office/profile",
      headers: owner.headers,
      payload: {
        forename: "Adrian",
        surname: "Eyre",
        nickname: "Adrian",
        timeZone: "Europe/London",
      },
    });
    expect(profile.statusCode).toBe(200);
    expect((await setCaps(server, owner, 2_000)).statusCode).toBe(200);
    expect((await configChanges(bus)).at(-1)?.by).toEqual({
      kind: "password",
      name: "Adrian Eyre",
    });
  });

  it("records the name of the API key whose session changed it, and AI Office's own changes as system", async () => {
    const { server, bus, gatewayKeys } = await setUp();
    // Made outside any request: AI Office's own change.
    const { key } = await gatewayKeys.createOwnerToolKey(
      "ci-tools",
      "proxy_and_ui",
    );
    expect((await configChanges(bus)).at(-1)).toMatchObject({
      keys: ["gatewayKeys.created"],
      by: { kind: "system" },
    });

    const tool = await signInWithKey(server, key);
    expect((await setCaps(server, tool, 2_000_000)).statusCode).toBe(200);
    expect((await configChanges(bus)).at(-1)).toMatchObject({
      changes: [{ key: "tokenCaps.daily", before: null, after: 2_000_000 }],
      by: { kind: "api_key", name: "ci-tools" },
    });
    // Never the key itself.
    expect(JSON.stringify(await bus.eventsAfter(0))).not.toContain(key);
  });

  it("keeps sessions apart when their changes overlap", async () => {
    const { server, bus, owner, gatewayKeys } = await setUp();
    const { key } = await gatewayKeys.createOwnerToolKey(
      "ci-tools",
      "proxy_and_ui",
    );
    const tool = await signInWithKey(server, key);
    const laptop = await signIn(server, laptopPassword);
    const patch = (session: SignedIn, payload: object) =>
      server.inject({
        method: "PATCH",
        url: "/api/floors/web-shop",
        headers: session.headers,
        payload,
      });
    const answers = await Promise.all([
      patch(tool, { roundCap: 4 }),
      patch(laptop, { priority: 3 }),
      patch(owner, { stallDetection: false }),
    ]);
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([
      200, 200, 200,
    ]);
    const byKey = Object.fromEntries(
      (await configChanges(bus))
        .filter(({ scope }) => scope === "floor")
        .map(({ keys, by }) => [keys.join(","), by]),
    );
    expect(byKey).toEqual({
      roundCap: { kind: "api_key", name: "ci-tools" },
      priority: { kind: "password", name: "Adrian's laptop" },
      stallDetection: { kind: "password", name: "Owner" },
    });
  });
});
