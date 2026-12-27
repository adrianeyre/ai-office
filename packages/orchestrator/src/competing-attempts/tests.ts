import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { AgentTool } from "@ai-office/shared";
import {
  createSandbox as sandcastleCreateSandbox,
  type SandboxProvider,
} from "@ai-hero/sandcastle";

import { runGit } from "../git/command.ts";
import {
  allowListed,
  floorSecretEnvironment,
  sandboxEnvironment,
  type FloorSecretValue,
  type ModelEnvironment,
  type SandboxEnvironment,
} from "../sandbox/environment.ts";

// Testing one of an issue's Competing Attempts (its PRD, FR-640): the
// Floor's setup and test commands, in a fresh sandbox on a copy of the
// attempt's branch. The copy is fetched into a repository of AI Office's
// own, so nothing the attempt left in its clone (its Git configuration,
// hooks, or files it did not commit) is there. The sandbox has no Gateway
// Key, no GitHub token and no Git remote, and goes with the copy
// afterwards.

/** What testing an attempt gave. */
export type AttemptTests =
  | {
      readonly status: "ran";
      readonly exitCode: number;
      readonly output: string;
    }
  | { readonly status: "could_not_run"; readonly output: string };

export interface AttemptTester {
  /** Rejects only when `signal` is aborted. */
  test(input: {
    readonly floor: {
      readonly id: string;
      readonly setupCommand: string;
      readonly testCommand: string;
    };
    /** The attempt's clone on the host, and the branch it committed to. */
    readonly workspace: string;
    readonly branch: string;
    /** Told each line of output, so the work shows progress. */
    readonly onLine?: (line: string) => void;
    readonly signal: AbortSignal;
  }): Promise<AttemptTests>;
}

export interface SandboxAttemptTesterOptions {
  readonly sandbox: (
    environment: SandboxEnvironment,
    tool: AgentTool,
  ) => SandboxProvider;
  readonly workDir: string;
  /** How the sandbox reaches the package registries (`proxyEnvironment`). */
  readonly proxy?: ModelEnvironment;
  /** The Floor's Secrets: tests get those ticked for the work Stage. */
  readonly floorSecrets?: (
    floorId: string,
  ) => Promise<readonly FloorSecretValue[]>;
  /** How long setup and the tests may take together; 45 minutes by default. */
  readonly timeoutMs?: number;
  readonly createSandbox?: typeof sandcastleCreateSandbox;
}

/** The most of a run's output that is read; its end, which has the totals. */
const maxOutput = 200_000;
const tail = (text: string): string =>
  text.length <= maxOutput ? text : text.slice(-maxOutput);

export function createSandboxAttemptTester(
  options: SandboxAttemptTesterOptions,
): AttemptTester {
  const create = options.createSandbox ?? sandcastleCreateSandbox;
  const timeoutMs = options.timeoutMs ?? 45 * 60 * 1000;
  return {
    async test({ floor, workspace, branch, onLine, signal }) {
      const id = `attempt-${randomUUID()}`;
      const copy = join(options.workDir, id);
      const git = (step: string, args: readonly string[]) =>
        runGit(step, args, { cwd: copy, signal });
      try {
        await mkdir(copy, { recursive: true });
        await git("make a copy to test", ["init", "--quiet"]);
        await git("copy the attempt", [
          "fetch",
          "--quiet",
          "--no-tags",
          workspace,
          `+refs/heads/${branch}:refs/heads/${branch}`,
        ]);
        const head = await git("read the attempt", [
          "rev-parse",
          "--verify",
          `refs/heads/${branch}^{commit}`,
        ]);
        await git("check out the attempt", [
          "checkout",
          "--quiet",
          "--detach",
          head,
        ]);
        await rm(join(copy, ".sandcastle", ".env"), { force: true });
        const secrets = floorSecretEnvironment(
          (await options.floorSecrets?.(floor.id)) ?? [],
          { stage: "work", role: "coder" },
        );
        const sandbox = await create({
          branch: `ai-office/${id}`,
          baseBranch: head,
          sandbox: allowListed(
            options.sandbox(
              sandboxEnvironment({
                githubToken: "",
                model: options.proxy ?? {},
                floorSecrets: secrets,
              }),
              "Claude Code",
            ),
            Object.keys(secrets),
          ),
          cwd: copy,
        });
        let stopWaiting = (): void => undefined;
        try {
          const stopped = new Promise<AttemptTests>((resolve, reject) => {
            const timer = setTimeout(() => {
              resolve({
                status: "could_not_run",
                output: `The tests took longer than ${String(Math.round(timeoutMs / 60_000))} minutes.`,
              });
            }, timeoutMs);
            const abort = () => {
              reject(signal.reason as Error);
            };
            signal.addEventListener("abort", abort, { once: true });
            stopWaiting = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", abort);
            };
            if (signal.aborted) {
              abort();
            }
          });
          const run = async (command: string) => {
            let printed = "";
            const { stdout, stderr, exitCode } = await sandbox.exec(
              `( ${command}\n) 2>&1`,
              {
                onLine: (line) => {
                  printed = tail(`${printed}${line}\n`);
                  onLine?.(line);
                },
              },
            );
            // Not every sandbox gives its output line by line.
            return {
              exitCode,
              output: printed === "" ? tail(`${stdout}${stderr}`) : printed,
            };
          };
          const tested = async (): Promise<AttemptTests> => {
            if (floor.setupCommand.trim() !== "") {
              const setup = await run(floor.setupCommand);
              if (setup.exitCode !== 0) {
                return {
                  status: "could_not_run",
                  output: `The Floor's setup command failed.\n${setup.output}`,
                };
              }
            }
            return { status: "ran", ...(await run(floor.testCommand)) };
          };
          const running = tested();
          // Its sandbox closing ends it: what it says then is not wanted.
          running.catch(() => undefined);
          return await Promise.race([running, stopped]);
        } finally {
          stopWaiting();
          await sandbox.close().catch(() => undefined);
        }
      } catch (error) {
        signal.throwIfAborted();
        return {
          status: "could_not_run",
          output: `The tests could not be run: ${error instanceof Error ? error.message : String(error)}`,
        };
      } finally {
        await rm(copy, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}

/** Terminal colours and the like, which test runners print around counts. */
// eslint-disable-next-line no-control-regex -- escape codes start with one
const escapeCodes = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** How test runners say how many tests failed, on a line of its own. */
const totals: readonly RegExp[] = [
  // Vitest and Jest: "Tests  2 failed | 40 passed", "Tests: 2 failed, 3 total".
  /^\s*Tests:?\s+(\d+) failed\b/,
  // pytest: "=== 2 failed, 10 passed in 1.2s ===".
  /^=+ (\d+) failed\b.*=+\s*$/,
  // Mocha and Playwright: "  2 failing", "  2 failed".
  /^\s*(\d+) fail(?:ing|ed)\s*$/,
  // Node's test runner and TAP: "# fail 2", "ℹ fail 2".
  /^\s*[#ℹ] fail (\d+)\s*$/,
  // Cargo: "test result: FAILED. 3 passed; 2 failed; …".
  /^test result: \w+\. \d+ passed; (\d+) failed;/,
];

/**
 * How many tests an attempt's output says failed, added up over the runs it
 * holds (such as one for each package); null when it does not say.
 */
export function failingTestsIn(output: string): number | null {
  const lines = output.replaceAll(escapeCodes, "").split(/\r?\n/);
  for (const total of totals) {
    const found = lines.flatMap((line) => {
      // pnpm and turbo put the package before each line.
      const count = (total.exec(line) ??
        total.exec(line.replace(/^[^\s:]+(?: \w+)?: /, "")))?.[1];
      return count === undefined ? [] : [Number(count)];
    });
    const failed = found.reduce((sum, count) => sum + count, 0);
    if (failed > 0) {
      return failed;
    }
  }
  // Go names each one that failed, with the tests inside it indented.
  const named = lines.filter((line) => line.startsWith("--- FAIL: ")).length;
  return named > 0 ? named : null;
}
