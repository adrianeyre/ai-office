// Makes the Backups in this folder, each with the release it is named after,
// for `restore.test.ts` to restore on today's version (Backups PRD, FR-274).
//
// Copy this file into the same folder of a checkout of the release, with its
// dependencies installed, and give it an empty database to fill:
//
//   DATABASE_URL=postgres://… node make-backup.ts release-2.11.1.aiobackup
//
// AI Office itself makes the Backup, as Back up now does. Everything in it is
// made up, and its ENCRYPTION_KEY and passphrase are the ones below.
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applySchema, connect } from "@ai-office/db";
import { backupOverviewSchema, randomAvatar } from "@ai-office/shared";

import { startServer } from "../../server.ts";

const [, , output] = process.argv;
const databaseUrl = process.env["DATABASE_URL"];
if (output === undefined || databaseUrl === undefined) {
  throw new Error("Usage: DATABASE_URL=… node make-backup.ts <file>");
}
const passphrase = "correct horse battery staple";
const password = "Tr0ub4dor&3x-restore-test";
const port = 34_045;

const database = connect(databaseUrl);
await applySchema(database.db);
const folder = await mkdtemp(join(tmpdir(), "ai-office-make-backup-"));
const app = await startServer({
  DATABASE_URL: databaseUrl,
  SESSION_SECRET: "session-secret-6b1d0e9f4c2a8b7e5d3f1a0c9e8b7d6a",
  ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  LOG_LEVEL: "silent",
  WEB_DIST_DIR: "/nonexistent",
  SANDBOX_WORK_DIR: join(folder, "sandboxes"),
  HOST: "127.0.0.1",
  PORT: String(port),
  GATEWAY_PORT: String(port + 1),
});
try {
  await database.pool.query(
    `INSERT INTO floors (id, github_repository_id, repository, name,
       default_branch, round_cap, merge_policy, created_at)
     VALUES ('web', 1, 'owner/web', 'Web', 'main', 5, 'auto_merge', now())`,
  );
  await database.pool.query(
    `INSERT INTO agents (id, floor_id, name, role, ai_provider, avatar, created_at)
     VALUES ('ada', 'web', 'Ada', 'manager', 'Claude', $1, now())`,
    [JSON.stringify(randomAvatar())],
  );

  let headers: Record<string, string> = { "content-type": "application/json" };
  const send = async (
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> => {
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new Error(`${path}: ${await response.text()}`);
    }
    return response;
  };
  await send("POST", "/api/setup", { password });
  const login = await send("POST", "/api/login", { password });
  const { csrfToken } = (await login.json()) as { csrfToken: string };
  headers = {
    ...headers,
    cookie: (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "",
    "x-csrf-token": csrfToken,
  };
  await send("POST", "/api/ai-accounts", {
    name: "Work",
    aiProvider: "Claude",
    accountType: "api_key",
    credential: "sk-ant-api03-restoretestkey-000000000000000",
  });
  await send("PUT", "/api/office/backups/settings", {
    enabled: true,
    time: "02:00",
    keep: 14,
    destination: "folder",
    folder,
    passphrase,
    savedElsewhere: true,
    currentPassword: password,
  });
  await send("POST", "/api/office/backups", {});
  for (;;) {
    const [made] = backupOverviewSchema.parse(
      await (await send("GET", "/api/office/backups")).json(),
    ).backups;
    if (made?.status === "passed") {
      await copyFile(join(folder, made.name), output);
      break;
    }
    if (made?.status === "failed") {
      throw new Error(`The Backup failed: ${JSON.stringify(made)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
} finally {
  await app.close();
  await database.close();
  await rm(folder, { recursive: true, force: true });
}
