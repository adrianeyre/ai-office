import { randomUUID } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import {
  isGitHubError,
  type GitHubApp,
  type RepositoryClient,
} from "@ai-office/github";
import {
  createRedactor,
  deploymentActions,
  deploymentErrorCodes,
  deploymentInputs,
  environmentKinds,
  floorErrorCodes,
  type DeployedPullRequest,
  type Deployment,
  type DeploymentErrorCode,
  type DeploymentSettings,
  type DeploymentWorkflows,
  type EndedDeploymentState,
  type EnvironmentKind,
  type FloorDeployments,
  type MergedIssues,
  type Redactor,
} from "@ai-office/shared";

import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { createTurns } from "../in-turn.ts";
import type { MergeWatch } from "../merge-watch/merge-watch.ts";
import {
  NoticeOutdatedError,
  type NoticeActionHandler,
  type Notices,
} from "../notices/notices.ts";
import { checksOn } from "../releases/releases.ts";
import { createRounds } from "../rounds.ts";
import type {
  DeploymentRecord,
  DeploymentStore,
  DeploymentWatchRecord,
} from "./store.ts";
import {
  deployedNotice,
  endings,
  failedNotice,
  missingPermission,
  readyNotice,
  refusedText,
  rolledBackNotice,
  short,
  type RollbackOffer,
} from "./words.ts";
import { deploymentWorkflows } from "./workflows.ts";

// Deployments (their PRD, FR-435 to FR-448; ADR 0031): the repository's own
// deployment workflow, started for one Environment and one commit.
//
// - **Staging follows a merge** once Merge Watch sees the default branch
//   green. While one runs only the newest commit waits.
// - **Production, and every rollback, is the Owner's** (`deploy`,
//   `rollBack`), which only a signed-in Owner's request or Notice reaches.
//   No Model is asked, and none is given a way to call these.
// - **One is kept before GitHub is asked for it**, and its run's title
//   carries its id. After a restart, or an answer that never came, the run
//   is looked for by that id before GitHub is asked again.
// - **What cannot be seen to succeed has not**: a run that is never found,
//   or has no end after an hour, is unknown.
//
// Everything done on a Floor is done one thing at a time.

/** Why it was refused; `code` is one of `deploymentErrorCodes`. */
export class DeploymentError extends Error {
  readonly code: DeploymentErrorCode;

  constructor(
    code: DeploymentErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DeploymentError";
    this.code = code;
  }
}

export interface DeploymentsOptions {
  readonly store: DeploymentStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly github: Pick<GitHubApp, "repository">;
  readonly mergeWatch: Pick<MergeWatch, "atHead" | "status">;
  readonly notices: Notices;
  readonly events: EventBus;
  readonly redactor?: Redactor;
  /** How often each Floor is looked at; otherwise a minute, or less. */
  readonly intervalMs?: number;
  readonly now?: () => Date;
  readonly newId?: () => string;
  /** Told when a Floor could not be looked at; it is tried again. */
  readonly onError?: (error: unknown, floorId: string) => void;
}

export interface Deployments {
  /** Looks at every Floor now, then every minute. */
  start(): void;
  stop(): Promise<void>;
  /** Something changed on the Floor's repository: looks at it at once. */
  changed(floorId: string): void;
  /** Follows, starts and offers what there is on the Floor, now. */
  look(floorId: string): Promise<void>;
  /**
   * The default branch's workflows that can be started by hand, and what
   * each lacks for these Environments (FR-436, FR-437).
   */
  workflows(
    floorId: string,
    names?: Pick<DeploymentSettings, "production" | "staging">,
  ): Promise<DeploymentWorkflows>;
  /** What is live, under way and ready (FR-447). */
  overview(floorId: string): Promise<FloorDeployments>;
  /** Deploys to production the commit the Owner was shown (FR-439). */
  deploy(floorId: string, commitSha: string): Promise<Deployment>;
  /** Rolls a failed one back, to the commit the Owner was shown (FR-445). */
  rollBack(floorId: string, id: string, commitSha: string): Promise<Deployment>;
  /** The Owner has seen that production was rolled back (FR-446). */
  seen(floorId: string, id: string): Promise<void>;
  /** Which Environments each merged issue has reached (FR-447). */
  merged(floorId: string): Promise<MergedIssues>;
  /**
   * Since when all of these merged pull requests are live in production:
   * null when any is not, or undefined on a Floor without Deployments
   * (Outcome Checks PRD, FR-519).
   */
  liveSince(
    floorId: string,
    pullRequests: readonly number[],
  ): Promise<Date | null | undefined>;
}

/** After this long without an end, a run is unknown (FR-442). */
export const deploymentTimeoutMs = 60 * 60_000;
/** How long a run GitHub never confirmed is looked for before asking again. */
export const askAgainMs = 5 * 60_000;
/** How long a head may take to start its checks. */
const settledMs = 10 * 60_000;
/** How many commits are looked back over for one whose checks passed. */
const checkedCommits = 10;
/** The most pull requests whose files are read for a migration. */
const maxReadForMigrations = 100;
const maxRemembered = 500;
/** How many merges back an issue's Environments are said. */
const maxMergedIssues = 200;

/** Where frameworks keep database migrations. */
const migration =
  /(?:^|\/)(?:db\/migrate|migrations?|alembic|flyway|liquibase)\/|\.migration\.[cm]?[jt]s$|(?:^|\/)schema\.(?:prisma|sql|rb)$/i;
export const isMigration = (path: string): boolean => migration.test(path);

const view = (record: DeploymentRecord): Deployment => ({
  id: record.id,
  environment: record.environment,
  environmentName: record.environmentName,
  commitSha: record.commitSha,
  state: record.state,
  rollback: record.rollsBack !== null,
  pullRequests: record.pullRequests,
  reason: record.reason,
  runUrl: record.runUrl,
  createdAt: record.createdAt.toISOString(),
  endedAt: record.endedAt?.toISOString() ?? null,
});

const notReady = (message: string): DeploymentError =>
  new DeploymentError(deploymentErrorCodes.notReady, message);

export function createDeployments(options: DeploymentsOptions): Deployments {
  const { store, floors, github, mergeWatch, notices, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const inTurn = createTurns();

  const reasonOf = (error: unknown): string =>
    redactor
      .redactText(error instanceof Error ? error.message : String(error))
      .replaceAll(/\s+/g, " ")
      .trim()
      .slice(0, 500);

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    return floor;
  };
  const inUse = async (floorId: string): Promise<FloorRecord> => {
    const floor = await floorOf(floorId);
    if (floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `${floor.name} is archived, so nothing is deployed from it.`,
      );
    }
    return floor;
  };

  /** What landed between two commits, which never changes. */
  const landed = new Map<string, DeployedPullRequest[]>();
  const landedBetween = async (
    client: RepositoryClient,
    repository: string,
    since: string | null,
    head: string,
  ): Promise<DeployedPullRequest[]> => {
    if (since === head) {
      return [];
    }
    const key = `${repository}/${since ?? ""}..${head}`;
    const known = landed.get(key);
    if (known !== undefined) {
      return known;
    }
    const found = (await client.pullRequestsLanded(since, head)).map(
      ({ number, title, htmlUrl }) => ({
        number,
        title: redactor.redactText(title).replaceAll(/\s+/g, " ").slice(0, 300),
        url: htmlUrl,
      }),
    );
    landed.set(key, found);
    for (const oldest of landed.keys()) {
      if (landed.size <= maxRemembered) {
        break;
      }
      landed.delete(oldest);
    }
    return found;
  };

  /** The same, saying which changed a database migration (FR-445). */
  const withMigrations = async (
    client: RepositoryClient,
    pullRequests: readonly DeployedPullRequest[],
  ): Promise<DeployedPullRequest[]> => {
    const read: DeployedPullRequest[] = [];
    for (const [index, pullRequest] of pullRequests.entries()) {
      read.push(
        index < maxReadForMigrations
          ? {
              ...pullRequest,
              migration: (
                await client.listPullRequestFiles(pullRequest.number)
              ).some(({ path }) => isMigration(path)),
            }
          : pullRequest,
      );
    }
    return read;
  };

  const lastSucceeded = async (
    floorId: string,
    environment: EnvironmentKind,
  ): Promise<DeploymentRecord | undefined> =>
    (await store.inState(floorId, environment, "succeeded"))[0];

  const dismiss = async (noticeId: string | null | undefined) => {
    if (noticeId !== null && noticeId !== undefined) {
      // Closed already, or being acted on, when it closes itself.
      await notices.dismiss(noticeId).catch(() => undefined);
    }
  };

  const update = async (
    record: DeploymentRecord,
    changes: Partial<Omit<DeploymentRecord, "id" | "floorId" | "createdAt">>,
  ): Promise<DeploymentRecord> =>
    (await store.update(record.id, changes)) ?? { ...record, ...changes };

  const about = (record: DeploymentRecord) =>
    ({
      version: 1,
      floorId: record.floorId,
      deploymentId: record.id,
      environment: record.environment,
      name: record.environmentName,
      sha: record.commitSha,
      rollback: record.rollsBack !== null,
    }) as const;

  /** The last commit that worked there, and what going back takes out. */
  const rollbackOf = async (
    client: RepositoryClient,
    record: DeploymentRecord,
  ): Promise<RollbackOffer | undefined> => {
    const last = await lastSucceeded(record.floorId, "production");
    return last === undefined
      ? undefined
      : {
          commitSha: last.commitSha,
          pullRequests: await withMigrations(
            client,
            await landedBetween(
              client,
              record.repository,
              last.commitSha,
              record.commitSha,
            ),
          ),
        };
  };

  /** Says how one ended (FR-444, FR-446, FR-448). */
  const tell = async (
    floor: FloorRecord,
    record: DeploymentRecord,
  ): Promise<void> => {
    const state = record.state as EndedDeploymentState;
    let noticeId: string | null = null;
    if (state !== "succeeded") {
      const offer =
        record.environment === "production"
          ? await rollbackOf(github.repository(record.repository), record)
          : undefined;
      ({ id: noticeId } = await notices.raise(
        failedNotice(floor, record, offer),
      ));
    } else if (record.environment === "production") {
      ({ id: noticeId } = await notices.raise(
        record.rollsBack === null
          ? deployedNotice(floor, record)
          : rolledBackNotice(floor, record),
      ));
    }
    await update(record, { toldAt: now(), noticeId });
    // What came before it in the Environment is over.
    for (const before of await store.recent(record.floorId, 20)) {
      if (
        before.id !== record.id &&
        before.environment === record.environment &&
        before.createdAt <= record.createdAt &&
        !(before.rollsBack !== null && before.seenAt === null)
      ) {
        await dismiss(before.noticeId);
      }
    }
    await events.publish({
      type: "deployment.ended",
      ...about(record),
      state,
      pullRequests: record.pullRequests.length,
      ...(record.runUrl === null ? {} : { url: record.runUrl }),
    });
  };

  const end = async (
    floor: FloorRecord,
    record: DeploymentRecord,
    state: EndedDeploymentState,
    reason = "",
  ): Promise<DeploymentRecord> => {
    const ended = await update(record, {
      state,
      endedAt: now(),
      // Why a rollback was made is kept beside why it failed.
      reason: [record.reason, reason].filter((each) => each !== "").join(" "),
    });
    // Kept as ended whatever happens: one not told of is told of later.
    await tell(floor, ended).catch((error: unknown) => {
      options.onError?.(error, floor.id);
    });
    return ended;
  };

  /** Asks GitHub for its run, once what was asked is kept. */
  const ask = async (
    floor: FloorRecord,
    record: DeploymentRecord,
  ): Promise<DeploymentRecord> => {
    const asked = await update(record, { requestedAt: now() });
    try {
      await github.repository(record.repository).runWorkflow(record.workflow, {
        ref: record.branch,
        inputs: {
          [deploymentInputs.commit]: record.commitSha,
          [deploymentInputs.environment]: record.environmentName,
          [deploymentInputs.deployment]: record.id,
        },
      });
    } catch (error) {
      if (
        isGitHubError(error) &&
        [400, 401, 403, 404, 422].includes(error.status) &&
        !/rate limit/i.test(error.message)
      ) {
        return end(
          floor,
          asked,
          "failed",
          redactor.redactText(refusedText(error)).slice(0, 500),
        );
      }
      // It may have been started: its run is looked for first.
      options.onError?.(error, record.floorId);
      return asked;
    }
    return update(asked, { acceptedAt: now() });
  };

  const begin = async (
    floor: FloorRecord,
    record: DeploymentRecord,
  ): Promise<DeploymentRecord> => {
    const started = await update(record, {
      state: "starting",
      startedAt: now(),
    });
    await events.publish({
      type: "deployment.started",
      ...about(started),
      pullRequests: started.pullRequests.length,
    });
    return ask(floor, started);
  };

  /** Where one under way has got to on GitHub (FR-442). */
  const follow = async (
    floor: FloorRecord,
    record: DeploymentRecord,
  ): Promise<DeploymentRecord> => {
    const at = now().getTime();
    const since = record.startedAt ?? record.createdAt;
    const overdue = at - since.getTime() >= deploymentTimeoutMs;
    const client = github.repository(record.repository);
    try {
      if (record.requestedAt === null) {
        return overdue
          ? await end(floor, record, "unknown", "It was never started.")
          : await ask(floor, record);
      }
      const run =
        record.runId === null
          ? (
              await client.workflowRuns(record.workflow, {
                since: new Date(since.getTime() - 60_000),
              })
            ).find(({ title }) => title.includes(record.id))
          : await client.workflowRun(record.runId);
      if (run === undefined) {
        if (overdue) {
          return await end(
            floor,
            record,
            "unknown",
            `No run of ${record.workflow} with its id in the title was found in 60 minutes.`,
          );
        }
        return record.acceptedAt === null &&
          at - record.requestedAt.getTime() >= askAgainMs
          ? await ask(floor, record)
          : record;
      }
      const found = { runId: run.id, runUrl: run.htmlUrl };
      if (run.status === "completed") {
        const { conclusion } = run;
        return await end(
          floor,
          await update(record, found),
          conclusion === "success"
            ? "succeeded"
            : conclusion === "cancelled"
              ? "cancelled"
              : "failed",
          conclusion === "success" ||
            conclusion === "cancelled" ||
            conclusion === "failure"
            ? ""
            : `GitHub says that its run ended with “${reasonOf(conclusion ?? "no conclusion")}”.`,
        );
      }
      const state = run.status === "waiting" ? "waiting_for_github" : "running";
      const followed =
        record.runId === run.id && record.state === state
          ? record
          : await update(record, { ...found, state });
      return overdue
        ? await end(
            floor,
            followed,
            "unknown",
            state === "waiting_for_github"
              ? "GitHub's protection rules still held its run after 60 minutes."
              : "Its run had not ended after 60 minutes.",
          )
        : followed;
    } catch (error) {
      if (!overdue) {
        throw error;
      }
      return end(
        floor,
        record,
        "unknown",
        `GitHub could not be read for how it ended: ${reasonOf(error)}`,
      );
    }
  };

  const newRecord = (
    floor: FloorRecord,
    settings: DeploymentSettings,
    fields: Pick<
      DeploymentRecord,
      "environment" | "commitSha" | "pullRequests" | "rollsBack" | "reason"
    >,
  ): DeploymentRecord => ({
    id: newId(),
    floorId: floor.id,
    environmentName:
      fields.environment === "staging"
        ? (settings.staging ?? settings.production)
        : settings.production,
    repository: floor.repository,
    branch: floor.defaultBranch,
    workflow: settings.workflow,
    state: "waiting",
    runId: null,
    runUrl: null,
    createdAt: now(),
    startedAt: null,
    requestedAt: null,
    acceptedAt: null,
    endedAt: null,
    toldAt: null,
    noticeId: null,
    seenAt: null,
    ...fields,
  });

  /** What a commit brings to staging, as staging is now. */
  const staged = async (
    floor: FloorRecord,
    client: RepositoryClient,
    watch: DeploymentWatchRecord,
    commitSha: string,
  ): Promise<DeployedPullRequest[]> =>
    landedBetween(
      client,
      floor.repository,
      (await lastSucceeded(floor.id, "staging"))?.commitSha ??
        watch.baselineSha,
      commitSha,
    );

  /** Puts what merged in line for staging, once it is green (FR-438). */
  const stage = async (
    floor: FloorRecord,
    settings: DeploymentSettings,
    client: RepositoryClient,
    watch: DeploymentWatchRecord,
  ): Promise<DeploymentWatchRecord> => {
    if (
      watch.headSha === watch.consideredSha ||
      // Pushed by hand, or a release's own commit: no merge to deploy.
      (
        await landedBetween(
          client,
          floor.repository,
          watch.consideredSha,
          watch.headSha,
        )
      ).length === 0 ||
      (await client.mayRunWorkflows()) === false
    ) {
      return watch;
    }
    const stands = await mergeWatch.atHead(
      floor.id,
      now().getTime() - watch.headAt.getTime() >= settledMs,
    );
    if (
      stands === undefined ||
      stands.state === "broken" ||
      stands.state === "waiting" ||
      // The one that counts may be older than what is there.
      (
        await landedBetween(
          client,
          floor.repository,
          watch.consideredSha,
          stands.sha,
        )
      ).length === 0
    ) {
      return watch;
    }
    const considered = { ...watch, consideredSha: stands.sha };
    const [newest] = (await store.recent(floor.id, 50)).filter(
      ({ environment }) => environment === "staging",
    );
    if (newest?.commitSha !== stands.sha) {
      const commit = {
        commitSha: stands.sha,
        pullRequests: await staged(floor, client, watch, stands.sha),
      };
      const [waiting] = await store.inState(floor.id, "staging", "waiting");
      if (waiting === undefined) {
        await store.add(
          newRecord(floor, settings, {
            environment: "staging",
            rollsBack: null,
            reason: "",
            ...commit,
          }),
        );
      } else {
        // Only the newest waits (FR-441).
        await update(waiting, commit);
      }
    }
    await store.setWatch(considered);
    return considered;
  };

  /** Rollbacks the Owner has not said they saw (FR-446). */
  const unseenRollback = async (
    floorId: string,
  ): Promise<DeploymentRecord | undefined> =>
    (await store.recent(floorId, 50)).find(
      ({ environment, rollsBack, seenAt, endedAt }) =>
        environment === "production" &&
        rollsBack !== null &&
        seenAt === null &&
        endedAt !== null,
    );

  /** Whether a commit's own checks passed, on a branch that is not broken. */
  const isGreen = async (
    floor: FloorRecord,
    client: RepositoryClient,
    sha: string,
  ): Promise<boolean> =>
    (await mergeWatch.status(floor.id))?.state !== "broken" &&
    (await checksOn(client, sha, floor.deployments)).state === "passed";

  type Ready =
    | {
        readonly commitSha: string;
        readonly pullRequests: DeployedPullRequest[];
      }
    | { readonly why: string };

  /** What production would get of a commit: only what is newer than it has. */
  const bring = async (
    floor: FloorRecord,
    client: RepositoryClient,
    commitSha: string,
  ): Promise<Ready> => {
    const live = await lastSucceeded(floor.id, "production");
    if (
      live !== undefined &&
      (live.commitSha === commitSha ||
        (await client.compareBranches(live.commitSha, commitSha)).aheadBy === 0)
    ) {
      return { why: "Production already has the newest commit it may have." };
    }
    return {
      commitSha,
      pullRequests: await landedBetween(
        client,
        floor.repository,
        live?.commitSha ?? null,
        commitSha,
      ),
    };
  };

  /** Why production may have nothing now, whichever commit it is. */
  const held = async (
    floor: FloorRecord,
    client: RepositoryClient,
  ): Promise<string | undefined> => {
    const rolledBack = await unseenRollback(floor.id);
    if (rolledBack !== undefined) {
      return `Production was rolled back to ${short(rolledBack.commitSha)}. Say that you have seen it to deploy again.`;
    }
    return (await client.mayRunWorkflows()) === false
      ? missingPermission
      : undefined;
  };

  /** The commit **Deploy** is offered for (FR-439), or why there is none. */
  const readyFor = async (
    floor: FloorRecord,
    settings: DeploymentSettings,
    client: RepositoryClient,
    headSha: string,
  ): Promise<Ready> => {
    const why = await held(floor, client);
    if (why !== undefined) {
      return { why };
    }
    if (settings.staging !== null) {
      const last = await lastSucceeded(floor.id, "staging");
      return last === undefined
        ? {
            why: `Nothing has been deployed to ${settings.staging} yet. It follows the next merge.`,
          }
        : bring(floor, client, last.commitSha);
    }
    const live = await lastSucceeded(floor.id, "production");
    for (const { sha } of await client.listCommits(headSha, checkedCommits)) {
      if (sha === live?.commitSha) {
        return bring(floor, client, sha);
      }
      if (await isGreen(floor, client, sha)) {
        return bring(floor, client, sha);
      }
    }
    return {
      why: "No commit of the default branch has passed its checks lately. Without staging, production gets only one that has.",
    };
  };

  /** Tells the Owner once that a commit is ready for production. */
  const offer = async (
    floor: FloorRecord,
    settings: DeploymentSettings,
    client: RepositoryClient,
    watch: DeploymentWatchRecord,
  ): Promise<void> => {
    const underWay = (await store.active(floor.id)).some(
      ({ environment }) => environment === "production",
    );
    const ready = underWay
      ? { why: "" }
      : await readyFor(floor, settings, client, watch.headSha);
    if ("why" in ready) {
      if (watch.noticeId !== null) {
        await dismiss(watch.noticeId);
        await store.setWatch({ ...watch, noticeId: null });
      }
      return;
    }
    // Asked for once: one that failed is not offered again by a Notice.
    if (watch.readySha === ready.commitSha) {
      return;
    }
    await dismiss(watch.noticeId);
    const { id } = await notices.raise(
      readyNotice(floor, ready.commitSha, ready.pullRequests),
    );
    await store.setWatch({
      ...watch,
      readySha: ready.commitSha,
      noticeId: id,
    });
  };

  const lookAt = async (floorId: string): Promise<void> => {
    const floor = await floors.get(floorId);
    if (floor === undefined) {
      return;
    }
    // One under way is followed whatever the settings say by now.
    for (const record of await store.active(floorId)) {
      await follow(floor, record).catch((error: unknown) => {
        options.onError?.(error, floorId);
      });
    }
    // Ended before a restart, and not told of.
    for (const record of await store.untold(floorId)) {
      await tell(floor, record).catch((error: unknown) => {
        options.onError?.(error, floorId);
      });
    }
    const settings = floor.archivedAt === null ? floor.deployments : null;
    const known = await store.watch(floorId);
    const waiting = async () =>
      (await store.inState(floorId, "staging", "waiting"))[0];
    if (settings === null) {
      await dismiss(known?.noticeId);
      await store.deleteWatch(floorId);
      const dropped = await waiting();
      if (dropped !== undefined) {
        await store.remove(dropped.id);
      }
      return;
    }
    const client = github.repository(floor.repository);
    const head = (await client.getBranch(floor.defaultBranch))?.sha;
    if (head === undefined) {
      return;
    }
    let watch: DeploymentWatchRecord =
      known?.repository === floor.repository &&
      known.branch === floor.defaultBranch
        ? known
        : {
            floorId,
            repository: floor.repository,
            branch: floor.defaultBranch,
            // What was there when it was set up follows no merge.
            baselineSha: head,
            consideredSha: head,
            headSha: head,
            headAt: now(),
            readySha: null,
            noticeId: null,
          };
    if (watch !== known || watch.headSha !== head) {
      watch =
        watch.headSha === head
          ? watch
          : { ...watch, headSha: head, headAt: now() };
      await store.setWatch(watch);
    }
    if (settings.staging === null) {
      const dropped = await waiting();
      if (dropped !== undefined) {
        await store.remove(dropped.id);
      }
      if (watch.consideredSha !== head) {
        watch = { ...watch, consideredSha: head };
        await store.setWatch(watch);
      }
    } else {
      watch = await stage(floor, settings, client, watch);
      const next = await waiting();
      const busy = (await store.active(floorId)).some(
        ({ environment }) => environment === "staging",
      );
      if (next !== undefined && !busy) {
        // What came before it may have reached staging while it waited.
        await begin(
          floor,
          await update(next, {
            pullRequests: await staged(floor, client, watch, next.commitSha),
          }),
        );
      }
    }
    await offer(floor, settings, client, watch);
  };

  const look = (floorId: string): Promise<void> =>
    inTurn(floorId, () => lookAt(floorId));

  /** Floors asked for while one of their looks waits: looked at once. */
  const asked = new Map<string, Promise<void>>();
  const changed = (floorId: string): Promise<void> => {
    const waiting = asked.get(floorId);
    if (waiting !== undefined) {
      return waiting;
    }
    const mine = inTurn(floorId, async () => {
      asked.delete(floorId);
      await lookAt(floorId);
    }).catch((error: unknown) => {
      asked.delete(floorId);
      options.onError?.(error, floorId);
    });
    asked.set(floorId, mine);
    return mine;
  };

  const rounds = createRounds({
    run: async () => {
      const ids = new Set([
        ...(await floors.list())
          .filter(({ deployments }) => deployments !== null)
          .map(({ id }) => id),
        ...(await store.floorsUnderWay()),
      ]);
      await Promise.all([...ids].map(changed));
    },
    // Sooner while the Owner may be watching one. With the database down it
    // cannot tell, and must not stop the rounds, or the server.
    intervalMs: async () => {
      if (options.intervalMs !== undefined) {
        return options.intervalMs;
      }
      const underWay = await store.floorsUnderWay().catch(() => []);
      return underWay.length > 0 ? 15_000 : 60_000;
    },
  });

  /** The Floor, what it deploys with, and its repository. */
  const deploying = async (floorId: string) => {
    const floor = await inUse(floorId);
    if (floor.deployments === null) {
      throw new DeploymentError(
        deploymentErrorCodes.notConfigured,
        `${floor.name} has no deployment workflow: choose one in Floor Settings.`,
      );
    }
    return {
      floor,
      settings: floor.deployments,
      client: github.repository(floor.repository),
    };
  };

  /** Starts one the Owner approved in production, where none may be. */
  const approve = async (
    floor: FloorRecord,
    record: DeploymentRecord,
  ): Promise<Deployment> => {
    // Kept as under way from the first, so a second is refused by the store.
    if (!(await store.add({ ...record, state: "starting" }))) {
      throw new DeploymentError(
        deploymentErrorCodes.underWay,
        "A production Deployment is under way already.",
      );
    }
    // Asked for no longer: what it offered is under way.
    const watch = await store.watch(floor.id);
    if (watch !== undefined && watch.noticeId !== null) {
      await dismiss(watch.noticeId);
      await store.setWatch({ ...watch, noticeId: null });
    }
    await events.publish({ type: "deployment.approved", ...about(record) });
    const started = view(await begin(floor, { ...record, state: "starting" }));
    void changed(floor.id);
    return started;
  };

  const deploy = async (
    floorId: string,
    commitSha: string,
  ): Promise<Deployment> => {
    const { floor, settings, client } = await deploying(floorId);
    const active = (await store.active(floorId)).find(
      ({ environment }) => environment === "production",
    );
    if (active !== undefined) {
      if (active.commitSha === commitSha && active.rollsBack === null) {
        // Chosen twice at once: the one there is (FR-441).
        return view(active);
      }
      throw new DeploymentError(
        deploymentErrorCodes.underWay,
        `Production is having ${short(active.commitSha)} deployed. Wait for that to end.`,
      );
    }
    const why = await held(floor, client);
    if (why !== undefined) {
      throw notReady(why);
    }
    // The commit shown, whatever has merged since (FR-440): it is held to
    // the same rule as when it was offered.
    if (settings.staging !== null) {
      if (
        !(await store.inState(floorId, "staging", "succeeded", 200)).some(
          (each) => each.commitSha === commitSha,
        )
      ) {
        throw notReady(
          `${short(commitSha)} has not been deployed to ${settings.staging} successfully, so production cannot have it.`,
        );
      }
    } else {
      const head = (await client.getBranch(floor.defaultBranch))?.sha;
      const onBranch =
        head !== undefined &&
        (head === commitSha ||
          (await client.compareBranches(commitSha, head)).behindBy === 0);
      if (!onBranch || !(await isGreen(floor, client, commitSha))) {
        throw notReady(
          `${short(commitSha)} is not a commit of the default branch whose checks have passed, so production cannot have it.`,
        );
      }
    }
    const ready = await bring(floor, client, commitSha);
    if ("why" in ready) {
      throw notReady(`${short(commitSha)}: ${ready.why}`);
    }
    return approve(
      floor,
      newRecord(floor, settings, {
        environment: "production",
        rollsBack: null,
        reason: "",
        ...ready,
      }),
    );
  };

  /** The production Deployment that ended last, if it did not succeed. */
  const failedLast = async (
    floorId: string,
  ): Promise<DeploymentRecord | undefined> => {
    const last = (await store.recent(floorId, 200)).find(
      ({ environment }) => environment === "production",
    );
    return last?.endedAt == null || last.state === "succeeded"
      ? undefined
      : last;
  };

  const rollBack = async (
    floorId: string,
    id: string,
    commitSha: string,
  ): Promise<Deployment> => {
    const { floor, settings, client } = await deploying(floorId);
    const [active] = (await store.active(floorId)).filter(
      ({ environment }) => environment === "production",
    );
    if (active !== undefined) {
      if (active.rollsBack === id && active.commitSha === commitSha) {
        return view(active);
      }
      throw new DeploymentError(
        deploymentErrorCodes.underWay,
        `Production is having ${short(active.commitSha)} deployed. Wait for that to end.`,
      );
    }
    const record = await store.get(id);
    if (record?.floorId !== floorId || record.environment !== "production") {
      throw new DeploymentError(
        deploymentErrorCodes.notFound,
        "The Floor has no such production Deployment.",
      );
    }
    if ((await failedLast(floorId))?.id !== id) {
      throw notReady(
        "Production has been deployed to since, so there is nothing to roll back.",
      );
    }
    const back = await rollbackOf(client, record);
    if (back?.commitSha !== commitSha) {
      throw notReady(
        `${short(commitSha)} is not the last commit that was deployed to production successfully.`,
      );
    }
    // This one says it all from here on.
    if (record.rollsBack !== null && record.seenAt === null) {
      await update(record, { seenAt: now() });
    }
    return approve(
      floor,
      newRecord(floor, settings, {
        environment: "production",
        rollsBack: id,
        reason: `The ${record.rollsBack === null ? "Deployment" : "rollback"} of ${short(record.commitSha)} ${endings[record.state as EndedDeploymentState]}.`,
        commitSha,
        pullRequests: [...back.pullRequests],
      }),
    );
  };

  const seen = async (floorId: string, id: string): Promise<void> => {
    const record = await store.get(id);
    if (record?.floorId !== floorId || record.rollsBack === null) {
      throw new DeploymentError(
        deploymentErrorCodes.notFound,
        "The Floor has no such rollback.",
      );
    }
    if (record.seenAt === null) {
      // Every earlier one with it: the Owner knows how production stands.
      for (const each of await store.recent(floorId, 200)) {
        if (
          each.rollsBack !== null &&
          each.seenAt === null &&
          each.endedAt !== null
        ) {
          await update(each, { seenAt: now() });
        }
      }
      if (record.state === "succeeded") {
        await dismiss(record.noticeId);
      }
    }
  };

  /** Does an action of a Notice; what is out of date closes it. */
  const choice =
    (
      action: string,
      act: (floorId: string, sha: string, noticeId: string) => Promise<unknown>,
    ): NoticeActionHandler =>
    async (notice) => {
      const sha = notice.actions.find(({ id }) => id === action)?.sha ?? "";
      try {
        await act(notice.floorId ?? "", sha, notice.id);
      } catch (error) {
        throw error instanceof DeploymentError &&
          error.code !== deploymentErrorCodes.githubFailed &&
          error.code !== deploymentErrorCodes.underWay
          ? new NoticeOutdatedError(error.message)
          : error;
      }
    };
  const ofNotice = async (
    floorId: string,
    noticeId: string,
  ): Promise<string> => {
    const record = (await store.recent(floorId, 200)).find(
      (each) => each.noticeId === noticeId,
    );
    if (record === undefined) {
      throw new DeploymentError(
        deploymentErrorCodes.notFound,
        "The Floor has no such Deployment.",
      );
    }
    return record.id;
  };

  /** `work`, with a failure of GitHub's as a `DeploymentError`. */
  const asking = async <Result>(
    work: () => Promise<Result>,
  ): Promise<Result> => {
    try {
      return await work();
    } catch (error) {
      throw isGitHubError(error)
        ? new DeploymentError(
            deploymentErrorCodes.githubFailed,
            `GitHub could not be asked: ${reasonOf(error)}`,
            { cause: error },
          )
        : error;
    }
  };

  const service: Deployments = {
    start() {
      rounds.start({ now: true });
    },
    async stop() {
      unsubscribe();
      for (const stop of stops) {
        stop();
      }
      await rounds.stop();
      await Promise.all(asked.values());
    },
    changed(floorId) {
      void changed(floorId);
    },
    look,

    workflows: (floorId, names) =>
      asking(async () => {
        const floor = await floorOf(floorId);
        const client = github.repository(floor.repository);
        return {
          permitted: (await client.mayRunWorkflows()) ?? null,
          workflows: await deploymentWorkflows(
            client,
            floor.defaultBranch,
            names ?? floor.deployments,
          ),
        };
      }),

    async overview(floorId) {
      const floor = await floorOf(floorId);
      const settings = floor.archivedAt === null ? floor.deployments : null;
      const none: FloorDeployments = {
        configured: false,
        environments: [],
        ready: null,
        notReady: null,
        rollback: null,
        rolledBack: null,
        recent: [],
        problem: null,
      };
      if (settings === null) {
        return none;
      }
      return inTurn(floorId, async () => {
        const recent = await store.recent(floorId, 200);
        const client = github.repository(floor.repository);
        let problem: string | null = null;
        const read = async <Result>(
          work: () => Promise<Result>,
        ): Promise<Result | null> => {
          try {
            return await work();
          } catch (error) {
            problem ??= `GitHub could not be read: ${reasonOf(error)}`;
            return null;
          }
        };
        const head = await read(
          async () => (await client.getBranch(floor.defaultBranch))?.sha,
        );
        const environments: FloorDeployments["environments"] = [];
        for (const kind of environmentKinds) {
          const name =
            kind === "staging" ? settings.staging : settings.production;
          if (name === null) {
            continue;
          }
          const live = await lastSucceeded(floorId, kind);
          const here = recent.filter(({ environment }) => environment === kind);
          const [active] = (await store.active(floorId)).filter(
            ({ environment }) => environment === kind,
          );
          const [waiting] = await store.inState(floorId, kind, "waiting");
          const latest = here.find(({ endedAt }) => endedAt !== null);
          environments.push({
            kind,
            name,
            live: live === undefined ? null : view(live),
            active: active === undefined ? null : view(active),
            waiting: waiting === undefined ? null : view(waiting),
            latest: latest === undefined ? null : view(latest),
            notLive:
              live === undefined || head === null || head === undefined
                ? null
                : await read(
                    async () =>
                      (
                        await landedBetween(
                          client,
                          floor.repository,
                          live.commitSha,
                          head,
                        )
                      ).length,
                  ),
          });
        }
        const underWay = environments.some(
          ({ kind, active }) => kind === "production" && active !== null,
        );
        const ready =
          underWay || head === null || head === undefined
            ? null
            : await read(() => readyFor(floor, settings, client, head));
        const failed = underWay ? undefined : await failedLast(floorId);
        const back =
          failed === undefined
            ? undefined
            : await read(() => rollbackOf(client, failed));
        const rolledBack = await unseenRollback(floorId);
        return {
          configured: true,
          environments,
          ready: ready !== null && "commitSha" in ready ? ready : null,
          notReady: underWay
            ? "Production is being deployed."
            : ready !== null && "why" in ready
              ? ready.why
              : null,
          rollback:
            failed === undefined || back === undefined || back === null
              ? null
              : {
                  deploymentId: failed.id,
                  commitSha: back.commitSha,
                  pullRequests: [...back.pullRequests],
                },
          rolledBack: rolledBack === undefined ? null : view(rolledBack),
          recent: recent.slice(0, 20).map(view),
          problem,
        };
      });
    },

    deploy: (floorId, commitSha) =>
      inTurn(floorId, () => asking(() => deploy(floorId, commitSha))),
    rollBack: (floorId, id, commitSha) =>
      inTurn(floorId, () => asking(() => rollBack(floorId, id, commitSha))),
    async seen(floorId, id) {
      await inTurn(floorId, () => seen(floorId, id));
      void changed(floorId);
    },

    async liveSince(floorId, pullRequests) {
      const floor = await floorOf(floorId);
      if (floor.deployments === null || floor.archivedAt !== null) {
        return undefined;
      }
      const live = await lastSucceeded(floorId, "production");
      if (live === undefined) {
        return null;
      }
      return asking(async () => {
        const client = github.repository(floor.repository);
        const head = (await client.getBranch(floor.defaultBranch))?.sha;
        if (head === undefined) {
          return null;
        }
        const missing = new Set(
          (
            await landedBetween(client, floor.repository, live.commitSha, head)
          ).map(({ number }) => number),
        );
        return pullRequests.some((number) => missing.has(number))
          ? null
          : (live.endedAt ?? live.createdAt);
      });
    },

    async merged(floorId) {
      const floor = await floorOf(floorId);
      const { deployments: settings } = floor;
      if (settings === null || floor.archivedAt !== null) {
        return { issues: [] };
      }
      const issues = new Map<number, number[]>();
      for (const { event } of await events.history({
        filter: { floorId, types: ["pull_request.merged"] },
        limit: maxMergedIssues,
      })) {
        if (event.type === "pull_request.merged") {
          issues.set(event.issue, [
            ...(issues.get(event.issue) ?? []),
            event.pullRequest,
          ]);
        }
      }
      if (issues.size === 0) {
        return { issues: [] };
      }
      return asking(async () => {
        const client = github.repository(floor.repository);
        const head = (await client.getBranch(floor.defaultBranch))?.sha;
        const environments: {
          kind: EnvironmentKind;
          name: string;
          /** What is not live there; undefined when nothing is known to be. */
          missing: Set<number> | undefined;
        }[] = [];
        for (const kind of environmentKinds) {
          const name =
            kind === "staging" ? settings.staging : settings.production;
          if (name === null) {
            continue;
          }
          const live = await lastSucceeded(floorId, kind);
          environments.push({
            kind,
            name,
            missing:
              live === undefined || head === undefined
                ? undefined
                : new Set(
                    (
                      await landedBetween(
                        client,
                        floor.repository,
                        live.commitSha,
                        head,
                      )
                    ).map(({ number }) => number),
                  ),
          });
        }
        return {
          issues: [...issues].map(([issue, pullRequests]) => ({
            issue,
            pullRequests,
            environments: environments.map(({ kind, name, missing }) => ({
              kind,
              name,
              live:
                missing !== undefined &&
                !pullRequests.some((number) => missing.has(number)),
            })),
          })),
        };
      });
    },
  };

  const stops = [
    notices.registerAction(
      deploymentActions.deploy,
      choice(deploymentActions.deploy, (floorId, sha) =>
        service.deploy(floorId, sha),
      ),
    ),
    notices.registerAction(
      deploymentActions.rollBack,
      choice(deploymentActions.rollBack, async (floorId, sha, noticeId) =>
        service.rollBack(floorId, await ofNotice(floorId, noticeId), sha),
      ),
    ),
    notices.registerAction(
      deploymentActions.seen,
      choice(deploymentActions.seen, async (floorId, _sha, noticeId) =>
        service.seen(floorId, await ofNotice(floorId, noticeId)),
      ),
    ),
  ];
  const unsubscribe = events.subscribe(
    ({ event }) => {
      if ("floorId" in event && typeof event.floorId === "string") {
        void changed(event.floorId);
      }
    },
    { types: ["pull_request.merged", "merge_watch.green", "config.changed"] },
  );
  return service;
}
