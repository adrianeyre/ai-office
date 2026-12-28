// How the Doctor reads the database (Doctor PRD, FR-692): over DATABASE_URL
// in development, with the driver AI Office installs, and inside the
// Postgres container under compose, which publishes no port. Either way the
// session is read-only, so nothing here can change anything.
//
// What a driver or `psql` says went wrong may hold part of a badly written
// DATABASE_URL, so it is never shown: each failure is one of the kinds below.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  loadMigrations,
  migrationPath,
} from "../packages/db/src/migrations.ts";
import { checkOf, type CheckResult } from "./results.ts";
import type { Mode, Settings } from "./settings.ts";
import type { World } from "./world.ts";

export type DatabaseFailure =
  | "refused"
  | "no_host"
  | "timed_out"
  | "password"
  | "no_database"
  | "query"
  | "other";

export class DatabaseError extends Error {
  readonly failure: DatabaseFailure;
  constructor(failure: DatabaseFailure) {
    super(`The database could not be read (${failure}).`);
    this.name = "DatabaseError";
    this.failure = failure;
  }
}

export interface DatabaseReader {
  /** A query's rows, each as JSON gives it. Throws a `DatabaseError`. */
  rows<Row>(sql: string): Promise<Row[]>;
  close(): Promise<void>;
}

/** A reader; or what must be there first. */
export type OpenDatabase =
  | { readonly reader: DatabaseReader }
  | { readonly waitingFor: string }
  /** Its container is not running. */
  | { readonly stopped: true };

/** One row and column: every row of `sql`, as JSON. */
const asJson = (sql: string): string =>
  `SELECT coalesce(json_agg(found), '[]'::json)::text AS "rows" FROM (${sql}) AS found`;

const failureOf = (error: unknown): DatabaseFailure => {
  const inner =
    error instanceof AggregateError ? (error.errors as unknown[])[0] : error;
  const { code, message } = (inner ?? {}) as {
    code?: unknown;
    message?: unknown;
  };
  switch (code) {
    case "ECONNREFUSED":
    case "ECONNRESET":
      return "refused";
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "no_host";
    case "ETIMEDOUT":
    case "57014":
      return "timed_out";
    case "28P01":
    case "28000":
      return "password";
    case "3D000":
      return "no_database";
    default:
      return typeof code === "string" && code.startsWith("42")
        ? "query"
        : typeof message === "string" && /timeout|timed out/i.test(message)
          ? "timed_out"
          : "other";
  }
};

/** What of `pg` this uses: it may not be installed, so it is not imported. */
interface Driver {
  readonly Client: new (options: {
    connectionString: string;
    connectionTimeoutMillis: number;
    query_timeout: number;
    application_name: string;
    options: string;
  }) => {
    connect(): Promise<unknown>;
    query(sql: string): Promise<{ rows: { rows: string }[] }>;
    end(): Promise<void>;
    on(event: "error", listener: () => void): unknown;
  };
}

/** Postgres's own settings for a session that can change nothing. */
const readOnly = "-c default_transaction_read_only=on";

function overUrl(root: string, url: string): OpenDatabase {
  let driver: Driver;
  try {
    driver = createRequire(join(root, "packages/db/package.json"))(
      "pg",
    ) as Driver;
  } catch {
    return { waitingFor: "pnpm install, which brings the database's driver" };
  }
  let connected: Promise<InstanceType<Driver["Client"]>> | undefined;
  const connect = async () => {
    const client = new driver.Client({
      connectionString: url,
      connectionTimeoutMillis: 5_000,
      query_timeout: 10_000,
      application_name: "ai-office-doctor",
      options: readOnly,
    });
    client.on("error", () => undefined);
    await client.connect();
    return client;
  };
  return {
    reader: {
      async rows<Row>(sql: string) {
        try {
          connected ??= connect();
          const { rows } = await (await connected).query(asJson(sql));
          return JSON.parse(rows[0]?.rows ?? "[]") as Row[];
        } catch (error) {
          throw new DatabaseError(failureOf(error));
        }
      },
      async close() {
        await connected?.then(
          (client) => client.end(),
          () => undefined,
        );
      },
    },
  };
}

const inContainer = (world: World, container: string): DatabaseReader => ({
  async rows<Row>(sql: string) {
    const asked = await world.run("docker", [
      "exec",
      "--env",
      `PGOPTIONS=${readOnly}`,
      container,
      "psql",
      "--no-psqlrc",
      "--username=ai_office",
      "--dbname=ai_office",
      "--set=ON_ERROR_STOP=1",
      "--quiet",
      "--no-align",
      "--tuples-only",
      "--command",
      asJson(sql),
    ]);
    if (asked.code !== 0) {
      throw new DatabaseError(
        /^ERROR:/m.test(asked.stderr)
          ? "query"
          : asked.stderr.includes("does not exist")
            ? "no_database"
            : "refused",
      );
    }
    return JSON.parse(asked.stdout) as Row[];
  },
  close: () => Promise.resolve(),
});

/** A compose service's container, and whether it runs. */
export async function findContainer(
  world: World,
  project: string,
  service: string,
): Promise<{ readonly id: string; readonly running: boolean } | undefined> {
  const asked = await world.run("docker", [
    "ps",
    "--all",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    `label=com.docker.compose.service=${service}`,
    "--format",
    "{{.ID}} {{.State}}",
  ]);
  const [id = "", state] = (asked.stdout.split("\n")[0] ?? "").split(" ");
  return asked.code === 0 && /^[0-9a-f]+$/.test(id)
    ? { id, running: state === "running" }
    : undefined;
}

/** Whether DATABASE_URL is the development Postgres, which Docker runs. */
const isDevelopmentPostgres = (url: string): boolean => {
  if (!URL.canParse(url)) {
    return false;
  }
  const { hostname, port } = new URL(url);
  return (
    ["localhost", "127.0.0.1", "[::1]"].includes(hostname) && port === "3048"
  );
};

export async function openDatabase(options: {
  readonly root: string;
  readonly world: World;
  readonly mode: Mode;
  readonly values: Settings;
  readonly dockerRuns: boolean;
  /** Compose's project. */
  readonly project: string;
  /** Whether DATABASE_URL has the right shape. */
  readonly urlFits: boolean;
}): Promise<OpenDatabase> {
  const { root, world, mode, values, dockerRuns } = options;
  if (mode === "dev") {
    const url = values["DATABASE_URL"];
    if (url === undefined || !options.urlFits) {
      return { waitingFor: "DATABASE_URL to be set" };
    }
    return !dockerRuns && isDevelopmentPostgres(url)
      ? { waitingFor: "Docker, which runs the development database" }
      : overUrl(root, url);
  }
  if (!dockerRuns) {
    return { waitingFor: "Docker, which runs the database" };
  }
  const container = await findContainer(world, options.project, "postgres");
  return container?.running === true
    ? { reader: inContainer(world, container.id) }
    : { stopped: true };
}

const failures: Readonly<Record<DatabaseFailure, string>> = {
  refused: "It cannot be reached: nothing accepts connections there.",
  no_host: "It cannot be reached: DATABASE_URL's host cannot be found.",
  timed_out: "It cannot be reached: it did not answer in time.",
  password: "It refused the user or password.",
  no_database: "The server answers, but has no such database.",
  query: "It answers, but could not be read.",
  other: "It cannot be reached.",
};

const start = (mode: Mode): string =>
  mode === "compose"
    ? "Start it: docker compose up --detach --wait"
    : "Start the development database: pnpm db:up. For another, check DATABASE_URL in .env.";

const group = "Database";

/** Whether it can be reached, and has this version's schema. */
export async function checkDatabase(options: {
  readonly root: string;
  readonly mode: Mode;
  readonly open: OpenDatabase;
}): Promise<{
  readonly results: CheckResult[];
  /** Null when what AI Office keeps cannot be read. */
  readonly reader: DatabaseReader | null;
}> {
  const { root, mode, open } = options;
  const reach = checkOf(group, "database", "Connection");
  const schema = checkOf(group, "schema", "Schema");
  if ("waitingFor" in open) {
    return {
      results: [
        reach.skipped(open.waitingFor),
        schema.skipped(open.waitingFor),
      ],
      reader: null,
    };
  }
  const unreachable = (message: string, fix = start(mode)) => ({
    results: [reach.problem(message, fix), schema.skipped("the database")],
    reader: null,
  });
  if ("stopped" in open) {
    return unreachable("It cannot be reached: its container is not running.");
  }
  const { reader } = open;
  let made: boolean;
  let current: string | undefined;
  try {
    const [found] = await reader.rows<{ made: boolean }>(
      `SELECT to_regclass('public.schema_meta') IS NOT NULL AS "made"`,
    );
    made = found?.made === true;
    current = made
      ? (
          await reader.rows<{ value: string }>(
            "SELECT value FROM schema_meta WHERE key = 'schema_hash'",
          )
        )[0]?.value
      : undefined;
  } catch (error) {
    const failure = error instanceof DatabaseError ? error.failure : "other";
    return unreachable(
      failures[failure],
      failure === "password"
        ? "Check the user and password in DATABASE_URL. Postgres took POSTGRES_PASSWORD when it made its data, so a later change needs ALTER USER too: docs/guide/running.md, Create .env."
        : failure === "no_database"
          ? "Check the database's name in DATABASE_URL, or create it."
          : start(mode),
    );
  }
  const reached = reach.ok("It answers.");
  const apply =
    mode === "compose"
      ? "Deploy this version, which does it: pnpm redeploy"
      : "AI Office does it as it starts, or now: pnpm db:schema";
  if (!made) {
    return {
      results: [reached, schema.warning("The database is empty.", apply)],
      reader: null,
    };
  }
  const target = createHash("sha256")
    .update(await readFile(join(root, "packages/db/schema.sql"), "utf8"))
    .digest("hex");
  if (current === target) {
    return {
      results: [reached, schema.ok("It is this version's.")],
      reader,
    };
  }
  const path =
    current === undefined
      ? undefined
      : migrationPath(await loadMigrations(), current, target);
  return {
    results: [
      reached,
      path === undefined
        ? schema.problem(
            "It is not this version's, and no migration leads from it to this version's: it is from a newer or a much older version.",
            "Check out the version that made it, or a newer one: git fetch && git log --oneline origin/main",
          )
        : schema.warning(
            `It is an older version's: ${String(path.length)} ${path.length === 1 ? "migration" : "migrations"} to run.`,
            apply,
          ),
    ],
    reader,
  };
}
