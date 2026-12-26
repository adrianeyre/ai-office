import { randomBytes } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { recordedSchemaVersion } from "@ai-office/db";
import {
  createEventBus,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import {
  allowInternalHosts,
  backupErrorCodes,
  type BackupSettingsUpdate,
} from "@ai-office/shared";
import { createEncryptor } from "@ai-office/shared/crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createNotices, type Notices } from "../notices/notices.ts";
import { memoryNoticeStore, type NoticeStore } from "../notices/store.ts";
import {
  backupsAction,
  createBackups,
  type Backups,
  type BackupsOptions,
} from "./backups.ts";
import { postgresBackupDatabase, type BackupDatabase } from "./database.ts";
import { createS3Storage } from "./s3.ts";
import { s3Test } from "./s3-server.ts";
import { createFolderStorage, type BackupStorage } from "./storage.ts";
import {
  databaseBackupStore,
  memoryBackupStore,
  type BackupStore,
} from "./store.ts";

// Backups as a whole (issues #134, #135 and #136): when they are made, what
// is kept, and what the Owner is told.

const newEncryptor = () =>
  createEncryptor({
    keys: new Map([[1, randomBytes(32)]]),
    currentKeyVersion: 1,
  });
const encryptor = newEncryptor();
const passphrase = "correct horse battery staple";
const hour = 60 * 60 * 1000;

let folder: string;
let clock: Date;
let events: EventBus;
let noticeStore: NoticeStore;
/** The Notice Board of the server `make` made last. */
let notices: Notices;
let started: Backups[];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "ai-office-backups-"));
  clock = new Date("2026-12-26T12:00:00Z");
  events = createEventBus({ store: memoryEventStore(), now: () => clock });
  noticeStore = memoryNoticeStore();
  started = [];
});
afterEach(async () => {
  await Promise.all(started.map((backups) => backups.stop()));
  await rm(folder, { recursive: true, force: true });
});

/** A database of one table, whose test restore counts what it is given. */
function fakeDatabase() {
  let locked = false;
  const dropped: string[] = [];
  const fake = {
    dropped,
    rows: 3,
    /** What the test restore finds; what was dumped unless set. */
    restoredRows: undefined as number | undefined,
    dumps: 0,
    /** Waited for part-way through each dump. */
    hold: Promise.resolve(),
  };
  const database: BackupDatabase = {
    lock() {
      if (locked) {
        return Promise.resolve(undefined);
      }
      locked = true;
      return Promise.resolve(() => {
        locked = false;
        return Promise.resolve();
      });
    },
    async *dump(about, onContents) {
      fake.dumps += 1;
      yield Buffer.from("the first half, ");
      await fake.hold;
      onContents({
        manifest: {
          format: 1,
          ...about,
          schemaVersion: "s1",
          schemaSql: "",
        },
        rowCounts: { floors: fake.rows },
      });
      yield Buffer.from("the second");
    },
    async testRestore(_database, source) {
      let bytes = 0;
      for await (const part of source) {
        bytes += part.length;
      }
      expect(bytes).toBe(26);
      return {
        schemaVersion: "s1",
        rowCounts: { floors: fake.restoredRows ?? fake.rows },
      };
    },
    dropTest(name) {
      dropped.push(name);
      return Promise.resolve();
    },
  };
  return Object.assign(database, { fake });
}

function make(options: Partial<BackupsOptions> = {}) {
  const store = options.store ?? memoryBackupStore();
  const database = options.database ?? fakeDatabase();
  const errors: unknown[] = [];
  notices = createNotices({ store: noticeStore, events, now: () => clock });
  const backups = createBackups({
    store,
    database,
    encryptor,
    events,
    notices,
    timeZone: () => Promise.resolve("UTC"),
    appVersion: "2.6.1",
    onError: (error) => errors.push(error),
    now: () => clock,
    ...options,
  });
  started.push(backups);
  return { backups, store, database, errors };
}

const settings = (
  changes: Partial<BackupSettingsUpdate> = {},
): BackupSettingsUpdate => ({
  enabled: true,
  time: "02:00",
  keep: 14,
  destination: "folder",
  folder,
  passphrase,
  savedElsewhere: true,
  ...changes,
});

const at = (time: string) => {
  clock = new Date(time);
};
const statuses = async (backups: Backups) =>
  (await backups.overview()).backups.map(({ status }) => status);
const backUp = async (backups: Backups) => {
  await (
    await backups.backUp()
  ).finished;
  // Each has a time of its own.
  clock = new Date(clock.getTime() + 1000);
};
/** Lets a run that a tick started finish. */
const settled = async (backups: Backups) => {
  await vi.waitFor(
    async () => {
      expect(
        (await statuses(backups)).filter(
          (status) => status === "making" || status === "testing",
        ),
      ).toEqual([]);
    },
    { timeout: 30_000 },
  );
  // And what follows a pass or failure.
  await new Promise((resolve) => setTimeout(resolve, 100));
};

describe("setting Backups up", () => {
  it("makes none until the Owner confirms the passphrase and ENCRYPTION_KEY are saved elsewhere", async () => {
    const { backups, database } = make();
    for (const savedElsewhere of [undefined, false]) {
      await expect(
        backups.update(settings({ savedElsewhere })),
      ).rejects.toMatchObject({
        code: backupErrorCodes.notReady,
        message: expect.stringContaining("ENCRYPTION_KEY") as string,
      });
    }
    await expect(
      backups.update(settings({ passphrase: undefined })),
    ).rejects.toMatchObject({ code: backupErrorCodes.notReady });
    await expect(backups.backUp()).rejects.toMatchObject({
      code: backupErrorCodes.notReady,
    });
    at("2026-12-27T02:00:00Z");
    await backups.tick();
    expect((database as ReturnType<typeof fakeDatabase>).fake.dumps).toBe(0);
    expect((await backups.overview()).backups).toEqual([]);

    const saved = await backups.update(settings());
    expect(saved).toMatchObject({
      enabled: true,
      hasPassphrase: true,
      savedElsewhereAt: clock.toISOString(),
    });
    await backUp(backups);
    await expect(statuses(backups)).resolves.toEqual(["passed"]);
  });

  it("is not turned on without a place to keep them", async () => {
    const { backups } = make();
    await expect(
      backups.update(settings({ folder: undefined })),
    ).rejects.toThrow("Choose the folder");
    await expect(
      backups.update(settings({ destination: "s3" })),
    ).rejects.toThrow("Set the storage and its credentials");
    expect((await backups.overview()).settings.enabled).toBe(false);
  });

  it("records each change, but never the passphrase or a credential, and shows neither again", async () => {
    const { backups, store } = make();
    const s3 = {
      endpoint: "https://s3.example.com",
      region: "eu-west-2",
      bucket: "backups",
      folder: "",
    };
    const s3Credentials = {
      accessKeyId: "AKIAEXAMPLEKEY",
      secretAccessKey: "wJalrXUtnFEMIexample",
    };
    await backups.update(settings({ destination: "s3", s3, s3Credentials }));
    const told = JSON.stringify([
      await events.eventsAfter(0),
      await backups.overview(),
    ]);
    expect(told).toContain("backups.passphrase");
    expect(told).toContain("backups.s3.credentials");
    const sealed = JSON.stringify(await store.settings());
    for (const secret of [passphrase, ...Object.values(s3Credentials)]) {
      expect(told).not.toContain(secret);
      expect(sealed).not.toContain(secret);
    }
    // Left out of a later change, both stay.
    const rest = settings({
      destination: "s3",
      time: "03:00",
      passphrase: undefined,
    });
    await expect(backups.update(rest)).resolves.toMatchObject({
      time: "03:00",
      hasS3Credentials: true,
      hasPassphrase: true,
      s3,
    });
  });

  it("reminds the Owner while there are none, until dismissed or set up", async () => {
    const first = make().backups;
    await expect(first.reminder()).resolves.toEqual({ show: true });
    await first.dismissReminder();
    await expect(first.reminder()).resolves.toEqual({ show: false });

    const second = make().backups;
    await second.update(settings());
    await expect(second.reminder()).resolves.toEqual({ show: false });
  });
});

describe("the daily Backup", () => {
  it("is made at its time, once, and says when the next is", async () => {
    const { backups } = make();
    await backups.update(settings());
    await expect(backups.overview()).resolves.toMatchObject({
      nextAt: "2026-12-27T02:00:00.000Z",
    });
    // Today's time had passed before they were turned on: not missed.
    await backups.tick();
    at("2026-12-27T01:59:00Z");
    await backups.tick();
    await expect(statuses(backups)).resolves.toEqual([]);
    at("2026-12-27T02:00:30Z");
    await backups.tick();
    await settled(backups);
    await backups.tick();
    await settled(backups);
    await expect(backups.overview()).resolves.toMatchObject({
      backups: [{ status: "passed", trigger: "schedule", appVersion: "2.6.1" }],
      nextAt: "2026-12-28T02:00:00.000Z",
    });
  });

  it("is made as AI Office starts when it was missed while off", async () => {
    const store = memoryBackupStore();
    const before = make({ store });
    await before.backups.update(settings());
    await before.backups.stop();
    at("2026-12-28T09:00:00Z");
    const { backups } = make({ store });
    backups.start();
    await vi.waitFor(async () => {
      expect(await statuses(backups)).toEqual(["passed"]);
    }, 30_000);
  });

  it("keeps the Office's time zone", async () => {
    const { backups } = make({
      timeZone: () => Promise.resolve("America/New_York"),
    });
    await backups.update(settings());
    await expect(backups.overview()).resolves.toMatchObject({
      settings: { timeZone: "America/New_York" },
      nextAt: "2026-12-27T07:00:00.000Z",
    });
  });

  it("never runs beside another, whether from this server or another process", async () => {
    const store = memoryBackupStore();
    const database = fakeDatabase();
    let release: () => void = () => undefined;
    database.fake.hold = new Promise((resolve) => (release = resolve));
    const { backups } = make({ store, database });
    const other = make({ store, database }).backups;
    await backups.update(settings());
    const { finished } = await backups.backUp();
    for (const each of [backups, other]) {
      await expect(each.backUp()).rejects.toMatchObject({
        code: backupErrorCodes.running,
      });
    }
    // Nor does the daily one, which waits for it.
    at("2026-12-27T02:00:30Z");
    await backups.tick();
    await other.tick();
    await vi.waitFor(() => {
      expect(database.fake.dumps).toBe(1);
    }, 30_000);
    release();
    await finished;
    await expect(statuses(backups)).resolves.toEqual(["passed"]);
    await backups.tick();
    await settled(backups);
    expect(database.fake.dumps).toBe(2);
  });

  it("does not try again all day when it failed or could not start", async () => {
    const { backups, database } = make();
    await backups.update(settings());
    await rm(folder, { recursive: true });
    at("2026-12-27T02:00:30Z");
    await backups.tick();
    await settled(backups);
    at("2026-12-27T02:01:30Z");
    await backups.tick();
    await settled(backups);
    await expect(statuses(backups)).resolves.toEqual(["failed"]);
    expect((database as ReturnType<typeof fakeDatabase>).fake.dumps).toBe(1);
  });

  it("says so when the passphrase was sealed with another ENCRYPTION_KEY", async () => {
    const store = memoryBackupStore();
    await make({ store }).backups.update(settings());
    const { backups } = make({
      store,
      encryptor: newEncryptor(),
    });
    at("2026-12-27T02:00:30Z");
    await backups.tick();
    await backups.tick();
    const overview = await backups.overview();
    expect(overview.backups).toMatchObject([
      {
        status: "failed",
        error: expect.stringContaining("another ENCRYPTION_KEY") as string,
      },
    ]);
  });
});

describe("what is kept", () => {
  it("keeps the newest 14 by default, and deletes only files AI Office wrote", async () => {
    const { backups, store } = make();
    expect((await backups.overview()).settings.keep).toBe(14);
    await backups.update(settings());
    // Another Office's Backup and the Owner's own file, in the same folder.
    const others = [
      "ai-office-20200101T020000Z-0123abcd.aiobackup",
      "holiday.jpg",
    ];
    for (const name of others) {
      await writeFile(join(folder, name), "not this Office's");
    }
    for (let made = 0; made < 16; made += 1) {
      await backUp(backups);
    }
    const kept = (await backups.overview()).backups.map(({ name }) => name);
    expect(kept).toHaveLength(14);
    expect((await readdir(folder)).sort()).toEqual([...kept, ...others].sort());
    // The newest are the ones kept.
    const times = (await store.list()).map(({ startedAt }) => startedAt);
    expect(times[0]).toEqual(new Date(clock.getTime() - 1000));
    expect(times[13]).toEqual(new Date(clock.getTime() - 14_000));
  }, 120_000);

  it("deletes older Backups only after a newer one passes", async () => {
    const database = fakeDatabase();
    const { backups } = make({ database });
    await backups.update(settings({ keep: 1 }));
    await backUp(backups);
    const [first] = (await backups.overview()).backups;

    // Damaged: what it restores is not what was backed up.
    database.fake.restoredRows = 2;
    await backUp(backups);
    await expect(statuses(backups)).resolves.toEqual(["failed", "passed"]);
    expect(await readdir(folder)).toContain(first?.name);

    database.fake.restoredRows = undefined;
    await backUp(backups);
    const [last, ...rest] = (await backups.overview()).backups;
    expect(rest).toEqual([]);
    expect(await readdir(folder)).toEqual([last?.name]);
  });

  it("leaves Backups in the place they were sent when the place changes", async () => {
    const { backups } = make();
    await backups.update(settings({ keep: 1 }));
    await backUp(backups);
    const [first] = (await backups.overview()).backups;
    const second = await mkdtemp(join(tmpdir(), "ai-office-backups-"));
    try {
      await backups.update(settings({ keep: 1, folder: second }));
      await backUp(backups);
      await expect(statuses(backups)).resolves.toEqual(["passed", "passed"]);
      expect(await readdir(folder)).toEqual([first?.name]);
    } finally {
      await rm(second, { recursive: true });
    }
  });
});

describe("a Backup that fails", () => {
  /** The folder, but changed by `changes`. */
  const over = (changes: Partial<BackupStorage>): BackupStorage => ({
    ...createFolderStorage(folder),
    ...changes,
  });
  const noFull = () => Promise.reject(new Error("no space left on device"));

  it("leaves nothing on disk when the storage refuses it part-way or is full", async () => {
    let storage = over({
      write: async (_name, source) => {
        // Reads some, then refuses, as a full disk does.
        for await (const part of source) {
          expect(part.includes("half")).toBe(false);
          break;
        }
        return noFull();
      },
    });
    const { backups, database } = make({ storage: () => storage });
    await backups.update(settings());
    await backUp(backups);
    expect((await backups.overview()).backups).toMatchObject([
      { status: "failed", error: "no space left on device" },
    ]);
    expect(await readdir(folder)).toEqual([]);

    // Nor when the database goes away part-way.
    storage = over({});
    const { fake } = database as ReturnType<typeof fakeDatabase>;
    fake.hold = Promise.reject(new Error("The database went away."));
    await backUp(backups);
    expect((await backups.overview()).backups[0]).toMatchObject({
      status: "failed",
      error: "The database went away.",
    });
    expect(await readdir(folder)).toEqual([]);
  });

  it("raises one action Notice however often it fails, which the next pass closes", async () => {
    const database = fakeDatabase();
    const { backups } = make({ database });
    await backups.update(settings());
    database.fake.restoredRows = 0;
    await backUp(backups);
    await backUp(backups);
    await backUp(backups);
    const open = await notices.open();
    expect(open).toMatchObject([
      {
        kind: "action",
        title: expect.stringContaining("A Backup failed: ") as string,
        actions: [{ id: backupsAction, href: "/general-settings#backups" }],
      },
    ]);
    // The Owner cannot close it by pressing it: only a pass does.
    await expect(notices.act(open[0]?.id ?? "", backupsAction)).rejects.toThrow(
      "Back up now",
    );
    expect(await notices.open()).toHaveLength(1);

    database.fake.restoredRows = undefined;
    await backUp(backups);
    expect(await notices.open()).toEqual([]);
  });

  it("raises the Notice when none has passed for 48 hours", async () => {
    const database = fakeDatabase();
    const { backups } = make({ database });
    await backups.update(settings());
    await backUp(backups);
    // The next two are held up, and never finish.
    let release: () => void = () => undefined;
    database.fake.hold = new Promise((resolve) => (release = resolve));
    const from = clock.getTime();
    clock = new Date(from + 47 * hour);
    await backups.tick();
    expect(await notices.open()).toEqual([]);
    clock = new Date(from + 54 * hour);
    await backups.tick();
    await backups.tick();
    expect(await notices.open()).toMatchObject([
      { kind: "action", title: "No Backup has passed for 48 hours" },
    ]);
    release();
    await settled(backups);
    expect(await notices.open()).toEqual([]);
  });

  it("records the runs and how they ended in the Activity Feed", async () => {
    const database = fakeDatabase();
    const { backups } = make({ database });
    await backups.update(settings());
    await backUp(backups);
    database.fake.restoredRows = 0;
    await backUp(backups);
    const types = (await events.eventsAfter(0))
      .map(({ event }) => event.type)
      .filter((type) => type.startsWith("backup."));
    expect(types.sort()).toEqual([
      "backup.failed",
      "backup.passed",
      "backup.started",
      "backup.started",
    ]);
  });
});

describe("AI Office stopping part-way", () => {
  it("removes the part-written file and the temporary database as it starts, and makes the Backup again", async () => {
    const store = memoryBackupStore();
    const first = make({ store }).backups;
    await first.update(settings());
    // As a server that was killed leaves them.
    at("2026-12-27T02:00:30Z");
    const name = "ai-office-20261227T020010Z-0123abcd.aiobackup";
    await writeFile(join(folder, `${name}.part`), "part of a file");
    const testDatabase = "ai_office_backup_test_0123456789abcdef";
    await store.add({
      id: "backup-1",
      name,
      trigger: "schedule",
      destination: `the folder ${folder}`,
      status: "testing",
      startedAt: new Date("2026-12-27T02:00:10Z"),
      finishedAt: null,
      sizeBytes: null,
      schemaVersion: null,
      appVersion: "2.6.1",
      rowCounts: null,
      error: null,
      testDatabase,
    });

    const { backups, database } = make({ store });
    backups.start();
    await vi.waitFor(async () => {
      // The one cut off is deleted once the new one passes.
      expect(await statuses(backups)).toEqual(["passed"]);
    }, 30_000);
    expect((database as ReturnType<typeof fakeDatabase>).fake.dropped).toEqual([
      testDatabase,
    ]);
    const [made] = (await backups.overview()).backups;
    expect(await readdir(folder)).toEqual([made?.name]);
  });

  it("ends the run going when it is stopped, and leaves no file", async () => {
    const database = fakeDatabase();
    let release: () => void = () => undefined;
    database.fake.hold = new Promise((resolve) => (release = resolve));
    const { backups, store } = make({ database });
    await backups.update(settings());
    const { finished } = await backups.backUp();
    const stopped = backups.stop();
    release();
    await Promise.all([finished, stopped]);
    await expect(store.list()).resolves.toMatchObject([{ status: "making" }]);
    expect(await readdir(folder)).toEqual([]);
    expect(await notices.open()).toEqual([]);
  });
});

const temporary = async (pool: {
  query: (text: string) => Promise<{ rows: unknown[] }>;
}) =>
  (
    await pool.query(
      `SELECT datname FROM pg_database WHERE datname LIKE 'ai_office_backup_test_%'`,
    )
  ).rows;

describe("against a real database", () => {
  s3Test(
    "a Backup passes when its test restore matches what was recorded, and a damaged one fails",
    async ({ database }) => {
      const store = databaseBackupStore(database.db);
      let damage = false;
      const { backups } = make({
        store,
        database: postgresBackupDatabase({
          pool: database.pool,
          databaseUrl: database.url,
        }),
        storage: () => {
          const real = createFolderStorage(folder);
          return {
            ...real,
            async read(name) {
              if (damage) {
                const path = join(folder, name);
                const bytes = await readFile(path);
                bytes.writeUInt8(
                  bytes.readUInt8(bytes.length - 100) ^ 1,
                  bytes.length - 100,
                );
                await writeFile(path, bytes);
              }
              return real.read(name);
            },
          };
        },
      });
      await backups.update(settings());
      await backUp(backups);
      const [passed] = await store.list();
      expect(passed).toMatchObject({
        status: "passed",
        schemaVersion: await recordedSchemaVersion(database.pool),
        rowCounts: { roles: 5, backup_settings: 1, floors: 0 },
        testDatabase: null,
      });

      damage = true;
      await backUp(backups);
      expect((await store.list())[0]).toMatchObject({
        status: "failed",
        error: "The Backup was changed or cut short, so it is refused.",
        testDatabase: null,
      });
      await expect(temporary(database.pool)).resolves.toEqual([]);
    },
  );

  s3Test(
    "the temporary database a killed server left is removed as AI Office starts, and no other",
    async ({ database }) => {
      const { pool } = database;
      const store = databaseBackupStore(database.db);
      const left = "ai_office_backup_test_00112233445566aa";
      // Not in this Office's records, so not this one's to remove.
      const other = "ai_office_backup_test_ffeeddccbbaa9988";
      await pool.query(`CREATE DATABASE "${left}"`);
      await pool.query(`CREATE DATABASE "${other}"`);
      try {
        await store.add({
          id: "backup-1",
          name: "ai-office-20261226T020000Z-0123abcd.aiobackup",
          trigger: "schedule",
          destination: `the folder ${folder}`,
          status: "testing",
          startedAt: clock,
          finishedAt: null,
          sizeBytes: 10,
          schemaVersion: "s1",
          appVersion: "2.6.1",
          rowCounts: {},
          error: null,
          testDatabase: left,
        });
        const { backups } = make({
          store,
          database: postgresBackupDatabase({
            pool,
            databaseUrl: database.url,
          }),
        });
        backups.start();
        await vi.waitFor(async () => {
          expect((await store.list())[0]).toMatchObject({
            status: "interrupted",
            testDatabase: null,
          });
        }, 30_000);
        await expect(temporary(pool)).resolves.toEqual([{ datname: other }]);
      } finally {
        await pool.query(`DROP DATABASE IF EXISTS "${other}"`);
      }
    },
  );

  s3Test(
    "two servers on one database never make a Backup at once",
    async ({ database }) => {
      const locks = [0, 1].map(() =>
        postgresBackupDatabase({
          pool: database.pool,
          databaseUrl: database.url,
        }),
      );
      const release = await locks[0]?.lock();
      expect(release).toBeDefined();
      await expect(locks[1]?.lock()).resolves.toBeUndefined();
      await release?.();
      const again = await locks[1]?.lock();
      expect(again).toBeDefined();
      await again?.();
    },
  );

  s3Test(
    "scenario 2: the storage's credentials expire, so the upload is retried, fails and is told, and nothing older is deleted until one passes",
    async ({ database, bucket }) => {
      const store: BackupStore = databaseBackupStore(database.db);
      let expired = false;
      let tries = 0;
      const { backups } = make({
        store,
        database: postgresBackupDatabase({
          pool: database.pool,
          databaseUrl: database.url,
        }),
        storage: () =>
          createS3Storage({
            s3: bucket.s3,
            credentials: expired
              ? { ...bucket.credentials, secretAccessKey: "expired-secret" }
              : bucket.credentials,
            retryDelaysMs: [1, 1, 1],
            fetch: (input, init) => {
              tries += expired ? 1 : 0;
              return fetch(input, init);
            },
          }),
      });
      await backups.update(
        settings({
          keep: 1,
          destination: "s3",
          s3: bucket.s3,
          s3Credentials: bucket.credentials,
        }),
      );
      const listed = async () => {
        const answer = await bucket.request("GET", "", {
          query: { "list-type": "2" },
        });
        return [...(await answer.text()).matchAll(/<Key>([^<]*)<\/Key>/g)].map(
          ([, key]) => key,
        );
      };
      await backUp(backups);
      const first = await listed();
      expect(first).toHaveLength(1);

      expired = true;
      await backUp(backups);
      expect(tries).toBeGreaterThanOrEqual(4);
      await expect(statuses(backups)).resolves.toEqual(["failed", "passed"]);
      const open = await notices.open();
      expect(open).toMatchObject([
        {
          kind: "action",
          title: expect.stringContaining("signature") as string,
        },
      ]);
      expect(JSON.stringify(open)).not.toContain("expired-secret");
      await expect(listed()).resolves.toEqual(first);

      expired = false;
      await backUp(backups);
      await expect(statuses(backups)).resolves.toEqual(["passed"]);
      expect(await notices.open()).toEqual([]);
      const last = await listed();
      expect(last).toHaveLength(1);
      expect(last).not.toEqual(first);
    },
  );
});

describe("Test", () => {
  beforeEach(() => {
    allowInternalHosts(["localhost", "127.0.0.1"]);
  });
  afterEach(() => {
    allowInternalHosts([]);
  });

  s3Test(
    "writes, reads and deletes a small file, or shows the storage's own error",
    async ({ bucket }) => {
      const { backups } = make();
      const s3 = {
        destination: "s3" as const,
        s3: bucket.s3,
        s3Credentials: bucket.credentials,
      };
      await backups.update(settings(s3));
      await expect(backups.testStorage()).resolves.toEqual({
        ok: true,
        message: null,
      });
      await backups.update(
        settings({ ...s3, s3: { ...bucket.s3, bucket: "no-such-bucket" } }),
      );
      const failed = await backups.testStorage();
      expect(failed.ok).toBe(false);
      expect(failed.message).toMatch(/bucket does not exist/i);
    },
  );
});

it("a file cut short in the storage fails its test", async () => {
  const { backups } = make({
    storage: () => {
      const real = createFolderStorage(folder);
      return {
        ...real,
        async write(name, source, signal) {
          const bytes = await real.write(name, source, signal);
          await truncate(join(folder, name), bytes - 1);
          return bytes;
        },
      };
    },
  });
  await backups.update(settings());
  await backUp(backups);
  expect((await backups.overview()).backups).toMatchObject([
    {
      status: "failed",
      error: "The storage holds a different size from what it was sent.",
    },
  ]);
});
