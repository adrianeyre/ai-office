import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, databaseEventStore } from "@ai-office/events";
import {
  allowInternalHosts,
  allowedInternalHosts,
  backupS3Schema,
  createRedactor,
  type BackupSettingsUpdate,
} from "@ai-office/shared";
import { createEncryptor } from "@ai-office/shared/crypto";
import { ownerFetch } from "@ai-office/shared/internal-hosts-guard";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createNotices } from "../notices/notices.ts";
import { databaseNoticeStore } from "../notices/store.ts";
import { createBackups, type Backups } from "./backups.ts";
import { postgresBackupDatabase } from "./database.ts";
import { dumpIn } from "./file.ts";
import { createS3Storage } from "./s3.ts";
import { createFolderStorage } from "./storage.ts";
import { databaseBackupStore } from "./store.ts";

// Backups (Backups PRD, FR-268, FR-270; ADR 0026) as an attacker sees them.
//
// A Backup leaves the server, so whoever keeps it may read it (a stolen
// bucket, a lost disk). Its file gives nothing away without the passphrase;
// and even opened with it, the credentials in it stay sealed, and neither
// ENCRYPTION_KEY nor the passphrase itself is in it. While one is made, no
// file on disk holds any of the database in clear.
//
// The storage's endpoint is an address the Owner gives, so a stolen session
// (position 4) could point it inside the server's network. It is held to
// ADR 0007, by its form when it is saved and by what it resolves to on
// every connection.

const key = randomBytes(32);
const encryptor = createEncryptor({
  keys: new Map([[1, key]]),
  currentKeyVersion: 1,
});
const passphrase = "a passphrase only the Owner has";
const accountKey = "sk-ant-api03-a-key-no-backup-may-show";
const s3Credentials = {
  accessKeyId: "AKIAONLYINTHESTORE01",
  secretAccessKey: "a-storage-secret-no-backup-may-show",
};
/** What is in the database in clear, so a Backup's file must hide it. */
const floorName = "The Owner's secret project";

let folder: string;
let backups: Backups | undefined;
const servers: Server[] = [];
const testsAllow = allowedInternalHosts();

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "ai-office-backups-"));
  // As AI Office starts: ALLOWED_INTERNAL_HOSTS names nothing.
  allowInternalHosts([]);
});
afterEach(async () => {
  await backups?.stop();
  backups = undefined;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  allowInternalHosts(testsAllow);
  await rm(folder, { recursive: true, force: true });
});

/** Every form a secret might be written in. */
const forms = (secret: string | Buffer): Buffer[] => {
  const bytes = Buffer.from(secret as string);
  return [
    bytes,
    Buffer.from(bytes.toString("base64")),
    Buffer.from(bytes.toString("base64url")),
    Buffer.from(bytes.toString("hex")),
  ];
};
const holds = (content: Buffer, secret: string | Buffer): boolean =>
  forms(secret).some((form) => content.includes(form));

describe("a stolen Backup", () => {
  postgresTest(
    "holds no secret, ENCRYPTION_KEY or passphrase, opened or not, and nothing in clear is ever on disk",
    async ({ database }) => {
      const { db, pool } = database;
      await pool.query(
        `INSERT INTO floors (id, github_repository_id, repository, name,
           default_branch, round_cap, merge_policy, created_at)
         VALUES ('web', 1, 'owner/web', $1, 'main', 5, 'auto_merge', now())`,
        [floorName],
      );
      await pool.query(
        `INSERT INTO ai_accounts (id, name, account_type, ai_provider,
           credential, priority, created_at, updated_at)
         VALUES ('main', 'Main', 'api_key', 'Claude', $1, 1, now(), now())`,
        [encryptor.encrypt(accountKey, "ai_account.credential:main")],
      );
      const redactor = createRedactor();
      const events = createEventBus({
        store: databaseEventStore(db),
        redactor,
      });
      /** What was on disk while the Backup was made and tested. */
      const seen: Buffer[] = [];
      const look = async () => {
        for (const name of await readdir(folder)) {
          seen.push(await readFile(join(folder, name)));
        }
      };
      backups = createBackups({
        store: databaseBackupStore(db),
        database: postgresBackupDatabase({ pool, databaseUrl: database.url }),
        encryptor,
        events,
        notices: createNotices({
          store: databaseNoticeStore(db),
          events,
          redactor,
        }),
        redactor,
        onSecret: (secret) => {
          redactor.register(secret);
        },
        timeZone: () => Promise.resolve("UTC"),
        appVersion: "2.6.1",
        storage: () => {
          const real = createFolderStorage(folder);
          return {
            ...real,
            write: (name, source, signal) =>
              real.write(
                name,
                (async function* () {
                  for await (const part of source) {
                    yield part;
                    await look();
                  }
                })(),
                signal,
              ),
            async read(name) {
              await look();
              return real.read(name);
            },
          };
        },
      });
      const settings: BackupSettingsUpdate = {
        enabled: true,
        time: "02:00",
        keep: 14,
        destination: "folder",
        folder,
        s3: {
          endpoint: "https://s3.example.com",
          region: "eu-west-2",
          bucket: "backups",
          folder: "",
        },
        s3Credentials,
        passphrase,
        savedElsewhere: true,
      };
      await backups.update(settings);
      await (
        await backups.backUp()
      ).finished;
      const [backup] = (await backups.overview()).backups;
      expect(backup).toMatchObject({ status: "passed", error: null });

      const file = await readFile(join(folder, backup?.name ?? ""));
      const opened: Buffer[] = [];
      for await (const part of dumpIn(
        await createFolderStorage(folder).read(backup?.name ?? ""),
        passphrase,
      )) {
        opened.push(Buffer.from(part as Buffer));
      }
      const content = Buffer.concat(opened);
      // It is the whole database: these are in it.
      expect(holds(content, floorName)).toBe(true);
      expect(content.includes("aio1:1:")).toBe(true);
      expect(seen.length).toBeGreaterThan(2);
      for (const secret of [
        key,
        passphrase,
        accountKey,
        s3Credentials.secretAccessKey,
        s3Credentials.accessKeyId,
      ]) {
        expect(holds(content, secret)).toBe(false);
        expect(holds(file, secret)).toBe(false);
      }
      for (const onDisk of seen) {
        expect(onDisk.subarray(0, 8).toString()).toBe("AIOBACK1");
        expect(holds(onDisk, floorName)).toBe(false);
        expect(onDisk.includes("CREATE TABLE")).toBe(false);
      }
      expect(await readdir(folder)).toEqual([backup?.name]);
    },
  );
});

describe("storage inside the server's network", () => {
  const s3 = { region: "eu-west-2", bucket: "backups", folder: "" };

  it.each([
    "http://169.254.169.254",
    "http://127.0.0.1:3048",
    "https://localhost",
    "http://10.0.0.5:9000",
    "http://[::1]:9000",
    "http://[::ffff:169.254.169.254]",
    "http://2852039166",
    "http://postgres:3048",
    "http://minio.internal:9000",
  ])("refuses to save %s", (endpoint) => {
    const read = backupS3Schema.safeParse({ ...s3, endpoint });
    expect(read.success).toBe(false);
  });

  it("allows one the environment names", () => {
    allowInternalHosts(["minio"]);
    expect(
      backupS3Schema.safeParse({ ...s3, endpoint: "http://minio:9000" })
        .success,
    ).toBe(true);
  });

  it("never connects to one, by its address or by what its name resolves to", async () => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.end("internal-only-secret");
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    // As if it had been saved before it was refused.
    const byAddress = createS3Storage({
      s3: { ...s3, endpoint: `http://127.0.0.1:${String(port)}` },
      credentials: s3Credentials,
      retryDelaysMs: [],
    });
    // A name that was public when it was saved, and is not now.
    const byName = createS3Storage({
      s3: { ...s3, endpoint: `http://backups.example.com:${String(port)}` },
      credentials: s3Credentials,
      retryDelaysMs: [],
      fetch: ownerFetch({
        resolve: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
      }),
    });
    for (const storage of [byAddress, byName]) {
      for (const attempt of [
        () => storage.test(),
        () => storage.list(),
        () => storage.read("ai-office-20261226T020000Z-0123abcd.aiobackup"),
      ]) {
        const error = await attempt().then(
          () => undefined,
          (refused: unknown) => refused,
        );
        expect(String(error)).toMatch(/ALLOWED_INTERNAL_HOSTS/);
        expect(String(error)).not.toContain("internal-only-secret");
      }
    }
    expect(requests).toBe(0);
  });
});
