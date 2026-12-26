import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { GitHubApp } from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";

import { gitIn } from "../sandbox/git-backed-github.ts";
import {
  createDependentCodeFinder,
  type DependentCode,
  type DependentCodeFinderOptions,
  type DependentCodeRequest,
} from "./dependent-code.ts";

// For tests: a repository on disk to search for Dependent Code, and a fake
// GitHub that notes each token it mints and revokes.

export const repository = "adrianeyre/web-shop";

export interface SearchedRepository {
  readonly root: string;
  /** The working copy the repository's commits are made in. */
  readonly seed: string;
  readonly fake: FakeGitHub;
  /** The read-only tokens minted, and those revoked. */
  readonly minted: string[];
  readonly revoked: string[];
  /** Commits everything in `seed`, answering the commit. */
  commit(): Promise<string>;
  /** Searches at the latest commit for what `patch`es change. */
  find(
    patches: Readonly<Record<string, string>>,
    request?: Partial<DependentCodeRequest>,
    options?: Partial<DependentCodeFinderOptions>,
  ): Promise<DependentCode>;
  /** What is left where the clones are made. */
  left(): Promise<string[]>;
  close(): Promise<void>;
}

export async function searchedRepository(
  files: Readonly<Record<string, string>>,
): Promise<SearchedRepository> {
  const root = await mkdtemp(join(tmpdir(), "ai-office-dependent-code-"));
  const seed = join(root, "seed");
  const workDir = join(root, "work");
  await mkdir(seed);
  await gitIn(seed, "init", "--quiet", "-b", "main");
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(seed, path)), { recursive: true });
    await writeFile(join(seed, path), text);
  }
  const commit = async () => {
    await gitIn(seed, "add", "-A");
    await gitIn(seed, "commit", "--quiet", "--allow-empty", "-m", "a commit");
    return gitIn(seed, "rev-parse", "HEAD");
  };
  await commit();
  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const minted: string[] = [];
  const revoked: string[] = [];
  const github: GitHubApp = {
    installations: () => fake.installations(),
    repositories: () => fake.repositories(),
    repository(fullName) {
      const client = fake.repository(fullName);
      return {
        ...client,
        installationToken: () =>
          Promise.reject(new Error("Only a read-only token may be used.")),
        async readOnlyToken() {
          const token = await client.readOnlyToken();
          minted.push(token.token);
          return token;
        },
        async revokeToken(token) {
          await client.revokeToken(token);
          revoked.push(token);
        },
      };
    },
  };
  return {
    root,
    seed,
    fake,
    minted,
    revoked,
    commit,
    async find(patches, request = {}, options = {}) {
      return createDependentCodeFinder({
        github,
        workDir,
        cloneUrl: () => seed,
        ...options,
      }).find({
        repository,
        headSha: await gitIn(seed, "rev-parse", "HEAD"),
        files: Object.entries(patches).map(([path, patch]) => ({
          path,
          patch: `@@ -1,9 +1,9 @@\n${patch}`,
        })),
        given: Object.keys(patches),
        signal: new AbortController().signal,
        ...request,
      });
    },
    left: () => readdir(workDir).catch(() => []),
    close: () => rm(root, { recursive: true, force: true }),
  };
}
