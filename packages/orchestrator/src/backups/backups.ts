import { randomBytes, randomUUID } from "node:crypto";

import type { DumpContents, RowCounts } from "@ai-office/db";
import {
  configChanged,
  hiddenChange,
  settingChange,
  type EventBus,
} from "@ai-office/events";
import {
  backupErrorCodes,
  backupName,
  backupOverdueMs,
  backupPassphraseContext,
  backupS3CredentialsContext,
  backupS3CredentialsSchema,
  createRedactor,
  nextRecurringRun,
  type Backup,
  type BackupErrorCode,
  type BackupOverview,
  type BackupReminder,
  type BackupSettings,
  type BackupSettingsUpdate,
  type BackupStorageTest,
  type BackupTrigger,
  type Redactor,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";

import type { Notices } from "../notices/notices.ts";
import type { NoticeRecord } from "../notices/store.ts";
import type { BackupDatabase } from "./database.ts";
import { backupFileOf, dumpIn } from "./file.ts";
import { sealKeyCheck } from "./key-check.ts";
import { createS3Storage } from "./s3.ts";
import { createFolderStorage, type BackupStorage } from "./storage.ts";
import type {
  BackupRecord,
  BackupSettingsRecord,
  BackupStore,
} from "./store.ts";

// Backups (Backups PRD, FR-267 to FR-276; ADR 0026): once a day, and when
// the Owner asks, the whole database is dumped, compressed and encrypted as
// it is read, and sent to where the Owner chose. It is then read back,
// restored into a temporary database and compared with what was recorded
// as it was made. Only then has it passed, and only then are older ones
// deleted. A Backup that fails, or none that passed for 48 hours, is one
// action Notice, which the next that passes closes.
//
// Only files this Office's `backups` names are ever deleted. What a run
// leaves behind when AI Office stops (part of a file, the temporary
// database) is removed as it starts, and that day's Backup made again.

/** The action of the Notice about Backups: it opens their card. */
export const backupsAction = "open_backups";
export const backupsPath = "/general-settings#backups";

/** How often it looks whether one is due. */
const tickEveryMs = 60_000;
const dayMs = 24 * 60 * 60 * 1000;
/**
 * How many Backups in a row may be cut off by AI Office stopping before
 * that day's is given up, in case it is making them that stops it.
 */
const mostInterrupted = 3;

/** Why something about Backups was refused. */
export class BackupError extends Error {
  readonly code: BackupErrorCode;

  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

export interface Backups {
  /** The settings, when the next is due, and every Backup. */
  overview(): Promise<BackupOverview>;
  /** Changes the settings; a `BackupError` when they cannot work. */
  update(
    update: Omit<BackupSettingsUpdate, "currentPassword" | "code">,
  ): Promise<BackupSettings>;
  /** Writes, reads and deletes a small file where Backups are sent. */
  testStorage(): Promise<BackupStorageTest>;
  /**
   * Back up now. Resolves as it starts, with `finished` for when it has
   * passed or failed, which never rejects.
   */
  backUp(): Promise<{ readonly finished: Promise<void> }>;
  /** Whether the Overview page reminds the Owner to set Backups up. */
  reminder(): Promise<BackupReminder>;
  dismissReminder(): Promise<void>;
  /** Tidies up after the last run, then makes each Backup as it is due. */
  start(): void;
  stop(): Promise<void>;
  /** Looks whether a Backup is due or overdue, as each minute does. */
  tick(): Promise<void>;
}

export interface BackupsOptions {
  readonly store: BackupStore;
  readonly database: BackupDatabase;
  readonly encryptor: Encryptor;
  readonly events: EventBus;
  readonly notices: Notices;
  /** The Office's time zone. */
  readonly timeZone: () => Promise<string>;
  /** The version of AI Office. */
  readonly appVersion: string;
  /** Each secret opened or given, for the redactor. */
  readonly onSecret?: (secret: string) => void;
  readonly redactor?: Redactor;
  /** Told of what failed, for the log. */
  readonly onError?: (error: unknown, what: string) => void;
  /** Where a Backup is sent; as the settings say unless given (tests). */
  readonly storage?: (settings: BackupSettingsRecord) => BackupStorage;
  readonly now?: () => Date;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Whether two counts of every table's rows are the same. */
const sameCounts = (a: RowCounts, b: RowCounts): boolean => {
  const tables = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...tables].every((table) => a[table] === b[table]);
};

const view = (record: BackupRecord): Backup => ({
  name: record.name,
  trigger: record.trigger,
  destination: record.destination,
  status: record.status,
  startedAt: record.startedAt.toISOString(),
  finishedAt: record.finishedAt?.toISOString() ?? null,
  sizeBytes: record.sizeBytes,
  appVersion: record.appVersion,
  error: record.error,
});

export function createBackups(options: BackupsOptions): Backups {
  const { store, database, encryptor, events, notices } = options;
  const now = options.now ?? (() => new Date());
  const redactor = options.redactor ?? createRedactor();
  const report = (error: unknown, what: string) => {
    options.onError?.(error, what);
  };

  const notReady = (message: string) =>
    new BackupError(backupErrorCodes.notReady, message);

  const passphraseOf = (settings: BackupSettingsRecord): string => {
    if (settings.passphrase === null || settings.savedElsewhereAt === null) {
      throw notReady(
        "Set a backup passphrase first, and confirm that it and ENCRYPTION_KEY are saved somewhere else.",
      );
    }
    let passphrase: string;
    try {
      passphrase = encryptor.decrypt(
        settings.passphrase,
        backupPassphraseContext,
      );
    } catch {
      throw notReady(
        "The backup passphrase was sealed with another ENCRYPTION_KEY: set it again.",
      );
    }
    options.onSecret?.(passphrase);
    return passphrase;
  };

  const storageOf = (settings: BackupSettingsRecord): BackupStorage => {
    if (options.storage !== undefined) {
      return options.storage(settings);
    }
    if (settings.destination === "folder") {
      if (settings.folder === null) {
        throw notReady("Choose the folder Backups are kept in first.");
      }
      return createFolderStorage(settings.folder);
    }
    if (settings.s3 === null || settings.s3Credentials === null) {
      throw notReady("Set the storage and its credentials first.");
    }
    let opened: string;
    try {
      opened = encryptor.decrypt(
        settings.s3Credentials,
        backupS3CredentialsContext,
      );
    } catch {
      throw notReady(
        "The storage's credentials were sealed with another ENCRYPTION_KEY: give them again.",
      );
    }
    const credentials = backupS3CredentialsSchema.parse(JSON.parse(opened));
    options.onSecret?.(credentials.secretAccessKey);
    options.onSecret?.(credentials.accessKeyId);
    return createS3Storage({ s3: settings.s3, credentials });
  };

  const settingsView = async (
    settings: BackupSettingsRecord,
  ): Promise<BackupSettings> => ({
    enabled: settings.enabled,
    time: settings.time,
    timeZone: await options.timeZone(),
    keep: settings.keep,
    destination: settings.destination,
    folder: settings.folder,
    s3: settings.s3,
    hasS3Credentials: settings.s3Credentials !== null,
    hasPassphrase: settings.passphrase !== null,
    savedElsewhereAt: settings.savedElsewhereAt?.toISOString() ?? null,
  });

  const nextAfter = async (time: string, after: Date): Promise<Date> =>
    nextRecurringRun(
      { frequency: "daily", days: [], time },
      after,
      await options.timeZone(),
    );

  /** The latest time of day that has come round, by `at`. */
  const lastDue = async (time: string, at: Date): Promise<Date> => {
    // Two days back, as a day the clocks change is longer or shorter.
    let due = await nextAfter(time, new Date(at.getTime() - 2 * dayMs));
    for (;;) {
      const next = await nextAfter(time, due);
      if (next > at) {
        return due;
      }
      due = next;
    }
  };

  // The one Notice about Backups (FR-275).
  const resolving = new Set<string>();
  const unregister = notices.registerAction(backupsAction, (notice) =>
    resolving.has(notice.id)
      ? Promise.resolve()
      : Promise.reject(
          new Error(
            "This Notice goes once a Backup passes: put right what it says in General Settings, then choose Back up now.",
          ),
        ),
  );
  const openNotices = async (): Promise<NoticeRecord[]> =>
    (await notices.open()).filter(({ actions }) =>
      actions.some(({ id }) => id === backupsAction),
    );
  const raiseNotice = async (title: string): Promise<void> => {
    if ((await openNotices()).length > 0) {
      return;
    }
    const redacted = redactor.redactText(title);
    await notices.raise({
      kind: "action",
      title:
        redacted.length > 200
          ? `${redacted.slice(0, 199).trimEnd()}…`
          : redacted,
      actions: [
        { id: backupsAction, label: "Open Backups", href: backupsPath },
      ],
    });
  };
  const closeNotices = async (): Promise<void> => {
    for (const notice of await openNotices()) {
      resolving.add(notice.id);
      try {
        await notices.act(notice.id, backupsAction);
      } finally {
        resolving.delete(notice.id);
      }
    }
  };

  /**
   * Deletes what the Backup that just passed makes unneeded (FR-272): those
   * that passed beyond the newest `keep`, and older ones that never did.
   * Only in the place it was sent to, and only files recorded here.
   */
  const deleteOlder = async (
    storage: BackupStorage,
    passed: BackupRecord,
    keep: number,
  ): Promise<void> => {
    const there = (await store.list()).filter(
      ({ destination }) => destination === passed.destination,
    );
    const kept = there.filter(({ status }) => status === "passed");
    const old = [
      ...kept.slice(keep),
      ...there.filter(
        ({ status, startedAt }) =>
          (status === "failed" || status === "interrupted") &&
          startedAt < passed.startedAt,
      ),
    ];
    for (const record of old) {
      await storage.remove(record.name);
      await store.remove(record.id);
    }
  };

  /** The one run at a time. */
  let running: Promise<void> | undefined;
  let runningSince: Date | undefined;
  let stopping = new AbortController();

  const make = async (
    trigger: BackupTrigger,
    settings: BackupSettingsRecord,
    storage: BackupStorage,
    passphrase: string,
  ): Promise<void> => {
    const { signal } = stopping;
    const startedAt = now();
    const name = backupName(startedAt, randomBytes(4).toString("hex"));
    let record: BackupRecord = {
      id: `backup-${randomUUID()}`,
      name,
      trigger,
      destination: storage.place,
      status: "making",
      startedAt,
      finishedAt: null,
      sizeBytes: null,
      schemaVersion: null,
      appVersion: options.appVersion,
      rowCounts: null,
      error: null,
      testDatabase: null,
    };
    const change = async (changes: Partial<BackupRecord>) => {
      record = { ...record, ...changes };
      await store.update(record.id, changes);
    };
    await store.add(record);
    await events.publish({
      type: "backup.started",
      version: 1,
      name,
      trigger,
    });
    try {
      let contents: DumpContents | undefined;
      const file = backupFileOf(
        database.dump(
          {
            appVersion: options.appVersion,
            createdAt: startedAt.toISOString(),
            backupId: record.id,
            keyCheck: sealKeyCheck(encryptor),
          },
          (found) => {
            contents = found;
          },
        ),
        passphrase,
      );
      let sizeBytes: number;
      try {
        sizeBytes = await storage.write(name, file, signal);
      } finally {
        // Ends the dump too, when the storage stopped reading it.
        file.destroy();
      }
      if (contents === undefined) {
        throw new Error("The database was not read to its end.");
      }
      const testDatabase = `ai_office_backup_test_${randomBytes(8).toString("hex")}`;
      // Named before it is made, so a restart can always remove it.
      await change({
        status: "testing",
        sizeBytes,
        schemaVersion: contents.manifest.schemaVersion,
        rowCounts: contents.rowCounts,
        testDatabase,
      });
      const stored = (await storage.list()).find(
        (found) => found.name === name,
      );
      if (stored?.sizeBytes !== sizeBytes) {
        throw new Error(
          stored === undefined
            ? "The storage does not list the Backup it was sent."
            : "The storage holds a different size from what it was sent.",
        );
      }
      signal.throwIfAborted();
      const read = await storage.read(name);
      const end = () => read.destroy(new Error("AI Office is stopping."));
      signal.addEventListener("abort", end, { once: true });
      let restored: Awaited<ReturnType<BackupDatabase["testRestore"]>>;
      try {
        restored = await database.testRestore(
          testDatabase,
          dumpIn(read, passphrase),
        );
      } finally {
        signal.removeEventListener("abort", end);
        read.destroy();
      }
      await change({ testDatabase: null });
      if (
        restored.schemaVersion !== contents.manifest.schemaVersion ||
        !sameCounts(restored.rowCounts, contents.rowCounts)
      ) {
        throw new Error(
          "What was restored in the test is not what was backed up.",
        );
      }
      await change({ status: "passed", finishedAt: now() });
      await events.publish({
        type: "backup.passed",
        version: 1,
        name,
        trigger,
        sizeBytes,
        destination: storage.place,
      });
    } catch (error) {
      if (signal.aborted) {
        // As if AI Office had stopped by itself: tidied up as it starts.
        return;
      }
      report(error, "A Backup failed.");
      if (record.testDatabase !== null) {
        // Gone already, unless removing it is what failed. While it may be
        // there it stays recorded, for the next start to remove.
        await database.dropTest(record.testDatabase).then(
          () => change({ testDatabase: null }),
          (left: unknown) => {
            report(left, "A test restore's database was not removed.");
          },
        );
      }
      const reason = redactor.redactText(messageOf(error)).slice(0, 1000);
      await change({ status: "failed", finishedAt: now(), error: reason });
      await events.publish({
        type: "backup.failed",
        version: 1,
        name,
        trigger,
        reason,
      });
      await raiseNotice(`A Backup failed: ${reason}`);
      return;
    }
    // It has passed, whatever becomes of these.
    await closeNotices().catch((error: unknown) => {
      report(error, "The Notice about Backups was not closed.");
    });
    await deleteOlder(storage, record, settings.keep).catch(
      (error: unknown) => {
        report(error, "Older Backups were not all deleted.");
      },
    );
  };

  /** Records a daily Backup that could not start, so it counts as tried. */
  const notStarted = async (error: unknown): Promise<void> => {
    report(error, "A Backup could not be started.");
    const at = now();
    const name = backupName(at, randomBytes(4).toString("hex"));
    const reason = redactor.redactText(messageOf(error)).slice(0, 1000);
    await store.add({
      id: `backup-${randomUUID()}`,
      name,
      trigger: "schedule",
      destination: "nowhere: it did not start",
      status: "failed",
      startedAt: at,
      finishedAt: at,
      sizeBytes: null,
      schemaVersion: null,
      appVersion: options.appVersion,
      rowCounts: null,
      error: reason,
      testDatabase: null,
    });
    await events.publish({
      type: "backup.failed",
      version: 1,
      name,
      trigger: "schedule",
      reason,
    });
    await raiseNotice(`A Backup failed: ${reason}`);
  };

  /** Starts a run, unless one is going; `finished` never rejects. */
  const begin = async (
    trigger: BackupTrigger,
  ): Promise<{ readonly finished: Promise<void> }> => {
    const already = () =>
      new BackupError(
        backupErrorCodes.running,
        "A Backup is being made already.",
      );
    if (running !== undefined) {
      throw already();
    }
    let finish: () => void = () => undefined;
    running = new Promise<void>((resolve) => {
      finish = resolve;
    });
    runningSince = now();
    const over = () => {
      running = undefined;
      runningSince = undefined;
      finish();
    };
    try {
      const settings = await store.settings();
      const passphrase = passphraseOf(settings);
      const storage = storageOf(settings);
      const release = await database.lock();
      if (release === undefined) {
        throw already();
      }
      const finished = make(trigger, settings, storage, passphrase)
        .catch((error: unknown) => {
          report(error, "A Backup could not be recorded.");
        })
        .finally(async () => {
          await release();
          over();
        });
      return { finished };
    } catch (error) {
      over();
      throw error;
    }
  };

  /** Removes what a run left when AI Office stopped part-way. */
  const tidyUp = async (): Promise<void> => {
    const left = (await store.list()).filter(
      ({ status, testDatabase }) =>
        status === "making" || status === "testing" || testDatabase !== null,
    );
    if (left.length === 0) {
      return;
    }
    // Another process's Backup may be going: it is that one's to finish.
    const release = await database.lock();
    if (release === undefined) {
      return;
    }
    try {
      let storage: BackupStorage | undefined;
      try {
        storage = storageOf(await store.settings());
      } catch {
        // Not set up any more: what is there stays.
      }
      for (const record of left) {
        if (record.testDatabase !== null) {
          await database.dropTest(record.testDatabase);
        }
        const cutOff =
          record.status === "making" || record.status === "testing";
        if (cutOff && storage?.place === record.destination) {
          await storage.remove(record.name).catch((error: unknown) => {
            report(error, "What was left of a Backup was not removed.");
          });
        }
        await store.update(record.id, {
          testDatabase: null,
          ...(cutOff
            ? {
                status: "interrupted",
                finishedAt: now(),
                error: "AI Office stopped before it was finished.",
              }
            : {}),
        });
      }
    } finally {
      await release();
    }
  };

  /** Until when the Owner was told that Backups are overdue. */
  let toldOverdueFor: number | undefined;
  const checkOverdue = async (
    settings: BackupSettingsRecord,
    records: readonly BackupRecord[],
  ): Promise<void> => {
    const passed = records.find(({ status }) => status === "passed");
    const since = Math.max(
      passed?.startedAt.getTime() ?? 0,
      settings.savedElsewhereAt?.getTime() ?? 0,
      settings.scheduledSince?.getTime() ?? 0,
    );
    const at = now().getTime();
    if (at - since < backupOverdueMs || toldOverdueFor === since) {
      return;
    }
    // One going now may yet pass, unless it is stuck.
    if (
      runningSince !== undefined &&
      at - runningSince.getTime() < backupOverdueMs / 8
    ) {
      return;
    }
    await raiseNotice("No Backup has passed for 48 hours");
    toldOverdueFor = since;
  };

  const tick = async (): Promise<void> => {
    const settings = await store.settings();
    if (!settings.enabled || settings.scheduledSince === null) {
      return;
    }
    const records = await store.list();
    if (running === undefined) {
      const due = await lastDue(settings.time, now());
      const since = records.filter(({ startedAt }) => startedAt >= due);
      const tried =
        since.some(({ status }) => status !== "interrupted") ||
        since.length >= mostInterrupted;
      if (due >= settings.scheduledSince && !tried) {
        try {
          await begin("schedule");
        } catch (error) {
          if (
            !(error instanceof BackupError) ||
            error.code !== backupErrorCodes.running
          ) {
            await notStarted(error);
          }
        }
      }
    }
    await checkOverdue(settings, records);
  };

  let timer: NodeJS.Timeout | undefined;
  let started = false;
  let round: Promise<void> = Promise.resolve();

  return {
    async overview() {
      const settings = await store.settings();
      return {
        settings: await settingsView(settings),
        nextAt: settings.enabled
          ? (await nextAfter(settings.time, now())).toISOString()
          : null,
        backups: (await store.list()).map(view),
      };
    },

    async update(update) {
      const kept = await store.settings();
      if (update.passphrase !== undefined && update.savedElsewhere !== true) {
        throw notReady(
          "Confirm that the passphrase and ENCRYPTION_KEY are saved somewhere else first: without them no Backup can be restored.",
        );
      }
      const at = now();
      for (const secret of [
        update.passphrase,
        update.s3Credentials?.secretAccessKey,
        update.s3Credentials?.accessKeyId,
      ]) {
        if (secret !== undefined) {
          options.onSecret?.(secret);
        }
      }
      const saved: BackupSettingsRecord = {
        enabled: update.enabled,
        time: update.time,
        keep: update.keep,
        destination: update.destination,
        folder: update.folder ?? kept.folder,
        s3: update.s3 ?? kept.s3,
        s3Credentials:
          update.s3Credentials === undefined
            ? kept.s3Credentials
            : encryptor.encrypt(
                JSON.stringify(update.s3Credentials),
                backupS3CredentialsContext,
              ),
        passphrase:
          update.passphrase === undefined
            ? kept.passphrase
            : encryptor.encrypt(update.passphrase, backupPassphraseContext),
        savedElsewhereAt:
          update.passphrase === undefined ? kept.savedElsewhereAt : at,
        // A new time of day is not one that was missed.
        scheduledSince:
          kept.enabled && update.enabled && kept.time === update.time
            ? kept.scheduledSince
            : at,
        reminderDismissedAt: update.enabled ? null : kept.reminderDismissedAt,
      };
      if (saved.enabled) {
        // Everything a Backup needs, or it is not turned on.
        passphraseOf(saved);
        storageOf(saved);
      }
      await store.saveSettings(saved);
      if (!saved.enabled) {
        await closeNotices();
      }
      const changes = [
        ...(["enabled", "time", "keep", "destination", "folder"] as const)
          .filter((key) => saved[key] !== kept[key])
          .map((key) => settingChange(`backups.${key}`, kept[key], saved[key])),
        ...(["endpoint", "region", "bucket", "folder"] as const)
          .filter((key) => saved.s3?.[key] !== kept.s3?.[key])
          .map((key) =>
            settingChange(
              `backups.s3.${key}`,
              kept.s3?.[key] ?? null,
              saved.s3?.[key] ?? null,
            ),
          ),
        ...(update.s3Credentials === undefined
          ? []
          : [hiddenChange("backups.s3.credentials")]),
        ...(update.passphrase === undefined
          ? []
          : [hiddenChange("backups.passphrase")]),
      ];
      if (changes.length > 0) {
        await events.publish(configChanged({ scope: "office" }, changes));
      }
      return settingsView(saved);
    },

    async testStorage() {
      const storage = storageOf(await store.settings());
      try {
        await storage.test();
        return { ok: true, message: null };
      } catch (error) {
        report(error, "The Backups' storage failed its test.");
        return {
          ok: false,
          message: redactor.redactText(messageOf(error)).slice(0, 1000),
        };
      }
    },

    backUp: () => begin("owner"),

    async reminder() {
      const { enabled, reminderDismissedAt } = await store.settings();
      return { show: !enabled && reminderDismissedAt === null };
    },

    async dismissReminder() {
      const settings = await store.settings();
      if (!settings.enabled) {
        await store.saveSettings({ ...settings, reminderDismissedAt: now() });
      }
    },

    tick,

    start() {
      if (started) {
        return;
      }
      started = true;
      stopping = new AbortController();
      const next = () => {
        round = (async () => {
          try {
            await tick();
          } catch (error) {
            report(error, "Whether a Backup is due could not be read.");
          }
          if (started) {
            timer = setTimeout(next, tickEveryMs);
            timer.unref();
          }
        })();
      };
      round = tidyUp()
        .catch((error: unknown) => {
          report(error, "What a stopped Backup left was not all removed.");
        })
        .then(() => {
          if (started) {
            next();
          }
        });
    },

    async stop() {
      started = false;
      clearTimeout(timer);
      unregister();
      await round;
      stopping.abort(new Error("AI Office is stopping."));
      await running;
    },
  };
}
