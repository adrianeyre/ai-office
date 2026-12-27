import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type {
  GitHubApp,
  InstallationToken,
  Repository,
} from "@ai-office/github";
import {
  createSandbox as sandcastleCreateSandbox,
  type SandboxProvider,
} from "@ai-hero/sandcastle";

import { runGit } from "../git/command.ts";
import { cloneRepository } from "./clone.ts";
import {
  allowListed,
  sandboxEnvironment,
  type SandboxEnvironment,
} from "./environment.ts";

// Throwaway copies (ADR 0021): a clone of one commit in a sandbox of its
// own, for plain code to run something in: a Proof, the tests with a
// Planted Break in place (Test Strength PRD, FR-417), or a build to measure
// (Regression Budgets PRD, FR-536). The clone is made with a read-only
// token that is revoked once the copy closes; the sandbox has no GitHub
// token, no Git remote and no Floor Secret, and the network rules of any
// other. The clone is deleted afterwards, so nothing done in it can reach
// a branch.

/** What a command in a copy came to. */
export type CopyRun =
  | {
      readonly status: "ran";
      readonly exitCode: number;
      readonly output: string;
    }
  | { readonly status: "timed_out"; readonly output: string };

export interface ThrowawayCopy {
  /** Where the copy is on the host. */
  readonly path: string;
  /**
   * Runs a shell command at the top of the repository, with its errors
   * among its output, and stops it once `timeoutMs` is up.
   */
  run(
    command: string,
    options: { readonly timeoutMs: number; readonly stdin?: string },
  ): Promise<CopyRun>;
  /** Writes a file of the repository, from inside the sandbox. */
  write(path: string, content: string): Promise<void>;
  /** Deletes the copy. */
  close(): Promise<void>;
}

/** A copy could not be made. */
export class NoCopyError extends Error {
  constructor(error: unknown) {
    super(
      `No copy could be made: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
    this.name = "NoCopyError";
  }
}

export interface OpenCopyInput {
  readonly repository: string;
  /** A branch that has the commit. */
  readonly branch: string;
  readonly sha: string;
  /** What it is for, in the names of its folder and its own branch. */
  readonly purpose: string;
  readonly signal: AbortSignal;
}

/** Makes throwaway copies; rejects with a `NoCopyError` when it cannot. */
export interface ThrowawayCopies {
  open(input: OpenCopyInput): Promise<ThrowawayCopy>;
}

export interface ThrowawayCopiesOptions {
  readonly github: GitHubApp;
  /** The Sandcastle provider: Docker, with the coder's image, in production. */
  readonly sandbox: (environment: SandboxEnvironment) => SandboxProvider;
  /** Where the copies are made, one directory each. */
  readonly workDir: string;
  /** Where to clone a repository from; its GitHub page plus `.git`. */
  readonly cloneUrl?: (repository: Repository) => string;
  /** Sandcastle's `createSandbox`, or a test's. */
  readonly createSandbox?: typeof sandcastleCreateSandbox;
}

/** Text as one word of a shell command. */
export const shellWord = (text: string): string =>
  `'${text.replaceAll("'", `'\\''`)}'`;

/** How long past its limit a command has to stop, before it is given up. */
const graceMs = 15_000;

/**
 * A command that is stopped, with all it started, after so many seconds:
 * `timeout` runs it in a process group of its own, so the next command
 * never runs beside one that hangs.
 */
const limited = (command: string, timeoutMs: number): string =>
  `timeout -k 5 ${String(Math.max(1, Math.ceil(timeoutMs / 1000)))} sh -c ${shellWord(command)} 2>&1`;

/** The exit codes of `timeout` for a command it stopped, or killed. */
const stoppedCodes = new Set([124, 137]);

export function createThrowawayCopies(
  options: ThrowawayCopiesOptions,
): ThrowawayCopies {
  const create = options.createSandbox ?? sandcastleCreateSandbox;
  return {
    async open({ repository: name, branch, sha, purpose, signal }) {
      const id = `${purpose}-${randomUUID()}`;
      const copy = join(options.workDir, id);
      const client = options.github.repository(name);
      let token: InstallationToken | undefined;
      const tidy = async (): Promise<void> => {
        await rm(copy, { recursive: true, force: true }).catch(() => undefined);
        if (token !== undefined) {
          await client.revokeToken(token.token).catch(() => undefined);
          token = undefined;
        }
      };
      try {
        const [repository, minted] = await Promise.all([
          client.get(),
          client.readOnlyToken(),
        ]);
        token = minted;
        await mkdir(options.workDir, { recursive: true });
        await cloneRepository({
          url: options.cloneUrl?.(repository) ?? `${repository.htmlUrl}.git`,
          token: minted.token,
          branch,
          into: copy,
          signal,
        });
        await runGit(
          "check out the commit",
          ["checkout", "--quiet", "--detach", sha],
          { cwd: copy, signal },
        );
        // The copy has no way back to GitHub: nothing can be pushed.
        await runGit("forget the remote", ["remote", "remove", "origin"], {
          cwd: copy,
          signal,
        });
        await rm(join(copy, ".sandcastle", ".env"), { force: true });
      } catch (error) {
        await tidy();
        throw new NoCopyError(error);
      }
      const sandbox = await create({
        branch: `ai-office/${id}`,
        baseBranch: sha,
        sandbox: allowListed(
          options.sandbox(sandboxEnvironment({ githubToken: "", model: {} })),
        ),
        cwd: copy,
      }).catch(async (error: unknown) => {
        await tidy();
        throw new NoCopyError(error);
      });

      const run: ThrowawayCopy["run"] = async (
        command,
        { timeoutMs, stdin },
      ) => {
        signal.throwIfAborted();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stop: (() => void) | undefined;
        // The sandbox itself may hang, or AI Office be stopping.
        const givenUp = new Promise<CopyRun>((resolve, reject) => {
          timer = setTimeout(() => {
            resolve({ status: "timed_out", output: "" });
          }, timeoutMs + graceMs);
          stop = () => {
            reject(signal.reason as Error);
          };
          signal.addEventListener("abort", stop, { once: true });
        });
        try {
          return await Promise.race([
            sandbox
              .exec(
                limited(command, timeoutMs),
                stdin === undefined ? {} : { stdin },
              )
              .then(({ stdout, stderr, exitCode }): CopyRun =>
                stoppedCodes.has(exitCode)
                  ? { status: "timed_out", output: `${stdout}${stderr}` }
                  : {
                      status: "ran",
                      exitCode,
                      output: `${stdout}${stderr}`,
                    },
              ),
            givenUp,
          ]);
        } finally {
          clearTimeout(timer);
          if (stop !== undefined) {
            signal.removeEventListener("abort", stop);
          }
        }
      };

      return {
        path: sandbox.worktreePath,
        run,
        async write(path, content) {
          if (path.startsWith("/") || path.split("/").includes("..")) {
            throw new Error(`${path} is outside the repository.`);
          }
          const file = shellWord(`./${path}`);
          const written = await run(
            `mkdir -p "$(dirname ${file})" && cat > ${file}`,
            { timeoutMs: 60_000, stdin: content },
          );
          if (written.status !== "ran" || written.exitCode !== 0) {
            throw new Error(`${path} could not be written in the copy.`);
          }
        },
        async close() {
          await sandbox.close().catch(() => undefined);
          await tidy();
        },
      };
    },
  };
}
