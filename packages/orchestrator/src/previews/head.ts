import { rm } from "node:fs/promises";

import type { GitHubApp, Repository } from "@ai-office/github";

import type { FloorRecord } from "../floors/store.ts";
import { runGit } from "../git/command.ts";
import { cloneRepository } from "../sandbox/clone.ts";
import {
  refuseAiAccountCredentials,
  type AiAccountCredentialCheck,
  type FloorSecretValue,
} from "../sandbox/environment.ts";
import { makeWorkDir } from "../sandbox/work-dir.ts";
import type { PreviewContainer, PreviewHost } from "./container.ts";
import { previewEnvironment } from "./environment.ts";

// Running a pull request's head as a Preview does (Seeing the change PRD,
// FR-257 to FR-263): cloned, given the Floor Secrets ticked for Preview and
// nothing else, started in a container of its own, and waited for. The
// Owner's Previews are run so, and what Exploratory QA uses (its PRD,
// FR-524).

export interface HeadRunOptions {
  readonly github: GitHubApp;
  /** The Floor's secrets, opened; only those ticked for Preview are used. */
  readonly floorSecrets?: (
    floorId: string,
  ) => Promise<readonly FloorSecretValue[]>;
  readonly isAiAccountCredential?: AiAccountCredentialCheck;
  /** Where clones are made: a directory of their own. */
  readonly workDir: string;
  /** Where a repository is cloned from; GitHub unless given. */
  readonly cloneUrl?: (repository: Repository) => string;
}

/** Waits, or until `signal` says to stop waiting. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/** Clones a pull request's head into `workspace`, exactly at `headSha`. */
export async function cloneHead(
  options: HeadRunOptions,
  head: {
    readonly floor: FloorRecord;
    readonly pullRequest: number;
    readonly branch: string;
    readonly headSha: string;
    readonly workspace: string;
    readonly signal: AbortSignal;
  },
): Promise<void> {
  const { workspace, headSha, signal } = head;
  const client = options.github.repository(head.floor.repository);
  await makeWorkDir(options.workDir);
  // Its token is its own, reads only, and is revoked before anything of
  // the branch runs: none is in the container (FR-263).
  const { token } = await client.readOnlyToken();
  try {
    const repository = await client.get();
    const clone = {
      url: options.cloneUrl?.(repository) ?? `${repository.htmlUrl}.git`,
      token,
      into: workspace,
      signal,
    };
    try {
      await cloneRepository({ ...clone, branch: head.branch });
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      // Merged meanwhile, its branch may be gone; GitHub keeps its head.
      try {
        await rm(workspace, { recursive: true, force: true });
        await cloneRepository({ ...clone, branch: head.floor.defaultBranch });
        await runGit(
          "fetch the pull request's head",
          [
            "fetch",
            "--quiet",
            "--no-tags",
            "origin",
            `refs/pull/${String(head.pullRequest)}/head`,
          ],
          { cwd: workspace, token, signal },
        );
      } catch {
        throw error;
      }
    }
  } finally {
    await client.revokeToken(token).catch(() => undefined);
  }
  // Exactly the head asked for, whatever was pushed meanwhile.
  await runGit(
    "check out the pull request's head",
    ["checkout", "--quiet", "--detach", headSha],
    { cwd: workspace, signal },
  );
}

/** Starts the app in `workspace` in a container of its own. */
export async function startHead(
  options: HeadRunOptions & { readonly host: PreviewHost },
  head: {
    readonly id: string;
    readonly floor: FloorRecord;
    readonly port: number;
    readonly workspace: string;
    readonly signal: AbortSignal;
  },
): Promise<PreviewContainer> {
  const { id, floor, port, workspace, signal } = head;
  const environment = previewEnvironment({
    port,
    secrets: (await options.floorSecrets?.(floor.id)) ?? [],
  });
  if (options.isAiAccountCredential !== undefined) {
    await refuseAiAccountCredentials(
      environment,
      options.isAiAccountCredential,
    );
  }
  signal.throwIfAborted();
  return options.host.start({
    id,
    workspace,
    setup: floor.setupCommand.trim(),
    command: floor.previewCommand.trim(),
    port,
    environment,
  });
}

/** Whether the app in a container answers HTTP on its port. */
const answers = (
  container: PreviewContainer,
  port: number,
  signal: AbortSignal,
): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = container.connect();
    const done = (answered: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stopped);
      socket.destroy();
      resolve(answered);
    };
    const stopped = () => {
      done(false);
    };
    signal.addEventListener("abort", stopped);
    const timer = setTimeout(() => {
      done(false);
    }, 10_000);
    socket.on("error", () => {
      done(false);
    });
    socket.on("close", () => {
      done(false);
    });
    socket.on("data", (chunk: Buffer) => {
      done(chunk.toString("latin1").startsWith("HTTP/"));
    });
    socket.write(
      `GET / HTTP/1.1\r\nHost: localhost:${String(port)}\r\nConnection: close\r\n\r\n`,
    );
  });

/**
 * Waits until the app answers. Throws, in words for the Owner, when it ends
 * first or takes too long; resolves early once `signal` aborts.
 */
export async function untilAnswers(
  container: PreviewContainer,
  options: {
    readonly port: number;
    readonly signal: AbortSignal;
    readonly startTimeoutMs: number;
    readonly probeMs: number;
  },
): Promise<void> {
  const { port, signal, startTimeoutMs, probeMs } = options;
  let ended: { readonly code: number | null } | undefined;
  const exit = container.exited.then((code) => {
    ended = { code };
  });
  const giveUpAt = Date.now() + startTimeoutMs;
  const exitText = () =>
    ended?.code === null || ended?.code === undefined
      ? "Its app ended before it answered."
      : `Its app ended with exit code ${String(ended.code)} before it answered.`;
  for (;;) {
    if (signal.aborted) {
      return;
    }
    if (ended !== undefined) {
      throw new Error(exitText());
    }
    if (await answers(container, port, signal)) {
      return;
    }
    if (Date.now() >= giveUpAt) {
      throw new Error(
        `Nothing answered on port ${String(port)} within ${String(Math.round(startTimeoutMs / 60_000))} minutes. The app must listen on 0.0.0.0, not only on localhost: the Preview's HOST and PORT say so.`,
      );
    }
    await Promise.race([pause(probeMs, signal), exit]);
  }
}
