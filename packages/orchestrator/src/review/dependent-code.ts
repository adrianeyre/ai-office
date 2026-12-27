import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type {
  GitHubApp,
  InstallationToken,
  PullRequestFile,
  Repository,
} from "@ai-office/github";

import { runGit } from "../git/command.ts";
import { testPath } from "../test-strength/paths.ts";
import { changedNames, type ChangedName } from "./dependent-names.ts";

// Dependent Code (PRD FR-196 to FR-201): lines elsewhere in the repository
// that use a name a pull request changes or removes, found once a review
// round for all its reviewers, so they can judge what the change may
// break. The names come from the diff (`dependent-names.ts`).
//
// The search is `git grep` over a temporary, bare, shallow clone of the
// pull request's head commit, made with a read-only token of its own that
// is revoked afterwards, when the clone is deleted. It reads the commit's
// objects: no file is ever checked out, so a symbolic link is never
// followed and no `.gitattributes` applies, and nothing the repository
// names is run (`runGit`). The names are given to Git on its standard
// input, as fixed text to match as whole words, so none is read as an
// option or a pattern.
//
// Git is asked twice. First for each match alone, without its line, which
// counts a common name's thousands of matches cheaply. Then for the lines
// of the names with few enough to show, with the function each is in. Each
// time it is given the names a few at a time, as Git looks for every name
// again after each match, so many at once take it far longer.

/** How long the clone and the search have together. */
export const dependentCodeTimeoutMs = 60_000;
/** A name with more matches than this shows only how many. */
export const maxNameMatches = 50;
/** The most lines a name shows. */
export const maxNameLines = 10;
/** The most of a line that is shown. */
export const maxLineCharacters = 200;
/** The most shown of the function a line is in. */
const maxWithinCharacters = 100;
/** How many names one `git grep` looks for, and how many run at once. */
const namesAtOnce = 16;
const searchesAtOnce = 4;
/** The longest revoking the clone's token holds a round up. */
const revokeMs = 5_000;

/** A line that uses a name. */
export interface DependentLine {
  readonly path: string;
  readonly line: number;
  /** The line, trimmed and cut. */
  readonly text: string;
  /** The first line of the function (or class) it is in, if Git can tell. */
  readonly within?: string;
}

/** A name searched for, and what uses it. */
export interface DependentName extends ChangedName {
  /** How many lines use it. */
  readonly matches: number;
  /** Those to show, the most telling first; none when it has too many. */
  readonly lines: readonly DependentLine[];
}

/** What a round's search came to. */
export type DependentCode =
  | {
      readonly status: "searched";
      /** Every name searched for, in the order to show them. */
      readonly names: readonly DependentName[];
      /**
       * How many other files use any of them, for the Risk Score (its PRD,
       * FR-426); none when absent.
       */
      readonly files?: number;
    }
  | {
      readonly status: "failed" | "timed_out";
      /** The names it was to search for. */
      readonly names: readonly ChangedName[];
      readonly reason: string;
    };

export interface DependentCodeRequest {
  /** `owner/name` on GitHub. */
  readonly repository: string;
  /** The pull request's head commit. */
  readonly headSha: string;
  /** The changes the names come from. */
  readonly files: readonly Pick<PullRequestFile, "path" | "patch">[];
  /** The files whose text the reviewers are given: not searched. */
  readonly given: readonly string[];
  readonly signal: AbortSignal;
}

export interface DependentCodeFinder {
  /**
   * Finds a pull request's Dependent Code. A failure or a timeout is a
   * result, with its reason; it rejects only when `signal` is aborted.
   */
  find(request: DependentCodeRequest): Promise<DependentCode>;
}

export interface DependentCodeFinderOptions {
  readonly github: GitHubApp;
  /** Where the temporary clones are made, one directory each. */
  readonly workDir: string;
  /** Where to clone a repository from; its GitHub page plus `.git`. */
  readonly cloneUrl?: (repository: Repository) => string;
  /** `dependentCodeTimeoutMs`, unless a test's. */
  readonly timeoutMs?: number;
}

/** `promise`, or `signal`'s reason once it aborts. */
const unlessAborted = <Value>(
  promise: Promise<Value>,
  signal: AbortSignal,
): Promise<Value> =>
  new Promise((resolve, reject) => {
    const abort = () => {
      reject(signal.reason as Error);
    };
    if (signal.aborted) {
      abort();
    }
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort);
    });
  });

/** One line of `git grep -n -z`: a path may hold a newline, never a NUL. */
const record = /([^\0]*)\0(\d+)[\0:=]([^\n]*)(?:\n|$)/g;

/** What `git grep` printed at `commit`, line by line. */
const recordsOf = (output: string, commit: string) =>
  [...output.matchAll(record)].map(([, path = "", line = "", text = ""]) => ({
    path: path.startsWith(`${commit}:`) ? path.slice(commit.length + 1) : path,
    line: Number(line),
    text,
  }));

const placeOf = (path: string, line: number): string =>
  `${path}\0${String(line)}`;

const cutAt = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

/** Text from the repository on one line, whatever bytes it holds. */
const onOneLine = (text: string): string =>
  text.replaceAll(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();

const proseFile = /\.(?:md|mdx|markdown|rst|adoc|txt)$/i;
const importLine =
  /^(?:import\b|from\s+\S+\s+import\b|export\s+(?:type\s+)?[{*].*\bfrom\b|(?:pub(?:\([^)]*\))?\s+)?use\s|(?:const|let|var)\s.*=\s*require\()/;
/** An import (or a re-export) that goes on over the lines after it. */
const openImport =
  /^(?:import\b|export\s+(?:type\s+)?(?=\{)|from\s+\S+\s+import\b|(?:pub(?:\([^)]*\))?\s+)?use\s).*[{(,]\s*$/;

/** Product code first, then tests, then imports, then prose. */
const rankOf = ({ path, text, within }: DependentLine): number =>
  proseFile.test(path)
    ? 3
    : importLine.test(text) || (within !== undefined && openImport.test(within))
      ? 2
      : testPath.test(path)
        ? 1
        : 0;

/**
 * Whether Git takes a line for a function's first: what `git grep -p`
 * finds, for a file no `.gitattributes` gives a driver.
 */
const opensFunction = /^[A-Za-z_$]/;

/** What one `git grep` for `names` in the clone finds, if anything. */
async function grepOnce(
  clone: string,
  how: "--only-matching" | "--show-function",
  names: readonly ChangedName[],
  request: DependentCodeRequest,
  signal: AbortSignal,
): Promise<ReturnType<typeof recordsOf>> {
  const output = await runGit(
    "search the repository",
    [
      "--no-pager",
      "grep",
      how,
      "--line-number",
      "--null",
      "--full-name",
      "--no-color",
      "--no-textconv",
      "--no-recurse-submodules",
      "-I",
      "--word-regexp",
      "--fixed-strings",
      "-f",
      "-",
      request.headSha,
      "--",
      ...request.given.map((path) => `:(top,exclude,literal)${path}`),
    ],
    {
      cwd: clone,
      input: names.map(({ name }) => `${name}\n`).join(""),
      signal,
    },
  ).catch((error: unknown) => {
    // Git exits 1 when it finds nothing.
    if ((error as { cause?: { code?: unknown } }).cause?.code === 1) {
      return "";
    }
    throw error;
  });
  return recordsOf(output, request.headSha);
}

/** What `git grep` finds for `names`, a few of them at a time, in order. */
async function grep(
  clone: string,
  how: Parameters<typeof grepOnce>[1],
  names: readonly ChangedName[],
  request: DependentCodeRequest,
  signal: AbortSignal,
): Promise<ReturnType<typeof recordsOf>[]> {
  const batches = Array.from(
    { length: Math.ceil(names.length / namesAtOnce) },
    (_, index) => names.slice(index * namesAtOnce, (index + 1) * namesAtOnce),
  );
  const found: ReturnType<typeof recordsOf>[] = [];
  const waiting = batches.entries();
  // Each takes the next batch waiting, until none is.
  await Promise.all(
    Array.from({ length: searchesAtOnce }, async () => {
      for (const [index, batch] of waiting) {
        found[index] = await grepOnce(clone, how, batch, request, signal);
      }
    }),
  );
  return found;
}

/** The lines at `head` that use each of `names`, in the order to show them. */
async function search(
  clone: string,
  names: readonly ChangedName[],
  request: DependentCodeRequest,
  signal: AbortSignal,
): Promise<{ names: DependentName[]; files: number }> {
  const places = new Map<string, Set<string>>(
    names.map(({ name }) => [name, new Set()]),
  );
  const files = new Set<string>();
  for (const { path, line, text } of (
    await grep(clone, "--only-matching", names, request, signal)
  ).flat()) {
    places.get(text)?.add(placeOf(path, line));
    files.add(path);
  }
  const matchesOf = (name: string): number => places.get(name)?.size ?? 0;
  const few = names.filter(({ name }) => {
    const matches = matchesOf(name);
    return matches > 0 && matches <= maxNameMatches;
  });
  const matched = new Set(
    few.flatMap(({ name }) => [...(places.get(name) ?? [])]),
  );
  const lines = new Map<string, DependentLine>();
  for (const batch of await grep(
    clone,
    "--show-function",
    few,
    request,
    signal,
  )) {
    let within: { readonly path: string; readonly text: string } | undefined;
    for (const { path, line, text } of batch) {
      const place = placeOf(path, line);
      const opens = opensFunction.test(text);
      if (matched.has(place)) {
        lines.set(place, {
          path,
          line,
          text: cutAt(onOneLine(text), maxLineCharacters),
          // A line that opens a function is in none; prose has none.
          ...(opens || within?.path !== path || proseFile.test(path)
            ? {}
            : { within: within.text }),
        });
      }
      // The function the matches after it are in, itself a match or not.
      if (opens) {
        within = { path, text: cutAt(onOneLine(text), maxWithinCharacters) };
      }
    }
  }
  const found = names
    .map(({ name, removed }): DependentName => ({
      name,
      removed,
      matches: matchesOf(name),
      lines:
        matchesOf(name) > maxNameMatches
          ? []
          : [...(places.get(name) ?? [])]
              .flatMap((place) => lines.get(place) ?? [])
              .sort((a, b) => rankOf(a) - rankOf(b))
              .slice(0, maxNameLines),
    }))
    .sort(
      (a, b) => Number(b.removed) - Number(a.removed) || a.matches - b.matches,
    );
  return { names: found, files: files.size };
}

/** Waits for `work` to settle, however it does, for `ms` at most. */
async function settled(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([work]),
    new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

/** Finds Dependent Code over a temporary clone (FR-197, FR-200). */
export function createDependentCodeFinder(
  options: DependentCodeFinderOptions,
): DependentCodeFinder {
  const timeoutMs = options.timeoutMs ?? dependentCodeTimeoutMs;
  return {
    async find(request) {
      request.signal.throwIfAborted();
      const names = changedNames(request.files);
      if (names.length === 0) {
        return { status: "searched", names: [], files: 0 };
      }
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = AbortSignal.any([request.signal, timeout]);
      const client = options.github.repository(request.repository);
      let minted: Promise<InstallationToken> | undefined;
      let clone: string | undefined;
      try {
        if (!/^[0-9a-f]{40,64}$/.test(request.headSha)) {
          throw new Error("The pull request's head is not a commit");
        }
        minted = client.readOnlyToken();
        const [repository, { token }] = await unlessAborted(
          Promise.all([client.get(), minted]),
          signal,
        );
        await mkdir(options.workDir, { recursive: true });
        clone = await mkdtemp(join(options.workDir, "clone-"));
        await runGit(
          "make a repository to search in",
          ["init", "--quiet", "--bare"],
          { cwd: clone, signal },
        );
        await runGit(
          "clone the pull request's head",
          [
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-auto-gc",
            "--no-recurse-submodules",
            "--depth",
            "1",
            options.cloneUrl?.(repository) ?? `${repository.htmlUrl}.git`,
            request.headSha,
          ],
          { cwd: clone, token, signal },
        );
        return {
          status: "searched",
          ...(await search(clone, names, request, signal)),
        };
      } catch (error) {
        request.signal.throwIfAborted();
        return timeout.aborted
          ? {
              status: "timed_out",
              names,
              reason: `The clone and search took longer than ${String(timeoutMs / 1000)} seconds`,
            }
          : {
              status: "failed",
              names,
              reason: error instanceof Error ? error.message : String(error),
            };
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
          // Revoked however late it comes, even once this has returned.
          await settled(
            minted.then(({ token }) => client.revokeToken(token)),
            revokeMs,
          );
        }
      }
    },
  };
}

/** Dependent Code as a prompt shows it. */
export interface FormattedDependentCode {
  readonly text: string;
  /** How many matches it shows the lines of. */
  readonly shown: number;
}

const count = (matches: number): string =>
  `${matches.toLocaleString("en-GB")} ${matches === 1 ? "match" : "matches"}`;

/**
 * `names` with their matches, in at most `characters` (FR-198): as many as
 * fit, in order, then how many matches were left out. `quote` neutralises
 * a line of it for the quote it is put in, and counts towards the limit.
 */
export function formatDependentCode(
  names: readonly DependentName[],
  characters: number,
  quote: (line: string) => string = (line) => line,
): FormattedDependentCode {
  const found = names.reduce((sum, { matches }) => sum + matches, 0);
  const leftOut = (matches: number): string => `(${count(matches)} left out.)`;
  // Kept for the last line, which is longest when every match is left out.
  const room = characters - leftOut(found).length;
  const lines: string[] = [];
  let length = 0;
  let shown = 0;
  /** Adds `more` together, unless they do not fit. */
  const add = (...more: readonly string[]): boolean => {
    const added = more.reduce((sum, line) => sum + line.length + 1, 0);
    if (length + added > room) {
      return false;
    }
    lines.push(...more);
    length += added;
    return true;
  };
  const lineOf = ({ path, line, text, within }: DependentLine): string =>
    quote(
      `- ${onOneLine(path)}:${String(line)}${within === undefined ? "" : ` (in \`${within}\`)`}: ${text}`,
    );
  names: for (const { name, removed, matches, lines: matching } of names) {
    if (matches === 0) {
      continue;
    }
    const heading = quote(
      `\`${name}\`${removed ? " (removed)" : ""}: ${count(matches)}${matches > maxNameMatches ? ", too many to show" : ""}`,
    );
    const [first, ...rest] = matching.map(lineOf);
    if (!add(heading, ...(first === undefined ? [] : [first]))) {
      break;
    }
    shown += first === undefined ? 0 : 1;
    for (const line of rest) {
      if (!add(line)) {
        break names;
      }
      shown += 1;
    }
  }
  if (found > shown && leftOut(found).length <= characters) {
    lines.push(leftOut(found - shown));
  }
  return { text: lines.join("\n"), shown };
}
