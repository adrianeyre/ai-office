import { rm } from "node:fs/promises";
import { join } from "node:path";

import { runGit } from "../git/command.ts";
import { isTestFile } from "./test-files.ts";

// A Floor's repository as Coder Trials use it (ADR 0033): a bare copy on the
// host, outside every sandbox, holding finished pull requests' commits. From
// it are made the repository an attempt starts with, which has nothing later
// than the starting commit, and the separate copies tests are run on.
//
// An attempt's tree is an Agent's, so untrusted: tests are put into it in
// Git's index, never on the file system, where a link of the Agent's could
// send them elsewhere; and Git is run on the Agent's own repository only as
// `runGit` allows.

const identity = {
  GIT_AUTHOR_NAME: "AI Office",
  GIT_AUTHOR_EMAIL: "ai-office@localhost",
  GIT_COMMITTER_NAME: "AI Office",
  GIT_COMMITTER_EMAIL: "ai-office@localhost",
};

export interface ChangedPath {
  readonly path: string;
  /** Git's letter, such as `A` for added. */
  readonly status: string;
}

export interface TrialRepository {
  /** Fetches commits, with all that came before them. */
  fetch(shas: readonly string[]): Promise<void>;
  /** Where a pull request's work began: the last commit it shares with what it merged into. */
  startOf(headSha: string, mergeSha: string): Promise<string>;
  /** When a pull request's first commit was written. */
  workBegan(startSha: string, headSha: string): Promise<Date | undefined>;
  committedAt(sha: string): Promise<Date>;
  sameTree(a: string, b: string): Promise<boolean>;
  changed(from: string, to: string): Promise<ChangedPath[]>;
  /** A file at a commit, if it is there. */
  file(sha: string, path: string): Promise<string | undefined>;
  /**
   * `sha` with every test file taken out and `tests`' put in: the original's
   * tests, whatever an attempt did to them (FR-470).
   */
  withTestsOf(sha: string, tests: string): Promise<string>;
  /**
   * Makes a repository at `into`, on `branch`, at `sha`. It has that commit
   * and those before it: nothing later, no remote and no word of where it
   * came from (FR-467).
   */
  checkOut(
    sha: string,
    into: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<void>;
  /** Takes an attempt's branch from its workspace; its commit. */
  take(workspace: string, branch: string): Promise<string>;
  diff(from: string, to: string): Promise<string>;
}

export interface TrialRepositoryOptions {
  /** Where to fetch from. */
  readonly url: string;
  /** Reads the repository. A credential: only ever given to `runGit`. */
  readonly token: string;
  /** A missing directory to keep it in. */
  readonly directory: string;
  readonly signal?: AbortSignal;
}

export async function openTrialRepository(
  options: TrialRepositoryOptions,
): Promise<TrialRepository> {
  const { directory } = options;
  const signalled =
    options.signal === undefined ? {} : { signal: options.signal };
  await runGit(
    "make a trial's repository",
    ["init", "--quiet", "--bare", "--template=", directory],
    signalled,
  );
  const git = (
    step: string,
    args: readonly string[],
    more: { env?: Record<string, string>; input?: string; token?: string } = {},
  ) => runGit(step, args, { cwd: directory, ...signalled, ...more });
  const listed = (output: string) =>
    output.split("\0").filter((entry) => entry !== "");
  let made = 0;

  return {
    async fetch(shas) {
      await git(
        "fetch a finished pull request",
        [
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          options.url,
          ...shas.map((sha) => `+${sha}:refs/commits/${sha}`),
        ],
        { token: options.token },
      );
    },
    startOf: (headSha, mergeSha) =>
      git("find where the work began", [
        "merge-base",
        headSha,
        `${mergeSha}^1`,
      ]),
    async workBegan(startSha, headSha) {
      const [first] = (
        await git("read when the work began", [
          "log",
          "--reverse",
          "--format=%aI",
          `${startSha}..${headSha}`,
        ])
      ).split("\n");
      return first === undefined || first === "" ? undefined : new Date(first);
    },
    committedAt: async (sha) =>
      new Date(
        await git("read a commit's date", ["show", "-s", "--format=%cI", sha]),
      ),
    async sameTree(a, b) {
      const [one, other] = await Promise.all(
        [a, b].map((sha) =>
          git("read a commit", ["rev-parse", `${sha}^{tree}`]),
        ),
      );
      return one === other;
    },
    async changed(from, to) {
      const entries = listed(
        await git("list what changed", [
          "diff",
          "--no-ext-diff",
          "--no-renames",
          "--name-status",
          "-z",
          from,
          to,
        ]),
      );
      return Array.from(
        { length: Math.floor(entries.length / 2) },
        (_, at) => ({
          status: entries[at * 2] ?? "",
          path: entries[at * 2 + 1] ?? "",
        }),
      );
    },
    async file(sha, path) {
      const found = await git("look for a file", [
        "ls-tree",
        "--name-only",
        sha,
        "--",
        path,
      ]);
      return found === ""
        ? undefined
        : git("read a file", ["cat-file", "blob", `${sha}:${path}`]);
    },
    async withTestsOf(sha, tests) {
      made += 1;
      const index = join(directory, `trial-index-${String(made)}`);
      const env = { GIT_INDEX_FILE: index };
      try {
        await git("read an attempt", ["read-tree", sha], { env });
        const entries = async (tree: string) =>
          listed(
            await git("list the tests", ["ls-tree", "-r", "-z", tree]),
          ).flatMap((entry) => {
            const tab = entry.indexOf("\t");
            const path = entry.slice(tab + 1);
            const [mode, , object] = entry.slice(0, tab).split(" ");
            return isTestFile(path)
              ? [{ path, mode: mode ?? "", object: object ?? "" }]
              : [];
          });
        const [own, theirs] = [await entries(sha), await entries(tests)];
        const changes = [
          ...own.map(({ path }) => `0 ${"0".repeat(40)}\t${path}\0`),
          ...theirs.map(
            ({ mode, object, path }) => `${mode} ${object}\t${path}\0`,
          ),
        ];
        if (changes.length > 0) {
          await git(
            "put the tests in",
            ["update-index", "--add", "--replace", "-z", "--index-info"],
            { env, input: changes.join("") },
          );
        }
        const tree = await git("write the tests", ["write-tree"], { env });
        return await git(
          "keep the tests",
          ["commit-tree", tree, "-m", "Tests"],
          { env: identity },
        );
      } finally {
        await rm(index, { force: true });
      }
    },
    async checkOut(sha, into, branch, signal) {
      const at = {
        cwd: into,
        ...(signal === undefined ? signalled : { signal }),
      };
      await runGit(
        "make a sandbox's repository",
        ["init", "--quiet", "--template=", `--initial-branch=${branch}`, into],
        signal === undefined ? signalled : { signal },
      );
      await runGit(
        "copy a commit",
        [
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          "--update-head-ok",
          directory,
          `+${sha}:refs/heads/${branch}`,
        ],
        at,
      );
      await runGit(
        "check a commit out",
        ["reset", "--quiet", "--hard", `refs/heads/${branch}`],
        at,
      );
      // Its log names the folder it was copied from.
      await rm(join(into, ".git", "logs"), { recursive: true, force: true });
    },
    async take(workspace, branch) {
      made += 1;
      const ref = `refs/attempts/${String(made)}`;
      // Read first, as `runGit` does, for programs the Agent's names.
      await runGit("read an attempt", ["rev-parse", `refs/heads/${branch}`], {
        cwd: workspace,
        ...signalled,
      });
      await git(
        "take an attempt",
        [
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          workspace,
          `+refs/heads/${branch}:${ref}`,
        ],
        { env: { GIT_NO_LAZY_FETCH: "1" } },
      );
      return git("read an attempt", ["rev-parse", ref]);
    },
    diff: (from, to) =>
      git("show what an attempt changed", [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        from,
        to,
      ]),
  };
}
