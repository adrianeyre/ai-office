import type { SandboxProvider } from "@ai-hero/sandcastle";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestRunner, type TestRunnerOptions } from "./run-tests.ts";

// Telling a test that fails from a sandbox that breaks (Coder Trials PRD,
// FR-471), with commands run by this machine's shell.

let directory = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "ai-office-trials-test-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** A sandbox that is this machine; `killed` goes as a command starts. */
const sandbox = (killed = false) => {
  const seen = { environments: [] as unknown[], closed: 0 };
  const provider = {
    create: (options: { worktreePath: string; env: unknown }) => {
      seen.environments.push(options.env);
      return Promise.resolve({
        worktreePath: options.worktreePath,
        exec: (
          command: string,
          { onLine, cwd }: { onLine?: (line: string) => void; cwd?: string },
        ) =>
          killed
            ? Promise.reject(new Error("No such container"))
            : new Promise((resolve) => {
                const child = spawn("sh", ["-c", command], { cwd });
                createInterface({ input: child.stdout }).on("line", (line) =>
                  onLine?.(line),
                );
                child.on("close", (exitCode) => {
                  resolve({ stdout: "", stderr: "", exitCode });
                });
              }),
        close: () => {
          seen.closed += 1;
          return Promise.resolve();
        },
      });
    },
  } as unknown as SandboxProvider;
  return { provider, seen };
};

const run = (
  setupCommand: string,
  testCommand: string,
  options: Partial<TestRunnerOptions> = {},
  signal = new AbortController().signal,
) => {
  // Deleted by the run before, if any.
  mkdirSync(directory, { recursive: true });
  return createTestRunner({
    sandbox: () => sandbox().provider,
    ...options,
  }).run({
    directory,
    setupCommand,
    testCommand,
    signal,
  });
};

describe("the tests of a copy", () => {
  it("pass when both commands do, in the copy, which is then deleted", async () => {
    await writeFile(join(directory, "part.txt"), "it's here\n");
    const { provider, seen } = sandbox();
    expect(
      await run("echo 'set up' >&2", "cat part.txt", {
        sandbox: () => provider,
      }),
    ).toEqual({ outcome: "passed", output: "set up\n\nit's here" });
    expect(seen).toEqual({ environments: [{}], closed: 1 });
    expect(existsSync(directory)).toBe(false);
  });

  it("fail by their own status, and a setup's failure is told apart", async () => {
    const failed = await run("", "echo wrong; exit 3");
    expect(failed.outcome).toBe("failed");
    expect(failed.output).toContain("wrong");
    expect(failed.output).toContain("The command ended with 3.");
    expect((await run("exit 1", "echo never")).outcome).toBe("setup_failed");
  });

  it("fail when they never end", async () => {
    expect(await run("", "sleep 5", { timeoutMs: 300 })).toMatchObject({
      outcome: "failed",
      output: "The command did not end in time.",
    });
  });

  it("break, saying nothing of the code, when the sandbox goes, is short of memory or never starts", async () => {
    expect(
      (await run("", "true", { sandbox: () => sandbox(true).provider }))
        .outcome,
    ).toBe("broke");
    expect((await run("", "exit 137")).outcome).toBe("broke");
    expect(
      await run("", "true", {
        sandbox: () => {
          throw new Error("Docker is not running");
        },
      }),
    ).toEqual({ outcome: "broke", output: "Docker is not running" });
  });

  it("cannot say they passed by printing a status of their own", async () => {
    expect((await run("", "echo 'ai-office-1 0'; exit 1")).outcome).toBe(
      "failed",
    );
  });

  it("end when the trial is stopped", async () => {
    const stop = new AbortController();
    setTimeout(() => {
      stop.abort(new Error("Stopped"));
    }, 100);
    await expect(run("", "sleep 5", {}, stop.signal)).rejects.toThrow(
      "Stopped",
    );
  });
});
