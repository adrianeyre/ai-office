import {
  backups,
  backupSettings,
  type Database,
  type RowCounts,
} from "@ai-office/db";
import {
  backupStatuses,
  defaultBackupsKept,
  defaultBackupTime,
  type BackupDestination,
  type BackupS3,
  type BackupStatus,
  type BackupTrigger,
} from "@ai-office/shared";
import { desc, eq } from "drizzle-orm";

// Where the Backups' settings and records live (Backups PRD): the
// `backup_settings` and `backups` tables, or memory for tests. The
// passphrase and the storage's credentials are kept as the service sealed
// them.

export interface BackupSettingsRecord {
  readonly enabled: boolean;
  readonly time: string;
  readonly keep: number;
  readonly destination: BackupDestination;
  readonly folder: string | null;
  readonly s3: BackupS3 | null;
  /** Sealed. */
  readonly s3Credentials: string | null;
  /** Sealed. */
  readonly passphrase: string | null;
  readonly savedElsewhereAt: Date | null;
  /** Times of day before this were not missed. */
  readonly scheduledSince: Date | null;
  readonly reminderDismissedAt: Date | null;
}

export interface BackupRecord {
  readonly id: string;
  readonly name: string;
  readonly trigger: BackupTrigger;
  /** The storage's `place`. */
  readonly destination: string;
  readonly status: BackupStatus;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly sizeBytes: number | null;
  readonly schemaVersion: string | null;
  readonly appVersion: string;
  readonly rowCounts: RowCounts | null;
  readonly error: string | null;
  /** The temporary database, while there is one. */
  readonly testDatabase: string | null;
}

export type BackupChanges = Partial<Omit<BackupRecord, "id" | "name">>;

export interface BackupStore {
  settings(): Promise<BackupSettingsRecord>;
  saveSettings(settings: BackupSettingsRecord): Promise<void>;
  /** Every Backup, newest first. */
  list(): Promise<BackupRecord[]>;
  add(record: BackupRecord): Promise<void>;
  update(id: string, changes: BackupChanges): Promise<void>;
  remove(id: string): Promise<void>;
}

export const noBackupSettings: BackupSettingsRecord = {
  enabled: false,
  time: defaultBackupTime,
  keep: defaultBackupsKept,
  destination: "folder",
  folder: null,
  s3: null,
  s3Credentials: null,
  passphrase: null,
  savedElsewhereAt: null,
  scheduledSince: null,
  reminderDismissedAt: null,
};

/** Keeps them in memory: for tests. */
export function memoryBackupStore(): BackupStore {
  let settings = noBackupSettings;
  const records = new Map<string, BackupRecord>();
  return {
    settings: () => Promise.resolve(settings),
    saveSettings(saved) {
      settings = { ...saved };
      return Promise.resolve();
    },
    list: () =>
      Promise.resolve(
        [...records.values()].sort(
          (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
        ),
      ),
    add(record) {
      records.set(record.id, record);
      return Promise.resolve();
    },
    update(id, changes) {
      const kept = records.get(id);
      if (kept !== undefined) {
        records.set(id, { ...kept, ...changes });
      }
      return Promise.resolve();
    },
    remove(id) {
      records.delete(id);
      return Promise.resolve();
    },
  };
}

const toRecord = (row: typeof backups.$inferSelect): BackupRecord => ({
  ...row,
  trigger: row.trigger as BackupTrigger,
  status:
    backupStatuses.find((status) => status === row.status) ?? "interrupted",
  rowCounts: row.rowCounts as RowCounts | null,
});

export function databaseBackupStore(db: Database): BackupStore {
  return {
    async settings() {
      const [row] = await db.select().from(backupSettings);
      if (row === undefined) {
        return noBackupSettings;
      }
      return {
        ...row,
        destination: row.destination as BackupDestination,
        s3: row.s3 as BackupS3 | null,
      };
    },
    async saveSettings(settings) {
      await db
        .insert(backupSettings)
        .values({ id: 1, ...settings })
        .onConflictDoUpdate({ target: backupSettings.id, set: settings });
    },
    async list() {
      const rows = await db
        .select()
        .from(backups)
        .orderBy(desc(backups.startedAt), desc(backups.id));
      return rows.map(toRecord);
    },
    async add(record) {
      await db.insert(backups).values(record);
    },
    async update(id, changes) {
      await db.update(backups).set(changes).where(eq(backups.id, id));
    },
    async remove(id) {
      await db.delete(backups).where(eq(backups.id, id));
    },
  };
}
