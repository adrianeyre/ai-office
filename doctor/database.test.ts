// The Doctor on a real Postgres, as `pnpm dev` and as compose run it, and
// from a clone with nothing installed. Without Docker they are skipped.
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { cp, glob, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { loadMigrations } from "../packages/db/src/migrations.ts";
import {
  postgresImage,
  postgresTest,
  type TestDatabase,
} from "../packages/db/src/testing/postgres.ts";
import { encryptorFromVersionedKey } from "../packages/shared/src/crypto.ts";
import { DatabaseError, openDatabase } from "./database.ts";
import { examine, main } from "./main.ts";
import { asJson, asText, exitCodeOf, type CheckResult } from "./results.ts";
import {
  cloneWith,
  dockerStopped,
  goodSettings,
  machine,
  repository,
} from "./testing.ts";
import { realWorld, type World } from "./world.ts";

const run = promisify(execFile);
const cleanUps: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0)) {
    await cleanUp();
  }
});

const encryptor = encryptorFromVersionedKey(goodSettings.ENCRYPTION_KEY);
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const readOnlyToken = `github_pat_${"r".repeat(40)}`;
const token = `github_pat_${"w".repeat(40)}`;

const daysBefore = (days: number) =>
  new Date(Date.parse("2026-12-28T12:00:00Z") - days * 86_400_000);

/** An AI Office where all is well. */
async function allWell({ pool }: TestDatabase, backupDays = 1): Promise<void> {
  await pool.query(
    `INSERT INTO github_connections (id, kind, name, app_id, private_key, hint, created_at)
     VALUES ('app-1', 'app', 'Main', '4242', $1, 'abcd', now())`,
    [encryptor.encrypt(privateKey, "github_connections.private_key:app-1")],
  );
  await pool.query(
    `INSERT INTO ai_accounts (id, name, account_type, ai_provider, credential, priority, created_at, updated_at)
     VALUES ('a-1', 'Claude one', 'api_key', 'Claude', 'aio1:x', 1, now(), now())`,
  );
  await pool.query(
    `INSERT INTO connections (id, name, type, rules, credentials, hint, created_at)
     VALUES ('c-1', 'Team Slack', 'slack', '[]', 'aio1:x', 'abcd', now())`,
  );
  await pool.query(
    `INSERT INTO backups (id, name, trigger, destination, status, started_at, finished_at, app_version)
     VALUES ('b-1', 'one', 'owner', '{}', 'passed', $1, $1, '2.18.1')`,
    [daysBefore(backupDays)],
  );
}

/** GitHub's answers, and what it was asked. */
const github = (status = 200) => {
  const asked: { url: string; authorization: string }[] = [];
  const get: World["get"] = (url, headers) => {
    if (url.endsWith("/health")) {
      return Promise.resolve({
        status: 200,
        body: { status: "ok", database: "up" },
      });
    }
    asked.push({ url, authorization: headers?.["authorization"] ?? "" });
    return Promise.resolve({ status, body: {} });
  };
  return { asked, get };
};

const cloneOf = async (settings: Record<string, string>): Promise<string> => {
  const clone = await cloneWith(settings);
  cleanUps.push(() => clone.remove());
  return clone.root;
};

const examined = async (
  database: { readonly url: string },
  world: World = machine({ get: github().get }),
) =>
  examine({
    root: await cloneOf({ ...goodSettings, DATABASE_URL: database.url }),
    env: {},
    world,
    mode: "dev",
  });

const only = (results: readonly CheckResult[], id: string): CheckResult => {
  const [found, ...others] = results.filter((result) => result.id === id);
  if (found === undefined || others.length > 0) {
    throw new Error(`There is not one check ${id}.`);
  }
  return found;
};

describe("on a real database", () => {
  postgresTest(
    "passes every check and exits with 0 when all is well (scenario 3), and says who GitHub was asked about",
    async ({ database }) => {
      await allWell(database);
      const { asked, get } = github();
      const results = await examined(database, machine({ get }));
      expect(results.filter(({ status }) => status !== "ok")).toEqual([]);
      expect(exitCodeOf(results)).toBe(0);
      // GitHub alone is asked anything beyond this machine: no Model call.
      expect(asked).toHaveLength(1);
      expect(asked[0]?.url).toBe("https://api.github.com/app");
      expect(asked[0]?.authorization).toMatch(/^Bearer eyJ/);
    },
  );

  postgresTest(
    "warns of a Backup four days old, and still exits with 0 (scenario 4)",
    async ({ database }) => {
      await allWell(database, 4);
      const results = await examined(database);
      expect(only(results, "backup")).toMatchObject({
        status: "warning",
        message: "The last to pass its restore test was 4 days ago.",
      });
      expect(results.filter(({ status }) => status !== "ok")).toHaveLength(1);
      expect(exitCodeOf(results)).toBe(0);
    },
  );

  postgresTest(
    "reports each AI Account's state, the Connections failing and a Backup that failed",
    async ({ database }) => {
      await allWell(database);
      const { pool } = database;
      await pool.query(
        `INSERT INTO ai_accounts (id, name, account_type, ai_provider, credential, priority, paused, refresh_token, token_expires_at, reauthentication_needed, limit_reason, limited_until, created_at, updated_at) VALUES
         ('a-2', E'Sub\\u001b[31m two', 'oauth', 'ChatGPT', 'aio1:x', 2, false, 'aio1:x', now(), true, NULL, NULL, now(), now()),
         ('a-3', 'Three', 'api_key', 'Claude', 'aio1:x', 3, false, NULL, NULL, false, 'rate_limited', '2026-12-28T15:00:00Z', now(), now()),
         ('a-4', 'Four', 'api_key', 'Claude', 'aio1:x', 4, true, NULL, NULL, false, NULL, NULL, now(), now())`,
      );
      await pool.query(
        "UPDATE connections SET status = 'failing', consecutive_failures = 5",
      );
      await pool.query(
        `INSERT INTO backups (id, name, trigger, destination, status, started_at, app_version)
         VALUES ('b-2', 'two', 'owner', '{}', 'failed', $1, '2.18.1')`,
        [daysBefore(0.5)],
      );
      const results = await examined(database);
      const accounts = results.filter(({ id }) => id === "ai-account");
      expect(accounts.map(({ status }) => status)).toEqual([
        "ok",
        "problem",
        "warning",
        "ok",
      ]);
      expect(accounts[2]?.message).toBe(
        "It is held back until 2026-12-28T15:00:00.000Z: its limit is reached.",
      );
      // No terminal code in a name reaches the terminal.
      expect(asText(results)).not.toContain("\u001b");
      expect(only(results, "connection")).toMatchObject({
        name: "Connection Team Slack",
        status: "warning",
        message: "It is failing: its last 5 messages were not delivered.",
      });
      expect(only(results, "backup").message).toBe(
        "The last one failed. The last to pass its restore test was 24 hours ago.",
      );
    },
  );

  postgresTest(
    "says what to add to an AI Office with nothing in it yet",
    async ({ database }) => {
      const results = await examined(database);
      for (const id of ["github", "ai-account", "backup"]) {
        expect(only(results, id).status, id).toBe("warning");
      }
      expect(only(results, "connection").status).toBe("ok");
    },
  );

  postgresTest(
    "tells a GitHub that refuses the App from one that cannot be reached, and a key that cannot be read",
    async ({ database }) => {
      await allWell(database);
      const { pool } = database;
      const refused = await examined(
        database,
        machine({ get: github(401).get }),
      );
      expect(only(refused, "github").status).toBe("problem");
      const down = await examined(database, machine());
      expect(only(down, "github").status).toBe("warning");
      await pool.query(
        "UPDATE github_connections SET private_key = 'aio1:1:AAAA:AAAA:AAAA'",
      );
      expect(only(await examined(database), "github").message).toBe(
        "Its credential cannot be read with this ENCRYPTION_KEY.",
      );
    },
  );

  postgresTest(
    "asks GitHub about an access token as well",
    async ({ database }) => {
      const seal = (secret: string, value: string) =>
        encryptor.encrypt(value, `github_connections.${secret}:t-1`);
      await database.pool.query(
        `INSERT INTO github_connections (id, kind, name, token, read_only_token, hint, created_at)
         VALUES ('t-1', 'access-token', 'Mine', $1, $2, 'abcd', now())`,
        [seal("token", token), seal("read_only_token", readOnlyToken)],
      );
      const { asked, get } = github();
      const results = await examined(database, machine({ get }));
      expect(only(results, "github").status).toBe("ok");
      expect(asked).toEqual([
        {
          url: "https://api.github.com/user",
          authorization: `Bearer ${token}`,
        },
      ]);
    },
  );

  postgresTest(
    "says when the schema is an older version's, a newer one's, or not there",
    async ({ database }) => {
      const { pool } = database;
      const baseline = (await loadMigrations())[0]?.to;
      const hash = (value: string) =>
        pool.query("UPDATE schema_meta SET value = $1", [value]);
      await hash(baseline ?? "");
      const older = only(await examined(database), "schema");
      expect(older).toMatchObject({ status: "warning" });
      expect(older.message).toMatch(
        /^It is an older version's: \d+ migrations to run\.$/,
      );
      await hash("f".repeat(64));
      expect(only(await examined(database), "schema").status).toBe("problem");
      await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      const results = await examined(database);
      expect(only(results, "schema")).toMatchObject({
        status: "warning",
        message: "The database is empty.",
      });
      expect(only(results, "ai-account").status).toBe("skipped");
    },
  );

  postgresTest(
    "says when the password is refused, or there is no such database",
    async ({ database }) => {
      const wrong = new URL(database.url);
      wrong.password = "Kx7pWrongQz2mPassword";
      const refused = await examined({ url: wrong.href });
      expect(only(refused, "database")).toMatchObject({
        status: "problem",
        message: "It refused the user or password.",
      });
      const nowhere = new URL(database.url);
      nowhere.pathname = "/nowhere";
      expect(
        only(await examined({ url: nowhere.href }), "database").message,
      ).toContain("no such database");
    },
  );

  postgresTest(
    "can change nothing in the database, nor any file",
    async ({ database }) => {
      await allWell(database);
      const root = await cloneOf({
        ...goodSettings,
        DATABASE_URL: database.url,
      });
      const opened = await openDatabase({
        root,
        world: machine(),
        mode: "dev",
        values: { DATABASE_URL: database.url },
        dockerRuns: true,
        project: "ai-office",
        urlFits: true,
      });
      if (!("reader" in opened)) {
        throw new Error("It was not opened.");
      }
      await expect(
        opened.reader.rows(
          "SELECT set_config('x.y', 'z', false), nextval('events_id_seq')",
        ),
      ).rejects.toBeInstanceOf(DatabaseError);
      await opened.reader.close();

      const files = async () => {
        const found: string[] = [];
        for await (const path of glob("{.*,*,doctor/*}", { cwd: root })) {
          const { mtimeMs, size } = await stat(join(root, path));
          found.push(`${path} ${String(mtimeMs)} ${String(size)}`);
        }
        return found.sort();
      };
      const before = await files();
      await main([], { root, env: {}, world: machine() }, () => undefined);
      expect(await files()).toEqual(before);
    },
  );

  postgresTest(
    "never prints a credential, wherever one is planted, in either kind of output (pen test)",
    async ({ database }) => {
      await allWell(database);
      const planted: string[] = [];
      const plant = (name: string) => {
        const secret = `Pl4nted${name.replaceAll("_", "")}${randomUUID().replaceAll("-", "")}`;
        planted.push(secret);
        return secret;
      };
      const example = await readFile(join(repository, ".env.example"), "utf8");
      const names = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(
        (match) => match[1] ?? "",
      );
      const everywhere = Object.fromEntries(
        names.map((name) => [name, plant(name)]),
      );
      const nameLikeOne = "MIIEowIBAAKCAQEAwq3Jx0bLx3pQkLk4aW3vQZf0";
      planted.push(nameLikeOne);
      const inUrl = plant("url");
      const reached = new URL(database.url);
      planted.push(reached.password);
      const cases: Record<string, string>[] = [
        everywhere,
        { ...goodSettings, [nameLikeOne]: "=" },
        // Badly written, so that a driver takes part of it for something else.
        {
          ...goodSettings,
          DATABASE_URL: `postgres://ai_office:12/${inUrl}@127.0.0.1:1/x`,
        },
        {
          ...goodSettings,
          DATABASE_URL: `postgres://ai_office:x@${inUrl}.invalid/x`,
        },
        // Named in Postgres's own error.
        {
          ...goodSettings,
          DATABASE_URL: `${reached.protocol}//${reached.username}:${reached.password}@${reached.host}/${inUrl}`,
        },
        { ...goodSettings, DATABASE_URL: database.url },
      ];
      planted.push(goodSettings.SESSION_SECRET, goodSettings.ENCRYPTION_KEY);
      planted.push(
        ...privateKey
          .split("\n")
          .filter((line) => line.length > 30 && !line.startsWith("--")),
      );
      for (const mode of ["dev", "compose"] as const) {
        for (const settings of cases) {
          const results = await examine({
            root: await cloneOf(settings),
            env: {},
            mode,
            world: machine({
              get: github(401).get,
              commands: {
                "docker info": {
                  ...dockerStopped,
                  stderr: `${dockerStopped.stderr} ${inUrl}`,
                },
              },
            }),
          });
          for (const output of [asText(results), asJson(results)]) {
            for (const secret of planted) {
              // Nor a part of one.
              expect(output).not.toContain(secret.slice(0, 12));
              expect(output).not.toContain(secret.slice(-12));
            }
          }
        }
      }
    },
  );
});

describe("under compose", () => {
  postgresTest(
    "reads the database inside its container, which publishes no port",
    async ({ postgresServer, skip }) => {
      if (typeof postgresServer === "string") {
        return skip(postgresServer);
      }
      const project = `doctor-test-${randomUUID().slice(0, 8)}`;
      cleanUps.push(() =>
        run("docker", ["rm", "--force", "--volumes", project]),
      );
      const label = (service: string) => [
        "--label",
        `com.docker.compose.project=${project}`,
        "--label",
        `com.docker.compose.service=${service}`,
      ];
      await run("docker", [
        "run",
        "--detach",
        "--name",
        project,
        ...label("postgres"),
        "--env",
        "POSTGRES_USER=ai_office",
        "--env",
        "POSTGRES_PASSWORD=devpassword",
        "--env",
        "PGPORT=3048",
        "--health-cmd",
        "pg_isready --host=127.0.0.1 --username=ai_office",
        "--health-interval",
        "1s",
        postgresImage,
      ]);
      const sh = (command: string) =>
        run("docker", ["exec", project, "sh", "-c", command]);
      for (let tries = 0; ; tries += 1) {
        const ready = await sh(
          "pg_isready --host=127.0.0.1 --username=ai_office",
        ).then(
          () => true,
          () => false,
        );
        if (ready) {
          break;
        }
        if (tries > 300) {
          throw new Error("Postgres did not start.");
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const root = await cloneOf(goodSettings);
      const look = () =>
        examine({
          root,
          env: {},
          mode: "compose",
          project,
          world: {
            ...machine({ get: github().get }),
            run: (...asked) => realWorld().run(...asked),
          },
        });
      expect(only(await look(), "schema").message).toBe(
        "The database is empty.",
      );
      await run("docker", [
        "cp",
        join(repository, "packages/db/schema.sql"),
        `${project}:/tmp/schema.sql`,
      ]);
      await sh(
        "psql --username=ai_office --dbname=ai_office --set=ON_ERROR_STOP=1 --quiet --file=/tmp/schema.sql",
      );
      await sh(
        `psql --username=ai_office --dbname=ai_office --command "INSERT INTO schema_meta (key, value) VALUES ('schema_hash', '$(sha256sum /tmp/schema.sql | cut -d' ' -f1)')"`,
      );
      const results = await look();
      expect(only(results, "database").status).toBe("ok");
      expect(only(results, "schema").status).toBe("ok");
      expect(only(results, "ai-account").status).toBe("warning");
      await run("docker", ["stop", "--time", "1", project]);
      expect(only(await look(), "database")).toMatchObject({
        status: "problem",
        message: "It cannot be reached: its container is not running.",
      });
    },
  );
});

describe("a clone with nothing installed", () => {
  it("is checked all the same, and says what waits for pnpm install", async () => {
    const root = await mkdtemp(join(tmpdir(), "doctor-bare-"));
    cleanUps.push(() => rm(root, { recursive: true, force: true }));
    for (const path of [
      "doctor.js",
      "doctor",
      "docker/minimum-version.ts",
      "packages",
      "package.json",
      ".env.example",
    ]) {
      await cp(join(repository, path), join(root, path), {
        recursive: true,
        filter: (source) => !source.includes("node_modules"),
      });
    }
    await cp(join(repository, ".env.example"), join(root, ".env"));
    // Not this test's own Docker or databases: only that it runs.
    const { stdout } = await run(
      process.execPath,
      ["doctor.js", "--json", "--dev"],
      {
        cwd: root,
        env: {
          PATH: "",
          DATABASE_URL: "postgres://ai_office:x@127.0.0.1:1/ai_office",
        },
      },
    ).catch((error: unknown) => error as { stdout: string });
    const { checks } = JSON.parse(stdout) as { checks: CheckResult[] };
    expect(only(checks, "node").status).toBe("ok");
    expect(only(checks, "docker").message).toBe("It is not installed.");
    expect(only(checks, "setting-SESSION_SECRET").status).toBe("ok");
    expect(only(checks, "database").waitingFor).toBe(
      "pnpm install, which brings the database's driver",
    );
  });
});
