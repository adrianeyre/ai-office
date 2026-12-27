import { afterEach, describe, expect, it } from "vitest";

import { createGitHubApp, createGitHubTokenConnection } from "./app.ts";
import { createFakeGitHub, type FakeGitHub } from "./fake.ts";
import {
  createAppKeys,
  serveFakeGitHub,
  type FakeGitHubServer,
} from "./fake-server.ts";
import {
  appPermissions,
  type MergeMethod,
  type RepositoryClient,
} from "./types.ts";

// What a release needs of GitHub (Releases PRD, FR-383, FR-388, FR-390 to
// FR-392): tags, releases, commit statuses, and every pull request merged
// since a commit, however many there are. The in-memory fake and the App
// client over HTTP, which pages what GitHub pages, answer alike.

const repository = "adrianeyre/web-shop";
const keys = createAppKeys();
const servers: FakeGitHubServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const targets: readonly {
  readonly name: string;
  readonly client: (fake: FakeGitHub) => Promise<RepositoryClient>;
}[] = [
  {
    name: "the in-memory fake",
    client: (fake) => Promise.resolve(fake.repository(repository)),
  },
  {
    name: "the App client over HTTP",
    client: async (fake) => {
      const server = await serveFakeGitHub(fake, {
        appId: "4242",
        publicKey: keys.publicKey,
      });
      servers.push(server);
      return createGitHubApp({
        appId: "4242",
        privateKey: keys.privateKey,
        baseUrl: server.url,
      }).repository(repository);
    },
  },
];

/** Someone opens and merges a pull request into `base`; its number and merge. */
async function land(
  fake: FakeGitHub,
  title: string,
  options: {
    readonly method?: MergeMethod;
    readonly base?: string;
    readonly body?: string;
    readonly commits?: number;
  } = {},
): Promise<{ number: number; sha: string }> {
  const { base = "main", method = "squash", body = "", commits = 1 } = options;
  const repo = fake.repository(repository);
  const branch = `topic-${title.replaceAll(/\W+/g, "-")}`;
  const from = await repo.getBranch(base);
  await repo.createBranch(branch, from?.sha ?? "");
  for (let commit = 0; commit < commits; commit += 1) {
    fake.pushCommit(repository, branch);
  }
  const { number } = await repo.createPullRequest({
    title,
    body,
    head: branch,
    base,
  });
  return {
    number,
    sha: fake.mergePullRequest(repository, number, { method }),
  };
}

const headOf = async (fake: FakeGitHub): Promise<string> =>
  (await fake.repository(repository).getBranch("main"))?.sha ?? "";

const refused = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => (error as { status?: unknown }).status,
  );

describe.each(targets)("releases, on $name", ({ client }) => {
  it("tags a commit once, and never moves the tag", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await client(fake);
    const first = await headOf(fake);
    const second = fake.pushCommit(repository, "main");
    expect(await repo.listTags()).toEqual([]);
    expect(await repo.getTag("v1.0.0")).toBeUndefined();

    expect(await repo.createTag("v1.0.0", first)).toEqual({
      name: "v1.0.0",
      sha: first,
    });
    expect(await refused(repo.createTag("v1.0.0", second))).toBe(422);
    expect(await repo.getTag("v1.0.0")).toEqual({ name: "v1.0.0", sha: first });
    expect(await repo.listTags()).toEqual([{ name: "v1.0.0", sha: first }]);
  });

  it("publishes one release on a tag", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await client(fake);
    const sha = await headOf(fake);
    await repo.createTag("v1.0.0", sha);
    expect(await repo.getRelease("v1.0.0")).toBeUndefined();
    const input = { tag: "v1.0.0", name: "v1.0.0", body: "First.", sha };
    const release = await repo.createRelease(input);
    expect(release).toEqual({
      tag: "v1.0.0",
      name: "v1.0.0",
      body: "First.",
      htmlUrl: `https://github.com/${repository}/releases/tag/v1.0.0`,
    });
    expect(await repo.getRelease("v1.0.0")).toEqual(release);
    expect(await refused(repo.createRelease(input))).toBe(422);
    expect(fake.releases(repository)).toHaveLength(1);
  });

  it("lists every tag, over several pages", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await client(fake);
    const sha = await headOf(fake);
    for (let patch = 0; patch < 120; patch += 1) {
      fake.pushTag(repository, `v1.0.${String(patch)}`, sha);
    }
    expect(await repo.listTags()).toHaveLength(120);
  });

  it("finds the pull requests merged since a commit, merged, squashed or rebased, up to the head asked for", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await client(fake);
    await land(fake, "before");
    const since = await headOf(fake);
    const merged = await land(fake, "merged", { method: "merge", commits: 3 });
    const squashed = await land(fake, "squashed", { body: "Its description." });
    const rebased = await land(fake, "rebased", { method: "rebase" });
    fake.pushCommit(repository, "main");
    // Opened or closed without merging, or merged into another branch.
    await repo.createBranch("open-topic", since);
    fake.pushCommit(repository, "open-topic");
    await repo.createPullRequest({
      title: "open",
      body: "",
      head: "open-topic",
      base: "main",
    });
    await repo.createBranch("develop", since);
    await land(fake, "elsewhere", { base: "develop" });
    const head = await headOf(fake);
    await land(fake, "after");

    const landed = await repo.pullRequestsLanded(since, head);
    expect(landed.map(({ number }) => number)).toEqual([
      merged.number,
      squashed.number,
      rebased.number,
    ]);
    expect(landed[1]).toEqual({
      number: squashed.number,
      title: "squashed",
      body: "Its description.",
      htmlUrl: `https://github.com/${repository}/pull/${String(squashed.number)}`,
    });
    // The first release: all of them, up to the head.
    expect(
      (await repo.pullRequestsLanded(null, head)).map(({ title }) => title),
    ).toEqual(["before", "merged", "squashed", "rebased"]);
    expect(await repo.pullRequestsLanded(head, head)).toEqual([]);
  });

  it("counts one merged under another branch's name when its merge is on the default branch itself", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await client(fake);
    const since = await headOf(fake);
    // As a branch renamed to `main`, or one `main` was moved forward to.
    await repo.createBranch("master", since);
    const old = await land(fake, "old name", { base: "master" });
    fake.pushBranch(repository, "main", old.sha);
    expect(
      (await repo.pullRequestsLanded(since, old.sha)).map(
        ({ number }) => number,
      ),
    ).toEqual([old.number]);
  });

  it("leaves none out past a page of pull requests and of commits", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await client(fake);
    const since = await headOf(fake);
    const numbers: number[] = [];
    for (let each = 0; each < 130; each += 1) {
      const { number } = await land(fake, `change ${String(each)}`, {
        method: each % 2 === 0 ? "merge" : "squash",
        commits: 2,
      });
      numbers.push(number);
    }
    const head = await headOf(fake);
    for (const from of [since, null]) {
      expect(
        (await repo.pullRequestsLanded(from, head)).map(({ number }) => number),
      ).toEqual(numbers);
    }
  });

  it("does not read commit statuses the App was not given", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await client(fake);
    fake.setStatus(repository, "main", { context: "ci", state: "failure" });
    expect(await repo.listCommitStatuses(await headOf(fake))).toBeUndefined();
  });
});

describe("with an access token", () => {
  const connect = async (
    fake: FakeGitHub,
    permissions: Readonly<Record<string, "read" | "write">>,
  ) => {
    const server = await serveFakeGitHub(fake, {
      appId: "4242",
      publicKey: keys.publicKey,
      accessTokens: {
        github_pat_test: {
          login: "adrianeyre",
          repositories: [repository],
          permissions,
        },
      },
    });
    servers.push(server);
    return createGitHubTokenConnection({
      token: "github_pat_test",
      readOnlyToken: "github_pat_test",
      baseUrl: server.url,
    }).repository(repository);
  };

  it("reads each context's latest commit status, when it may", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await connect(fake, { ...appPermissions, statuses: "read" });
    fake.setStatus(repository, "main", { context: "ci", state: "pending" });
    fake.setStatus(repository, "main", { context: "lint", state: "success" });
    fake.setStatus(repository, "main", { context: "ci", state: "failure" });
    const statuses = await repo.listCommitStatuses(await headOf(fake));
    expect(statuses).toHaveLength(2);
    expect(statuses).toEqual(
      expect.arrayContaining([
        { context: "ci", state: "failure", url: null },
        { context: "lint", state: "success", url: null },
      ]),
    );
  });

  it("is refused a tag without Contents: read and write", async () => {
    const fake = createFakeGitHub();
    fake.installRepository(repository);
    const repo = await connect(fake, { ...appPermissions, contents: "read" });
    expect(await refused(repo.createTag("v1.0.0", await headOf(fake)))).toBe(
      403,
    );
    expect(fake.tags(repository)).toEqual([]);
  });
});
