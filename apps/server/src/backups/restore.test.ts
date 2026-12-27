import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  applySchema,
  connect,
  dumpDatabase,
  recordedSchemaVersion,
  schemaFile,
  schemaHash,
  type DatabaseConnection,
  type Migration,
} from "@ai-office/db";
import { postgresTest, type TestDatabase } from "@ai-office/db/testing";
import { backupFileOf, sealKeyCheck } from "@ai-office/orchestrator";
import {
  backupOverviewSchema,
  floorListSchema,
  randomAvatar,
} from "@ai-office/shared";
import { encryptorFromKey, type Encryptor } from "@ai-office/shared/crypto";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { startServer } from "../server.ts";
import { restore, type RestoreOptions } from "./restore.ts";

// `pnpm restore` (issue #137), against real Postgres.

const passphrase = "correct horse battery staple";
const key = Buffer.alloc(32, 9);
const encryptor = encryptorFromKey(key);
const accountKey = "sk-ant-api03-restoretestkey-000000000000000";
const cli = fileURLToPath(new URL("restore-cli.ts", import.meta.url));

let folder: string;
const open: DatabaseConnection[] = [];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "ai-office-restore-"));
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((connection) => connection.close()));
  await rm(folder, { recursive: true, force: true });
});

const fill = async (
  { pool }: TestDatabase,
  sealWith: Encryptor = encryptor,
): Promise<void> => {
  await pool.query(
    `INSERT INTO floors (id, github_repository_id, repository, name,
       default_branch, round_cap, merge_policy, created_at)
     VALUES ('web', 1, 'owner/web', 'Web', 'main', 5, 'auto_merge', now())`,
  );
  await pool.query(
    `INSERT INTO agents (id, floor_id, name, role, ai_provider, avatar, created_at)
     VALUES ('ada', 'web', 'Ada', 'coder', 'claude', '{}', now())`,
  );
  await pool.query(
    `INSERT INTO ai_accounts (id, name, account_type, ai_provider, credential,
       priority, created_at, updated_at)
     VALUES ('main', 'Main', 'api_key', 'Claude', $1, 1, now(), now())`,
    [sealWith.encrypt(accountKey, "ai_account.credential:main")],
  );
  await pool.query(
    `INSERT INTO gateway_keys (id, kind, name, agent_id, floor_id, key_hash,
       hint, sealed_key, created_at)
     VALUES ('k1', 'agent', 'Ada', 'ada', 'web', 'hash', 'aio_gk_1', $1, now())`,
    [sealWith.encrypt("aio_gk_1", "gateway_key:k1")],
  );
  await pool.query(
    `INSERT INTO owner (id, password_hash, totp_secret, totp_enabled_at)
     VALUES (1, '$argon2id$fake', $1, now())`,
    [sealWith.encrypt("TOTPSECRET", "owner.totp_secret")],
  );
  await pool.query(
    `INSERT INTO sessions (id, created_at, expires_at)
     VALUES ('stolen', now(), now() + interval '1 day')`,
  );
};

/** A Backup of `database`, in a file. */
const backupOf = async (
  { pool }: Pick<TestDatabase, "pool">,
  options: { schemaSql?: string; appVersion?: string } = {},
): Promise<string> => {
  const file = join(folder, `${randomBytes(4).toString("hex")}.aiobackup`);
  await writeFile(
    file,
    backupFileOf(
      dumpDatabase(pool, {
        manifest: {
          appVersion: options.appVersion ?? "2.6.1",
          createdAt: "2026-12-26T02:00:00.000Z",
          backupId: "backup-1",
          keyCheck: sealKeyCheck(encryptor),
        },
        ...(options.schemaSql === undefined
          ? {}
          : { schemaSql: options.schemaSql }),
      }),
      passphrase,
    ),
  );
  return file;
};

/** A database on the same server, as a new install's: made, and empty. */
const newInstall = async (
  server: { createDatabase(): Promise<string> } | string,
): Promise<DatabaseConnection & { url: string }> => {
  if (typeof server === "string") {
    throw new Error(server);
  }
  const url = await server.createDatabase();
  const connection = connect(url);
  open.push(connection);
  return { ...connection, url };
};

const optionsFor = (
  url: string,
  file: string,
  changes: Partial<RestoreOptions> = {},
): RestoreOptions => ({
  databaseUrl: url,
  open: async function* () {
    yield await readFile(file);
  },
  passphrase,
  encryptor,
  appVersion: "2.7.0",
  dumpFolder: join(folder, "before"),
  confirm: () => Promise.resolve(true),
  ...changes,
});

/** Closes a connection's own pool, as stopping AI Office does. */
const disconnected = async <T>(
  target: DatabaseConnection & { url: string },
  work: () => Promise<T>,
): Promise<T> => {
  await target.pool.end();
  open.splice(open.length - 1, 1);
  await vi.waitFor(async () => {
    // Postgres notices a connection closed a moment later.
    const probe = connect(target.url);
    try {
      const { rows } = await probe.pool.query<{ others: string }>(
        `SELECT count(*) AS others FROM pg_stat_activity
         WHERE datname = current_database() AND pid <> pg_backend_pid()
           AND backend_type = 'client backend'`,
      );
      expect(rows[0]?.others).toBe("0");
    } finally {
      await probe.close();
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  return work();
};
const rowsOf = async <Row extends object>(
  url: string,
  text: string,
): Promise<Row[]> => {
  const connection = connect(url);
  try {
    return (await connection.pool.query<Row>(text)).rows;
  } finally {
    await connection.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => {
        resolve(port);
      });
    });
  });

/** Runs `pnpm restore`'s command, typing `lines` in. */
const runCli = (
  args: readonly string[],
  env: Record<string, string>,
  lines: readonly string[],
): Promise<{ code: number | null; output: string }> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { PATH: process.env["PATH"] ?? "", ...env },
    });
    let output = "";
    child.stdout.on("data", (part: Buffer) => (output += part.toString()));
    child.stderr.on("data", (part: Buffer) => (output += part.toString()));
    child.on("close", (code) => {
      resolve({ code, output });
    });
    child.stdin.end(lines.map((line) => `${line}\n`).join(""));
  });

describe("scenario 3: a new machine", () => {
  postgresTest(
    "restores a Backup made by AI Office onto a new install with the same ENCRYPTION_KEY, and its Floors, Agents and sealed credentials work",
    async ({ database, postgresServer }) => {
      const received: (string | undefined)[] = [];
      const upstream = createHttpServer((request, response) => {
        received.push(request.headers["x-api-key"] as string | undefined);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ input_tokens: 3 }));
      });
      await new Promise<void>((resolve) =>
        upstream.listen(0, "127.0.0.1", resolve),
      );
      const upstreamUrl = `http://127.0.0.1:${String((upstream.address() as AddressInfo).port)}`;
      const env = {
        SESSION_SECRET: "session-secret-6b1d0e9f4c2a8b7e5d3f1a0c9e8b7d6a",
        ENCRYPTION_KEY: key.toString("base64"),
        LOG_LEVEL: "silent",
        ALLOWED_INTERNAL_HOSTS: "127.0.0.1",
        WEB_DIST_DIR: "/nonexistent",
        SANDBOX_WORK_DIR: join(folder, "sandboxes"),
        HOST: "127.0.0.1",
      };
      const password = "Tr0ub4dor&3x-restore-test";
      /** Starts AI Office on `url`, signed in once it has a password. */
      const start = async (url: string, setUp: boolean) => {
        const port = await freePort();
        const gatewayPort = await freePort();
        const app = await startServer({
          ...env,
          DATABASE_URL: url,
          PORT: String(port),
          GATEWAY_PORT: String(gatewayPort),
        });
        const base = `http://127.0.0.1:${String(port)}`;
        let headers: Record<string, string> = {
          "content-type": "application/json",
        };
        const send = async (method: string, path: string, body?: unknown) => {
          const response = await fetch(`${base}${path}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          expect(`${path} ${String(response.ok)}`).toBe(`${path} true`);
          return response;
        };
        if (setUp) {
          await send("POST", "/api/setup", { password });
        }
        const login = await send("POST", "/api/login", { password });
        const { csrfToken } = (await login.json()) as { csrfToken: string };
        headers = {
          ...headers,
          cookie: (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "",
          "x-csrf-token": csrfToken,
        };
        return {
          app,
          send,
          gateway: `http://127.0.0.1:${String(gatewayPort)}`,
        };
      };

      // The first machine, with a Floor, an Agent and an AI Account.
      const { pool } = database;
      await pool.query(
        `INSERT INTO floors (id, github_repository_id, repository, name,
           default_branch, round_cap, merge_policy, created_at)
         VALUES ('web', 1, 'owner/web', 'Web', 'main', 5, 'auto_merge', now())`,
      );
      await pool.query(
        `INSERT INTO agents (id, floor_id, name, role, ai_provider, avatar, created_at)
         VALUES ('ada', 'web', 'Ada', 'manager', 'Claude', $1, now())`,
        [JSON.stringify(randomAvatar())],
      );
      const first = await start(database.url, true);
      let gatewayKey: string | undefined;
      const [backups, before] = [join(folder, "s3"), join(folder, "before")];
      let name = "";
      try {
        await first.send("POST", "/api/ai-accounts", {
          name: "Work",
          aiProvider: "Claude",
          accountType: "api_key",
          credential: accountKey,
          endpointUrl: upstreamUrl,
        });
        gatewayKey = (
          (await (
            await first.send("POST", "/api/gateway-keys", { name: "Tool" })
          ).json()) as { key: string }
        ).key;
        await mkdir(backups);
        await first.send("PUT", "/api/office/backups/settings", {
          enabled: true,
          time: "02:00",
          keep: 14,
          destination: "folder",
          folder: backups,
          passphrase,
          savedElsewhere: true,
          currentPassword: password,
        });
        await first.send("POST", "/api/office/backups", {});
        await vi.waitFor(
          async () => {
            const listed = backupOverviewSchema.parse(
              await (await first.send("GET", "/api/office/backups")).json(),
            ).backups;
            expect(listed[0]?.status).toBe("passed");
            name = listed[0]?.name ?? "";
          },
          { timeout: 60_000, interval: 250 },
        );
      } finally {
        await first.app.close();
      }

      // The new one: a new database, the same ENCRYPTION_KEY.
      const target = await newInstall(postgresServer);
      await disconnected(target, () => Promise.resolve());
      const run = await runCli(
        [join(backups, name)],
        { ...env, DATABASE_URL: target.url, AI_OFFICE_BACKUP_DIR: before },
        [passphrase, "yes"],
      );
      expect(run.output).toContain("1 Floor, 1 Agent and");
      expect(run.output).toContain("The Backup is restored.");
      expect(run.output).not.toContain(passphrase);
      expect(run.code).toBe(0);
      expect(await readdir(before)).toHaveLength(1);

      const second = await start(target.url, false);
      try {
        const { floors } = floorListSchema.parse(
          await (await second.send("GET", "/api/floors")).json(),
        );
        expect(floors).toMatchObject([{ repository: "owner/web" }]);
        expect(
          await (await second.send("GET", "/api/floors/web/agents")).text(),
        ).toContain("Ada");
        // The AI Account's key opens, and reaches the AI Provider.
        received.length = 0;
        const counted = await fetch(
          `${second.gateway}/v1/messages/count_tokens`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${gatewayKey}`,
            },
            body: JSON.stringify({ model: "claude-haiku-5-5", messages: [] }),
          },
        );
        expect(await counted.json()).toEqual({ input_tokens: 3 });
        expect(received).toContain(accountKey);
        // Backups go on, and the one restored is neither lost nor deleted.
        const listed = backupOverviewSchema.parse(
          await (await second.send("GET", "/api/office/backups")).json(),
        );
        expect(listed.settings.enabled).toBe(true);
        expect(listed.backups).toMatchObject([{ name, status: "passed" }]);
        expect(await readdir(backups)).toEqual([name]);
      } finally {
        await second.app.close();
        upstream.close();
      }
    },
  );
});

describe("what is checked before anything changes", () => {
  postgresTest(
    "a wrong passphrase, a file cut short or changed, one that is no Backup, and one from a newer version are refused",
    async ({ database, postgresServer }) => {
      await fill(database);
      const file = await backupOf(database);
      const target = await newInstall(postgresServer);
      await target.pool.query(
        `INSERT INTO schema_meta (key, value, updated_at) VALUES ('here', 'still', now())`,
      );
      await disconnected(target, async () => {
        const asked: string[] = [];
        const refused = async (
          path: string,
          reason: string | RegExp,
          changes: Partial<RestoreOptions> = {},
        ) => {
          await expect(
            restore(
              optionsFor(target.url, path, {
                confirm: (question) => {
                  asked.push(question);
                  return Promise.resolve(true);
                },
                ...changes,
              }),
            ),
          ).rejects.toThrow(reason);
        };
        await refused(file, /passphrase is not this Backup's/, {
          passphrase: "another passphrase altogether",
        });
        const bytes = await readFile(file);
        const cut = join(folder, "cut.aiobackup");
        await writeFile(cut, bytes);
        await truncate(cut, bytes.length - 1);
        await refused(cut, /changed or cut short/);
        const changed = join(folder, "changed.aiobackup");
        bytes.writeUInt8(
          bytes.readUInt8(bytes.length - 40) ^ 1,
          bytes.length - 40,
        );
        await writeFile(changed, bytes);
        await refused(changed, /changed or cut short/);
        const other = join(folder, "holiday.jpg");
        await writeFile(other, randomBytes(500));
        await refused(other, /not one of AI Office's Backups/);

        // Made by a later version, with a schema this one has never seen.
        await database.pool.query(
          `UPDATE schema_meta SET value = $1 WHERE key = 'schema_hash'`,
          [schemaHash(await later())],
        );
        const newer = await backupOf(database, {
          schemaSql: await later(),
          appVersion: "9.0.0",
        });
        await refused(newer, /Install AI Office 9\.0\.0, or a later version/);

        expect(asked).toEqual([]);
        await expect(
          rowsOf(
            target.url,
            "SELECT value FROM schema_meta WHERE key = 'here'",
          ),
        ).resolves.toEqual([{ value: "still" }]);
        expect(await readdir(folder)).not.toContain("before");
      });
    },
  );

  postgresTest(
    "nothing is restored while AI Office is connected, or when the Owner says no",
    async ({ database, postgresServer }) => {
      await fill(database);
      const file = await backupOf(database);
      const target = await newInstall(postgresServer);
      await target.pool.query("SELECT 1");
      await expect(restore(optionsFor(target.url, file))).rejects.toThrow(
        "docker compose stop app",
      );
      await disconnected(target, async () => {
        await expect(
          restore(
            optionsFor(target.url, file, {
              confirm: () => Promise.resolve(false),
            }),
          ),
        ).rejects.toThrow("nothing was changed");
        await expect(
          rowsOf(target.url, "SELECT id FROM floors"),
        ).resolves.toEqual([]);
        expect(await readdir(folder)).not.toContain("before");
      });
    },
  );

  postgresTest(
    "with a different ENCRYPTION_KEY it says each credential must be added again, and asks before going on",
    async ({ database, postgresServer }) => {
      await fill(database);
      await database.pool.query(
        `INSERT INTO backup_settings (id, enabled, folder, passphrase,
           saved_elsewhere_at, scheduled_since)
         VALUES (1, true, '/backups', $1, now(), now())`,
        [encryptor.encrypt(passphrase, "backup_settings.passphrase")],
      );
      const file = await backupOf(database);
      const target = await newInstall(postgresServer);
      await disconnected(target, async () => {
        const other = encryptorFromKey(randomBytes(32));
        const asked: string[] = [];
        const answer = (last: boolean) => (question: string) => {
          asked.push(question);
          return Promise.resolve(asked.length < 2 || last);
        };
        await expect(
          restore(
            optionsFor(target.url, file, {
              encryptor: other,
              confirm: answer(false),
            }),
          ),
        ).rejects.toThrow("nothing was changed");
        expect(asked).toHaveLength(2);
        expect(asked[1]).toContain("you must add again every AI Account");
        await expect(
          rowsOf(target.url, "SELECT id FROM floors"),
        ).resolves.toEqual([]);

        asked.length = 0;
        await expect(
          restore(
            optionsFor(target.url, file, {
              encryptor: other,
              confirm: answer(true),
            }),
          ),
        ).resolves.toMatchObject({ differentKey: true });
        // The Owner can sign in, Agents get new keys, and Backups wait.
        await expect(
          rowsOf(
            target.url,
            `SELECT f.id AS floor, o.totp_secret, o.totp_enabled_at,
               k.revoked_at IS NOT NULL AS revoked, b.enabled, b.passphrase
             FROM floors f, owner o, gateway_keys k, backup_settings b`,
          ),
        ).resolves.toEqual([
          {
            floor: "web",
            totp_secret: null,
            totp_enabled_at: null,
            revoked: true,
            enabled: false,
            passphrase: null,
          },
        ]);
      });
    },
  );
});

/** A later version's schema: this one's, with a table more. */
const addition = `\nCREATE TABLE "newer_things" ("id" text PRIMARY KEY NOT NULL);\n`;
const later = async (): Promise<string> =>
  `${await readFile(schemaFile, "utf8")}${addition}`;

describe("the database that is there", () => {
  postgresTest(
    "is dumped first, to a file that restores it",
    async ({ database, postgresServer }) => {
      const target = await newInstall(postgresServer);
      await target.pool.query(
        `INSERT INTO floors (id, github_repository_id, repository, name,
           default_branch, round_cap, merge_policy, created_at)
         VALUES ('old', 2, 'owner/old', 'Old', 'main', 5, 'auto_merge', now())`,
      );
      await fill(database);
      const file = await backupOf(database);
      await disconnected(target, async () => {
        const { dumpedTo } = await restore(optionsFor(target.url, file));
        const floors = () =>
          rowsOf<{ id: string }>(target.url, "SELECT id FROM floors");
        await expect(floors()).resolves.toEqual([{ id: "web" }]);
        // Nobody signed in when it was made still is.
        await expect(
          rowsOf(target.url, "SELECT id FROM sessions"),
        ).resolves.toEqual([]);
        // Encrypted, like any Backup.
        const dumped = await readFile(dumpedTo ?? "");
        expect(dumped.subarray(0, 8).toString()).toBe("AIOBACK1");
        expect(dumped.includes("owner/old")).toBe(false);

        await restore(optionsFor(target.url, dumpedTo ?? ""));
        await expect(floors()).resolves.toEqual([{ id: "old" }]);

        // One with nothing in it, not even a schema, has nothing to dump.
        await rowsOf(
          target.url,
          "DROP SCHEMA public CASCADE; CREATE SCHEMA public",
        );
        await expect(
          restore(optionsFor(target.url, file)),
        ).resolves.toMatchObject({ dumpedTo: undefined });
        await expect(floors()).resolves.toEqual([{ id: "web" }]);
      });
    },
  );

  postgresTest(
    "stays in place when the restore fails, or when it cannot be dumped",
    async ({ database, postgresServer }) => {
      const target = await newInstall(postgresServer);
      await target.pool.query(
        `INSERT INTO floors (id, github_repository_id, repository, name,
           default_branch, round_cap, merge_policy, created_at)
         VALUES ('old', 2, 'owner/old', 'Old', 'main', 5, 'auto_merge', now())`,
      );
      await fill(database);
      const file = await backupOf(database);
      await disconnected(target, async () => {
        const floors = () =>
          rowsOf<{ id: string }>(target.url, "SELECT id FROM floors");
        // It reads well once, and then the disk goes away part-way.
        let reads = 0;
        await expect(
          restore(
            optionsFor(target.url, file, {
              open: async function* () {
                reads += 1;
                const bytes = await readFile(file);
                if (reads === 1) {
                  yield bytes;
                  return;
                }
                yield bytes.subarray(0, bytes.length - 60);
                throw new Error("input/output error");
              },
            }),
          ),
        ).rejects.toThrow(/the database is as it was/);
        expect(reads).toBe(2);
        await expect(floors()).resolves.toEqual([{ id: "old" }]);

        const inTheWay = join(folder, "a-file");
        await writeFile(inTheWay, "");
        await expect(
          restore(
            optionsFor(target.url, file, {
              dumpFolder: join(inTheWay, "before"),
            }),
          ),
        ).rejects.toThrow();
        await expect(floors()).resolves.toEqual([{ id: "old" }]);
      });
    },
  );
});

describe("a Backup from an older version", () => {
  postgresTest(
    "is restored as it was, and migrated when AI Office starts",
    async ({ database, postgresServer }) => {
      await fill(database);
      const file = await backupOf(database);
      const older = schemaHash(await readFile(schemaFile, "utf8"));
      const schemaSql = await later();
      const migrations: Migration[] = [
        { name: "0098_today.sql", from: undefined, to: older, sql: "" },
        {
          name: "0099_newer_things.sql",
          from: older,
          to: schemaHash(schemaSql),
          sql: addition,
        },
      ];
      const target = await newInstall(postgresServer);
      // The later version's new install.
      await target.pool.query(
        "DROP SCHEMA public CASCADE; CREATE SCHEMA public",
      );
      await applySchema(target.db, { schemaSql, migrations });
      await disconnected(target, async () => {
        await expect(
          restore(optionsFor(target.url, file, { schemaSql, migrations })),
        ).resolves.toMatchObject({ migrates: true, differentKey: false });
        const started = connect(target.url);
        try {
          await expect(recordedSchemaVersion(started.pool)).resolves.toBe(
            older,
          );
          // As AI Office does as it starts.
          await expect(
            applySchema(started.db, { schemaSql, migrations }),
          ).resolves.toMatchObject({
            action: "migrated",
            migrations: ["0099_newer_things.sql"],
          });
          const { rows } = await started.pool.query(
            "SELECT f.id, n.id AS newer FROM floors f LEFT JOIN newer_things n ON true",
          );
          expect(rows).toEqual([{ id: "web", newer: null }]);
        } finally {
          await started.close();
        }
      });
    },
  );

  // Backups those releases made themselves, with fixtures/make-backup.ts:
  // the first that made any, and one from before the latest migrations. Add
  // one whenever a release changes what a Backup's file holds.
  for (const release of ["2.8.0", "2.11.1"]) {
    postgresTest(
      `made by AI Office ${release} is restored, and migrated by this version's own migrations`,
      async ({ postgresServer }) => {
        const target = await newInstall(postgresServer);
        await disconnected(target, async () => {
          await expect(
            restore(
              optionsFor(
                target.url,
                fileURLToPath(
                  new URL(
                    `fixtures/release-${release}.aiobackup`,
                    import.meta.url,
                  ),
                ),
              ),
            ),
          ).resolves.toMatchObject({ migrates: true, differentKey: false });
          const started = connect(target.url);
          try {
            // As AI Office does as it starts: it also compares the result
            // with a new install's schema.
            await expect(applySchema(started.db)).resolves.toMatchObject({
              action: "migrated",
            });
            const { rows } = await started.pool.query<{
              floor: string;
              agent: string;
              account: string;
              credential: string;
            }>(
              `SELECT f.repository AS floor, a.name AS agent,
                 c.id AS account, c.credential
               FROM floors f, agents a, ai_accounts c
               WHERE a.floor_id = f.id`,
            );
            expect(rows).toMatchObject([{ floor: "owner/web", agent: "Ada" }]);
            expect(
              rows.map(({ account, credential }) =>
                encryptor.decrypt(
                  credential,
                  `ai_account.credential:${account}`,
                ),
              ),
            ).toEqual([accountKey]);
          } finally {
            await started.close();
          }
        });
      },
    );
  }
});
