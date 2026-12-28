import type { EventBus } from "@ai-office/events";
import {
  isGitHubError,
  type GitHubApp,
  type RepositoryClient,
  type Tag,
} from "@ai-office/github";
import {
  createRedactor,
  floorErrorCodes,
  releaseErrorCodes,
  releaseTag,
  type DeploymentSettings,
  type PublishedRelease,
  type Redactor,
  type ReleaseApproval,
  type ReleaseChecks,
  type ReleaseErrorCode,
  type ReleaseProposal,
} from "@ai-office/shared";

import { withoutDeployments } from "../deployments/checks.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { latestRuns, outcome, runFailed } from "../merge/gate.ts";
import { readCiReleases } from "./ci.ts";
import { releaseNotes } from "./notes.ts";
import type { ReleaseRecord, ReleaseStore } from "./store.ts";
import { changeKind, nextVersion, versionTags } from "./version.ts";

// Releases (Releases PRD, FR-380 to FR-393): "release" in a Floor's Manager
// chat proposes a version and notes from the pull requests merged since the
// last release, read from GitHub and written in plain code: no Model is
// asked, and none can propose, approve or publish one. Nothing is tagged
// until the Owner approves it here. AI Office then, as the GitHub App,
// tags the commit the proposal showed and publishes the release.
//
// Everything done to a Floor's proposal is done one thing at a time, and
// what the Owner approved is kept before GitHub is asked for anything. So
// approving twice at once, after a restart or after a failure halfway
// finishes the one release: its tag and its release are each looked for
// before they are made, and a tag on another commit is never moved.

/** Why a release was refused; `code` is one of `releaseErrorCodes`. */
export class ReleaseError extends Error {
  readonly code: ReleaseErrorCode;

  constructor(code: ReleaseErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ReleaseError";
    this.code = code;
  }
}

export interface Releases {
  /**
   * Proposes a release of the Floor's repository, in answer to the Owner's
   * message, or says why there is none to propose, in words (FR-380 to
   * FR-387).
   */
  propose(floorId: string, messageId: number | null): Promise<string>;
  /** The Floor's open proposal, with its commit's checks as they are now. */
  current(floorId: string): Promise<ReleaseProposal | null>;
  /** Tags and publishes it, as the Owner approved it (FR-386 to FR-392). */
  approve(
    floorId: string,
    id: number,
    approval: ReleaseApproval,
  ): Promise<PublishedRelease>;
  /** Discards it (FR-393): it can no longer be approved. */
  discard(floorId: string, id: number): Promise<void>;
  /** Discards an archived Floor's, as it has none (FR-381). */
  end(floorId: string): Promise<void>;
}

export interface ReleasesOptions {
  readonly store: ReleaseStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly github: Pick<GitHubApp, "repository">;
  readonly events: Pick<EventBus, "publish">;
  /**
   * Says in the Floor's Manager chat that a release is published, in
   * answer to the message that asked for it.
   */
  readonly say: (
    floorId: string,
    text: string,
    replyTo: number | null,
  ) => Promise<void>;
  /** Hides credentials in the notes, as proposed and as approved. */
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** A release is published, but could not be told of. */
  readonly onError?: (error: unknown) => void;
}

const short = (sha: string): string => sha.slice(0, 7);
const plural = (count: number, word: string): string =>
  `${String(count)} ${word}${count === 1 ? "" : "s"}`;
const listed = (all: readonly string[]): string =>
  all.length <= 1
    ? (all[0] ?? "")
    : `${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}`;

const unreadChecks: ReleaseChecks = {
  state: "unknown",
  problems: [],
  statusesRead: true,
};

/** The checks on a commit, each by its latest run (FR-388). */
export async function checksOn(
  client: RepositoryClient,
  sha: string,
  /** The Floor's: its workflow's own runs are no checks of the commit. */
  deployments: DeploymentSettings | null,
): Promise<ReleaseChecks> {
  const [runs, statuses] = await Promise.all([
    client.listCheckRuns(sha),
    client.listCommitStatuses(sha),
  ]);
  const latest = latestRuns(
    await withoutDeployments(client, deployments, sha, runs),
  );
  const failed = [
    ...latest.filter(runFailed).map(({ name, conclusion, htmlUrl }) => ({
      name,
      outcome: outcome(conclusion),
      url: htmlUrl === "" ? null : htmlUrl,
    })),
    ...(statuses ?? [])
      .filter(({ state }) => state === "failure" || state === "error")
      .map(({ context, url }) => ({ name: context, outcome: "failed", url })),
  ];
  const running = [
    ...latest
      .filter(({ status }) => status !== "completed")
      .map(({ name, htmlUrl }) => ({
        name,
        outcome: "is still running",
        url: htmlUrl === "" ? null : htmlUrl,
      })),
    ...(statuses ?? [])
      .filter(({ state }) => state === "pending")
      .map(({ context, url }) => ({
        name: context,
        outcome: "is still running",
        url,
      })),
  ];
  return {
    state:
      failed.length > 0
        ? "failed"
        : running.length > 0
          ? "pending"
          : latest.length + (statuses?.length ?? 0) === 0
            ? "none"
            : "passed",
    problems: [...failed, ...running],
    statusesRead: statuses !== undefined,
  };
}

/** The highest version tag among a commit's ancestors (FR-383). */
async function lastRelease(
  client: RepositoryClient,
  tags: readonly Tag[],
  head: string,
): Promise<Tag | undefined> {
  for (const tag of versionTags(tags)) {
    if (tag.sha === head) {
      return tag;
    }
    try {
      if ((await client.compareBranches(tag.sha, head)).behindBy === 0) {
        return tag;
      }
    } catch (error) {
      // A tag on a history of its own shares no commit with the branch.
      if (!isGitHubError(error, 404)) {
        throw error;
      }
    }
  }
  return undefined;
}

export function createReleases(options: ReleasesOptions): Releases {
  const { store, github } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());

  /** What is being done to each Floor's proposal, one thing at a time. */
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <Result>(
    floorId: string,
    work: () => Promise<Result>,
  ): Promise<Result> => {
    const done = (turns.get(floorId) ?? Promise.resolve()).then(work);
    const settled = done.catch(() => undefined);
    turns.set(floorId, settled);
    void settled.then(() => {
      if (turns.get(floorId) === settled) {
        turns.delete(floorId);
      }
    });
    return done;
  };

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    return floor;
  };
  const floorInUse = async (floorId: string): Promise<FloorRecord> => {
    const floor = await floorOf(floorId);
    if (floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `${floor.name} is archived, so nothing is released from it.`,
      );
    }
    return floor;
  };

  /** GitHub's own words for a failure. */
  const reasonOf = (error: unknown): string =>
    redactor.redactText(error instanceof Error ? error.message : String(error));

  /** Whether it says that GitHub does not let the connection do this. */
  const notAllowed = (error: unknown): boolean =>
    isGitHubError(error, 404) ||
    (isGitHubError(error, 403) && !/rate limit/i.test(error.message));

  const permissionError = (
    action: string,
    repository: string,
    error: unknown,
  ): ReleaseError =>
    new ReleaseError(
      releaseErrorCodes.permissionMissing,
      `GitHub did not let AI Office ${action}: its GitHub App or access token needs the permission Contents: read and write on ${repository}. Give it that, then approve again. (${reasonOf(error)})`,
      { cause: error },
    );

  /** Tells of the release: an event for the Activity Feed, and the chat. */
  const tell = async (release: ReleaseRecord, url: string): Promise<void> => {
    const told = await Promise.allSettled([
      options.events.publish({
        type: "release.published",
        version: 1,
        floorId: release.floorId,
        tag: release.version,
        url,
        sha: release.commitSha,
        pullRequests: release.pullRequests,
        anyway: release.anyway,
      }),
      options.say(
        release.floorId,
        `Released ${release.version} of ${release.repository}, on commit ${short(release.commitSha)}: ${url}`,
        release.messageId,
      ),
    ]);
    for (const each of told) {
      if (each.status === "rejected") {
        options.onError?.(each.reason);
      }
    }
  };

  /**
   * Publishes the release of a proposal whose tag is on its commit, unless
   * GitHub has it already: from an earlier try, or from a workflow the tag
   * started.
   */
  const publish = async (
    client: RepositoryClient,
    release: ReleaseRecord,
  ): Promise<PublishedRelease> => {
    const { version: tag, notes: body, commitSha: sha } = release;
    let onGitHub = await client.getRelease(tag);
    if (onGitHub === undefined) {
      try {
        onGitHub = await client.createRelease({ tag, name: tag, body, sha });
      } catch (error) {
        onGitHub = isGitHubError(error, 422)
          ? await client.getRelease(tag)
          : undefined;
        if (onGitHub === undefined) {
          throw notAllowed(error)
            ? permissionError(
                `publish ${tag}, though it is tagged,`,
                release.repository,
                error,
              )
            : error;
        }
      }
    }
    const url = onGitHub.htmlUrl;
    await store.published(release.id, url, now());
    await tell(release, url);
    return { version: tag, url };
  };

  /** Tags the approved commit; the proposal is open again if it cannot be. */
  const tagCommit = async (
    client: RepositoryClient,
    { id, version, commitSha, repository }: ReleaseRecord,
  ): Promise<void> => {
    try {
      await client.createTag(version, commitSha);
    } catch (error) {
      if (!isGitHubError(error) || error.status === 0 || error.status >= 500) {
        // It may have been tagged: approving again finds out.
        throw error;
      }
      const tagged = isGitHubError(error, 422)
        ? await client.getTag(version)
        : undefined;
      if (tagged?.sha === commitSha) {
        return;
      }
      await store.reopen(id, now());
      if (tagged !== undefined) {
        throw taken(version, tagged);
      }
      throw notAllowed(error)
        ? permissionError(`tag ${version}`, repository, error)
        : error;
    }
  };

  const taken = (version: string, tagged: Tag): ReleaseError =>
    new ReleaseError(
      releaseErrorCodes.versionTaken,
      `There is a tag ${version} already, on commit ${short(tagged.sha)}, and AI Office never moves a tag: give another version.`,
    );

  const closed = (message: string): ReleaseError =>
    new ReleaseError(releaseErrorCodes.closed, message);

  /** The proposal, unless the Floor has no such one. */
  const proposalOf = async (
    floorId: string,
    id: number,
  ): Promise<ReleaseRecord> => {
    const proposal = await store.get(floorId, id);
    if (proposal === undefined) {
      throw new ReleaseError(
        releaseErrorCodes.notFound,
        "The Floor has no such release proposal.",
      );
    }
    return proposal;
  };

  const approve = async (
    floorId: string,
    id: number,
    approval: ReleaseApproval,
  ): Promise<PublishedRelease> => {
    let proposal = await proposalOf(floorId, id);
    if (proposal.state === "published" && proposal.url !== null) {
      return { version: proposal.version, url: proposal.url };
    }
    const floor = await floorInUse(floorId);
    if (proposal.state !== "open" && proposal.state !== "publishing") {
      throw closed(
        proposal.state === "replaced"
          ? "A newer proposal replaced this one: approve that one."
          : 'This proposal was discarded: type "release" in the Manager chat for another.',
      );
    }
    if (floor.repository.toLowerCase() !== proposal.repository.toLowerCase()) {
      throw closed(
        `This proposal is of ${proposal.repository}, which is no longer the Floor's repository: type "release" for another.`,
      );
    }
    const client = github.repository(proposal.repository);
    if (proposal.state === "publishing") {
      const tagged = await client.getTag(proposal.version);
      if (tagged?.sha === proposal.commitSha) {
        // Approved, and tagged, before: the same release is finished.
        return publish(client, proposal);
      }
      await store.reopen(id, now());
    }
    const version = releaseTag(approval.version, proposal.lastVersion);
    const tagged = await client.getTag(version);
    if (tagged !== undefined) {
      throw taken(version, tagged);
    }
    const reading = checksOn(client, proposal.commitSha, floor.deployments);
    const { problems, state: checked } = await (approval.releaseAnyway
      ? reading.catch(() => unreadChecks)
      : reading);
    if (problems.length > 0 && !approval.releaseAnyway) {
      throw new ReleaseError(
        releaseErrorCodes.checksFailing,
        `Commit ${short(proposal.commitSha)} is not ready to release: ${listed(
          problems.map(({ name, outcome: how }) => `"${name}" ${how}`),
        )}. Approve it once ${problems.length === 1 ? "it has" : "they have"} passed, or tick Release anyway.`,
      );
    }
    // Kept before GitHub is asked for anything, so a crash from here on
    // leaves what to finish.
    const approved = await store.approve(
      id,
      {
        version,
        notes: redactor.redactText(approval.notes),
        // Kept only when there was something to override.
        anyway: problems.length > 0 || checked === "unknown",
      },
      now(),
    );
    if (approved === undefined) {
      throw closed("This proposal is no longer open.");
    }
    proposal = approved;
    await tagCommit(client, proposal);
    return publish(client, proposal);
  };

  const propose = async (
    floorId: string,
    messageId: number | null,
  ): Promise<string> => {
    const { repository } = await floorInUse(floorId);
    const client = github.repository(repository);
    const before = await store.current(floorId);
    if (before?.state === "publishing") {
      const tagged = await client.getTag(before.version);
      if (tagged?.sha === before.commitSha) {
        return `${before.version} is approved and tagged, but its release is not published yet: approve it again below to finish it, or discard it first.`;
      }
    }
    /** Says why there is none, which the one before is no longer true of. */
    const none = async (why: string): Promise<string> => {
      await store.close(floorId, "replaced", now());
      return why;
    };
    const { defaultBranch: branch } = await client.get();
    // The commit from here on: whatever merges next is not in it (FR-390).
    const head = await client.getBranch(branch);
    if (head === undefined) {
      return none(`${repository} has no commit to release on ${branch}.`);
    }
    const tags = await client.listTags();
    const last = await lastRelease(client, tags, head.sha);
    const landed = await client.pullRequestsLanded(last?.sha ?? null, head.sha);
    const version = nextVersion(
      last?.name ?? null,
      landed.map(changeKind),
      new Set(tags.map(({ name }) => name)),
    );
    const ci = await readCiReleases(client, head.sha, version);
    if (ci.releasedBy !== undefined) {
      return none(
        `${repository} releases itself from CI: ${ci.releasedBy.file} ${ci.releasedBy.why}. A release from here would get in its way, so none is proposed.`,
      );
    }
    if (landed.length === 0) {
      return none(
        last === undefined
          ? `No pull request has merged into ${branch} yet, so there is nothing to release.`
          : `No pull request has merged into ${branch} since ${last.name}, so there is nothing to release.`,
      );
    }
    // Archived meanwhile: an archived Floor has no proposal (FR-381).
    await floorInUse(floorId);
    await store.propose(
      {
        floorId,
        repository,
        version,
        lastVersion: last?.name ?? null,
        commitSha: head.sha,
        branch,
        notes: redactor.redactText(releaseNotes(landed)),
        pullRequests: landed.length,
        workflows: ci.onTag,
        messageId,
      },
      now(),
    );
    return [
      `I propose ${version}, ${last === undefined ? "the first release" : `after ${last.name}`}, with ${plural(landed.length, "pull request")}, on commit ${short(head.sha)} of ${branch}.`,
      ...(ci.onTag.length === 0
        ? []
        : [`Its tag will start ${listed(ci.onTag)}.`]),
      "Change its version and notes below, then approve it: nothing is tagged or published until you do.",
    ].join(" ");
  };

  /** `work`, with a failure of GitHub's as a `ReleaseError`. */
  const asking = async <Result>(
    work: () => Promise<Result>,
  ): Promise<Result> => {
    try {
      return await work();
    } catch (error) {
      throw isGitHubError(error)
        ? new ReleaseError(
            releaseErrorCodes.githubFailed,
            `${reasonOf(error)} Approve it again: that finishes the same release.`,
            { cause: error },
          )
        : error;
    }
  };

  return {
    propose: (floorId, messageId) =>
      inTurn(floorId, () => propose(floorId, messageId)),

    async current(floorId) {
      const floor = await floorOf(floorId);
      const proposal = await store.current(floorId);
      if (proposal === undefined || floor.archivedAt !== null) {
        return null;
      }
      const { state } = proposal;
      if (state !== "open" && state !== "publishing") {
        return null;
      }
      return {
        id: proposal.id,
        repository: proposal.repository,
        state,
        version: proposal.version,
        lastVersion: proposal.lastVersion,
        commitSha: proposal.commitSha,
        branch: proposal.branch,
        notes: proposal.notes,
        pullRequests: proposal.pullRequests,
        workflows: [...proposal.workflows],
        checks: await checksOn(
          github.repository(proposal.repository),
          proposal.commitSha,
          floor.deployments,
        ).catch(() => unreadChecks),
        createdAt: proposal.createdAt.toISOString(),
      };
    },

    approve: (floorId, id, approval) =>
      inTurn(floorId, () => asking(() => approve(floorId, id, approval))),

    discard: (floorId, id) =>
      inTurn(floorId, async () => {
        const { state, version, url } = await proposalOf(floorId, id);
        if (state === "published") {
          throw closed(`${version} is published already: ${url ?? ""}`);
        }
        if (state === "open" || state === "publishing") {
          await store.close(floorId, "discarded", now());
        }
      }),

    end: (floorId) =>
      inTurn(floorId, async () => {
        await store.close(floorId, "discarded", now());
      }),
  };
}
