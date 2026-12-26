import { postgresTest } from "@ai-office/db/testing";
import type { OfficeEvent } from "@ai-office/events";
import {
  GitHubError,
  type GitHubApp,
  type MergeMethod,
  type RepositoryClient,
} from "@ai-office/github";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  createRedactor,
  floorErrorCodes,
  releaseErrorCodes,
  type ReleaseApproval,
  type ReleaseProposal,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { createReleases, type Releases } from "./releases.ts";

// Releases (Releases PRD, §6) against the fake GitHub: what "release"
// proposes, what stops one, and approving it: on the commit shown, once
// however often it is approved and wherever it stopped, and never without
// the Owner. The ways it is kept (crashes, one at a time) run in Postgres
// 18 too.

const repository = "adrianeyre/web-shop";
const floorId = "web-shop";
const secret = "sk-ant-api03-ownerpastedthiskey-Qw3Er4Ty5Ui6Op7As8Df9";

/** What to do to GitHub's calls, by name: fail them, or wait. */
type Interference = Partial<Record<keyof RepositoryClient, () => void>>;

interface Setup {
  readonly github: FakeGitHub;
  readonly releases: Releases;
  readonly stores: OfficeStores;
  readonly events: OfficeEvent[];
  readonly said: { readonly text: string; readonly replyTo: number | null }[];
  readonly errors: unknown[];
  /** Runs before each call named, and may throw for it. */
  readonly before: Interference;
  /** Runs after each call named, whose answer it may lose by throwing. */
  readonly after: Interference;
  /** AI Office started again, on the same stores and GitHub. */
  restart(): Releases;
}

async function setUp(stores: OfficeStores = memoryStores()): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const events: OfficeEvent[] = [];
  const bus = {
    publish: (event: OfficeEvent) => {
      events.push(event);
      return Promise.resolve();
    },
  } as unknown as Parameters<typeof createFloors>[0]["events"];
  await createFloors({ store: stores.floors, github, events: bus }).add(
    repository,
  );
  events.splice(0);
  const said: Setup["said"] = [];
  const errors: unknown[] = [];
  const before: Interference = {};
  const after: Interference = {};
  const interfered: Pick<GitHubApp, "repository"> = {
    repository: (fullName) =>
      Object.fromEntries(
        Object.entries(github.repository(fullName)).map(([name, call]) => [
          name,
          typeof call !== "function"
            ? call
            : async (...args: never[]) => {
                before[name as keyof RepositoryClient]?.();
                const answer = await (
                  call as (...given: never[]) => Promise<unknown>
                )(...args);
                after[name as keyof RepositoryClient]?.();
                return answer;
              },
        ]),
      ) as unknown as RepositoryClient,
  };
  const start = () =>
    createReleases({
      store: stores.releases,
      floors: stores.floors,
      github: interfered,
      events: bus,
      say: (_floorId, text, replyTo) => {
        said.push({ text, replyTo });
        return Promise.resolve();
      },
      redactor: createRedactor(),
      onError: (error) => {
        errors.push(error);
      },
    });
  return {
    github,
    releases: start(),
    stores,
    events,
    said,
    errors,
    before,
    after,
    restart: start,
  };
}

/** A pull request merged on GitHub; its merge's commit. */
async function land(
  github: FakeGitHub,
  title: string,
  options: {
    readonly body?: string;
    readonly method?: MergeMethod;
    readonly files?: Record<string, string>;
  } = {},
): Promise<string> {
  const repo = github.repository(repository);
  const branch = `topic-${String((await repo.listPullRequests({ state: "all" })).length)}`;
  await repo.createBranch(branch, await headOf(github));
  github.pushCommit(repository, branch, { files: options.files ?? {} });
  const { number } = await repo.createPullRequest({
    title,
    body: options.body ?? "",
    head: branch,
    base: "main",
  });
  return github.mergePullRequest(repository, number, {
    method: options.method ?? "squash",
  });
}

const headOf = async (github: FakeGitHub): Promise<string> =>
  (await github.repository(repository).getBranch("main"))?.sha ?? "";

const proposalOf = async (releases: Releases): Promise<ReleaseProposal> => {
  const proposal = await releases.current(floorId);
  if (proposal === null) {
    throw new Error("No release is proposed.");
  }
  return proposal;
};

const asProposed = (
  { version, notes }: ReleaseProposal,
  changes: Partial<ReleaseApproval> = {},
): ReleaseApproval => ({ version, notes, releaseAnyway: false, ...changes });

const codeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => "done",
    (error: unknown) => (error as { code?: unknown }).code,
  );

/** The usual release: v1.4.2, then a feature and a fix. */
async function usual(
  stores?: OfficeStores,
): Promise<Setup & { readonly proposal: ReleaseProposal }> {
  const setup = await setUp(stores);
  const { github, releases } = setup;
  await land(github, "feat: basket");
  github.pushTag(repository, "v1.4.2", await headOf(github));
  await land(github, "feat: guest checkout");
  await land(github, "fix: basket total");
  await releases.propose(floorId, 7);
  return { ...setup, proposal: await proposalOf(releases) };
}

describe("proposing", () => {
  it("proposes the next version, with every pull request merged since the last release linked in its notes", async () => {
    const { github, releases } = await setUp();
    await land(github, "feat: basket");
    github.pushTag(repository, "v1.4.2", await headOf(github));
    github.pushTag(repository, "v1.4.1", await headOf(github));
    await land(github, "feat: guest checkout", { method: "merge" });
    await land(github, "fix: basket total", { method: "rebase" });

    const said = await releases.propose(floorId, 7);
    expect(said).toContain("I propose v1.5.0, after v1.4.2");
    expect(said).toContain("with 2 pull requests");
    const proposal = await proposalOf(releases);
    expect(proposal).toMatchObject({
      repository,
      state: "open",
      version: "v1.5.0",
      lastVersion: "v1.4.2",
      commitSha: await headOf(github),
      branch: "main",
      pullRequests: 2,
      workflows: [],
      checks: { state: "none", problems: [] },
    });
    expect(proposal.notes).toBe(
      [
        "## Features",
        "",
        `- feat: guest checkout ([#2](https://github.com/${repository}/pull/2))`,
        "",
        "## Fixes",
        "",
        `- fix: basket total ([#3](https://github.com/${repository}/pull/3))`,
      ].join("\n"),
    );
    // Nothing is tagged or published by proposing (FR-318).
    expect(github.tags(repository)).toHaveLength(2);
    expect(github.releases(repository)).toEqual([]);
  });

  it("proposes v0.1.0 for a first release, with every merged pull request", async () => {
    const { github, releases } = await setUp();
    await land(github, "Set up the shop");
    await land(github, "feat!: basket");
    github.pushTag(repository, "nightly", await headOf(github));
    expect(await releases.propose(floorId, null)).toContain(
      "I propose v0.1.0, the first release, with 2 pull requests",
    );
    const { version, lastVersion, notes } = await proposalOf(releases);
    expect({ version, lastVersion }).toEqual({
      version: "v0.1.0",
      lastVersion: null,
    });
    expect(notes).toContain("/pull/1)");
    expect(notes).toContain("/pull/2)");
  });

  it("takes the highest version tag the default branch has, not one on another branch", async () => {
    const { github, releases } = await setUp();
    await land(github, "feat: basket");
    github.pushTag(repository, "1.2.0", await headOf(github));
    const other = github.pushCommit(repository, "maintenance");
    github.pushTag(repository, "9.0.0", other);
    github.pushTag(repository, "2.0.0-rc.1", await headOf(github));
    await land(github, "fix: basket total");
    await releases.propose(floorId, null);
    expect(await proposalOf(releases)).toMatchObject({
      version: "1.2.1",
      lastVersion: "1.2.0",
      pullRequests: 1,
    });
  });

  it("makes no proposal when nothing has merged since the last release", async () => {
    const { github, releases } = await setUp();
    expect(await releases.propose(floorId, null)).toContain(
      "nothing to release",
    );
    await land(github, "feat: basket");
    await releases.propose(floorId, null);
    // Released by hand meanwhile: the proposal made before is out of date.
    github.pushTag(repository, "v0.1.0", await headOf(github));
    expect(await releases.propose(floorId, null)).toContain(
      "No pull request has merged into main since v0.1.0",
    );
    expect(await releases.current(floorId)).toBeNull();
  });

  it("refuses a repository that releases itself from CI, naming the file", async () => {
    const { github, releases } = await setUp();
    await land(github, "feat: basket", { files: { ".releaserc": "{}" } });
    const said = await releases.propose(floorId, null);
    expect(said).toContain("releases itself from CI: .releaserc configures");
    expect(await releases.current(floorId)).toBeNull();
  });

  it("says which workflow its tag will start", async () => {
    const { github, releases } = await setUp();
    const path = ".github/workflows/publish.yml";
    await land(github, "feat: basket", {
      files: {
        [path]:
          "on:\n  push:\n    tags: ['v*']\njobs:\n  publish:\n    steps:\n      - uses: softprops/action-gh-release@v2\n",
      },
    });
    expect(await releases.propose(floorId, null)).toContain(
      `Its tag will start ${path}.`,
    );
    expect((await proposalOf(releases)).workflows).toEqual([path]);
  });

  it("shows a title as text, and hides a credential in one", async () => {
    const { github, releases } = await setUp();
    await land(github, `fix: @everyone [free](https://evil.example) ${secret}`);
    const said = await releases.propose(floorId, null);
    const { notes } = await proposalOf(releases);
    expect(notes).not.toMatch(/@\w/);
    expect(notes).not.toContain("[free](");
    expect(notes).not.toContain(secret);
    // Its words are only in the notes: never in the chat, whose messages
    // the Manager's Model reads.
    expect(said).not.toContain("free");
  });

  it("is not possible on an archived Floor, whose proposal goes", async () => {
    const { releases, stores, proposal } = await usual();
    await stores.floors.archive(floorId, new Date());
    expect(await releases.current(floorId)).toBeNull();
    expect(
      await codeOf(
        releases.approve(floorId, proposal.id, asProposed(proposal)),
      ),
    ).toBe(floorErrorCodes.floorArchived);
    expect(await codeOf(releases.propose(floorId, null))).toBe(
      floorErrorCodes.floorArchived,
    );
    await releases.end(floorId);
    expect(await stores.releases.current(floorId)).toBeUndefined();
  });
});

describe("approving", () => {
  it("tags the commit shown and publishes the version and notes as the Owner left them", async () => {
    const { github, releases, events, said, proposal } = await usual();
    const shown = proposal.commitSha;
    // More merges after the proposal: it waits for the next release.
    await land(github, "feat: wish list");
    expect(github.tags(repository)).toHaveLength(1);

    const published = await releases.approve(
      floorId,
      proposal.id,
      asProposed(proposal, {
        version: "2.0.0",
        notes: `Our biggest yet, @adrianeyre. ${secret}`,
      }),
    );
    const url = `https://github.com/${repository}/releases/tag/v2.0.0`;
    expect(published).toEqual({ version: "v2.0.0", url });
    expect(github.tags(repository)).toContainEqual({
      name: "v2.0.0",
      sha: shown,
    });
    const [release, ...others] = github.releases(repository);
    expect(others).toEqual([]);
    // The Owner's own words stay as written, but for a credential.
    expect(release).toMatchObject({ tag: "v2.0.0", name: "v2.0.0" });
    expect(release?.body).toContain("Our biggest yet, @adrianeyre.");
    expect(release?.body).not.toContain(secret);

    expect(events).toEqual([
      {
        type: "release.published",
        version: 1,
        floorId,
        tag: "v2.0.0",
        url,
        sha: shown,
        pullRequests: 2,
        anyway: false,
      },
    ]);
    expect(said).toEqual([
      { text: expect.stringContaining(url) as string, replyTo: 7 },
    ]);
    expect(await releases.current(floorId)).toBeNull();

    // The next release has what merged after the commit shown, and only it.
    await releases.propose(floorId, null);
    const next = await proposalOf(releases);
    expect(next).toMatchObject({ version: "v2.1.0", pullRequests: 1 });
    expect(next.notes).toContain("wish list");
  });

  it("publishes a repository's first release", async () => {
    const { github, releases } = await setUp();
    await land(github, "Set up the shop");
    await releases.propose(floorId, null);
    const proposal = await proposalOf(releases);
    await releases.approve(floorId, proposal.id, asProposed(proposal));
    expect(github.tags(repository)).toEqual([
      { name: "v0.1.0", sha: proposal.commitSha },
    ]);
    expect(github.releases(repository)).toHaveLength(1);
  });

  it("refuses a version tagged already, even on the same commit, and never moves the tag", async () => {
    const { github, releases, proposal } = await usual();
    const elsewhere = await land(github, "feat: wish list");
    github.pushTag(repository, "v1.5.0", elsewhere);
    github.pushTag(repository, "v1.5.1", proposal.commitSha);
    for (const version of ["v1.5.0", "v1.5.1", "v1.4.2"]) {
      expect(
        await codeOf(
          releases.approve(
            floorId,
            proposal.id,
            asProposed(proposal, { version }),
          ),
        ),
        version,
      ).toBe(releaseErrorCodes.versionTaken);
    }
    expect(github.tags(repository)).toContainEqual({
      name: "v1.5.0",
      sha: elsewhere,
    });
    expect(github.releases(repository)).toEqual([]);
    expect((await proposalOf(releases)).state).toBe("open");
  });

  it("refuses while a check on the commit has failed or is running, unless released anyway", async () => {
    const { github, releases, events, proposal } = await usual();
    const { commitSha: sha, id } = proposal;
    // Passing when proposed; read again at approval.
    github.finishCI(repository, sha, { name: "tests" });
    github.finishCI(repository, sha, { name: "lint", conclusion: "failure" });
    github.startCI(repository, sha, { name: "e2e" });
    expect((await proposalOf(releases)).checks).toMatchObject({
      state: "failed",
      problems: [
        { name: "lint", outcome: "failed" },
        { name: "e2e", outcome: "is still running" },
      ],
    });
    const refused = releases.approve(floorId, id, asProposed(proposal));
    await expect(refused).rejects.toThrow(
      '"lint" failed and "e2e" is still running',
    );
    expect(await codeOf(refused)).toBe(releaseErrorCodes.checksFailing);

    github.finishCI(repository, sha, { name: "lint" });
    expect((await proposalOf(releases)).checks.state).toBe("pending");
    expect(
      await codeOf(releases.approve(floorId, id, asProposed(proposal))),
    ).toBe(releaseErrorCodes.checksFailing);
    expect(github.tags(repository)).toHaveLength(1);

    await releases.approve(
      floorId,
      id,
      asProposed(proposal, { releaseAnyway: true }),
    );
    expect(github.releases(repository)).toHaveLength(1);
    expect(events[0]).toMatchObject({ anyway: true });
  });

  it("releases once the checks have passed, a failed one run again by its latest run", async () => {
    const { github, releases, proposal, events } = await usual();
    github.finishCI(repository, proposal.commitSha, { conclusion: "failure" });
    expect(
      await codeOf(
        releases.approve(floorId, proposal.id, asProposed(proposal)),
      ),
    ).toBe(releaseErrorCodes.checksFailing);
    github.finishCI(repository, proposal.commitSha);
    // Ticked though there was no need by then: nothing was overridden.
    await releases.approve(
      floorId,
      proposal.id,
      asProposed(proposal, { releaseAnyway: true }),
    );
    expect(events[0]).toMatchObject({ anyway: false });
  });

  it("counts commit statuses, where it may read them, and says when it may not", async () => {
    const { github, releases, proposal } = await usual();
    github.setStatus(repository, proposal.commitSha, {
      context: "jenkins",
      state: "error",
    });
    expect(proposal.checks.statusesRead).toBe(false);
    github.grantPermissions(repository, { statuses: "read" });
    expect((await proposalOf(releases)).checks).toEqual({
      state: "failed",
      problems: [{ name: "jenkins", outcome: "failed", url: null }],
      statusesRead: true,
    });
    await expect(
      releases.approve(floorId, proposal.id, asProposed(proposal)),
    ).rejects.toThrow('"jenkins" failed');
  });

  it("says which permission is missing, and can be approved once it is given", async () => {
    const { github, releases, before, proposal } = await usual();
    before.createTag = () => {
      throw new GitHubError(
        403,
        "GitHub answered 403: Resource not accessible by personal access token",
      );
    };
    const refused = releases.approve(
      floorId,
      proposal.id,
      asProposed(proposal),
    );
    expect(await codeOf(refused)).toBe(releaseErrorCodes.permissionMissing);
    await expect(refused).rejects.toThrow("Contents: read and write");
    // Nothing is on GitHub, so it may still be edited.
    expect((await proposalOf(releases)).state).toBe("open");
    delete before.createTag;
    await releases.approve(floorId, proposal.id, asProposed(proposal));
    expect(github.releases(repository)).toHaveLength(1);
  });

  it("keeps a release told of badly", async () => {
    const setup = await usual();
    const releases = createReleases({
      store: setup.stores.releases,
      floors: setup.stores.floors,
      github: setup.github,
      events: { publish: () => Promise.reject(new Error("No events.")) },
      say: () => Promise.reject(new Error("No chat.")),
      onError: (error) => {
        setup.errors.push(error);
      },
    });
    await releases.approve(
      floorId,
      setup.proposal.id,
      asProposed(setup.proposal),
    );
    expect(setup.errors).toHaveLength(2);
    expect(await releases.current(floorId)).toBeNull();
  });
});

const lost = () => {
  throw new GitHubError(0, "GitHub could not be reached: socket hang up");
};

/** What must hold however proposals are kept. */
const scenarios: Record<string, (stores: OfficeStores) => Promise<void>> = {
  // Approved twice at the same moment.
  "is made once when approved twice at the same moment": async (stores) => {
    const { github, releases, events, proposal } = await usual(stores);
    const twice = await Promise.all([
      releases.approve(floorId, proposal.id, asProposed(proposal)),
      releases.approve(
        floorId,
        proposal.id,
        asProposed(proposal, { version: "v9.0.0" }),
      ),
    ]);
    expect(twice[1]).toEqual(twice[0]);
    expect(twice[0].version).toBe("v1.5.0");
    expect(github.releases(repository)).toHaveLength(1);
    expect(github.tags(repository)).toHaveLength(2);
    expect(events).toHaveLength(1);
  },
  // Stopped after the tag, before the release; approved again after a
  // restart, with other words: the same release is finished.
  "is finished as approved, after a stop between its tag and its release":
    async (stores) => {
      const setup = await usual(stores);
      const { github, before, proposal } = setup;
      before.createRelease = lost;
      expect(
        await codeOf(
          setup.releases.approve(
            floorId,
            proposal.id,
            asProposed(proposal, { notes: "As approved." }),
          ),
        ),
      ).toBe(releaseErrorCodes.githubFailed);
      delete before.createRelease;
      await land(github, "feat: wish list");
      const again = setup.restart();
      expect(await proposalOf(again)).toMatchObject({
        id: proposal.id,
        state: "publishing",
        notes: "As approved.",
      });
      // Asking again does not lose it.
      expect(await again.propose(floorId, null)).toContain(
        "v1.5.0 is approved and tagged",
      );
      await again.approve(
        floorId,
        proposal.id,
        asProposed(proposal, { version: "v3.0.0", notes: "Other words." }),
      );
      expect(github.releases(repository)).toEqual([
        expect.objectContaining({ tag: "v1.5.0", body: "As approved." }),
      ]);
      expect(github.tags(repository)).toEqual([
        { name: "v1.4.2", sha: expect.any(String) as string },
        { name: "v1.5.0", sha: proposal.commitSha },
      ]);
      expect(setup.events).toHaveLength(1);
    },
  ...Object.fromEntries(
    (["createTag", "createRelease"] as const).map((call) => [
      `is made once when the answer to ${call} was lost`,
      async (stores: OfficeStores) => {
        const setup = await usual(stores);
        const { github, after, proposal } = setup;
        after[call] = lost;
        expect(
          await codeOf(
            setup.releases.approve(floorId, proposal.id, asProposed(proposal)),
          ),
        ).toBe(releaseErrorCodes.githubFailed);
        after[call] = () => undefined;
        await setup
          .restart()
          .approve(floorId, proposal.id, asProposed(proposal));
        expect(github.releases(repository)).toHaveLength(1);
        expect(github.tags(repository)).toHaveLength(2);
        expect(setup.events).toHaveLength(1);
      },
    ]),
  ),
  // Stopped before the tag: nothing is on GitHub, so it is as if it was
  // never approved, its version still the Owner's to change.
  "is as if never approved after a stop before its tag": async (stores) => {
    const setup = await usual(stores);
    const { github, before, proposal } = setup;
    before.createTag = lost;
    await codeOf(
      setup.releases.approve(floorId, proposal.id, asProposed(proposal)),
    );
    delete before.createTag;
    await setup
      .restart()
      .approve(
        floorId,
        proposal.id,
        asProposed(proposal, { version: "v1.6.0" }),
      );
    expect(github.releases(repository).map(({ tag }) => tag)).toEqual([
      "v1.6.0",
    ]);
  },
  // Someone tagged the version on another commit between looking and
  // tagging: refused, the tag where it was.
  "never moves a tag someone put on another commit meanwhile": async (
    stores,
  ) => {
    const setup = await usual(stores);
    const { github, releases, before, proposal } = setup;
    const elsewhere = await land(github, "feat: wish list");
    before.createTag = () => {
      github.pushTag(repository, "v1.5.0", elsewhere);
    };
    expect(
      await codeOf(
        releases.approve(floorId, proposal.id, asProposed(proposal)),
      ),
    ).toBe(releaseErrorCodes.versionTaken);
    expect(github.tags(repository)).toContainEqual({
      name: "v1.5.0",
      sha: elsewhere,
    });
    expect(github.releases(repository)).toEqual([]);
    expect((await proposalOf(releases)).state).toBe("open");
  },
  // A workflow the tag started made the release first.
  "is the one a workflow made first from its tag": async (stores) => {
    const { github, releases, before, proposal } = await usual(stores);
    before.createRelease = () => {
      delete before.createRelease;
      void github.repository(repository).createRelease({
        tag: "v1.5.0",
        name: "From CI",
        body: "",
        sha: proposal.commitSha,
      });
      // The fake answers in turn: this one is asked first.
    };
    const { url } = await releases.approve(
      floorId,
      proposal.id,
      asProposed(proposal),
    );
    expect(url).toContain("/releases/tag/v1.5.0");
    expect(github.releases(repository)).toHaveLength(1);
  },
  // Asked for again, the one before is replaced; discarded, it is gone.
  "is only of the latest proposal, and none once discarded": async (stores) => {
    const { github, releases, proposal } = await usual(stores);
    await land(github, "feat: wish list");
    await releases.propose(floorId, 8);
    const fresh = await proposalOf(releases);
    expect(fresh.id).not.toBe(proposal.id);
    expect(fresh.pullRequests).toBe(3);
    expect(
      await codeOf(
        releases.approve(floorId, proposal.id, asProposed(proposal)),
      ),
    ).toBe(releaseErrorCodes.closed);
    await releases.discard(floorId, proposal.id);
    expect((await proposalOf(releases)).id).toBe(fresh.id);
    await releases.discard(floorId, fresh.id);
    await releases.discard(floorId, fresh.id);
    expect(await releases.current(floorId)).toBeNull();
    expect(
      await codeOf(releases.approve(floorId, fresh.id, asProposed(fresh))),
    ).toBe(releaseErrorCodes.closed);
    expect(await codeOf(releases.discard(floorId, 999))).toBe(
      releaseErrorCodes.notFound,
    );
    expect(await codeOf(releases.discard("no-such", fresh.id))).toBe(
      releaseErrorCodes.notFound,
    );
    expect(github.tags(repository)).toHaveLength(1);
    expect(github.releases(repository)).toEqual([]);
  },
};

describe("one release, however it is approved", () => {
  for (const [name, run] of Object.entries(scenarios)) {
    it(`${name}, in memory`, () => run(memoryStores()));
    postgresTest(`${name}, in Postgres 18`, async ({ database }) => {
      await run(databaseStores(database.db));
    });
  }
});
