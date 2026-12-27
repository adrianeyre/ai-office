import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type {
  GitHubApp,
  InstallationToken,
  Repository,
} from "@ai-office/github";
import { maxCampaignPlaces } from "@ai-office/shared";

import { runGit } from "../git/command.ts";

// Finding a Campaign's Places (Migration Campaigns PRD, FR-662, FR-663):
// the files with a match for its pattern at the default branch's latest
// commit. It is `git grep` over a temporary, bare, shallow clone, made with
// a read-only token of its own that is revoked afterwards, as Dependent
// Code's is: nothing is checked out, and nothing the repository names is
// run. The pattern is given after `-e` and each glob after `:(top,glob)`,
// so neither is ever read as an option; and the search is stopped when it
// takes too long, or refused when its repeats would take a great deal of
// memory to compile.

/** How long the clone, then the search, may take. */
export const placeCloneTimeoutMs = 120_000;
export const placeSearchTimeoutMs = 20_000;
/** The most times a pattern's bounded repeats come to together. */
const maxRepeats = 1000;

/** Why the Places could not be found, for the Owner. */
export class PlaceSearchError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PlaceSearchError";
  }
}

export interface PlaceSearchRequest {
  /** `owner/name` on GitHub. */
  readonly repository: string;
  readonly branch: string;
  /** An extended regular expression. */
  readonly pattern: string;
  /** Which files; `!` in front leaves out. */
  readonly globs: readonly string[];
  readonly signal: AbortSignal;
}

export interface PlaceSearch {
  /** The files that match, in order; rejects with a `PlaceSearchError`. */
  find(request: PlaceSearchRequest): Promise<readonly string[]>;
}

/** What a pattern's `{n,m}` come to when one is within another. */
export const repeatsOf = (pattern: string): number =>
  [...pattern.matchAll(/\{(\d*)(?:,(\d*))?\}/g)].reduce(
    (product, [, least = "", most = ""]) =>
      product * Math.max(1, Number(least), Number(most)),
    1,
  );

/** The globs as Git's pathspecs. */
const pathspecs = (globs: readonly string[]): string[] => {
  const within = globs.filter((glob) => !glob.startsWith("!"));
  const without = globs.filter((glob) => glob.startsWith("!"));
  return [
    ...(within.length === 0 ? [":(top,glob)**"] : []),
    ...within.map((glob) => `:(top,glob)${glob}`),
    ...without.map((glob) => `:(top,exclude,glob)${glob.slice(1)}`),
  ];
};

export function createPlaceSearch(options: {
  readonly github: GitHubApp;
  /** Where the temporary clones are made, one directory each. */
  readonly workDir: string;
  /** Where to clone a repository from; its GitHub page plus `.git`. */
  readonly cloneUrl?: (repository: Repository) => string;
  readonly cloneTimeoutMs?: number;
  readonly searchTimeoutMs?: number;
}): PlaceSearch {
  const cloneTimeoutMs = options.cloneTimeoutMs ?? placeCloneTimeoutMs;
  const searchTimeoutMs = options.searchTimeoutMs ?? placeSearchTimeoutMs;
  return {
    async find(request) {
      if (repeatsOf(request.pattern) > maxRepeats) {
        throw new PlaceSearchError(
          `The pattern's repeats, such as {1,${String(maxRepeats)}}, come to more than ${String(maxRepeats)} together. Use + or * instead.`,
        );
      }
      const client = options.github.repository(request.repository);
      const cloning = AbortSignal.timeout(cloneTimeoutMs);
      let minted: InstallationToken | undefined;
      let clone: string | undefined;
      try {
        const [repository, head] = await Promise.all([
          client.get(),
          client.getBranch(request.branch),
        ]);
        if (head === undefined || !/^[0-9a-f]{40,64}$/.test(head.sha)) {
          throw new PlaceSearchError(
            `${request.repository} has no ${request.branch} branch.`,
          );
        }
        minted = await client.readOnlyToken();
        await mkdir(options.workDir, { recursive: true });
        clone = await mkdtemp(join(options.workDir, "clone-"));
        const signal = AbortSignal.any([request.signal, cloning]);
        await runGit(
          "make a repository to search in",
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
            head.sha,
          ],
          { cwd: clone, token: minted.token, signal },
        );
        const searching = AbortSignal.timeout(searchTimeoutMs);
        const output = await runGit(
          "search with that pattern",
          [
            "--no-pager",
            "grep",
            "--name-only",
            "--null",
            "--full-name",
            "--no-color",
            "--no-textconv",
            "--no-recurse-submodules",
            "-I",
            "--extended-regexp",
            "-e",
            request.pattern,
            head.sha,
            "--",
            ...pathspecs(request.globs),
          ],
          {
            cwd: clone,
            signal: AbortSignal.any([request.signal, searching]),
          },
        ).catch((error: unknown) => {
          // Git exits 1 when it finds nothing.
          if ((error as { cause?: { code?: unknown } }).cause?.code === 1) {
            return "";
          }
          request.signal.throwIfAborted();
          throw new PlaceSearchError(
            searching.aborted
              ? `The search took longer than ${String(searchTimeoutMs / 1000)} seconds. Use a simpler pattern, or fewer files.`
              : `${error instanceof Error ? error.message : String(error)}.`,
            { cause: error },
          );
        });
        const prefix = `${head.sha}:`;
        const paths = [
          ...new Set(
            output
              .split("\0")
              .filter((path) => path !== "")
              .map((path) =>
                path.startsWith(prefix) ? path.slice(prefix.length) : path,
              ),
          ),
        ].sort((a, b) => (a < b ? -1 : 1));
        if (paths.length > maxCampaignPlaces) {
          throw new PlaceSearchError(
            `${paths.length.toLocaleString("en-GB")} files match, more than the ${maxCampaignPlaces.toLocaleString("en-GB")} one Campaign takes. Narrow the pattern or the file globs.`,
          );
        }
        return paths;
      } catch (error) {
        request.signal.throwIfAborted();
        if (error instanceof PlaceSearchError) {
          throw error;
        }
        throw new PlaceSearchError(
          cloning.aborted
            ? `Cloning ${request.repository} took longer than ${String(cloneTimeoutMs / 1000)} seconds.`
            : `${request.repository} could not be searched: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      } finally {
        if (clone !== undefined) {
          // Git, just stopped, may still be writing there.
          await rm(clone, {
            recursive: true,
            force: true,
            maxRetries: 5,
          }).catch(() => undefined);
        }
        if (minted !== undefined) {
          await client.revokeToken(minted.token).catch(() => undefined);
        }
      }
    },
  };
}
