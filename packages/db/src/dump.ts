// The database as one stream, and back again (Backups PRD, FR-267, FR-273,
// FR-274): what a Backup holds before it is compressed and encrypted, which
// its caller does. It is written and read here rather than by pg_dump, so
// neither the app's image nor the machine needs Postgres's own tools, and
// nothing is written to disk on the way.
//
// AI Office knows its own schema: `schema.sql`. So a dump is that file as it
// was, then each table's rows as Postgres's COPY gives them, all read in
// one read-only transaction, so they are of one moment. Loading runs the
// file and puts the rows back, foreign keys last, which also checks them.
//
// The stream is frames: a letter, the length in four bytes, and the content.
//
//   M  the manifest (JSON): what the dump is of
//   T  a table begins (JSON): its name and columns
//   D  some of its rows, as COPY's text
//   E  the table ends (JSON): how many rows it had
//   S  each identity column's sequence (JSON)
//   Z  the end; a stream without one was cut short
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";

import pg from "pg";
import { from as copyFrom, to as copyTo } from "pg-copy-streams";

import { schemaFile, schemaHash, schemaHashKey } from "./apply-schema.ts";

/** What a dump is of, written before any row. */
export interface DumpManifest {
  readonly format: 1;
  /** The version of AI Office that made it. */
  readonly appVersion: string;
  readonly createdAt: string;
  /** The Backup's own id, in `backups`. */
  readonly backupId: string;
  /** The sha256 of `schemaSql`: the schema's version. */
  readonly schemaVersion: string;
  readonly schemaSql: string;
  /**
   * A fixed text sealed with ENCRYPTION_KEY, so a restore can tell whether
   * it has the same one. It gives nothing of the key away.
   */
  readonly keyCheck: string;
}

/** Each table's rows, by its name. */
export type RowCounts = Readonly<Record<string, number>>;

/** What a whole dump was found to hold. */
export interface DumpContents {
  readonly manifest: DumpManifest;
  readonly rowCounts: RowCounts;
}

/** A dump that is not one, or was cut short. */
export class DumpError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DumpError";
  }
}

interface TableFrame {
  readonly table: string;
  readonly columns: readonly string[];
}

interface SequenceFrame {
  readonly sequence: string;
  readonly lastValue: string;
  readonly isCalled: boolean;
}

const name = (identifier: string): string => pg.escapeIdentifier(identifier);

const frame = (kind: string, content: Buffer): Buffer => {
  const head = Buffer.alloc(5);
  head.write(kind, 0, "latin1");
  head.writeUInt32BE(content.length, 1);
  return Buffer.concat([head, content]);
};

const jsonFrame = (kind: string, value: unknown): Buffer =>
  frame(kind, Buffer.from(JSON.stringify(value), "utf8"));

/** Every table in `public`, with the columns that hold data of their own. */
const tablesOf = async (client: pg.ClientBase): Promise<TableFrame[]> => {
  const { rows } = await client.query<{ table: string; columns: string[] }>(`
    SELECT c.relname AS "table",
      array_agg(a.attname::text ORDER BY a.attnum) AS "columns"
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
    GROUP BY c.relname
    ORDER BY c.relname`);
  return rows;
};

/** The schema version a database records; undefined if it has no schema. */
export async function recordedSchemaVersion(
  client: pg.ClientBase | pg.Pool,
): Promise<string | undefined> {
  const { rows } = await client.query<{ present: boolean }>(
    `SELECT to_regclass('public.schema_meta') IS NOT NULL AS present`,
  );
  if (rows[0]?.present !== true) {
    return undefined;
  }
  const found = await client.query<{ value: string }>(
    `SELECT value FROM public.schema_meta WHERE key = $1`,
    [schemaHashKey],
  );
  return found.rows[0]?.value;
}

/** How many rows each table of the database has. */
export async function countRows(client: pg.ClientBase): Promise<RowCounts> {
  const counts: Record<string, number> = {};
  for (const { table } of await tablesOf(client)) {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM public.${name(table)}`,
    );
    counts[table] = Number(rows[0]?.count ?? 0);
  }
  return counts;
}

export interface DumpOptions {
  readonly manifest: Pick<
    DumpManifest,
    "appVersion" | "createdAt" | "backupId" | "keyCheck"
  >;
  /** The schema the database was made from; `schema.sql` by default. */
  readonly schemaSql?: string;
  /** Told what the dump holds, once every row is read. */
  readonly onContents?: (contents: DumpContents) => void;
}

/**
 * The whole database `pool` is connected to, as it is at one moment. It is
 * read as it is consumed: a consumer that stops early ends the connection.
 */
export async function* dumpDatabase(
  pool: pg.Pool,
  options: DumpOptions,
): AsyncGenerator<Buffer> {
  const schemaSql = options.schemaSql ?? (await readFile(schemaFile, "utf8"));
  const client = await pool.connect();
  // A connection lost between queries rejects the next one.
  const ignore = () => undefined;
  client.on("error", ignore);
  let finished = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const recorded = await recordedSchemaVersion(client);
    const manifest: DumpManifest = {
      ...options.manifest,
      format: 1,
      schemaVersion: schemaHash(schemaSql),
      schemaSql,
    };
    if (recorded !== manifest.schemaVersion) {
      throw new DumpError(
        "The database was made from a different schema from this version of AI Office's, so it cannot be dumped with it.",
      );
    }
    yield jsonFrame("M", manifest);
    const rowCounts: Record<string, number> = {};
    for (const table of await tablesOf(client)) {
      yield jsonFrame("T", table);
      const copy = client.query(
        copyTo(
          `COPY public.${name(table.table)} (${table.columns.map(name).join(", ")}) TO STDOUT`,
        ),
      );
      for await (const chunk of copy as AsyncIterable<Buffer>) {
        yield frame("D", chunk);
      }
      rowCounts[table.table] = copy.rowCount;
      yield jsonFrame("E", { rows: copy.rowCount });
    }
    // Read after the rows, so none is behind them.
    const sequences: SequenceFrame[] = [];
    const { rows } = await client.query<{ sequence: string }>(`
      SELECT c.relname AS sequence
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'S' ORDER BY c.relname`);
    for (const { sequence } of rows) {
      const { rows: state } = await client.query<{
        last_value: string;
        is_called: boolean;
      }>(`SELECT last_value, is_called FROM public.${name(sequence)}`);
      const [at] = state;
      if (at !== undefined) {
        sequences.push({
          sequence,
          lastValue: at.last_value,
          isCalled: at.is_called,
        });
      }
    }
    yield jsonFrame("S", sequences);
    yield frame("Z", Buffer.alloc(0));
    await client.query("COMMIT");
    options.onContents?.({ manifest, rowCounts });
    finished = true;
  } finally {
    client.off("error", ignore);
    // One stopped part-way may still be copying: it is closed, not reused.
    client.release(!finished);
  }
}

/** Reads frames from chunks of any size. */
async function* framesOf(
  source: AsyncIterable<Buffer>,
): AsyncGenerator<{ kind: string; content: Buffer }> {
  let held: Buffer[] = [];
  let length = 0;
  const take = (bytes: number): Buffer => {
    const all = held.length === 1 ? held[0] : Buffer.concat(held);
    const taken = (all ?? Buffer.alloc(0)).subarray(0, bytes);
    const rest = (all ?? Buffer.alloc(0)).subarray(bytes);
    held = rest.length === 0 ? [] : [rest];
    length -= bytes;
    return taken;
  };
  let head: { kind: string; length: number } | undefined;
  for await (const chunk of source) {
    held.push(chunk);
    length += chunk.length;
    for (;;) {
      if (head === undefined) {
        if (length < 5) {
          break;
        }
        const bytes = take(5);
        head = {
          kind: bytes.toString("latin1", 0, 1),
          length: bytes.readUInt32BE(1),
        };
      }
      if (length < head.length) {
        break;
      }
      yield { kind: head.kind, content: take(head.length) };
      head = undefined;
    }
  }
  if (head !== undefined || length > 0) {
    throw new DumpError("The Backup was cut short.");
  }
}

const json = (content: Buffer): unknown => {
  try {
    return JSON.parse(content.toString("utf8"));
  } catch (error) {
    throw new DumpError("The Backup's contents cannot be read.", {
      cause: error,
    });
  }
};

/** Puts one table's rows in, from the frames up to its end. */
async function loadTable(
  client: pg.ClientBase,
  { table, columns }: TableFrame,
  rows: AsyncGenerator<Buffer, number>,
): Promise<number> {
  const copy = client.query(
    copyFrom(
      `COPY public.${name(table)} (${columns.map(name).join(", ")}) FROM STDIN`,
    ),
  );
  let expected = 0;
  await new Promise<void>((resolve, reject) => {
    const input = Readable.from(
      (async function* () {
        expected = yield* rows;
      })(),
      { objectMode: false },
    );
    input.on("error", (error) => {
      copy.destroy(error);
      reject(error);
    });
    copy.on("error", (error) => {
      input.destroy();
      reject(error);
    });
    copy.on("finish", resolve);
    input.pipe(copy);
  });
  if (copy.rowCount !== expected) {
    throw new DumpError(
      `${table} got ${String(copy.rowCount)} rows of the ${String(expected)} the Backup says it had.`,
    );
  }
  return expected;
}

export interface ReadDumpOptions {
  /**
   * Checks what the dump is of before anything is done with it: throws to
   * refuse it.
   */
  readonly onManifest?: (manifest: DumpManifest) => void | Promise<void>;
  /**
   * Where to load it: a client in a transaction, on a database with nothing
   * in `public`. Without one the dump is only read through, to its end.
   */
  readonly into?: pg.ClientBase;
}

/**
 * Reads a dump through to its end, loading it if told where. Throws a
 * `DumpError` when it was cut short or does not hold what it says.
 */
export async function readDump(
  source: AsyncIterable<Buffer>,
  options: ReadDumpOptions = {},
): Promise<DumpContents> {
  const { into } = options;
  const frames = framesOf(source);
  const next = async () => {
    const frame = await frames.next();
    if (frame.done === true) {
      throw new DumpError("The Backup was cut short.");
    }
    return frame.value;
  };
  try {
    const first = await next();
    if (first.kind !== "M") {
      throw new DumpError("The Backup does not say what it is of.");
    }
    const manifest = json(first.content) as DumpManifest;
    // From JSON, so it may be anything.
    if ((manifest.format as number) !== 1) {
      throw new DumpError(
        "The Backup was made by a newer version of AI Office: restore it with that version.",
      );
    }
    if (schemaHash(manifest.schemaSql) !== manifest.schemaVersion) {
      throw new DumpError("The Backup's schema is not the one it names.");
    }
    await options.onManifest?.(manifest);

    let foreignKeys: { table: string; name: string; definition: string }[] = [];
    if (into !== undefined) {
      await into.query(manifest.schemaSql);
      // Only the rows of the Backup, not those a new database starts with.
      for (const { table } of await tablesOf(into)) {
        await into.query(`DELETE FROM public.${name(table)}`);
      }
      foreignKeys = (
        await into.query<{ table: string; name: string; definition: string }>(`
          SELECT c.relname AS "table", con.conname AS "name",
            pg_get_constraintdef(con.oid) AS "definition"
          FROM pg_constraint con
          JOIN pg_class c ON c.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND con.contype = 'f'`)
      ).rows;
      for (const key of foreignKeys) {
        await into.query(
          `ALTER TABLE public.${name(key.table)} DROP CONSTRAINT ${name(key.name)}`,
        );
      }
    }

    const rowCounts: Record<string, number> = {};
    for (;;) {
      const { kind, content } = await next();
      if (kind === "T") {
        const table = json(content) as TableFrame;
        const rows = (async function* (): AsyncGenerator<Buffer, number> {
          for (;;) {
            const part = await next();
            if (part.kind === "E") {
              return (json(part.content) as { rows: number }).rows;
            }
            if (part.kind !== "D") {
              throw new DumpError("A table's rows end before they should.");
            }
            yield part.content;
          }
        })();
        if (into === undefined) {
          let result = await rows.next();
          while (result.done !== true) {
            result = await rows.next();
          }
          rowCounts[table.table] = result.value;
        } else {
          rowCounts[table.table] = await loadTable(into, table, rows);
        }
      } else if (kind === "S") {
        for (const { sequence, lastValue, isCalled } of json(
          content,
        ) as SequenceFrame[]) {
          await into?.query(`SELECT setval($1::regclass, $2::bigint, $3)`, [
            `public.${name(sequence)}`,
            lastValue,
            isCalled,
          ]);
        }
      } else if (kind === "Z") {
        break;
      } else {
        throw new DumpError("The Backup's contents cannot be read.");
      }
    }
    // To the very end: what decrypts it checks its last part here.
    if ((await frames.next()).done !== true) {
      throw new DumpError("The Backup has more after its end.");
    }
    for (const key of foreignKeys) {
      await into?.query(
        `ALTER TABLE public.${name(key.table)} ADD CONSTRAINT ${name(key.name)} ${key.definition}`,
      );
    }
    return { manifest, rowCounts };
  } finally {
    await frames.return(undefined).catch(() => undefined);
  }
}

/** Where a database on the same server as `databaseUrl`'s is. */
const urlOf = (databaseUrl: string, database: string): string => {
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  return url.toString();
};

/** The names AI Office gives the temporary databases it makes, only. */
export const testDatabasePattern = /^ai_office_backup_test_[0-9a-f]{16}$/;

/** Removes a temporary database, if there is one, whoever is connected. */
export async function dropTestDatabase(
  pool: pg.Pool,
  database: string,
): Promise<void> {
  if (!testDatabasePattern.test(database)) {
    throw new Error(`${database} is not a database AI Office made for a test.`);
  }
  await pool.query(`DROP DATABASE IF EXISTS ${name(database)} WITH (FORCE)`);
}

/**
 * Loads a dump into a new temporary database (`database`, on the same
 * server) and says what is then in it: the schema version it records, and
 * each table's rows, counted. The database is removed afterwards, whatever
 * happened.
 */
export async function testRestore(options: {
  readonly pool: pg.Pool;
  readonly databaseUrl: string;
  readonly database: string;
  readonly source: AsyncIterable<Buffer>;
}): Promise<{
  readonly schemaVersion: string | undefined;
  readonly rowCounts: RowCounts;
}> {
  const { pool, database } = options;
  await dropTestDatabase(pool, database);
  await pool.query(`CREATE DATABASE ${name(database)} TEMPLATE template0`);
  try {
    const client = new pg.Client({
      connectionString: urlOf(options.databaseUrl, database),
    });
    client.on("error", () => undefined);
    await client.connect();
    try {
      await client.query("BEGIN");
      // Lost if Postgres stops, as the test then is anyway.
      await client.query("SET LOCAL synchronous_commit = off");
      await readDump(options.source, { into: client });
      await client.query("COMMIT");
      return {
        schemaVersion: await recordedSchemaVersion(client),
        rowCounts: await countRows(client),
      };
    } finally {
      await client.end().catch(() => undefined);
    }
  } finally {
    await dropTestDatabase(pool, database);
  }
}
