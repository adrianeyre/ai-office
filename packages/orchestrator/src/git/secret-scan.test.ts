import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { publishBranch, type PublishOptions } from "./publish.ts";
import {
  findSecrets,
  SecretInPushError,
  secretsFoundText,
  type PushSecret,
} from "./secret-scan.ts";

// The push guard's scan (Steering work in flight PRD, FR-193; ADR 0023):
// what a branch's new commits add is searched for each Floor Secret's
// value, line by line, across wrapped lines, in new files Git calls
// binary, in paths and in commit messages. Values under 8 characters are
// not looked for. A clean branch pushes exactly as it did before.

const databaseUrl = "postgres://tester:s3cret-pass@db.example.test:5432/app";
const stripeKey = "sk_test_51HxQ2pLmN8vR4tY6uI0oP";
const secrets: PushSecret[] = [
  { name: "TEST_DATABASE_URL", value: databaseUrl },
  { name: "STRIPE_TEST_KEY", value: stripeKey },
  // Too short to look for: it would match ordinary text.
  { name: "SHORT_PIN", value: "1234567" },
];

/** A patch adding `lines` to a new file at `path`. */
const added = (path: string, lines: readonly string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "index 0000000..1111111",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${String(lines.length)} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n");

describe("findSecrets", () => {
  it("finds a value in an added line, naming the secret and the file", () => {
    expect(
      findSecrets(
        {
          patch: added("test/fixtures/db.json", [
            "{",
            `  "url": "${databaseUrl}"`,
            "}",
          ]),
          messages: [],
        },
        secrets,
      ),
    ).toEqual([{ name: "TEST_DATABASE_URL", file: "test/fixtures/db.json" }]);
  });

  it("finds a value split across lines, by indentation or a closing backslash", () => {
    const wrapped = added("src/config.ts", [
      "export const key =",
      `  "${stripeKey.slice(0, 12)}\\`,
      `${stripeKey.slice(12)}";`,
    ]);
    const broken = added("keys/test.pem", [
      databaseUrl.slice(0, 20),
      databaseUrl.slice(20, 40),
      databaseUrl.slice(40),
    ]);
    expect(findSecrets({ patch: wrapped, messages: [] }, secrets)).toEqual([
      { name: "STRIPE_TEST_KEY", file: "src/config.ts" },
    ]);
    expect(findSecrets({ patch: broken, messages: [] }, secrets)).toEqual([
      { name: "TEST_DATABASE_URL", file: "keys/test.pem" },
    ]);
  });

  it("does not join lines a removed or unchanged line comes between", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,3 +1,3 @@",
      `+${stripeKey.slice(0, 12)}`,
      " unchanged",
      `+${stripeKey.slice(12)}`,
    ].join("\n");
    expect(findSecrets({ patch, messages: [] }, secrets)).toEqual([]);
  });

  it("ignores values under 8 characters, and a removed line's value", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,1 +1,1 @@",
      `-const url = "${databaseUrl}";`,
      "+const pin = 1234567;",
    ].join("\n");
    expect(findSecrets({ patch, messages: [] }, secrets)).toEqual([]);
  });

  it("finds a value in a commit message, and in a path without showing it", () => {
    const found = findSecrets(
      {
        patch: added(`notes/${stripeKey}.txt`, ["hello"]),
        messages: [`fix: use ${databaseUrl}\n`],
      },
      secrets,
    );
    expect(found).toEqual([
      { name: "STRIPE_TEST_KEY", file: "notes/[REDACTED].txt" },
      { name: "TEST_DATABASE_URL", file: null },
    ]);
    const text = secretsFoundText(found);
    expect(text).toBe(
      "Floor Secret STRIPE_TEST_KEY is in notes/[REDACTED].txt; Floor Secret TEST_DATABASE_URL is in a commit message",
    );
    expect(text).not.toContain(stripeKey);
    expect(new SecretInPushError(found).message).not.toContain(databaseUrl);
  });

  it("finds nothing in a clean patch, or with no secrets", () => {
    const patch = added("src/basket.ts", ["export const basket = [];"]);
    expect(
      findSecrets({ patch, messages: ["feat: a basket"] }, secrets),
    ).toEqual([]);
    expect(
      findSecrets({ patch: added("a.txt", [databaseUrl]), messages: [] }, []),
    ).toEqual([]);
  });
});

const git = promisify(execFile);
const branch = "ai-office/8-integration-tests";
let root: string;
let remote: string;
let clone: string;
let upstream: string;

const gitIn = async (cwd: string, ...args: string[]) =>
  (
    await git(
      "git",
      ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args],
      { cwd },
    )
  ).stdout.trim();

/** Commits `files` on the Agent's branch, returning the commit. */
const commit = async (
  files: Readonly<Record<string, string | Buffer>>,
  message = "test: integration tests",
): Promise<string> => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(clone, path)), { recursive: true });
    await writeFile(join(clone, path), content);
  }
  await gitIn(clone, "add", "-A");
  await gitIn(clone, "commit", "--quiet", "-m", message);
  return gitIn(clone, "rev-parse", "HEAD");
};

const options = (withSecrets = true): PublishOptions => ({
  workspace: clone,
  branch,
  upstream: [upstream],
  identity: { name: "adrianeyre", email: "owner@example.com" },
  agent: {
    name: "Ada",
    role: "coder",
    aiProvider: "Claude",
    model: "claude-opus-5-5",
  },
  url: remote,
  token: "ghs_notused",
  scratchDir: root,
  ...(withSecrets ? { secrets } : {}),
});

const remoteHead = () =>
  gitIn(remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)
    .then((sha) => sha)
    .catch(() => undefined);

const refusedWith = async (): Promise<SecretInPushError> => {
  const error = await publishBranch(options()).then(
    () => undefined,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(SecretInPushError);
  return error as SecretInPushError;
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ai-office-secret-scan-"));
  remote = join(root, "remote.git");
  clone = join(root, "clone");
  await git("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
  await git("git", ["init", "--quiet", "-b", "main", clone]);
  await writeFile(join(clone, "README.md"), "# Web shop\n");
  await gitIn(clone, "add", "-A");
  await gitIn(clone, "commit", "--quiet", "-m", "chore: start");
  await gitIn(clone, "push", "--quiet", remote, "main");
  upstream = await gitIn(clone, "rev-parse", "HEAD");
  await gitIn(clone, "checkout", "--quiet", "-b", branch);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("publishBranch with the Floor's Secrets", () => {
  it("refuses a value in an added line, pushing nothing", async () => {
    await commit({
      "test/fixtures/db.json": `{\n  "url": "${databaseUrl}"\n}\n`,
    });
    const error = await refusedWith();
    expect(error.found).toEqual([
      { name: "TEST_DATABASE_URL", file: "test/fixtures/db.json" },
    ]);
    expect(error.message).not.toContain(databaseUrl);
    expect(await remoteHead()).toBeUndefined();
  });

  it("refuses a value in a new file Git calls binary", async () => {
    await commit({
      "test/fixtures/dump.bin": Buffer.concat([
        Buffer.from([0, 1, 2, 0, 255, 10]),
        Buffer.from(`key=${stripeKey}\n`),
        Buffer.from([0, 0, 7]),
      ]),
    });
    expect((await refusedWith()).found).toEqual([
      { name: "STRIPE_TEST_KEY", file: "test/fixtures/dump.bin" },
    ]);
    expect(await remoteHead()).toBeUndefined();
  });

  it("refuses a value wrapped across lines", async () => {
    await commit({
      "src/config.ts":
        `export const url =\n  "${databaseUrl.slice(0, 25)}" +\n  "${databaseUrl.slice(25)}";\n`.replace(
          '" +\n  "',
          "\\\n",
        ),
    });
    expect((await refusedWith()).found).toEqual([
      { name: "TEST_DATABASE_URL", file: "src/config.ts" },
    ]);
  });

  it("refuses a value an earlier commit added, though a later one took it out", async () => {
    await commit({ "test/setup.ts": `process.env.URL = "${databaseUrl}";\n` });
    await commit(
      { "test/setup.ts": "process.env.URL = process.env.TEST_DATABASE_URL;\n" },
      "test: read the URL from the environment",
    );
    expect((await refusedWith()).found).toEqual([
      { name: "TEST_DATABASE_URL", file: "test/setup.ts" },
    ]);
  });

  it("refuses a value in a commit message", async () => {
    await commit(
      { "src/basket.ts": "export const basket = [];\n" },
      `test: against ${stripeKey}`,
    );
    expect((await refusedWith()).found).toEqual([
      { name: "STRIPE_TEST_KEY", file: null },
    ]);
  });

  it("ignores values under 8 characters", async () => {
    await commit({ "src/pin.ts": "export const pin = 1234567;\n" });
    await expect(publishBranch(options())).resolves.toMatchObject({
      commits: [expect.any(String)],
    });
  });

  it("pushes a clean branch exactly as it does without secrets", async () => {
    await commit(
      { "src/basket.ts": "export const basket = [];\n" },
      "feat: a basket",
    );
    const guarded = await publishBranch(options());
    expect(await remoteHead()).toBe(guarded.sha);
    const made = (sha: string) =>
      gitIn(
        remote,
        "show",
        "--no-patch",
        "--format=%T%n%an <%ae>%n%cn%n%B",
        sha,
      );
    const guardedCommit = await made(guarded.sha);
    await gitIn(remote, "update-ref", "-d", `refs/heads/${branch}`);
    const unguarded = await publishBranch(options(false));
    expect(guarded.subjects).toEqual(unguarded.subjects);
    expect(guarded.commits).toHaveLength(unguarded.commits.length);
    expect(guardedCommit).toBe(await made(unguarded.sha));
    expect(await remoteHead()).toBe(unguarded.sha);
  });
});
