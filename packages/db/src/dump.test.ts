// The database as one stream and back (Backups PRD, FR-267, FR-273),
// against real Postgres.
import { readFile } from "node:fs/promises";

import { sql } from "drizzle-orm";
import pg from "pg";
import { describe, expect } from "vitest";

import { applySchema, schemaFile } from "./apply-schema.ts";
import { connect } from "./client.ts";
import { compareWithSchemaSql } from "./compare-schema.ts";
import {
  countRows,
  DumpError,
  dropTestDatabase,
  dumpDatabase,
  readDump,
  testRestore,
  type DumpContents,
} from "./dump.ts";
import { postgresTest, type TestDatabase } from "./testing/postgres.ts";

const about = {
  appVersion: "2.6.0",
  createdAt: "2026-12-26T02:00:00.000Z",
  backupId: "backup-1",
  keyCheck: "aio1:sealed",
};

const awkward = "tab\there, new\nline, back\\slash, \\. and ünïcode 🏢";

async function fill({ db }: TestDatabase): Promise<void> {
  await db.execute(sql`
    INSERT INTO floors (id, github_repository_id, repository, name,
      default_branch, round_cap, merge_policy, created_at)
    VALUES ('web', 1, 'owner/web', ${awkward}, 'main', 5, 'auto_merge', now())`);
  await db.execute(sql`
    INSERT INTO agents (id, floor_id, name, role, ai_provider, avatar, created_at)
    VALUES ('ada', 'web', 'Ada', 'coder', 'claude', '{"hair": "\\n"}', now())`);
  await db.execute(sql`
    INSERT INTO events (occurred_at, type, version, payload)
    SELECT now(), 'floor.added', 1, jsonb_build_object('n', n, 'text', repeat('x', 2000))
    FROM generate_series(1, 500) AS n`);
}

async function whole(
  database: TestDatabase,
): Promise<{ chunks: Buffer[]; contents: DumpContents | undefined }> {
  let contents: DumpContents | undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of dumpDatabase(database.pool, {
    manifest: about,
    onContents: (found) => (contents = found),
  })) {
    chunks.push(chunk);
  }
  return { chunks, contents };
}

const again = async function* (chunks: readonly Buffer[]) {
  for (const chunk of chunks) {
    yield await Promise.resolve(chunk);
  }
};

const testDatabases = async ({ pool }: TestDatabase): Promise<string[]> =>
  (
    await pool.query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE datname LIKE 'ai_office_backup_test_%'`,
    )
  ).rows.map(({ datname }) => datname);

describe("a dump of the database", () => {
  postgresTest(
    "loads into an empty database as it was: every row, sequence, constraint and trigger",
    async ({ database, postgresServer }) => {
      await fill(database);
      const { chunks, contents } = await whole(database);
      expect(contents?.rowCounts).toMatchObject({
        floors: 1,
        agents: 1,
        events: 500,
        roles: 5,
      });

      if (typeof postgresServer === "string") {
        return;
      }
      const url = await postgresServer.createDatabase();
      const other = new pg.Client({ connectionString: url });
      await other.connect();
      try {
        await other.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
        await other.query("BEGIN");
        const read = await readDump(again(chunks), { into: other });
        await other.query("COMMIT");
        expect(read.rowCounts).toEqual(contents?.rowCounts);
        expect(await countRows(other)).toEqual(contents?.rowCounts);
        const { rows } = await other.query<{ name: string; avatar: unknown }>(
          `SELECT f.name, a.avatar FROM floors f JOIN agents a ON a.floor_id = f.id`,
        );
        expect(rows).toEqual([{ name: awkward, avatar: { hair: "\n" } }]);
        // The next event's id follows the last one's.
        const { rows: added } = await other.query<{ id: string }>(
          `INSERT INTO events (occurred_at, type, version, payload)
           VALUES (now(), 'floor.added', 1, '{}') RETURNING id`,
        );
        expect(Number(added[0]?.id)).toBe(501);
        await expect(other.query("DELETE FROM events")).rejects.toThrow(
          /append-only/,
        );
      } finally {
        await other.end();
      }
      // The same as a fresh database, foreign keys included.
      const loaded = connect(url);
      try {
        expect((await applySchema(loaded.db)).action).toBe("unchanged");
        const text = await readFile(schemaFile, "utf8");
        expect(
          await loaded.db.transaction((tx) => compareWithSchemaSql(tx, text)),
        ).toEqual({ missing: [], unexpected: [] });
      } finally {
        await loaded.close();
        await postgresServer.dropDatabase(url);
      }
    },
  );

  postgresTest(
    "is of one moment: what changes while it is read is left out",
    async ({ database }) => {
      await fill(database);
      let contents: DumpContents | undefined;
      let first = true;
      for await (const chunk of dumpDatabase(database.pool, {
        manifest: about,
        onContents: (found) => (contents = found),
      })) {
        if (first && chunk.toString("latin1", 0, 1) === "T") {
          first = false;
          await database.db.execute(
            sql`INSERT INTO schema_meta (key, value) VALUES ('late', 'yes')`,
          );
        }
      }
      expect(contents?.rowCounts["schema_meta"]).toBe(2);
    },
  );

  postgresTest(
    "is refused when it was cut short, wherever that is",
    async ({ database }) => {
      const { chunks } = await whole(database);
      await expect(readDump(again(chunks.slice(0, -1)))).rejects.toThrow(
        DumpError,
      );
      await expect(readDump(again(chunks.slice(0, 5)))).rejects.toThrow(
        /cut short/,
      );
      const bytes = Buffer.concat(chunks);
      await expect(
        readDump(again([bytes.subarray(0, bytes.length - 3)])),
      ).rejects.toThrow(/cut short/);
      await expect(readDump(again(chunks))).resolves.toBeDefined();
    },
  );
});

describe("the temporary database of a test restore", () => {
  const database = "ai_office_backup_test_0123456789abcdef";

  postgresTest(
    "says what was restored, and is removed",
    async ({ database: office }) => {
      await fill(office);
      const { chunks, contents } = await whole(office);
      const found = await testRestore({
        pool: office.pool,
        databaseUrl: office.url,
        database,
        source: again(chunks),
      });
      expect(found.rowCounts).toEqual(contents?.rowCounts);
      expect(found.schemaVersion).toBe(contents?.manifest.schemaVersion);
      expect(await testDatabases(office)).toEqual([]);
    },
  );

  postgresTest(
    "is removed when the restore fails too",
    async ({ database: office }) => {
      const { chunks } = await whole(office);
      await expect(
        testRestore({
          pool: office.pool,
          databaseUrl: office.url,
          database,
          source: again(chunks.slice(0, 20)),
        }),
      ).rejects.toThrow(/cut short/);
      expect(await testDatabases(office)).toEqual([]);
    },
  );

  postgresTest("is never another database", async ({ database: office }) => {
    await expect(dropTestDatabase(office.pool, "ai_office")).rejects.toThrow(
      /not a database AI Office made/,
    );
  });
});
