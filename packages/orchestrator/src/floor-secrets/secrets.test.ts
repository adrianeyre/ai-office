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
  configurationSchema,
  createRedactor,
  floorErrorCodes,
  floorSecretErrorCodes,
  floorSecretValueContext,
  type ModelPrice,
} from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { describe, expect, it } from "vitest";

import { createConfiguration } from "../configuration/configuration.ts";
import { FloorError } from "../floors/errors.ts";
import { createFloors } from "../floors/floors.ts";
import { proxyEnvironment } from "../sandbox/environment.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { createFloorTemplateLibrary } from "../templates/library.ts";
import { createFloorSecrets, FloorSecretError } from "./secrets.ts";

// Floor Secrets (ADR 0023; Steering work in flight PRD, FR-190, FR-191,
// FR-195): the Owner adds, changes and deletes them; each value is kept
// sealed and never given back, only opened for AI Office's own use; each
// change is a `config.changed` event with the name and Stages, never the
// value. They are in neither configuration nor Floor Template export, an
// import never sets one, and none changes the Floor's allowed hosts. Every
// case runs in memory and in Postgres 18.

const encryptor = encryptorFromKey(Buffer.alloc(32, 7));
const databaseUrl = "postgres://tester:s3cret-pass@db.example.test:5432/app";
const stripeKey = "stripe-test-key-0123456789";
const start = new Date("2026-12-15T09:00:00.000Z");

async function setUp(stores: OfficeStores, bus: EventBus) {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  github.installRepository("adrianeyre/blog");
  const floors = createFloors({ store: stores.floors, github, events: bus });
  await floors.add("adrianeyre/web-shop");
  await floors.add("adrianeyre/blog");
  const opened: string[] = [];
  let tick = 0;
  const secrets = createFloorSecrets({
    store: stores.floorSecrets,
    floors: stores.floors,
    encryptor,
    events: bus,
    onSecret: (value) => opened.push(value),
    now: () => new Date(start.getTime() + 1000 * tick++),
  });
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  return { stores, bus, secrets, opened, published };
}

const refusal = async <Failure extends Error>(
  promise: Promise<unknown>,
  type: new (...args: never[]) => Failure,
): Promise<Failure> => {
  const error = await promise.then(
    () => undefined,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(type);
  return error as Failure;
};

const secretEvents = (events: readonly OfficeEvent[]) =>
  events
    .filter(
      (event) => event.type === "config.changed" && "floorSecret" in event,
    )
    .map((event) => {
      // Who changed it is the server's business (FR-179), not this test's.
      const rest: Record<string, unknown> = { ...event };
      delete rest.by;
      return rest;
    });

type Case = [
  name: string,
  run: (stores: OfficeStores, bus: EventBus) => Promise<void>,
];

const cases: Case[] = [
  [
    "keeps each value sealed, gives back only names and Stages, and opens values only for AI Office",
    async (stores, bus) => {
      const { secrets, opened } = await setUp(stores, bus);
      const added = await secrets.add("web-shop", {
        name: "TEST_DATABASE_URL",
        value: databaseUrl,
        stages: ["work", "qa"],
      });
      await secrets.add("web-shop", {
        name: "STRIPE_TEST_KEY",
        value: stripeKey,
        stages: ["work"],
      });
      expect(added).toEqual({
        name: "TEST_DATABASE_URL",
        stages: ["work", "qa"],
        createdAt: start.toISOString(),
        updatedAt: start.toISOString(),
      });
      const listed = await secrets.list("web-shop");
      expect(listed.map(({ name, stages }) => [name, stages])).toEqual([
        ["STRIPE_TEST_KEY", ["work"]],
        ["TEST_DATABASE_URL", ["work", "qa"]],
      ]);
      expect(JSON.stringify(listed)).not.toContain(databaseUrl);
      expect(JSON.stringify(listed)).not.toContain(stripeKey);
      expect(await secrets.list("blog")).toEqual([]);

      // Sealed at rest, each for its own row.
      const [stored] = (await stores.floorSecrets.list("web-shop")).filter(
        ({ name }) => name === "TEST_DATABASE_URL",
      );
      expect(stored?.value).toMatch(/^aio1:/);
      expect(stored?.value).not.toContain(databaseUrl);
      expect(
        encryptor.decrypt(
          stored?.value ?? "",
          floorSecretValueContext(stored?.id ?? ""),
        ),
      ).toBe(databaseUrl);

      // Opened for AI Office's own use.
      expect(await secrets.values("web-shop")).toEqual([
        { name: "STRIPE_TEST_KEY", value: stripeKey, stages: ["work"] },
        {
          name: "TEST_DATABASE_URL",
          value: databaseUrl,
          stages: ["work", "qa"],
        },
      ]);
      expect(await secrets.values("blog")).toEqual([]);
      expect(await secrets.allValues()).toEqual([
        {
          floorId: "web-shop",
          name: "STRIPE_TEST_KEY",
          value: stripeKey,
          stages: ["work"],
        },
        {
          floorId: "web-shop",
          name: "TEST_DATABASE_URL",
          value: databaseUrl,
          stages: ["work", "qa"],
        },
      ]);
      expect(opened).toContain(databaseUrl);
    },
  ],
  [
    "publishes config.changed for each add, change, re-tick and delete, with the name and Stages, never the value",
    async (stores, bus) => {
      const { secrets, published } = await setUp(stores, bus);
      await secrets.add("web-shop", {
        name: "TEST_DATABASE_URL",
        value: databaseUrl,
        stages: ["work"],
      });
      const newValue = `${databaseUrl}?sslmode=require`;
      await secrets.update("web-shop", "TEST_DATABASE_URL", {
        value: newValue,
      });
      await secrets.update("web-shop", "TEST_DATABASE_URL", {
        stages: ["qa", "work"],
      });
      // The same Stages again change nothing.
      const unchanged = await secrets.update("web-shop", "TEST_DATABASE_URL", {
        stages: ["work", "qa"],
      });
      expect(unchanged.stages).toEqual(["work", "qa"]);
      await secrets.update("web-shop", "TEST_DATABASE_URL", {
        value: databaseUrl,
        stages: ["qa"],
      });
      await secrets.remove("web-shop", "TEST_DATABASE_URL");
      expect(secretEvents(published)).toEqual([
        {
          type: "config.changed",
          version: 1,
          scope: "floor",
          floorId: "web-shop",
          keys: ["secrets.TEST_DATABASE_URL"],
          changes: [{ key: "secrets.TEST_DATABASE_URL", hidden: true }],
          floorSecret: {
            name: "TEST_DATABASE_URL",
            stages: ["work"],
            change: "added",
          },
        },
        {
          type: "config.changed",
          version: 1,
          scope: "floor",
          floorId: "web-shop",
          keys: ["secrets.TEST_DATABASE_URL.value"],
          changes: [{ key: "secrets.TEST_DATABASE_URL.value", hidden: true }],
          floorSecret: {
            name: "TEST_DATABASE_URL",
            stages: ["work"],
            change: "changed",
          },
        },
        {
          type: "config.changed",
          version: 1,
          scope: "floor",
          floorId: "web-shop",
          keys: ["secrets.TEST_DATABASE_URL.stages"],
          changes: [
            {
              key: "secrets.TEST_DATABASE_URL.stages",
              before: ["work"],
              after: ["work", "qa"],
            },
          ],
          floorSecret: {
            name: "TEST_DATABASE_URL",
            stages: ["work", "qa"],
            change: "changed",
          },
        },
        {
          type: "config.changed",
          version: 1,
          scope: "floor",
          floorId: "web-shop",
          keys: [
            "secrets.TEST_DATABASE_URL.value",
            "secrets.TEST_DATABASE_URL.stages",
          ],
          changes: [
            { key: "secrets.TEST_DATABASE_URL.value", hidden: true },
            {
              key: "secrets.TEST_DATABASE_URL.stages",
              before: ["work", "qa"],
              after: ["qa"],
            },
          ],
          floorSecret: {
            name: "TEST_DATABASE_URL",
            stages: ["qa"],
            change: "changed",
          },
        },
        {
          type: "config.changed",
          version: 1,
          scope: "floor",
          floorId: "web-shop",
          keys: ["secrets.TEST_DATABASE_URL"],
          changes: [{ key: "secrets.TEST_DATABASE_URL", hidden: true }],
          floorSecret: {
            name: "TEST_DATABASE_URL",
            stages: ["qa"],
            change: "deleted",
          },
        },
      ]);
      const text = JSON.stringify(await bus.eventsAfter(0));
      expect(text).not.toContain(databaseUrl);
      expect(text).not.toContain(newValue);
      expect(await secrets.list("web-shop")).toEqual([]);
      expect(await secrets.values("web-shop")).toEqual([]);
    },
  ],
  [
    "refuses names AI Office sets in sandboxes, a name taken, a credential-shaped value and an unknown Floor or secret",
    async (stores, bus) => {
      const { secrets, published } = await setUp(stores, bus);
      for (const name of [
        "GH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_AUTH_TOKEN",
        "OPENAI_BASE_URL",
        "GIT_AUTHOR_EMAIL",
        "HTTPS_PROXY",
        "NO_PROXY",
        "AI_OFFICE_GATEWAY_KEY",
        "AI_OFFICE_ANYTHING",
      ]) {
        const error = await refusal(
          secrets.add("web-shop", {
            name,
            value: "anything",
            stages: ["work"],
          }),
          FloorSecretError,
        );
        expect(error.code).toBe(floorSecretErrorCodes.nameReserved);
        expect(error.message).toContain(name);
      }
      await secrets.add("web-shop", {
        name: "TEST_DATABASE_URL",
        value: databaseUrl,
        stages: ["work"],
      });
      expect(
        (
          await refusal(
            secrets.add("web-shop", {
              name: "TEST_DATABASE_URL",
              value: "other",
              stages: ["qa"],
            }),
            FloorSecretError,
          )
        ).code,
      ).toBe(floorSecretErrorCodes.nameTaken);
      // The same name on another Floor is that Floor's own.
      await secrets.add("blog", {
        name: "TEST_DATABASE_URL",
        value: "postgres://blog",
        stages: ["qa"],
      });
      const shaped = await refusal(
        secrets.add("web-shop", {
          name: "LEAKED",
          value: "sk-ant-api03-AbCdEf0123456789-xyz",
          stages: ["work"],
        }),
        FloorSecretError,
      );
      expect(shaped.code).toBe(floorSecretErrorCodes.valueRefused);
      expect(shaped.message).not.toContain("sk-ant");
      expect(
        (
          await refusal(
            secrets.update("web-shop", "TEST_DATABASE_URL", {
              value: "sk-ant-api03-AbCdEf0123456789-xyz",
            }),
            FloorSecretError,
          )
        ).code,
      ).toBe(floorSecretErrorCodes.valueRefused);
      expect(
        (
          await refusal(
            secrets.update("web-shop", "MISSING", { stages: ["qa"] }),
            FloorSecretError,
          )
        ).code,
      ).toBe(floorSecretErrorCodes.notFound);
      expect(
        (await refusal(secrets.remove("web-shop", "MISSING"), FloorSecretError))
          .code,
      ).toBe(floorSecretErrorCodes.notFound);
      expect(
        (
          await refusal(
            secrets.add("nowhere", {
              name: "TEST_DATABASE_URL",
              value: databaseUrl,
              stages: ["work"],
            }),
            FloorError,
          )
        ).code,
      ).toBe(floorErrorCodes.floorNotFound);
      // Only the two added are events.
      expect(secretEvents(published)).toHaveLength(2);
      expect(await secrets.values("web-shop")).toEqual([
        { name: "TEST_DATABASE_URL", value: databaseUrl, stages: ["work"] },
      ]);
    },
  ],
  [
    "leaves out a secret no configured key opens, saying which",
    async (stores, bus) => {
      const { secrets } = await setUp(stores, bus);
      await secrets.add("web-shop", {
        name: "TEST_DATABASE_URL",
        value: databaseUrl,
        stages: ["work"],
      });
      const unreadable: unknown[] = [];
      const otherKey = createFloorSecrets({
        store: stores.floorSecrets,
        floors: stores.floors,
        encryptor: encryptorFromKey(Buffer.alloc(32, 8)),
        events: bus,
        onUnreadable: (secret) => unreadable.push(secret),
      });
      expect(await otherKey.values("web-shop")).toEqual([]);
      expect(unreadable).toEqual([
        { floorId: "web-shop", name: "TEST_DATABASE_URL" },
      ]);
      // Still listed, so the Owner can set it again.
      expect((await otherKey.list("web-shop")).map(({ name }) => name)).toEqual(
        ["TEST_DATABASE_URL"],
      );
    },
  ],
  [
    "does not change the Floor's allowed hosts, or anything else of the Floor",
    async (stores, bus) => {
      const { secrets } = await setUp(stores, bus);
      const before = await stores.floors.get("web-shop");
      const proxy = proxyEnvironment("http://sandbox-relay:3047");
      await secrets.add("web-shop", {
        name: "TEST_DATABASE_URL",
        value: databaseUrl,
        stages: ["work", "qa"],
      });
      expect(await stores.floors.get("web-shop")).toEqual(before);
      // The sandbox's proxy, and what it reaches directly, are as before:
      // db.example.test is reached only if the Owner allows it.
      expect(proxyEnvironment("http://sandbox-relay:3047")).toEqual(proxy);
      expect(proxy["NO_PROXY"]).not.toContain("db.example.test");
    },
  ],
  [
    "leaves them out of configuration and Floor Template export, and an import never sets one",
    async (stores, bus) => {
      const { secrets } = await setUp(stores, bus);
      await secrets.add("web-shop", {
        name: "TEST_DATABASE_URL",
        value: databaseUrl,
        stages: ["work", "qa"],
      });
      const prices = new Map<string, ModelPrice>();
      const configuration = (into: OfficeStores, events: EventBus) =>
        createConfiguration({
          stores: into,
          events,
          modelPrices: {
            list: () =>
              Promise.resolve(
                [...prices].map(([model, price]) => ({ model, price })),
              ),
            set: (model, price) => {
              prices.set(model, price);
              return Promise.resolve();
            },
          },
          redactor: createRedactor({ secrets: [] }),
          now: () => start,
        });
      const exported = await configuration(stores, bus).export();
      const text = JSON.stringify(exported);
      expect(text).not.toContain("TEST_DATABASE_URL");
      expect(text).not.toContain(databaseUrl);
      expect(text).not.toMatch(/"secrets"\s*:/);

      // Imported into another office, it brings no Floor Secret, even
      // from a document that names one: what is not a Floor's setting is
      // dropped as it is read.
      const [floor] = exported.floors;
      const naming = configurationSchema.parse(
        JSON.parse(
          JSON.stringify({
            ...exported,
            floors: [
              {
                ...floor,
                secrets: [
                  {
                    name: "TEST_DATABASE_URL",
                    value: databaseUrl,
                    stages: ["work"],
                  },
                ],
              },
              ...exported.floors.slice(1),
            ],
          }),
        ),
      );
      expect(JSON.stringify(naming)).not.toContain(databaseUrl);
      const there = memoryStores();
      const thereBus = createEventBus({ store: memoryEventStore() });
      await configuration(there, thereBus).import(naming);
      expect(await there.floorSecrets.listAll()).toEqual([]);
      expect((await there.floors.list()).map(({ id }) => id).sort()).toEqual([
        "blog",
        "web-shop",
      ]);
      // Nor does an import here change the secrets the Floor has.
      await configuration(stores, bus).import(naming);
      expect(await secrets.values("web-shop")).toEqual([
        {
          name: "TEST_DATABASE_URL",
          value: databaseUrl,
          stages: ["work", "qa"],
        },
      ]);

      // A Floor Template saved from the Floor, and exported, has none.
      const library = createFloorTemplateLibrary({
        builtIn: [],
        store: stores.floorTemplates,
        roles: stores.roles,
        skills: stores.skills,
        floors: stores.floors,
        agents: stores.agents,
        events: bus,
        now: () => start,
      });
      const saved = await library.saveFloor({
        floorId: "web-shop",
        name: "My shop",
        description: "My shop's team.",
      });
      const bundle = JSON.stringify(
        await library.exportBundle(saved.template.id),
      );
      expect(bundle).not.toContain("TEST_DATABASE_URL");
      expect(bundle).not.toContain(databaseUrl);
      expect(JSON.stringify(saved)).not.toContain("TEST_DATABASE_URL");
    },
  ],
];

describe("Floor Secrets, in memory", () => {
  for (const [name, run] of cases) {
    it(name, () =>
      run(memoryStores(), createEventBus({ store: memoryEventStore() })),
    );
  }
});

describe("Floor Secrets, kept in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, ({ database }) =>
      run(
        databaseStores(database.db),
        createEventBus({ store: databaseEventStore(database.db) }),
      ),
    );
  }
});
