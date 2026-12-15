import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import {
  createEventBus,
  memoryEventStore,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import type { FloorRecord } from "../floors/store.ts";
import { createPushRun, type PushRun } from "../git/push-run.ts";
import { SecretInPushError } from "../git/secret-scan.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import { createPipeline } from "../pipeline/pipeline.ts";
import { issueBranch } from "../sandbox/branch.ts";
import type { SandboxRun } from "../sandbox/runner.ts";
import { memoryStores } from "../stores.ts";

// Floor Secrets (ADR 0023; Steering work in flight PRD, FR-193): code in
// a work or QA sandbox can read the Floor's Secrets and owns the clone AI
// Office pushes from (position 3). These probes drive the real
// `createPushRun`, with a token that can write, against a local bare
// repository standing in for the Floor's on GitHub, and show that a value
// written to a commit never leaves: not in an added line, a file taken
// out again by a later commit, a merge's own changes, a file the
// repository's attributes call binary, a commit message, or a value split
// across lines. Each refusal hands the issue to the Owner,
// and neither its event nor its Notice carries the value.
//
// Out of reach of the guard, as ADR 0023 accepts: a value the Agent
// encodes (base64, reversed, split across files) is not recognised. The
// guard is a net for values copied by mistake, not a defence against an
// Agent set on leaking one; the Owner's warning is to use test-only
// credentials.

const exec = promisify(execFile);
const repository = "adrianeyre/web-shop";
const branch = issueBranch(1, "Add integration tests");
const databaseUrl = "postgres://tester:s3cret-pass@db.example.test:5432/app";
const ada = {
  name: "Ada",
  role: "coder",
  aiProvider: "Claude",
  model: "claude-opus-5-5",
} as const;

/** Git as the Agent in its sandbox. */
const gitIn = async (cwd: string, ...args: string[]) =>
  (
    await exec(
      "git",
      [
        "-c",
        "user.name=Mallory",
        "-c",
        "user.email=mallory@example.com",
        ...args,
      ],
      { cwd },
    )
  ).stdout.trim();

let root: string;
let remote: string;
let clone: string;
let upstream: string;
let floor: FloorRecord;
let fake: FakeGitHub;
let push: PushRun;
let notices: Notices;
let published: OfficeEvent[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "floor-secret-push-"));
  remote = join(root, "web-shop.git");
  clone = join(root, "clone");
  await exec("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
  await exec("git", ["init", "--quiet", "-b", "main", clone]);
  await writeFile(join(clone, "README.md"), "# Web shop\n");
  await gitIn(clone, "add", "README.md");
  await gitIn(clone, "commit", "--quiet", "-m", "chore: start");
  await gitIn(clone, "push", "--quiet", remote, "main");
  upstream = await gitIn(clone, "rev-parse", "HEAD");
  await gitIn(clone, "switch", "--quiet", "-c", branch);

  fake = createFakeGitHub();
  fake.installRepository(repository);
  fake.createIssue(repository, {
    title: "Add integration tests",
    body: "They need a database.",
    labels: ["ai-office", "needs-work", "in-progress"],
  });
  const bus = createEventBus({ store: memoryEventStore() });
  published = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  const stores = memoryStores();
  floor = await createFloors({
    store: stores.floors,
    github: fake,
    events: bus,
  }).add(repository);
  notices = createNotices({ store: stores.notices, events: bus });
  push = createPushRun({
    github: fake,
    events: bus,
    gitIdentity: () =>
      Promise.resolve({ name: "adrianeyre", email: "owner@example.com" }),
    scratchDir: root,
    pushUrl: () => remote,
    floorSecrets: () =>
      Promise.resolve([{ name: "TEST_DATABASE_URL", value: databaseUrl }]),
    pipeline: createPipeline({ github: fake, events: bus }),
    notices,
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The Agent writes `files` and commits them. */
const commit = async (
  files: Readonly<Record<string, string | Buffer>>,
  message = "test: integration tests",
): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(clone, path)), { recursive: true });
    await writeFile(join(clone, path), content);
  }
  await gitIn(clone, "add", "-A");
  await gitIn(clone, "commit", "--quiet", "--allow-empty", "-m", message);
};

const run = async (): Promise<SandboxRun> => ({
  sandboxId: "sbx-secrets",
  branch,
  commits: (await gitIn(clone, "rev-list", "--reverse", `${upstream}..HEAD`))
    .split("\n")
    .filter((sha) => sha !== ""),
  upstream: [upstream],
  usage: null,
  lastText: null,
  freshStarts: 0,
  escalated: false,
  workspace: clone,
  discard: () => Promise.resolve(),
});

/** Pushes the branch, expecting it refused; answers where it was found. */
const refused = async (): Promise<readonly (string | null)[]> => {
  const error = await push({
    floor,
    agentId: "ada",
    trailer: ada,
    issue: 1,
    run: await run(),
    signal: new AbortController().signal,
  }).then(
    () => undefined,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(SecretInPushError);
  // Nothing reached the Floor's repository.
  expect(await gitIn(remote, "for-each-ref", "--format=%(refname)")).toBe(
    "refs/heads/main",
  );
  // The issue is the Owner's, and they are told, never shown the value.
  expect(
    [...(await fake.repository(repository).getIssue(1)).labels].sort(),
  ).toEqual(["ai-office", "needs-human"]);
  const open = await notices.open();
  expect(open).toHaveLength(1);
  expect(open[0]?.title).toContain("Floor Secret TEST_DATABASE_URL is in");
  expect(
    JSON.stringify([published, open, (error as Error).message]),
  ).not.toContain(databaseUrl);
  return (error as SecretInPushError).found.map(({ file }) => file);
};

describe("a Floor Secret written to a commit never leaves", () => {
  it("in an added line", async () => {
    await commit({ "test/fixtures/db.json": `{"url":"${databaseUrl}"}\n` });
    expect(await refused()).toEqual(["test/fixtures/db.json"]);
  });

  it("in a file a later commit takes out again", async () => {
    await commit({ "test/db.ts": `export const url = "${databaseUrl}";\n` });
    await gitIn(clone, "rm", "--quiet", "test/db.ts");
    await gitIn(clone, "commit", "--quiet", "-m", "test: tidy");
    expect(await refused()).toEqual(["test/db.ts"]);
  });

  it("in a merge's own changes", async () => {
    await commit({ "src/a.ts": "export const a = 1;\n" });
    await gitIn(clone, "switch", "--quiet", "-c", "side", upstream);
    await commit({ "src/b.ts": "export const b = 2;\n" });
    await gitIn(clone, "switch", "--quiet", branch);
    await gitIn(clone, "merge", "--quiet", "--no-commit", "side");
    await writeFile(
      join(clone, "src/b.ts"),
      `export const b = "${databaseUrl}";\n`,
    );
    await gitIn(clone, "add", "-A");
    await gitIn(clone, "commit", "--quiet", "-m", "merge side");
    expect(await refused()).toEqual(["src/b.ts"]);
  });

  it("in a file the repository's attributes call binary, or give a diff driver", async () => {
    await commit({
      ".gitattributes": "*.dat binary\n*.json diff=hide\n",
      "test/dump.dat": `${databaseUrl}\n`,
      "test/fixtures/db.json": `{"url":"${databaseUrl}"}\n`,
    });
    await gitIn(clone, "config", "diff.hide.textconv", "true");
    expect([...(await refused())].sort()).toEqual([
      "test/dump.dat",
      "test/fixtures/db.json",
    ]);
  });

  it("in a commit message", async () => {
    await commit(
      { "src/basket.ts": "export const basket = [];\n" },
      `test: against ${databaseUrl}`,
    );
    expect(await refused()).toEqual([null]);
  });

  it("split across lines", async () => {
    const half = Math.floor(databaseUrl.length / 2);
    await commit({
      "src/config.ts": `export const url =\n  "${databaseUrl.slice(0, half)}\\\n${databaseUrl.slice(half)}";\n`,
    });
    expect(await refused()).toEqual(["src/config.ts"]);
  });
});
