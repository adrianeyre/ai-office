import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createFloorSecrets,
  databaseStores,
  memoryStores,
  type FloorSecrets,
  type OfficeStores,
} from "@ai-office/orchestrator";
import {
  apiErrorCodes,
  apiErrorSchema,
  floorErrorCodes,
  floorSecretErrorCodes,
  floorSecretListSchema,
  floorSecretSchema,
} from "@ai-office/shared";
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

// A Floor's Floor Secrets in Floor settings (ADR 0023; Steering work in
// flight PRD, FR-190, FR-191, FR-195): the Owner adds, lists, changes and
// deletes them; no answer ever carries a value, nor any event; names AI
// Office sets in sandboxes are refused; and nobody else reaches them. In
// memory and in Postgres 18.

const repository = "adrianeyre/web-shop";
const floorId = "web-shop";
const secretsUrl = `/api/floors/${floorId}/secrets`;
const databaseUrl = "postgres://tester:s3cret-pass@db.example.test:5432/app";
const newDatabaseUrl = "postgres://tester:n3w-pass@db.example.test:5432/app";

interface Setup {
  readonly server: FastifyInstance;
  readonly owner: SignedIn;
  readonly stores: OfficeStores;
  readonly secrets: FloorSecrets;
  readonly published: OfficeEvent[];
  /** Every response body, to check none carries a value. */
  readonly bodies: string[];
}

async function setUp(stores: OfficeStores, bus: EventBus): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository(repository);
  // As the server makes it: AI Office's own code opens the values.
  const secrets = createFloorSecrets({
    store: stores.floorSecrets,
    floors: stores.floors,
    encryptor: testEncryptor,
    events: bus,
  });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: bus,
    stores,
    github,
    floorSecrets: secrets,
  });
  const owner = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository },
  });
  expect(added.statusCode).toBe(201);
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  return { server, owner, stores, secrets, published, bodies: [] };
}

const send = async (
  setup: Setup,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: unknown,
) => {
  const response = await setup.server.inject({
    method,
    url,
    headers: setup.owner.headers,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  setup.bodies.push(response.body);
  return response;
};

const errorOf = (body: string) => apiErrorSchema.parse(JSON.parse(body));

async function run(setup: Setup): Promise<void> {
  const empty = await send(setup, "GET", secretsUrl);
  expect(empty.statusCode).toBe(200);
  expect(floorSecretListSchema.parse(empty.json())).toEqual({ secrets: [] });

  // Added: its name and Stages come back, never its value.
  const added = await send(setup, "POST", secretsUrl, {
    name: "TEST_DATABASE_URL",
    value: databaseUrl,
    stages: ["qa", "work"],
  });
  expect(added.statusCode).toBe(201);
  expect(floorSecretSchema.strict().parse(added.json())).toMatchObject({
    name: "TEST_DATABASE_URL",
    stages: ["work", "qa"],
  });
  const listed = floorSecretListSchema.parse(
    (await send(setup, "GET", secretsUrl)).json(),
  );
  expect(listed.secrets.map(({ name, stages }) => [name, stages])).toEqual([
    ["TEST_DATABASE_URL", ["work", "qa"]],
  ]);

  // Kept sealed.
  const [stored] = await setup.stores.floorSecrets.list(floorId);
  expect(stored?.value).toMatch(/^aio1:/);
  expect(stored?.value).not.toContain(databaseUrl);

  // A new value, then QA only: still no value in any answer.
  const revalued = await send(
    setup,
    "PATCH",
    `${secretsUrl}/TEST_DATABASE_URL`,
    { value: newDatabaseUrl },
  );
  expect(revalued.statusCode).toBe(200);
  const retick = await send(setup, "PATCH", `${secretsUrl}/TEST_DATABASE_URL`, {
    stages: ["qa"],
  });
  expect(retick.statusCode).toBe(200);
  expect(floorSecretSchema.parse(retick.json()).stages).toEqual(["qa"]);
  expect(await setup.secrets.values(floorId)).toEqual([
    { name: "TEST_DATABASE_URL", value: newDatabaseUrl, stages: ["qa"] },
  ]);

  // Deleted.
  const deleted = await send(
    setup,
    "DELETE",
    `${secretsUrl}/TEST_DATABASE_URL`,
  );
  expect(deleted.statusCode).toBe(204);
  expect(
    floorSecretListSchema.parse((await send(setup, "GET", secretsUrl)).json())
      .secrets,
  ).toEqual([]);

  // Each change a config.changed event, with the name and Stages.
  expect(
    setup.published
      .filter((event) => event.type === "config.changed")
      .map((event) =>
        event.type === "config.changed"
          ? [event.keys, event.floorSecret]
          : undefined,
      ),
  ).toEqual([
    [
      ["secrets.TEST_DATABASE_URL"],
      { name: "TEST_DATABASE_URL", stages: ["work", "qa"], change: "added" },
    ],
    [
      ["secrets.TEST_DATABASE_URL.value"],
      { name: "TEST_DATABASE_URL", stages: ["work", "qa"], change: "changed" },
    ],
    [
      ["secrets.TEST_DATABASE_URL.stages"],
      { name: "TEST_DATABASE_URL", stages: ["qa"], change: "changed" },
    ],
    [
      ["secrets.TEST_DATABASE_URL"],
      { name: "TEST_DATABASE_URL", stages: ["qa"], change: "deleted" },
    ],
  ]);

  // No answer, and no event, ever carried a value.
  const everything = [...setup.bodies, JSON.stringify(setup.published)].join(
    "\n",
  );
  expect(everything).not.toContain(databaseUrl);
  expect(everything).not.toContain(newDatabaseUrl);
  expect(everything).not.toContain("s3cret-pass");
}

async function refusals(setup: Setup): Promise<void> {
  // Names as environment variables, and not one AI Office sets.
  for (const name of ["lower_case", "1STARTS_WITH_DIGIT", "HAS-DASH", ""]) {
    const response = await send(setup, "POST", secretsUrl, {
      name,
      value: "anything",
      stages: ["work"],
    });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response.body).error).toBe(apiErrorCodes.invalidRequest);
  }
  for (const name of [
    "GH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_CUSTOM_HEADERS",
    "OPENAI_BASE_URL",
    "AI_OFFICE_GATEWAY_KEY",
    "GIT_COMMITTER_NAME",
    "HTTPS_PROXY",
  ]) {
    const response = await send(setup, "POST", secretsUrl, {
      name,
      value: "anything",
      stages: ["work"],
    });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response.body).error).toBe(
      floorSecretErrorCodes.nameReserved,
    );
  }
  // Ticked for at least one Stage, of work and QA only.
  for (const stages of [[], ["review"], ["docs"], "work"]) {
    const response = await send(setup, "POST", secretsUrl, {
      name: "TEST_DATABASE_URL",
      value: databaseUrl,
      stages,
    });
    expect(response.statusCode).toBe(400);
  }
  // A value, and nothing but a name, a value and Stages.
  for (const payload of [
    { name: "TEST_DATABASE_URL", value: "", stages: ["work"] },
    { name: "TEST_DATABASE_URL", value: "   ", stages: ["work"] },
    { name: "TEST_DATABASE_URL", stages: ["work"] },
    {
      name: "TEST_DATABASE_URL",
      value: databaseUrl,
      stages: ["work"],
      hosts: ["db.example.test"],
    },
  ]) {
    expect((await send(setup, "POST", secretsUrl, payload)).statusCode).toBe(
      400,
    );
  }
  const shaped = await send(setup, "POST", secretsUrl, {
    name: "LEAKED",
    value: "sk-ant-api03-AbCdEf0123456789-xyz",
    stages: ["work"],
  });
  expect(shaped.statusCode).toBe(400);
  expect(errorOf(shaped.body).error).toBe(floorSecretErrorCodes.valueRefused);

  const first = await send(setup, "POST", secretsUrl, {
    name: "TEST_DATABASE_URL",
    value: databaseUrl,
    stages: ["work"],
  });
  expect(first.statusCode).toBe(201);
  const taken = await send(setup, "POST", secretsUrl, {
    name: "TEST_DATABASE_URL",
    value: "another",
    stages: ["qa"],
  });
  expect(taken.statusCode).toBe(409);
  expect(errorOf(taken.body).error).toBe(floorSecretErrorCodes.nameTaken);
  // A change names something to change.
  expect(
    (await send(setup, "PATCH", `${secretsUrl}/TEST_DATABASE_URL`, {}))
      .statusCode,
  ).toBe(400);
  // What the Floor does not have.
  const missing = await send(setup, "PATCH", `${secretsUrl}/MISSING`, {
    stages: ["qa"],
  });
  expect(missing.statusCode).toBe(404);
  expect(errorOf(missing.body).error).toBe(floorSecretErrorCodes.notFound);
  expect(
    (await send(setup, "DELETE", `${secretsUrl}/MISSING`)).statusCode,
  ).toBe(404);
  const noFloor = await send(setup, "GET", "/api/floors/no-such-floor/secrets");
  expect(noFloor.statusCode).toBe(404);
  expect(errorOf(noFloor.body).error).toBe(floorErrorCodes.floorNotFound);

  // Only the Owner: without a session, nothing; nor without the CSRF
  // token, nor from another site.
  for (const [method, url] of [
    ["GET", secretsUrl],
    ["POST", secretsUrl],
    ["PATCH", `${secretsUrl}/TEST_DATABASE_URL`],
    ["DELETE", `${secretsUrl}/TEST_DATABASE_URL`],
  ] as const) {
    const anonymous = await setup.server.inject({
      method,
      url,
      payload: { name: "OTHER", value: "x", stages: ["work"] },
    });
    expect(anonymous.statusCode).toBe(401);
    if (method !== "GET") {
      const noCsrf = await setup.server.inject({
        method,
        url,
        headers: { cookie: setup.owner.cookie },
        payload: { name: "OTHER", value: "x", stages: ["work"] },
      });
      expect(noCsrf.statusCode).toBe(403);
      const crossSite = await setup.server.inject({
        method,
        url,
        headers: { ...setup.owner.headers, "sec-fetch-site": "cross-site" },
        payload: { name: "OTHER", value: "x", stages: ["work"] },
      });
      expect(crossSite.statusCode).toBe(403);
    }
  }
  expect(await setup.secrets.values(floorId)).toEqual([
    { name: "TEST_DATABASE_URL", value: databaseUrl, stages: ["work"] },
  ]);

  // An archived Floor's secrets are not added or changed, but can go.
  await setup.stores.floors.archive(floorId, new Date());
  const archived = await send(setup, "POST", secretsUrl, {
    name: "ANOTHER",
    value: "x",
    stages: ["work"],
  });
  expect(archived.statusCode).toBe(409);
  expect(errorOf(archived.body).error).toBe(floorErrorCodes.floorArchived);
  expect(
    (
      await send(setup, "PATCH", `${secretsUrl}/TEST_DATABASE_URL`, {
        stages: ["qa"],
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (await send(setup, "DELETE", `${secretsUrl}/TEST_DATABASE_URL`)).statusCode,
  ).toBe(204);
  expect(setup.bodies.join("\n")).not.toContain(databaseUrl);
}

describe("the Floor Secrets API, with secrets in memory", () => {
  const fresh = () =>
    setUp(memoryStores(), createEventBus({ store: memoryEventStore() }));

  it("adds, lists, changes, re-ticks and deletes a secret, never answering with its value", async () => {
    await run(await fresh());
  });

  it("refuses names AI Office sets, what is not a secret, what the Floor does not have, and anyone but the Owner", async () => {
    await refusals(await fresh());
  });
});

describe("the Floor Secrets API, with secrets in Postgres 18", () => {
  postgresTest(
    "adds, lists, changes, re-ticks and deletes a secret, never answering with its value",
    async ({ database }) => {
      await run(
        await setUp(
          databaseStores(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
      );
    },
  );

  postgresTest(
    "refuses names AI Office sets, what is not a secret, what the Floor does not have, and anyone but the Owner",
    async ({ database }) => {
      await refusals(
        await setUp(
          databaseStores(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
      );
    },
  );
});
