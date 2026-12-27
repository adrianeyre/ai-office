import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import type { SandboxEnvironment } from "../sandbox/environment.ts";
import { createSandboxAttemptTester, failingTestsIn } from "./tests.ts";

// Testing one attempt (Competing attempts PRD, FR-540): in a fresh sandbox
// on a copy of its commit, with nothing it left lying in its clone; and
// reading how many tests failed from what the test runner printed.

const exec = promisify(execFile);
const branch = "ai-office/1-add-a-basket";

let root: string | undefined;

afterEach(async () => {
  if (root !== undefined) {
    await rm(root, { recursive: true, force: true });
    root = undefined;
  }
});

async function setUp(options: { readonly timeoutMs?: number } = {}) {
  root = await mkdtemp(join(tmpdir(), "ai-office-attempts-"));
  const workspace = join(root, "attempt");
  const workDir = join(root, "tests");
  const git = (cwd: string, ...args: string[]) =>
    exec("git", args, { cwd }).then(({ stdout }) => stdout.trim());
  await exec("git", ["init", "--quiet", "-b", branch, workspace]);
  await git(workspace, "config", "user.email", "test@example.com");
  await git(workspace, "config", "user.name", "Test");
  await writeFile(join(workspace, "basket.txt"), "total: 3\n");
  await git(workspace, "add", "-A");
  await git(workspace, "commit", "--quiet", "-m", "basket");
  // Neither is part of the attempt: one not committed, and a remote.
  await writeFile(join(workspace, "left-behind.txt"), "pass\n");
  await git(workspace, "remote", "add", "origin", "https://example.com/x.git");
  const environments: SandboxEnvironment[] = [];
  let closed = 0;
  const tester = createSandboxAttemptTester({
    sandbox: (environment) => {
      environments.push(environment);
      return {
        tag: "bind-mount",
        name: "host",
        env: {},
        create: () => Promise.reject(new Error("unused")),
      } as never;
    },
    workDir,
    proxy: { HTTPS_PROXY: "http://app:4000" },
    ...options,
    // A sandbox that runs on the host, in the copy itself.
    createSandbox: ((given: { cwd: string }) =>
      Promise.resolve({
        exec: async (
          command: string,
          { onLine }: { onLine: (line: string) => void },
        ) => {
          const { stdout, exitCode } = await exec("sh", ["-c", command], {
            cwd: given.cwd,
          })
            .then((done) => ({ ...done, exitCode: 0 }))
            .catch((error: unknown) => {
              const failed = error as { stdout?: string; code?: number };
              return {
                stdout: failed.stdout ?? "",
                exitCode: failed.code ?? 1,
              };
            });
          for (const line of stdout.trimEnd().split("\n")) {
            onLine(line);
          }
          return { stdout, stderr: "", exitCode };
        },
        close: () => {
          closed += 1;
          return Promise.resolve({});
        },
      })) as never,
  });
  const test = (
    testCommand: string,
    setupCommand = "",
    signal = new AbortController().signal,
  ) =>
    tester.test({
      floor: { id: "web-shop", setupCommand, testCommand },
      workspace,
      branch,
      signal,
    });
  return {
    test,
    environments,
    closed: () => closed,
    left: () => readdir(workDir),
  };
}

describe("testing an attempt", () => {
  it("runs setup then the tests on a copy of its commit alone, and deletes it", async () => {
    const { test, environments, closed, left } = await setUp();
    expect(
      await test(
        "cat setup.txt basket.txt; ls; git remote",
        "echo hi > setup.txt",
      ),
    ).toEqual({
      status: "ran",
      exitCode: 0,
      // No file it did not commit, and no remote.
      output: "hi\ntotal: 3\nbasket.txt\nsetup.txt\n",
    });
    expect(closed()).toBe(1);
    expect(await left()).toEqual([]);
    // No Gateway Key and no GitHub token.
    expect(JSON.stringify(environments)).not.toMatch(/aio_gk|gh[ps]_/);
  });

  it("gives the tests' exit code and output when they fail", async () => {
    const { test } = await setUp();
    expect(await test("echo '2 failing'; exit 3")).toEqual({
      status: "ran",
      exitCode: 3,
      output: "2 failing\n",
    });
  });

  it("says when they could not run: setup failed, or they took too long", async () => {
    const { test } = await setUp();
    expect(await test("true", "echo broken; exit 1")).toEqual({
      status: "could_not_run",
      output: "The Floor's setup command failed.\nbroken\n",
    });
    await rm(root ?? "", { recursive: true, force: true });
    const slow = await setUp({ timeoutMs: 50 });
    expect(await slow.test("sleep 1")).toMatchObject({
      status: "could_not_run",
      output: expect.stringContaining("took longer than") as string,
    });
    expect(slow.closed()).toBe(1);
  });

  it("stops when the work is stopped", async () => {
    const { test, left } = await setUp();
    const controller = new AbortController();
    const testing = test("sleep 1", "", controller.signal);
    setTimeout(() => {
      controller.abort(new Error("AI Office is stopping."));
    }, 200);
    await expect(testing).rejects.toThrow("stopping");
    expect(await left()).toEqual([]);
  });
});

describe("how many tests failed", () => {
  it.each([
    ["Vitest", "\u001b[2m      Tests \u001b[22m 2 failed | 40 passed (42)", 2],
    ["Jest", "Tests:       3 failed, 10 passed, 13 total", 3],
    ["pytest", "==== 4 failed, 10 passed in 1.23s ====", 4],
    ["Mocha", "  5 passing (3s)\n  2 failing\n", 2],
    ["Node", "# pass 10\n# fail 6", 6],
    ["Cargo", "test result: FAILED. 3 passed; 2 failed; 0 ignored;", 2],
    [
      "Go",
      "--- FAIL: TestAdd (0.00s)\n    --- FAIL: TestAdd/two\n--- FAIL: TestSize",
      2,
    ],
    [
      "a monorepo, package by package",
      "apps/web test:  Tests  1 failed | 2 passed (3)\npackages/db test:  Tests  2 failed (2)",
      3,
    ],
    ["one that does not say", "Segmentation fault", null],
    ["none", "", null],
  ])("reads %s's output", (_, output, expected) => {
    expect(failingTestsIn(output)).toBe(expected);
  });
});
