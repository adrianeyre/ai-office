import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import {
  createBackups,
  createNotices,
  memoryStores,
  postgresBackupDatabase,
  type OfficeStores,
} from "@ai-office/orchestrator";
import {
  apiErrorSchema,
  backupOverviewSchema,
  backupReminderSchema,
  backupSettingsSchema,
  backupStorageTestSchema,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildApp, type AppOptions } from "../app.ts";
import { createLogger } from "../logger.ts";
import {
  signIn,
  testAuth,
  testEncryptor,
  testPassword,
  type SignedIn,
} from "../test-support.ts";

const passphrase = "correct horse battery staple";
const servers: FastifyInstance[] = [];
let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "ai-office-backups-"));
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await rm(folder, { recursive: true, force: true });
});

async function setUp(
  options: Partial<AppOptions> = {},
): Promise<{ server: FastifyInstance; owner: SignedIn; stores: OfficeStores }> {
  const stores = memoryStores();
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    stores,
    ...options,
  });
  servers.push(server);
  return { server, owner: await signIn(server), stores };
}

const settings = (changes: Record<string, unknown> = {}) => ({
  enabled: true,
  time: "02:30",
  keep: 7,
  destination: "folder",
  folder,
  passphrase,
  savedElsewhere: true,
  currentPassword: testPassword,
  ...changes,
});
const save = (
  server: FastifyInstance,
  owner: SignedIn,
  payload: Record<string, unknown>,
) =>
  server.inject({
    method: "PUT",
    url: "/api/office/backups/settings",
    headers: owner.headers,
    payload,
  });
const ask = (
  server: FastifyInstance,
  owner: SignedIn,
  method: "GET" | "POST",
  path = "",
) =>
  server.inject({
    method,
    url: `/api/office/backups${path}`,
    headers: owner.headers,
  });

describe("Backups' settings", () => {
  it("are saved with a proof of the Owner, and never show the passphrase or credentials", async () => {
    const { server, owner } = await setUp();
    const saved = await save(
      server,
      owner,
      settings({
        destination: "s3",
        s3: {
          endpoint: "https://s3.example.com/",
          region: "eu-west-2",
          bucket: "backups",
          folder: "/office/",
        },
        s3Credentials: {
          accessKeyId: "AKIAEXAMPLEKEY",
          secretAccessKey: "a-storage-secret",
        },
      }),
    );
    expect(saved.statusCode).toBe(200);
    expect(backupSettingsSchema.parse(saved.json())).toMatchObject({
      enabled: true,
      time: "02:30",
      keep: 7,
      s3: { endpoint: "https://s3.example.com", folder: "office" },
      hasPassphrase: true,
      hasS3Credentials: true,
    });
    const read = await ask(server, owner, "GET");
    expect(backupOverviewSchema.parse(read.json()).nextAt).not.toBeNull();
    for (const body of [saved.body, read.body]) {
      expect(body).not.toContain(passphrase);
      expect(body).not.toContain("a-storage-secret");
      expect(body).not.toContain("AKIAEXAMPLEKEY");
      expect(body).not.toContain("aio1:");
    }
  });

  it("are not changed by a session alone, or with a wrong password", async () => {
    const { server, owner } = await setUp();
    const without = await save(
      server,
      owner,
      settings({ currentPassword: undefined }),
    );
    expect(without.statusCode).toBe(403);
    expect(apiErrorSchema.parse(without.json())).toMatchObject({
      message:
        "This decides where a copy of everything in this Office goes: confirm it with your current password.",
    });
    const wrong = await save(
      server,
      owner,
      settings({ currentPassword: "not the password" }),
    );
    expect(wrong.statusCode).toBe(422);
    const read = await ask(server, owner, "GET");
    expect(backupOverviewSchema.parse(read.json()).settings).toMatchObject({
      enabled: false,
      hasPassphrase: false,
    });
  });

  it("are refused until the passphrase and ENCRYPTION_KEY are confirmed as saved, and when they are not ones to use", async () => {
    const { server, owner } = await setUp();
    const unconfirmed = await save(
      server,
      owner,
      settings({ savedElsewhere: false }),
    );
    expect(unconfirmed.statusCode).toBe(422);
    expect(unconfirmed.body).toContain("ENCRYPTION_KEY");
    for (const changes of [
      { passphrase: "too short" },
      { time: "25:00" },
      { keep: 0 },
      { folder: "../backups" },
      {
        destination: "s3",
        s3: {
          endpoint: "http://169.254.169.254",
          region: "eu-west-2",
          bucket: "backups",
        },
      },
    ]) {
      const response = await save(server, owner, settings(changes));
      expect(response.statusCode).toBe(400);
    }
  });
});

describe("the storage's test and Back up now", () => {
  it("test where Backups go, with the storage's own error", async () => {
    const { server, owner } = await setUp();
    expect((await ask(server, owner, "POST", "/test")).statusCode).toBe(422);
    await save(server, owner, settings());
    const good = await ask(server, owner, "POST", "/test");
    expect(backupStorageTestSchema.parse(good.json())).toEqual({
      ok: true,
      message: null,
    });
    await rm(folder, { recursive: true });
    const bad = await ask(server, owner, "POST", "/test");
    expect(backupStorageTestSchema.parse(bad.json())).toEqual({
      ok: false,
      message: `The folder ${folder}: there is no such folder on the server: make it first.`,
    });
  });

  it("make none before Backups are set up", async () => {
    const { server, owner } = await setUp();
    const response = await ask(server, owner, "POST");
    expect(response.statusCode).toBe(422);
    expect(apiErrorSchema.parse(response.json()).error).toBe(
      "backups_not_ready",
    );
  });

  postgresTest(
    "make one now, refuse a second while it is going, and list how it ended",
    async ({ database }) => {
      const events = createEventBus({ store: memoryEventStore() });
      const stores = memoryStores();
      const notices = createNotices({ store: stores.notices, events });
      const backups = createBackups({
        store: stores.backups,
        database: postgresBackupDatabase({
          pool: database.pool,
          databaseUrl: database.url,
        }),
        encryptor: testEncryptor,
        events,
        notices,
        timeZone: () => Promise.resolve("UTC"),
        appVersion: "2.6.1",
      });
      const { server, owner } = await setUp({
        stores,
        events,
        notices,
        backups,
      });
      await save(server, owner, settings());
      const first = await ask(server, owner, "POST");
      expect(first.statusCode).toBe(202);
      const second = await ask(server, owner, "POST");
      expect(second.statusCode).toBe(409);
      expect(apiErrorSchema.parse(second.json()).error).toBe("backup_running");
      await vi.waitFor(
        async () => {
          const read = await ask(server, owner, "GET");
          expect(backupOverviewSchema.parse(read.json()).backups).toMatchObject(
            [{ status: "passed", trigger: "owner", appVersion: "2.6.1" }],
          );
        },
        { timeout: 60_000 },
      );
      expect(await readdir(folder)).toHaveLength(1);
      await backups.stop();
    },
  );
});

it("the Overview's reminder shows until it is dismissed", async () => {
  const { server, owner } = await setUp();
  const show = async () =>
    backupReminderSchema.parse(
      (await ask(server, owner, "GET", "/reminder")).json(),
    ).show;
  await expect(show()).resolves.toBe(true);
  await ask(server, owner, "POST", "/reminder/dismiss");
  await expect(show()).resolves.toBe(false);
});

it("no route restores a Backup, or gives one out", async () => {
  const { server, owner } = await setUp();
  await server.ready();
  const routes = server
    .routeAccess()
    .map(({ method, url }) => `${method} ${url}`);
  // An earlier version of a Skill is all that any route restores.
  expect(routes.filter((route) => /restore/i.test(route))).toEqual([
    "POST /api/skills/:skillId/versions/:version/restore",
  ]);
  expect(
    routes
      .filter((route) => /backup/i.test(route) && !route.startsWith("HEAD"))
      .sort(),
  ).toEqual([
    "GET /api/office/backups",
    "GET /api/office/backups/reminder",
    "POST /api/office/backups",
    "POST /api/office/backups/reminder/dismiss",
    "POST /api/office/backups/test",
    "PUT /api/office/backups/settings",
  ]);
  // A name is not a way to one either.
  expect(
    (
      await server.inject({
        url: `/api/office/backups/ai-office-20261226T020000Z-${randomBytes(4).toString("hex")}.aiobackup`,
        headers: owner.headers,
      })
    ).statusCode,
  ).toBe(404);
});
