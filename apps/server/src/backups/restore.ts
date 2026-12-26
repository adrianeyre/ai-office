import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  connect,
  dumpDatabase,
  loadMigrations,
  migrationPath,
  readDump,
  recordedSchemaVersion,
  schemaFile,
  schemaHash,
  type DatabaseConnection,
  type DumpContents,
  type DumpManifest,
  type Migration,
} from "@ai-office/db";
import {
  backupFileOf,
  createFolderStorage,
  dumpIn,
  opensKeyCheck,
  sealKeyCheck,
} from "@ai-office/orchestrator";
import { backupName } from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";

// Restoring a Backup (Backups PRD, FR-274; ADR 0026): what `pnpm restore`
// does, at the server's own command line and nowhere else.
//
//   1. Reads the whole Backup, so a wrong passphrase, a changed or cut-short
//      file, or one from a newer version is refused before anything else.
//   2. Tries ENCRYPTION_KEY on the text the Backup carries for that. With a
//      different key everything comes back but the credentials, which the
//      Owner must add again: it asks before going on.
//   3. Refuses while AI Office, or anything else, is using the database.
//   4. Asks, then dumps the database there now to a file: itself a Backup,
//      with the same passphrase, which this restores too.
//   5. Replaces everything in one transaction, so a restore that fails, or
//      is stopped, leaves the database as it was.
//
// A Backup from an older version is restored as it was, and migrated when
// AI Office starts, as any database of that version is.

/** Why a Backup was not restored. Nothing was changed. */
export class RestoreError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RestoreError";
  }
}

export interface RestoreOptions {
  readonly databaseUrl: string;
  /** The Backup's file, from its start each time it is called. */
  readonly open: () => AsyncIterable<Buffer>;
  readonly passphrase: string;
  /** Opens and seals with ENCRYPTION_KEY and RETIRED_ENCRYPTION_KEYS. */
  readonly encryptor: Encryptor;
  readonly appVersion: string;
  /** Where the database there now is dumped to first; made if missing. */
  readonly dumpFolder: string;
  /** Asks the Owner a question; nothing is changed unless they say yes. */
  readonly confirm: (question: string) => Promise<boolean>;
  /** Tells the Owner of each step. */
  readonly say?: (line: string) => void;
  readonly now?: () => Date;
  /** This version's schema and migrations; the real ones unless given (tests). */
  readonly schemaSql?: string;
  readonly migrations?: readonly Migration[];
}

export interface Restored {
  readonly contents: DumpContents;
  /** The file the database there before was dumped to; undefined if empty. */
  readonly dumpedTo: string | undefined;
  /** Whether the Backup's credentials do not open with this ENCRYPTION_KEY. */
  readonly differentKey: boolean;
  /** Whether AI Office will migrate it as it starts. */
  readonly migrates: boolean;
}

const applicationName = "ai-office restore";

const count = (rows: number, what: string): string =>
  `${rows.toLocaleString("en-GB")} ${what}${rows === 1 ? "" : "s"}`;

/** What else is connected to the database: AI Office, most likely. */
const othersConnected = async (
  pool: DatabaseConnection["pool"],
): Promise<number> => {
  const { rows } = await pool.query<{ others: string }>(
    `SELECT count(*) AS others FROM pg_stat_activity
     WHERE datname = current_database() AND backend_type = 'client backend'
       AND application_name <> $1`,
    [applicationName],
  );
  return Number(rows[0]?.others ?? 0);
};

const inUse = () =>
  new RestoreError(
    "AI Office, or something else, is connected to the database. Stop it first (under docker compose: docker compose stop app), then try again.",
  );

/**
 * What the restored database needs before AI Office starts on it: the
 * Backup it came from is recorded as whole, which it was not yet when it was
 * read, and nobody is signed in. With a different ENCRYPTION_KEY, what would
 * lock the Owner out or stop Agents working goes too.
 */
const settle = async (
  client: { query: (text: string, values?: unknown[]) => Promise<unknown> },
  about: {
    readonly contents: DumpContents;
    readonly sizeBytes: number;
    readonly differentKey: boolean;
    readonly at: Date;
  },
): Promise<void> => {
  const { contents, sizeBytes, differentKey, at } = about;
  // Else AI Office would take it for one it stopped in the middle of, and
  // delete it from its storage.
  await client.query(
    `UPDATE public.backups SET status = 'passed', finished_at = $2,
       size_bytes = $3, schema_version = $4, row_counts = $5,
       test_database = NULL, error = NULL
     WHERE id = $1`,
    [
      contents.manifest.backupId,
      at,
      sizeBytes,
      contents.manifest.schemaVersion,
      JSON.stringify(contents.rowCounts),
    ],
  );
  await client.query("DELETE FROM public.sessions");
  if (!differentKey) {
    return;
  }
  // The code from the authenticator app could never be right.
  await client.query(
    `UPDATE public.owner SET totp_secret = NULL, totp_pending_secret = NULL,
       totp_enabled_at = NULL`,
  );
  // AI Office gives each Agent a new Gateway Key as it starts.
  await client.query(
    `UPDATE public.gateway_keys SET revoked_at = $1
     WHERE sealed_key IS NOT NULL AND revoked_at IS NULL`,
    [at],
  );
  await client.query(
    `UPDATE public.backup_settings SET enabled = false, passphrase = NULL,
       s3_credentials = NULL, saved_elsewhere_at = NULL`,
  );
};

/** What the Owner does after a restore with a different ENCRYPTION_KEY. */
export const differentKeyMessage =
  "This Backup was made with a different ENCRYPTION_KEY. Everything is restored but its credentials, which cannot be opened: you must add again every AI Account, GitHub App and access token, Connection, MCP Server sign-in, Floor Secret, the outbound proxy's password and the webhook secret. Two-step sign-in (TOTP) and Backups are turned off until you set them up again, and each Agent gets a new Gateway Key. If you still have the old key, stop now and set it as ENCRYPTION_KEY instead.";

export async function restore(options: RestoreOptions): Promise<Restored> {
  const now = options.now ?? (() => new Date());
  const say = options.say ?? (() => undefined);
  const schemaSql = options.schemaSql ?? (await readFile(schemaFile, "utf8"));
  const migrations = options.migrations ?? (await loadMigrations());
  const version = schemaHash(schemaSql);

  const checkVersion = (manifest: DumpManifest): void => {
    if (
      manifest.schemaVersion !== version &&
      migrationPath(migrations, manifest.schemaVersion, version) === undefined
    ) {
      throw new RestoreError(
        `This Backup was made by AI Office ${manifest.appVersion}, whose database this version (${options.appVersion}) does not know. Install AI Office ${manifest.appVersion}, or a later version, and restore it with that.`,
      );
    }
  };

  // 1. The whole of the Backup, before anything is asked or changed.
  say("Checking the Backup.");
  let sizeBytes = 0;
  const contents = await readDump(
    dumpIn(
      (async function* () {
        for await (const part of options.open()) {
          sizeBytes += part.length;
          yield part;
        }
      })(),
      options.passphrase,
    ),
    { onManifest: checkVersion },
  );
  const { manifest, rowCounts } = contents;

  // 2. ENCRYPTION_KEY.
  const differentKey = !opensKeyCheck(options.encryptor, manifest.keyCheck);

  // 3. The database.
  const url = new URL(options.databaseUrl);
  url.searchParams.set("application_name", applicationName);
  const connection = connect(url.toString());
  const { pool } = connection;
  try {
    if ((await othersConnected(pool)) > 0) {
      throw inUse();
    }
    const there = await recordedSchemaVersion(pool);
    if (there !== undefined && there !== version) {
      throw new RestoreError(
        "The database here is another version's, so it cannot be dumped first. Start this version of AI Office once, which migrates it, stop it, then try again.",
      );
    }

    // 4. The Owner's yes, then the dump of what is there.
    const summary = [
      `This Backup was made at ${manifest.createdAt} by AI Office ${manifest.appVersion}: ${count(rowCounts["floors"] ?? 0, "Floor")}, ${count(rowCounts["agents"] ?? 0, "Agent")} and ${count(rowCounts["events"] ?? 0, "event")}.`,
      there === undefined
        ? "The database here is empty."
        : `It replaces everything in the database here, which is first dumped to ${options.dumpFolder}.`,
    ].join(" ");
    if (!(await options.confirm(`${summary} Restore it?`))) {
      throw new RestoreError("Stopped: nothing was changed.");
    }
    if (
      differentKey &&
      !(await options.confirm(`${differentKeyMessage} Go on?`))
    ) {
      throw new RestoreError("Stopped: nothing was changed.");
    }
    let dumpedTo: string | undefined;
    if (there !== undefined) {
      say("Dumping the database that is here now.");
      await mkdir(options.dumpFolder, { recursive: true, mode: 0o700 });
      const at = now();
      const name = backupName(at, randomBytes(4).toString("hex"));
      const file = backupFileOf(
        dumpDatabase(pool, {
          manifest: {
            appVersion: options.appVersion,
            createdAt: at.toISOString(),
            backupId: `before-restore-${randomUUID()}`,
            keyCheck: sealKeyCheck(options.encryptor),
          },
          schemaSql,
        }),
        options.passphrase,
      );
      try {
        await createFolderStorage(options.dumpFolder).write(name, file);
      } catch (error) {
        throw new RestoreError(
          `The database here could not be dumped first, so nothing was changed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      } finally {
        file.destroy();
      }
      dumpedTo = join(options.dumpFolder, name);
      say(`It is in ${dumpedTo}, encrypted with the same passphrase.`);
    }

    // 5. All of it, or none.
    say("Restoring.");
    const client = await pool.connect();
    const ignore = () => undefined;
    client.on("error", ignore);
    let committed = false;
    try {
      await client.query("BEGIN");
      // An AI Office started meanwhile waits here, as it does for another.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('ai-office schema'))",
      );
      if ((await othersConnected(pool)) > 0) {
        throw inUse();
      }
      await client.query("DROP SCHEMA public CASCADE");
      await client.query("CREATE SCHEMA public");
      const loaded = await readDump(
        dumpIn(options.open(), options.passphrase),
        {
          into: client,
          onManifest: (again) => {
            if (again.backupId !== manifest.backupId) {
              throw new RestoreError("The file changed while it was read.");
            }
          },
        },
      );
      await settle(client, {
        contents: loaded,
        sizeBytes,
        differentKey,
        at: now(),
      });
      await client.query("COMMIT");
      committed = true;
    } catch (error) {
      throw new RestoreError(
        `The restore failed, and the database is as it was: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    } finally {
      client.off("error", ignore);
      // Closed when it failed, which undoes everything it did.
      client.release(!committed);
    }
    return {
      contents,
      dumpedTo,
      differentKey,
      migrates: manifest.schemaVersion !== version,
    };
  } finally {
    await connection.close();
  }
}
