import type { EventBus } from "@ai-office/events";
import type { GitHubApp, Repository } from "@ai-office/github";
import type { GitIdentity } from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import type { Notices } from "../notices/notices.ts";
import type { Pipeline } from "../pipeline/pipeline.ts";
import type { SandboxRun } from "../sandbox/runner.ts";
import type { TrailerAgent } from "./identity.ts";
import { publishBranch, type Published } from "./publish.ts";
import {
  SecretInPushError,
  secretsFoundText,
  type PushSecret,
} from "./secret-scan.ts";

// Pushing a sandbox run's branch (PRD FR-19; ADR 0002): AI Office, not the
// Agent, pushes, as the GitHub App, each new commit authored and committed
// as the Floor's Git identity with the Agent's trailer. Every flow whose
// Agent works in a sandbox (coder, QA, docs) pushes this way, and records
// it as `branch.pushed`. The coder's work is rebased onto the default
// branch first, before it goes to review (FR-25.5).
//
// Given the Floor's Secrets, a branch that holds any one's value is not
// pushed (Steering work in flight PRD, FR-193; ADR 0023): the issue is
// handed to the Owner at `needs-human`, an action Notice names each secret
// and the file it is in, never its value, and `push.refused_secret`
// records it. The flow then stops with `SecretInPushError`, whose Notice
// is already raised; should handing it on fail, with a plain error, whose
// reason the flow's own Notice gives.

/** A Floor's Secrets, opened, for the push guard. */
export type PushSecretsOf = (floorId: string) => Promise<readonly PushSecret[]>;

export interface PushRunOptions {
  readonly github: GitHubApp;
  readonly events: EventBus;
  /** Who a Floor's commits are by (FR-68). */
  readonly gitIdentity: (floorId: string) => Promise<GitIdentity>;
  /** Where branches are made ready to push, one directory each. */
  readonly scratchDir: string;
  /** Where to push a repository; its GitHub page plus `.git` by default. */
  readonly pushUrl?: (repository: Repository) => string;
  /**
   * Each Floor's Secrets, opened (ADR 0023): looked for in every push of
   * that Floor's. None looked for without it.
   */
  readonly floorSecrets?: PushSecretsOf;
  /** Hands an issue whose push was refused to the Owner. */
  readonly pipeline?: Pipeline;
  /** Raises the Notice a refused push gives the Owner. */
  readonly notices?: Notices;
}

/** Pushes `run`'s branch as the GitHub App, as the Owner's commits. */
export type PushRun = (input: {
  readonly floor: FloorRecord;
  readonly agentId: string;
  readonly trailer: TrailerAgent;
  readonly issue: number;
  readonly run: SandboxRun;
  /** Rebases it onto the Floor's default branch first, as GitHub has it. */
  readonly rebase?: boolean;
  readonly signal: AbortSignal;
}) => Promise<Published>;

export function createPushRun(options: PushRunOptions): PushRun {
  const { github, events } = options;
  /** Tells of a push refused for `error`'s Floor Secrets, and hands it on. */
  const refused = async (
    floor: FloorRecord,
    agentId: string,
    issue: number,
    branch: string,
    error: SecretInPushError,
  ): Promise<void> => {
    await events.publish({
      type: "push.refused_secret",
      version: 1,
      floorId: floor.id,
      agentId,
      issue,
      branch,
      found: error.found.slice(0, 100).map(({ name, file }) => ({
        name,
        file,
      })),
    });
    const { pipeline, notices } = options;
    if (pipeline === undefined || notices === undefined) {
      throw new Error("No pipeline or Notices to hand the push on with.");
    }
    await pipeline.move(floor, issue, "needs-human", { agentId });
    const url = (await github.repository(floor.repository).getIssue(issue))
      .htmlUrl;
    const reason = `Push refused on #${String(issue)}: ${secretsFoundText(error.found)}. Take the value out of the branch, then move the issue on.`;
    await notices.raise({
      kind: "action",
      title: reason.length <= 200 ? reason : `${reason.slice(0, 199)}…`,
      floorId: floor.id,
      agentId,
      issue: { number: issue, url },
    });
  };

  return async ({ floor, agentId, trailer, issue, run, rebase, signal }) => {
    const client = github.repository(floor.repository);
    const [repository, writable, secrets] = await Promise.all([
      client.get(),
      client.installationToken(),
      options.floorSecrets?.(floor.id),
    ]);
    const published = await publishBranch({
      workspace: run.workspace,
      branch: run.branch,
      upstream: run.upstream,
      identity: await options.gitIdentity(floor.id),
      agent: trailer,
      url: options.pushUrl?.(repository) ?? `${repository.htmlUrl}.git`,
      token: writable.token,
      scratchDir: options.scratchDir,
      ...(rebase === true ? { rebaseOnto: floor.defaultBranch } : {}),
      ...(secrets === undefined ? {} : { secrets }),
      signal,
    }).catch(async (error: unknown) => {
      if (error instanceof SecretInPushError) {
        const told = await refused(
          floor,
          agentId,
          issue,
          run.branch,
          error,
        ).then(
          () => true,
          () => false,
        );
        // Not handed on: the flow's own Notice says why, never the value.
        if (!told) {
          throw new Error(error.message, { cause: error });
        }
      }
      throw error;
    });
    await events.publish({
      type: "branch.pushed",
      version: 1,
      floorId: floor.id,
      agentId,
      issue,
      branch: run.branch,
      sha: published.sha,
      commits: published.commits.length,
      ...(published.rebase === undefined
        ? {}
        : {
            rebase: {
              outcome: published.rebase.outcome,
              onto: published.rebase.onto,
              base: published.rebase.base,
              ...(published.rebase.outcome === "conflict"
                ? { files: published.rebase.files.slice(0, 100) }
                : {}),
            },
          }),
    });
    return published;
  };
}
