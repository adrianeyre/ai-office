import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";

import type { SandboxProvider } from "@ai-hero/sandcastle";

// Runs a Floor's setup and test commands on a copy of its repository, in a
// sealed sandbox of its own (Coder Trials PRD, FR-464, FR-470, FR-471): no
// Agent, no credential and nothing to reach but package registries. A test
// that fails and a sandbox that breaks are told apart: each command's exit
// status is printed by the sandbox's own shell, so none at all means that
// the sandbox went before the command ended.

/**
 * `failed` when the tests say so, or never end; `setup_failed` when they
 * could not be started; `broke` when the sandbox did, which says nothing of
 * the code.
 */
export type TestOutcome = "passed" | "failed" | "setup_failed" | "broke";

export interface TestRun {
  readonly outcome: TestOutcome;
  /** The end of what the commands printed; or why the sandbox broke. */
  readonly output: string;
}

export interface TestRunner {
  /** Deletes `directory` afterwards. */
  run(options: {
    readonly directory: string;
    readonly setupCommand: string;
    readonly testCommand: string;
    readonly signal: AbortSignal;
  }): Promise<TestRun>;
}

export interface TestRunnerOptions {
  /** A sealed sandbox, given no environment. */
  readonly sandbox: () => SandboxProvider;
  /** How long the tests may take, and their setup. */
  readonly timeoutMs?: number;
}

/** The most output that is kept. */
export const maxTestOutput = 60_000;

const sandboxPath = "/home/agent/workspace";

interface Exec {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

interface Handle {
  readonly worktreePath: string;
  exec(
    command: string,
    options?: { onLine?: (line: string) => void; cwd?: string },
  ): Promise<Exec>;
  close(): Promise<void>;
}

/** Sandcastle's bind-mount provider, started without an Agent. */
const start = (provider: SandboxProvider, directory: string) =>
  (
    provider as unknown as {
      create(options: {
        worktreePath: string;
        hostRepoPath: string;
        mounts: { hostPath: string; sandboxPath: string }[];
        env: Record<string, string>;
      }): Promise<Handle>;
    }
  ).create({
    worktreePath: directory,
    hostRepoPath: directory,
    mounts: [{ hostPath: directory, sandboxPath }],
    env: {},
  });

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function createTestRunner(options: TestRunnerOptions): TestRunner {
  return {
    async run({ directory, setupCommand, testCommand, signal }) {
      let printed = "";
      const onLine = (line: string) => {
        printed = `${printed}${line}\n`.slice(-maxTestOutput);
      };
      let handle: Handle | undefined;
      const timeout = AbortSignal.timeout(options.timeoutMs ?? 30 * 60_000);
      const over = AbortSignal.any([signal, timeout]);
      let ended = (): void => undefined;
      const ending = new Promise<"over">((resolve) => {
        ended = () => {
          resolve("over");
        };
        over.addEventListener("abort", ended, { once: true });
        if (over.aborted) {
          ended();
        }
      });
      /** Its exit status; undefined when the sandbox went first. */
      const step = async (
        sandbox: Handle,
        command: string,
      ): Promise<number | undefined | "over"> => {
        const mark = `ai-office-${randomUUID()}`;
        let status: number | undefined;
        const running = sandbox
          .exec(
            `sh -c ${quote(command)} 2>&1; printf '\\n%s %s\\n' ${mark} "$?"`,
            {
              cwd: sandbox.worktreePath,
              onLine: (line) => {
                if (line.startsWith(`${mark} `)) {
                  status = Number(line.slice(mark.length + 1));
                } else {
                  onLine(line);
                }
              },
            },
          )
          .then(
            // Killed for want of memory: the sandbox's limit, not a result.
            () => (status === 137 ? undefined : status),
            (error: unknown) => {
              onLine(messageOf(error));
              return undefined;
            },
          );
        return Promise.race([running, ending]);
      };
      const answer = (outcome: TestOutcome, last = ""): TestRun => ({
        outcome,
        output: `${printed}${last}`.trim(),
      });
      try {
        signal.throwIfAborted();
        try {
          handle = await start(options.sandbox(), directory);
        } catch (error) {
          return answer("broke", messageOf(error));
        }
        for (const [command, failed] of [
          [setupCommand.trim(), "setup_failed"],
          [testCommand.trim(), "failed"],
        ] as const) {
          if (command === "") {
            continue;
          }
          const status = await step(handle, command);
          signal.throwIfAborted();
          if (status === "over") {
            return answer(failed, "The command did not end in time.");
          }
          if (status === undefined) {
            return answer("broke", "The sandbox ended before the command did.");
          }
          if (status !== 0) {
            return answer(failed, `The command ended with ${String(status)}.`);
          }
        }
        return answer("passed");
      } finally {
        over.removeEventListener("abort", ended);
        await handle?.close().catch(() => undefined);
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
