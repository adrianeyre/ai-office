import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type { EventBus } from "@ai-office/events";
import type { GitHubApp, Repository } from "@ai-office/github";

import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { runGit } from "../git/command.ts";
import { createRounds } from "../rounds.ts";
import type { CodeMap } from "./code-map.ts";

// Keeps each Floor's Code Map up to date (Code Map PRD, FR-629, FR-630):
// after each merge to its default branch, whoever made it, the branch's
// new commit is mapped, parsing only the files that changed. AI Office is
// told of a merge by its own events and by webhooks; as those are optional,
// it also looks every 10 minutes. Once a day, what was mapped over 30 days
// ago goes, but for each default branch's latest. It works in the
// background, a Floor at a time, and nothing waits for it.

/** How long a map other than a default branch's latest is kept. */
export const keptDays = 30;
/** How long mapping one Floor may take; far longer than a review allows. */
export const refreshTimeoutMs = 10 * 60_000;
const dayMs = 24 * 60 * 60_000;

export interface CodeMapRefreshOptions {
  readonly codeMap: Pick<CodeMap, "map" | "latest" | "deleteBefore">;
  readonly floors: Pick<FloorStore, "list">;
  readonly github: Pick<GitHubApp, "repository">;
  readonly events: Pick<EventBus, "subscribe">;
  /** Where the temporary clones are made, one directory each. */
  readonly workDir: string;
  /** Where to clone a repository from; its GitHub page plus `.git`. */
  readonly cloneUrl?: (repository: Repository) => string;
  readonly intervalMs?: number;
  readonly now?: () => Date;
  /** Told when a Floor could not be mapped; its next commit is tried. */
  readonly onError?: (error: unknown, floorId?: string) => void;
}

export interface CodeMapRefresh {
  start(): void;
  stop(): Promise<void>;
  /** A default branch may have changed: looks now. */
  changed(): void;
  /** Looks at every Floor once, now: what `start` does every round. */
  round(): Promise<void>;
}

export function createCodeMapRefresh(
  options: CodeMapRefreshOptions,
): CodeMapRefresh {
  const { codeMap } = options;
  const now = options.now ?? (() => new Date());
  const stopping = new AbortController();
  /** The commit each Floor could not be mapped at: not tried again. */
  const failed = new Map<string, string>();
  let purgedAt = 0;
  let unsubscribe: (() => void) | undefined;

  const refresh = async (floor: FloorRecord): Promise<void> => {
    const client = options.github.repository(floor.repository);
    const head = (await client.getBranch(floor.defaultBranch))?.sha;
    if (
      head === undefined ||
      failed.get(floor.id) === head ||
      (await codeMap.latest(floor.id)) === head
    ) {
      return;
    }
    const timeout = AbortSignal.timeout(refreshTimeoutMs);
    const signal = AbortSignal.any([stopping.signal, timeout]);
    await mkdir(options.workDir, { recursive: true });
    const clone = await mkdtemp(join(options.workDir, "clone-"));
    try {
      const repository = await client.get();
      const { token } = await client.readOnlyToken();
      try {
        await runGit(
          "make a repository to map",
          ["init", "--quiet", "--bare"],
          { cwd: clone, signal },
        );
        await runGit(
          "clone the default branch",
          [
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-auto-gc",
            "--no-recurse-submodules",
            "--depth",
            "1",
            options.cloneUrl?.(repository) ?? `${repository.htmlUrl}.git`,
            head,
          ],
          { cwd: clone, token, signal },
        );
      } finally {
        await client.revokeToken(token).catch(() => undefined);
      }
      await codeMap
        .map(
          { floorId: floor.id, clone, commit: head, signal },
          { isDefault: true },
        )
        .catch((error: unknown) => {
          // This commit would fail again; a stop or a slow day may not.
          if (!signal.aborted) {
            failed.set(floor.id, head);
          }
          throw error;
        });
    } finally {
      await rm(clone, { recursive: true, force: true, maxRetries: 5 }).catch(
        () => undefined,
      );
    }
  };

  const round = async (): Promise<void> => {
    for (const floor of await options.floors.list()) {
      if (stopping.signal.aborted) {
        return;
      }
      if (floor.archivedAt === null) {
        await refresh(floor).catch((error: unknown) => {
          if (!stopping.signal.aborted) {
            options.onError?.(error, floor.id);
          }
        });
      }
    }
    const at = now().getTime();
    if (at - purgedAt >= dayMs) {
      await codeMap.deleteBefore(new Date(at - keptDays * dayMs));
      purgedAt = at;
    }
  };

  const rounds = createRounds({
    run: () =>
      round().catch((error: unknown) => {
        options.onError?.(error);
      }),
    intervalMs: () => Promise.resolve(options.intervalMs ?? 10 * 60_000),
  });
  const changed = (): void => {
    void rounds.trigger();
  };
  return {
    start() {
      unsubscribe = options.events.subscribe(({ event }) => {
        if (event.type === "pull_request.merged") {
          changed();
        }
      });
      rounds.start({ now: true });
    },
    async stop() {
      unsubscribe?.();
      stopping.abort();
      await rounds.stop();
    },
    changed,
    round,
  };
}
