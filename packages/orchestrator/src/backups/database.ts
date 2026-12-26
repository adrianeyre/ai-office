import {
  dropTestDatabase,
  dumpDatabase,
  testRestore,
  type DatabaseConnection,
  type DumpContents,
  type DumpManifest,
  type RowCounts,
} from "@ai-office/db";

// What Backups need of the database itself (Backups PRD, FR-267, FR-271,
// FR-273): its dump, a temporary one to restore into, and a lock so two
// Backups never run at once, whichever process starts them.

export interface BackupDatabase {
  /** Takes the lock, or undefined when another holds it; gives its release. */
  lock(): Promise<(() => Promise<void>) | undefined>;
  dump(
    about: Pick<
      DumpManifest,
      "appVersion" | "createdAt" | "backupId" | "keyCheck"
    >,
    onContents: (contents: DumpContents) => void,
  ): AsyncIterable<Buffer>;
  /** Restores into the temporary `database`, which it then removes. */
  testRestore(
    database: string,
    source: AsyncIterable<Buffer>,
  ): Promise<{
    readonly schemaVersion: string | undefined;
    readonly rowCounts: RowCounts;
  }>;
  /** Removes a temporary database a stopped server left. */
  dropTest(database: string): Promise<void>;
}

/** Where there is no database to back up: in tests of the rest of the app. */
export const noBackupDatabase: BackupDatabase = {
  lock: () =>
    Promise.reject(new Error("There is no database here to back up.")),
  dump: () => {
    throw new Error("There is no database here to back up.");
  },
  testRestore: () =>
    Promise.reject(new Error("There is no database here to restore into.")),
  dropTest: () => Promise.resolve(),
};

const lockName = "ai-office backup";

export function postgresBackupDatabase(options: {
  readonly pool: DatabaseConnection["pool"];
  readonly databaseUrl: string;
}): BackupDatabase {
  const { pool, databaseUrl } = options;
  return {
    async lock() {
      // The lock is the connection's: lost with it if AI Office stops.
      const client = await pool.connect();
      const ignore = () => undefined;
      client.on("error", ignore);
      const release = () => {
        client.off("error", ignore);
        client.release(true);
      };
      try {
        const { rows } = await client.query<{ taken: boolean }>(
          "SELECT pg_try_advisory_lock(hashtext($1)) AS taken",
          [lockName],
        );
        if (rows[0]?.taken !== true) {
          release();
          return undefined;
        }
      } catch (error) {
        release();
        throw error;
      }
      return () => {
        release();
        return Promise.resolve();
      };
    },
    dump: (about, onContents) =>
      dumpDatabase(pool, { manifest: about, onContents }),
    testRestore: (database, source) =>
      testRestore({ pool, databaseUrl, database, source }),
    dropTest: (database) => dropTestDatabase(pool, database),
  };
}
