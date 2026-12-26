import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type { GitIdentity } from "@ai-office/shared";

import { runGit } from "./command.ts";
import { gitEnvironment } from "./identity.ts";

// Reverting what a merge brought (Merge Watch PRD, FR-211; ADR 0024), as
// `git revert` does, with no checkout: in a fresh bare repository of AI
// Office's own, Git merges the state before the change into the branch's
// head, with the change as their base. One commit on top of the head, by
// the Floor's identity (ADR 0002), is pushed to a branch of its own. A
// change that does not come out cleanly is not pushed.

export interface RevertOptions {
  /** Where to fetch from and push to: the repository's Git URL. */
  readonly url: string;
  /** An installation token that can write. A credential: never logged. */
  readonly token: string;
  /** The branch the revert is for. */
  readonly branch: string;
  /** Its commit before the change, and the commit with it. */
  readonly before: string;
  readonly change: string;
  /** The branch it is pushed to. */
  readonly to: string;
  readonly message: string;
  readonly identity: GitIdentity;
  /** Where to make the fresh repository; it is deleted afterwards. */
  readonly scratchDir: string;
  readonly signal?: AbortSignal;
}

/** Git cannot take the change out cleanly: something was built on it. */
export class RevertConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RevertConflictError";
  }
}

/** Commits the revert and pushes it to `to`; resolves with its commit. */
export async function pushRevert(options: RevertOptions): Promise<string> {
  const repository = await mkdtemp(join(options.scratchDir, "revert-"));
  const git = (step: string, args: readonly string[], token = false) =>
    runGit(step, args, {
      cwd: repository,
      env: gitEnvironment(options.identity),
      ...(token ? { token: options.token } : {}),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  const commit = (tree: string, parents: readonly string[], message: string) =>
    git("make a commit as the Owner", [
      "commit-tree",
      "--no-gpg-sign",
      tree,
      ...parents.flatMap((parent) => ["-p", parent]),
      "-m",
      message,
    ]);
  try {
    await git("make a repository to revert in", ["init", "--quiet", "--bare"]);
    await git(
      `fetch ${options.branch}`,
      [
        "fetch",
        "--quiet",
        "--no-tags",
        options.url,
        `+refs/heads/${options.branch}:refs/heads/base`,
      ],
      true,
    );
    const treeOf = (ref: string) =>
      git("read the change", ["rev-parse", "--verify", `${ref}^{tree}`]);
    const head = await git("read the branch", [
      "rev-parse",
      "--verify",
      "refs/heads/base^{commit}",
    ]);
    const now = await treeOf(head);
    // Two commits on one with the change: what is there now, and what was
    // there before it. Merging them takes the change out.
    const change = await commit(await treeOf(options.change), [], "change");
    const ours = await commit(now, [change], "now");
    const theirs = await commit(
      await treeOf(options.before),
      [change],
      "before",
    );
    const tree = await git("take the change out", [
      "merge-tree",
      "--write-tree",
      "--no-messages",
      ours,
      theirs,
    ]).catch((error: unknown) => {
      // Git exits 1 for conflicts, and with more for a failure.
      if ((error as { cause?: { code?: unknown } }).cause?.code === 1) {
        throw new RevertConflictError(
          "later changes to the same lines are in the way",
        );
      }
      throw error;
    });
    if (tree === now) {
      throw new RevertConflictError("the branch no longer has its changes");
    }
    const sha = await commit(tree, [head], options.message);
    await git(
      `push ${options.to}`,
      [
        "push",
        "--quiet",
        "--no-verify",
        options.url,
        `+${sha}:refs/heads/${options.to}`,
      ],
      true,
    );
    return sha;
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
}
