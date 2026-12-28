import type { EventBus, OfficeEvent } from "@ai-office/events";
import {
  type GitHubApp,
  type HistoryCommit,
  type Repository,
  type RepositoryClient,
} from "@ai-office/github";
import {
  createRedactor,
  intakeLabel,
  mergeWatchActions,
  type FloorMergeWatch,
  type GitIdentity,
  type Redactor,
} from "@ai-office/shared";

import { withoutDeployments } from "../deployments/checks.ts";
import type { Quarantine } from "../flaky-tests/quarantine.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { pushRevert, RevertConflictError } from "../git/revert.ts";
import { pickUpIssue, type IntakeQueue } from "../intake/intake.ts";
import {
  NoticeOutdatedError,
  type NoticeActionHandler,
  type Notices,
} from "../notices/notices.ts";
import { positionOf, type Pipeline } from "../pipeline/pipeline.ts";
import { createRounds } from "../rounds.ts";
import {
  branchCommits,
  breakagesOf,
  inOrder,
  isActionsCheck,
  namesOneOf,
  onlySuspect,
  resultsOf,
  type Breakage,
  type CommitResults,
} from "./judge.ts";
import type {
  BreakChanges,
  BreakRecord,
  BrokenCheck,
  MergeWatchStore,
  Suspect,
  WatchRecord,
} from "./store.ts";
import {
  brokenNotice,
  brokenReason,
  clip,
  failureText,
  fixIssue,
  fixMarker,
  maxQuotedFailure,
  revertMessage,
  revertPullRequest,
} from "./words.ts";

// Merge Watch (its PRD, FR-202 to FR-214; ADR 0024): after every change to
// a Floor's default branch, whoever made it, AI Office reads the checks on
// it. When one that passed before now fails, the branch is broken:
//
// - a failed GitHub Actions check is re-run once first, where the Owner
//   granted the App **Actions** (FR-204); a pass means it was flaky;
// - the Suspects are what merged or was pushed since the check last passed
//   (FR-210), those the check names a file of first;
// - with a single Suspect that AI Office opened, a pull request reverting
//   it is prepared (FR-211). Nothing here merges it but the Owner's choice;
// - one action Notice says all this and offers the Owner's choices
//   (FR-209, FR-212);
// - nothing merges automatically on the Floor (FR-207): the merge gate asks
//   `hold` before each merge, and what it held is looked at again, through
//   the whole gate, once every check that broke the branch passes on its
//   head (FR-205).
//
// How the branch stands is read from GitHub at each look: on a webhook
// when they are on, and every minute whether they are or not. A look
// compares commits, so it finds the same break however it was woken, and
// one is reported once. One look, choice or hold runs on a Floor at a time.

export interface MergeWatchOptions {
  readonly store: MergeWatchStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly github: GitHubApp;
  readonly notices: Notices;
  readonly events: EventBus;
  readonly pipeline: Pipeline;
  /** Where held merges and the fix's work are queued. */
  readonly queue: IntakeQueue;
  /** Who the revert's commit is by (ADR 0002). */
  readonly gitIdentity: (floorId: string) => Promise<GitIdentity>;
  /** Where the revert is made. */
  readonly scratchDir: string;
  /** Where to fetch from and push to; GitHub's own URL otherwise. */
  readonly pushUrl?: (repository: Repository) => string;
  /**
   * Told how many breaks now count against an issue (FR-214), for its
   * Scorecard.
   */
  readonly onBlamed?: (
    floorId: string,
    issue: number,
    breaks: number,
  ) => Promise<void>;
  /**
   * Which failed checks are only of tests the Owner put in Quarantine
   * (Flaky Test Quarantine PRD, FR-566): they break nothing.
   */
  readonly quarantine?: Pick<Quarantine, "allow">;
  readonly redactor?: Redactor;
  /** How often each Floor is looked at; a minute otherwise. */
  readonly intervalMs?: number;
  readonly now?: () => Date;
  /** Told when a Floor could not be looked at; it is tried again. */
  readonly onError?: (error: unknown, floorId: string) => void;
}

/** How the default branch stands since a commit merged into it. */
export type SinceMerge =
  /** The commit, or one after it, finished its checks, unbroken. */
  | "green"
  | "broken"
  /** Checks still run, or have not started. */
  | "waiting"
  /** Merge Watch is off, or no CI runs there. */
  | "unwatched";

export interface MergeWatch {
  /** Looks at every Floor now, then every minute. */
  start(): void;
  stop(): Promise<void>;
  /** Something changed on the Floor's repository: looks at it at once. */
  changed(floorId: string): void;
  /** Looks at the Floor's default branch now. */
  look(floorId: string): Promise<void>;
  /** How the default branch stands, as last seen. */
  status(floorId: string): Promise<FloorMergeWatch | undefined>;
  /**
   * Holds a merge while the default branch is broken (FR-207): the reason,
   * once the pull request is held; undefined when it may merge.
   */
  hold(
    floorId: string,
    issue: number,
    pullRequest: { readonly number: number; readonly url: string },
  ): Promise<string | undefined>;
  /**
   * Why a pull request is never merged automatically (FR-211, FR-213):
   * it is a revert, or it fixes a break; undefined when it is neither.
   */
  ownerOnly(
    floorId: string,
    issues: readonly number[],
    pullRequest: number,
  ): Promise<string | undefined>;
  /** Whether an issue was filed to fix a break: it goes first (FR-213). */
  isFix(floorId: string, issue: number): Promise<boolean>;
  /** How the default branch stands since `sha` merged into it. */
  since(floorId: string, sha: string): Promise<SinceMerge>;
  /**
   * How the default branch stands at its head, and the commit that is so
   * (Deployments PRD, FR-438). A head without a check is still waited for,
   * unless it has `settled`: then it is one that starts none, such as a
   * `[skip ci]` commit, and the newest before it with a check counts.
   */
  atHead(
    floorId: string,
    settled: boolean,
  ): Promise<{ readonly state: SinceMerge; readonly sha: string } | undefined>;
}

/** How long a re-run may take to show on GitHub before it is given up. */
const rerunStartMs = 15 * 60_000;
/** How long a commit without a finished check is not asked about again. */
const quietMs = 10 * 60_000;
/** How many commits before watching began are read for an earlier result. */
const maxEarlierCommits = 30;
/** How many of the newest commits show whether there is any CI. */
const ciCommits = 6;
/** The commits whose checks are remembered, on every Floor. */
const maxRemembered = 2000;
/** How many commits' re-runs are kept. */
const maxReruns = 20;

/** `Closes #4` and the like, as AI Office's pull requests say. */
const closed = (body: string): number[] =>
  [
    ...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi),
  ].map((match) => Number(match[1]));

export function createMergeWatch(options: MergeWatchOptions): MergeWatch {
  const { store, floors, github, notices, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const publish = (event: OfficeEvent) => events.publish(event);

  /** The last thing being done on each Floor. */
  const busy = new Map<string, Promise<unknown>>();
  /** Does `task` once whatever is being done on the Floor has ended. */
  const alone = <Result>(
    floorId: string,
    task: () => Promise<Result>,
  ): Promise<Result> => {
    const before = busy.get(floorId) ?? Promise.resolve();
    const mine = before.then(task, task);
    const settled = mine.catch(() => undefined);
    busy.set(floorId, settled);
    void settled.then(() => {
      if (busy.get(floorId) === settled) {
        busy.delete(floorId);
      }
    });
    return mine;
  };

  /** Commits whose checks all finished, or had none when last asked. */
  const remembered = new Map<
    string,
    { readonly results: CommitResults; readonly until: number }
  >();

  /** Reads each commit's checks, at most once a look. */
  const reader = (
    floor: FloorRecord,
    client: RepositoryClient,
    head: string,
    reruns: () => WatchRecord["reruns"],
  ) => {
    const read = new Map<string, Promise<CommitResults>>();
    const key = (sha: string) => `${floor.id}/${sha}`;
    const ask = async (sha: string): Promise<CommitResults> => {
      const known = remembered.get(key(sha));
      if (known !== undefined && known.until > now().getTime()) {
        return known.results;
      }
      const rerun = reruns().find((each) => each.sha === sha);
      const waiting =
        rerun !== undefined &&
        now().getTime() - Date.parse(rerun.at) < rerunStartMs
          ? new Set(rerun.checks.map(({ runId }) => runId))
          : new Set<number>();
      const listed = await withoutDeployments(
        client,
        floor.deployments,
        sha,
        await client.listCheckRuns(sha),
      );
      const { runs } = (await options.quarantine?.allow(floor, listed)) ?? {
        runs: listed,
      };
      const results = resultsOf(runs, waiting);
      const states = [...results.values()].map(({ state }) => state);
      if (sha !== head && !states.includes("running")) {
        remembered.set(key(sha), {
          results,
          until: states.length === 0 ? now().getTime() + quietMs : Infinity,
        });
        for (const oldest of remembered.keys()) {
          if (remembered.size <= maxRemembered) {
            break;
          }
          remembered.delete(oldest);
        }
      }
      return results;
    };
    return {
      of(sha: string): Promise<CommitResults> {
        const known = read.get(sha) ?? ask(sha);
        read.set(sha, known);
        return known;
      },
      forget(sha: string) {
        read.delete(sha);
        remembered.delete(key(sha));
      },
    };
  };

  const update = async (
    record: BreakRecord,
    changes: BreakChanges,
  ): Promise<BreakRecord> => {
    await store.updateBreak(record.id, changes);
    return { ...record, ...changes };
  };

  const dismiss = async (noticeId: string | null | undefined) => {
    if (noticeId !== null && noticeId !== undefined) {
      // Closed already, or being acted on, when it closes itself.
      await notices.dismiss(noticeId).catch(() => undefined);
    }
  };

  /** Raises the break's Notice as it stands, in place of the one before. */
  const tell = async (
    floor: FloorRecord,
    record: BreakRecord,
  ): Promise<BreakRecord> => {
    await dismiss(record.noticeId);
    const notice = await notices.raise(brokenNotice(floor, record));
    return update(record, { noticeId: notice.id });
  };

  /** Whether the break's Notice is still on the Notice Board. */
  const noticeOpen = async (record: BreakRecord): Promise<boolean> =>
    record.noticeId !== null &&
    (await notices.open({ floorId: record.floorId })).some(
      ({ id }) => id === record.noticeId,
    );

  /** Closes the revert pull request, unmerged, and deletes its branch. */
  const closeRevert = async (
    client: RepositoryClient,
    record: BreakRecord,
  ): Promise<BreakRecord> => {
    const { revert } = record;
    if (revert?.status !== "open") {
      return record;
    }
    if ((await client.getPullRequest(revert.number)).state === "open") {
      await client.closePullRequest(revert.number);
    }
    await client.deleteBranch(revert.branch).catch(() => undefined);
    return update(record, { revert: { ...revert, status: "closed" } });
  };

  /**
   * Counts the break against its one Suspect (FR-214), once: a Batch's one
   * pull request on its first issue alone, as its Plan Check is.
   */
  const blame = async (record: BreakRecord): Promise<BreakRecord> => {
    const suspect = onlySuspect(record.checks);
    const issue = suspect?.issues[0];
    if (issue === undefined || record.blamedIssues.length > 0) {
      return record;
    }
    const blamed = await update(record, { blamedIssues: [issue] });
    await options.onBlamed?.(
      record.floorId,
      issue,
      await store.blamedFor(record.floorId, issue),
    );
    return blamed;
  };

  /** The issues of a pull request AI Office opened; undefined for others. */
  const openedFor = async (
    floorId: string,
    pullRequest: number,
    body: string,
  ): Promise<number[] | undefined> => {
    const history = await events.history({
      filter: {
        floorId,
        types: ["pull_request.opened", "pull_request.merged"],
      },
      limit: 5000,
    });
    const issues = history.flatMap(({ event }) =>
      (event.type === "pull_request.opened" ||
        event.type === "pull_request.merged") &&
      event.pullRequest === pullRequest
        ? [event.issue]
        : [],
    );
    return issues.length === 0
      ? undefined
      : [...new Set([...issues, ...closed(body)])].sort((a, b) => a - b);
  };

  /**
   * What changed the branch after the commit a check last passed on, up to
   * the one it failed on, newest first (FR-210).
   */
  const suspectsBetween = async (
    floor: FloorRecord,
    client: RepositoryClient,
    commits: readonly HistoryCommit[],
    { result, failedSha, passedSha }: Breakage,
  ): Promise<Suspect[]> => {
    const from = commits.findIndex(({ sha }) => sha === failedSha);
    const to = commits.findIndex(({ sha }) => sha === passedSha);
    const output = await client
      .checkOutput(result.run.id)
      .catch(() => undefined);
    const names = (files: readonly string[]): boolean =>
      output !== undefined && namesOneOf(output, files);
    const suspects: Omit<Suspect, "named">[] = [];
    for (const commit of commits.slice(from, to)) {
      const before = commit.parents[0] ?? passedSha;
      const merged = await client.mergedPullRequestOf(commit.sha);
      const last = suspects.at(-1);
      if (merged !== undefined && merged.number === last?.number) {
        // One of several commits a rebase merge left: they go together.
        suspects[suspects.length - 1] = { ...last, before };
        continue;
      }
      if (merged?.base !== floor.defaultBranch) {
        const by = await client.pusherOf(commit.sha, floor.defaultBranch);
        suspects.push({
          kind: "push",
          sha: commit.sha,
          before,
          title: commit.message.split("\n", 1)[0] ?? "",
          url: commit.htmlUrl,
          byAiOffice: false,
          issues: [],
          ...(by === undefined ? {} : { by }),
        });
        continue;
      }
      const pullRequest = await client.getPullRequest(merged.number);
      const issues = await openedFor(floor.id, merged.number, pullRequest.body);
      suspects.push({
        kind: "pull_request",
        sha: commit.sha,
        before,
        title: pullRequest.title,
        url: pullRequest.htmlUrl,
        number: merged.number,
        byAiOffice: issues !== undefined,
        issues: issues ?? [],
      });
    }
    const listed: Suspect[] = [];
    for (const suspect of suspects) {
      // What it changed on the branch, whatever its pull request says.
      const files = await client.compareCommits(suspect.before, suspect.sha);
      listed.push({
        ...suspect,
        named: names(files.map(({ path }) => path)),
      });
    }
    return inOrder(listed);
  };

  /**
   * Re-runs, once a commit, what broke the branch (FR-204). Answers those
   * that stand: re-run already, or that cannot be.
   */
  const confirmed = async (
    floor: FloorRecord,
    client: RepositoryClient,
    breakages: readonly Breakage[],
    results: ReturnType<typeof reader>,
    watch: { current: WatchRecord },
  ): Promise<Breakage[]> => {
    const standing: Breakage[] = [];
    const bySha = Map.groupBy(breakages, ({ failedSha }) => failedSha);
    for (const [sha, broken] of bySha) {
      const asked = watch.current.reruns.some((rerun) => rerun.sha === sha);
      const actions = asked
        ? []
        : broken.filter(({ result }) => isActionsCheck(result.run));
      standing.push(...broken.filter((each) => !actions.includes(each)));
      if (actions.length === 0) {
        continue;
      }
      // GitHub re-runs a workflow's jobs only once they have all finished.
      if (
        [...(await results.of(sha)).values()].some(
          ({ state, run }) => state === "running" && isActionsCheck(run),
        )
      ) {
        continue;
      }
      let rerun: readonly number[];
      try {
        rerun = await client.rerunFailedChecks(
          actions.map(({ result }) => result.run.id),
        );
      } catch (error) {
        // The workflow is only just ending, or GitHub is away: next look.
        options.onError?.(error, floor.id);
        continue;
      }
      const again = actions.filter(({ result }) =>
        rerun.includes(result.run.id),
      );
      standing.push(...actions.filter((each) => !again.includes(each)));
      if (again.length === 0) {
        continue;
      }
      watch.current = {
        ...watch.current,
        reruns: [
          ...watch.current.reruns,
          {
            sha,
            at: now().toISOString(),
            checks: again.map(({ result }) => ({
              key: result.key,
              name: result.name,
              runId: result.run.id,
              told: false,
            })),
          },
        ].slice(-maxReruns),
      };
      await store.setWatch(watch.current);
      results.forget(sha);
      for (const { result } of again) {
        await publish({
          type: "merge_watch.check_rerun",
          version: 1,
          floorId: floor.id,
          sha,
          check: clip(result.name, 300),
          url: result.run.htmlUrl,
        });
      }
    }
    return standing;
  };

  /** Puts the results of re-runs that finished in the Activity Feed. */
  const tellReruns = async (
    floor: FloorRecord,
    results: ReturnType<typeof reader>,
    watch: { current: WatchRecord },
  ): Promise<void> => {
    for (const rerun of watch.current.reruns) {
      for (const check of rerun.checks.filter(({ told }) => !told)) {
        const result = (await results.of(rerun.sha)).get(check.key);
        if (
          (result?.state !== "passed" && result?.state !== "failed") ||
          result.run.id === check.runId
        ) {
          continue;
        }
        watch.current = {
          ...watch.current,
          reruns: watch.current.reruns.map((each) =>
            each.sha !== rerun.sha
              ? each
              : {
                  ...each,
                  checks: each.checks.map((one) =>
                    one.key === check.key ? { ...one, told: true } : one,
                  ),
                },
          ),
        };
        await store.setWatch(watch.current);
        await publish({
          type: "merge_watch.rerun_finished",
          version: 1,
          floorId: floor.id,
          sha: rerun.sha,
          check: clip(check.name, 300),
          url: result.run.htmlUrl,
          result: result.state,
        });
      }
    }
  };

  /**
   * Prepares the revert (FR-211): only with a single Suspect that AI Office
   * opened, and once for each. One prepared before others were suspected
   * too is closed.
   */
  const prepareRevert = async (
    floor: FloorRecord,
    client: RepositoryClient,
    record: BreakRecord,
  ): Promise<BreakRecord> => {
    const suspect = onlySuspect(record.checks);
    if (suspect === undefined || record.choice !== null) {
      return suspect === undefined ? closeRevert(client, record) : record;
    }
    if (record.revert?.reverts === suspect.number) {
      return record;
    }
    const branch = `ai-office/revert-${String(suspect.number)}-${suspect.sha.slice(0, 7)}`;
    let pushed = false;
    try {
      const repository = await client.get();
      const { token } = await client.installationToken();
      const sha = await pushRevert({
        url: options.pushUrl?.(repository) ?? `${repository.htmlUrl}.git`,
        token,
        branch: record.branch,
        before: suspect.before,
        change: suspect.sha,
        to: branch,
        message: redactor.redactText(revertMessage(suspect)),
        identity: await options.gitIdentity(floor.id),
        scratchDir: options.scratchDir,
      });
      pushed = true;
      const words = revertPullRequest(suspect, record);
      const pullRequest =
        // Opened before a restart, and not recorded.
        (await client.listPullRequests({ head: branch }))[0] ??
        (await client.createPullRequest({
          title: redactor.redactText(words.title),
          body: redactor.redactText(words.body),
          head: branch,
          base: record.branch,
        }));
      const opened = await update(record, {
        revert: {
          status: "open",
          number: pullRequest.number,
          url: pullRequest.htmlUrl,
          branch,
          sha,
          reverts: suspect.number,
        },
      });
      await publish({
        type: "merge_watch.revert_opened",
        version: 1,
        floorId: floor.id,
        pullRequest: pullRequest.number,
        url: pullRequest.htmlUrl,
        reverts: suspect.number,
      });
      return opened;
    } catch (error) {
      if (pushed) {
        await client.deleteBranch(branch).catch(() => undefined);
      }
      const conflict = error instanceof RevertConflictError;
      if (!conflict) {
        options.onError?.(error, floor.id);
      }
      const message = error instanceof Error ? error.message : String(error);
      return update(record, {
        revert: {
          status: "failed",
          reverts: suspect.number,
          reason: clip(
            redactor.redactText(message.replaceAll(/\s+/g, " ").trim()),
            300,
          ),
        },
      });
    }
  };

  /** What the Owner did with the revert on GitHub, if anything. */
  const followRevert = async (
    floor: FloorRecord,
    client: RepositoryClient,
    record: BreakRecord,
  ): Promise<BreakRecord> => {
    const { revert } = record;
    if (revert?.status !== "open") {
      return record;
    }
    const pullRequest = await client.getPullRequest(revert.number);
    if (pullRequest.merged) {
      return revertMerged(client, record);
    }
    if (pullRequest.state === "closed") {
      const dropped = await update(record, {
        revert: { ...revert, status: "closed" },
      });
      // The Notice no longer offers it.
      return (await noticeOpen(dropped)) ? tell(floor, dropped) : dropped;
    }
    // Its fix merged: the revert is no longer wanted (FR-213).
    return record.fixIssue !== null &&
      (await client.getIssue(record.fixIssue)).state === "closed"
      ? closeRevert(client, record)
      : record;
  };

  /** The Owner merged the revert, from the Notice or on GitHub. */
  const revertMerged = async (
    client: RepositoryClient,
    record: BreakRecord,
  ): Promise<BreakRecord> => {
    const { revert } = record;
    if (revert?.status !== "open") {
      return record;
    }
    await client.deleteBranch(revert.branch).catch(() => undefined);
    const merged = await blame(
      await update(record, {
        revert: { ...revert, status: "merged" },
        choice: "revert",
      }),
    );
    await publish({
      type: "merge_watch.chosen",
      version: 1,
      floorId: record.floorId,
      choice: "revert",
      pullRequest: revert.number,
    });
    await dismiss(record.noticeId);
    return merged;
  };

  /** Ends a break; what it held is queued again by the caller. */
  const end = async (
    client: RepositoryClient,
    record: BreakRecord,
  ): Promise<BreakRecord["held"]> => {
    // Not wanted any more. Left open if GitHub is away: it is the Owner's.
    await closeRevert(client, record).catch((error: unknown) => {
      options.onError?.(error, record.floorId);
    });
    await store.updateBreak(record.id, { endedAt: now(), held: [] });
    await dismiss(record.noticeId);
    for (const { noticeId } of record.held) {
      await dismiss(noticeId);
    }
    return record.held;
  };

  /** One look at a Floor. Answers the merges to look at again. */
  const watchFloor = async (
    floor: FloorRecord,
  ): Promise<BreakRecord["held"]> => {
    const client = github.repository(floor.repository);
    const branch = floor.defaultBranch;
    let known = await store.watch(floor.id);
    let open = await store.openBreak(floor.id);
    if (!floor.mergeWatch) {
      if (known !== undefined) {
        await store.deleteWatch(floor.id);
      }
      return open === undefined ? [] : end(client, open);
    }
    const released: BreakRecord["held"][number][] = [];
    if (open !== undefined && open.branch !== branch) {
      released.push(...(await end(client, open)));
      open = undefined;
    }
    const head = (await client.getBranch(branch))?.sha;
    if (head === undefined) {
      return released;
    }
    const commits = branchCommits(await client.listCommits(head), head);
    const shas = commits.map(({ sha }) => sha);
    if (known?.branch !== branch || !shas.includes(known.sinceSha)) {
      // A new watch, or one whose branch was rewritten.
      known = {
        floorId: floor.id,
        branch,
        sinceSha: head,
        hasCi: known?.branch === branch ? known.hasCi : true,
        reruns: known?.reruns ?? [],
      };
      await store.setWatch(known);
    }
    const watch = { current: known };
    const results = reader(floor, client, head, () => watch.current.reruns);
    const since = shas.indexOf(watch.current.sinceSha);

    // Whether there is any CI to watch (FR-206).
    let hasCi = false;
    for (const sha of shas.slice(0, ciCommits)) {
      if ((await results.of(sha)).size > 0) {
        hasCi = true;
        break;
      }
    }
    if (hasCi !== watch.current.hasCi) {
      watch.current = { ...watch.current, hasCi };
      await store.setWatch(watch.current);
    }

    await tellReruns(floor, results, watch);
    if (open !== undefined) {
      open = await followRevert(floor, client, open);
    }

    // What broke it that is not known yet (FR-203).
    const earlier = shas.slice(0, since + 1 + maxEarlierCommits);
    const fresh = (
      await breakagesOf(earlier, since + 1, (sha) => results.of(sha))
    ).filter(
      ({ result, failedSha }) =>
        open?.checks.some(
          (check) => check.key === result.key && check.failedSha === failedSha,
        ) !== true,
    );
    const standing = await confirmed(floor, client, fresh, results, watch);
    if (standing.length > 0) {
      const checks: BrokenCheck[] = [];
      for (const breakage of standing) {
        const { result, failedSha, passedSha } = breakage;
        checks.push({
          key: result.key,
          name: result.name,
          runId: result.run.id,
          url: result.run.htmlUrl,
          failedSha,
          passedSha,
          rerun: watch.current.reruns.some(
            (rerun) =>
              rerun.sha === failedSha &&
              rerun.checks.some(
                ({ key, runId }) =>
                  key === result.key && runId !== result.run.id,
              ),
          ),
          suspects: await suspectsBetween(floor, client, commits, breakage),
        });
      }
      const first = checks[0];
      open =
        open === undefined
          ? await store.addBreak({
              floorId: floor.id,
              branch,
              checks,
              brokenAt: now(),
            })
          : await update(open, {
              checks: [
                ...open.checks.filter(
                  ({ key }) => !checks.some((check) => check.key === key),
                ),
                ...checks,
              ],
            });
      await publish({
        type: "merge_watch.broken",
        version: 1,
        floorId: floor.id,
        branch,
        sha: first?.failedSha ?? head,
        url: first?.url ?? "",
        checks: checks.slice(0, 50).map(({ name }) => clip(name, 300)),
        suspects: suspectsOfAll(checks),
      });
      open = await prepareRevert(floor, client, open);
      open = await tell(floor, open);
    } else if (open?.noticeId === null) {
      // Broken when AI Office stopped, before the Owner was told.
      open = await tell(floor, await prepareRevert(floor, client, open));
    }

    // Green again once each check that broke it passes on the head (FR-205).
    if (open !== undefined) {
      const atHead = await results.of(head);
      if (open.checks.every(({ key }) => atHead.get(key)?.state === "passed")) {
        released.push(...(await end(client, open)));
        await publish({
          type: "merge_watch.green",
          version: 1,
          floorId: floor.id,
          branch,
          sha: head,
        });
      }
    }

    // Everything up to a commit whose checks have all finished, with none
    // running before it, is judged: the next look starts there.
    let judged: string | undefined;
    for (const sha of shas.slice(0, since + 1).toReversed()) {
      const states = [...(await results.of(sha)).values()].map(
        ({ state }) => state,
      );
      if (states.includes("running")) {
        break;
      }
      if (states.length > 0) {
        judged = sha;
      }
    }
    if (
      judged !== undefined &&
      judged !== watch.current.sinceSha &&
      // One still to be re-run is found again from where it broke.
      standing.length === fresh.length
    ) {
      await store.setWatch({ ...watch.current, sinceSha: judged });
    }
    return released;
  };

  const suspectsOfAll = (checks: readonly BrokenCheck[]) =>
    [
      ...new Map(
        checks
          .flatMap(({ suspects }) => suspects)
          .map((suspect) => [suspect.number ?? suspect.sha, suspect]),
      ).values(),
    ]
      .slice(0, 50)
      .map(({ number, sha, url }) => ({
        ...(number === undefined ? {} : { pullRequest: number }),
        sha,
        url,
      }));

  /** The Floor, if it is in use. */
  const inUse = async (floorId: string): Promise<FloorRecord | undefined> => {
    const floor = await floors.get(floorId);
    return floor?.archivedAt === null ? floor : undefined;
  };

  const look = async (floorId: string): Promise<void> => {
    const held = await alone(floorId, async () => {
      const floor = await inUse(floorId);
      return floor === undefined ? [] : watchFloor(floor);
    });
    // Looked at again through the whole gate (FR-207).
    for (const { issue } of held) {
      await options.queue.enqueue({
        floorId,
        issue,
        stage: "ready-to-merge",
      });
    }
  };

  /** Floors asked for while one of their looks runs: looked at again. */
  const looking = new Map<string, { again: boolean; done: Promise<void> }>();
  const changed = (floorId: string): Promise<void> => {
    const running = looking.get(floorId);
    if (running !== undefined) {
      running.again = true;
      return running.done;
    }
    const mine = { again: false, done: Promise.resolve() };
    mine.done = (async () => {
      do {
        mine.again = false;
        try {
          await look(floorId);
        } catch (error) {
          options.onError?.(error, floorId);
        }
      } while (mine.again as boolean);
      looking.delete(floorId);
    })();
    looking.set(floorId, mine);
    return mine.done;
  };

  const rounds = createRounds({
    run: async () => {
      await Promise.all((await floors.list()).map(({ id }) => changed(id)));
    },
    intervalMs: () => Promise.resolve(options.intervalMs ?? 60_000),
  });

  /** Does an action of a break's Notice, while the break is open. */
  const choice =
    (
      act: (
        floor: FloorRecord,
        client: RepositoryClient,
        record: BreakRecord,
      ) => Promise<void>,
    ): NoticeActionHandler =>
    (notice) =>
      alone(notice.floorId ?? "", async () => {
        const record = await store.breakOfNotice(notice.id);
        const floor =
          record === undefined ? undefined : await inUse(record.floorId);
        if (
          record === undefined ||
          floor === undefined ||
          record.endedAt !== null
        ) {
          throw new NoticeOutdatedError(
            "the default branch is no longer broken.",
          );
        }
        await act(floor, github.repository(floor.repository), record);
      }).then(() => {
        void changed(notice.floorId ?? "");
      });

  const stops = [
    notices.registerAction(
      mergeWatchActions.mergeRevert,
      choice(async (_floor, client, record) => {
        const { revert } = record;
        if (revert?.status !== "open") {
          throw new Error("There is no revert to merge any more.");
        }
        const pullRequest = await client.getPullRequest(revert.number);
        if (!pullRequest.merged) {
          if (pullRequest.state !== "open") {
            throw new Error(
              `PR #${String(revert.number)} was closed without being merged.`,
            );
          }
          // Only the head AI Office made: nothing pushed on it since.
          await client.mergePullRequest(revert.number, {
            method: "merge",
            sha: revert.sha,
          });
        }
        await revertMerged(client, record);
      }),
    ),
    notices.registerAction(
      mergeWatchActions.fix,
      choice(async (floor, client, record) => {
        const marker = fixMarker(record.id);
        const filed =
          record.fixIssue === null
            ? // Filed before a restart, and not recorded.
              (
                await client.listIssues({ labels: [intakeLabel], state: "all" })
              ).find(({ body }) => body.includes(marker))
            : await client.getIssue(record.fixIssue);
        let issue = filed;
        if (issue === undefined) {
          const outputs = new Map<string, string>();
          for (const { key, runId } of record.checks) {
            const output = await client
              .checkOutput(runId)
              .catch(() => undefined);
            outputs.set(
              key,
              // Redacted before it is cut, so no credential is left in half.
              output === undefined
                ? ""
                : clip(
                    redactor.redactText(failureText(output)),
                    maxQuotedFailure,
                  ),
            );
          }
          const words = fixIssue(record, outputs);
          issue = await client.createIssue({
            title: redactor.redactText(words.title),
            body: redactor.redactText(words.body),
            labels: [intakeLabel],
          });
        }
        // Recorded first: its work is queued at the front because of it.
        const first = record.choice !== "fix";
        const chosen = await update(record, {
          choice: "fix",
          fixIssue: issue.number,
        });
        if (positionOf(issue.number, issue.labels).stage === null) {
          await pickUpIssue(
            { pipeline: options.pipeline, queue: options.queue, events },
            floor,
            issue,
          );
        }
        await blame(chosen);
        if (first) {
          await publish({
            type: "merge_watch.chosen",
            version: 1,
            floorId: floor.id,
            choice: "fix",
            issue: issue.number,
          });
        }
      }),
    ),
    notices.registerAction(
      mergeWatchActions.leave,
      choice(async (floor, client, record) => {
        const left = await update(await closeRevert(client, record), {
          choice: "leave",
        });
        await publish({
          type: "merge_watch.chosen",
          version: 1,
          floorId: floor.id,
          choice: "leave",
          ...(left.revert === null || left.revert.status === "failed"
            ? {}
            : { pullRequest: left.revert.number }),
        });
      }),
    ),
  ];

  // A merge AI Office made is looked at without waiting for a webhook, and
  // so is a change to the Floor's settings.
  const unsubscribe = events.subscribe(
    ({ event }) => {
      if (event.type === "pull_request.merged") {
        void changed(event.floorId);
      } else if (
        event.type === "config.changed" &&
        event.floorId !== undefined
      ) {
        void changed(event.floorId);
      } else if (
        event.type === "flaky_test.quarantined" ||
        event.type === "flaky_test.quarantine_ended"
      ) {
        // What is ignored has changed, on commits that finished too.
        for (const key of remembered.keys()) {
          if (key.startsWith(`${event.floorId}/`)) {
            remembered.delete(key);
          }
        }
        void changed(event.floorId);
      }
    },
    {
      types: [
        "pull_request.merged",
        "config.changed",
        "flaky_test.quarantined",
        "flaky_test.quarantine_ended",
      ],
    },
  );

  return {
    start() {
      rounds.start({ now: true });
    },
    async stop() {
      unsubscribe();
      for (const stop of stops) {
        stop();
      }
      await rounds.stop();
      await Promise.all([...looking.values()].map(({ done }) => done));
    },
    changed(floorId) {
      void changed(floorId);
    },
    look,
    async status(floorId) {
      const floor = await inUse(floorId);
      if (floor === undefined) {
        return undefined;
      }
      const watch = await store.watch(floorId);
      const open = floor.mergeWatch
        ? await store.openBreak(floorId)
        : undefined;
      return {
        floorId,
        branch: floor.defaultBranch,
        state: !floor.mergeWatch
          ? "off"
          : open !== undefined
            ? "broken"
            : watch === undefined
              ? "starting"
              : watch.hasCi
                ? "watched"
                : "no_ci",
        checks: (open?.checks ?? []).map(({ name, url }) => ({ name, url })),
        brokenAt: open?.brokenAt.toISOString() ?? null,
        held: (open?.held ?? []).map(({ pullRequest }) => pullRequest),
      };
    },
    hold: (floorId, issue, pullRequest) =>
      alone(floorId, async () => {
        const floor = await inUse(floorId);
        const open =
          floor?.mergeWatch === true
            ? await store.openBreak(floorId)
            : undefined;
        if (floor === undefined || open === undefined) {
          return undefined;
        }
        const reason = brokenReason(open);
        if (open.held.some((held) => held.issue === issue)) {
          return reason;
        }
        const notice = await notices.raise({
          kind: "info",
          title: clip(
            `PR #${String(pullRequest.number)} is held: ${reason}. It is looked at again once the branch is green.`,
            200,
          ),
          floorId,
          pullRequest,
        });
        await update(open, {
          held: [
            ...open.held,
            { issue, pullRequest: pullRequest.number, noticeId: notice.id },
          ],
        });
        await publish({
          type: "merge_watch.merge_held",
          version: 1,
          floorId,
          issue,
          pullRequest: pullRequest.number,
          url: pullRequest.url,
          checks: open.checks.slice(0, 50).map(({ name }) => clip(name, 300)),
        });
        return reason;
      }),
    async ownerOnly(floorId, issues, pullRequest) {
      if (await store.isRevert(floorId, pullRequest)) {
        return "it reverts a merge, and only you merge a revert";
      }
      for (const issue of issues) {
        if ((await store.breakOfFix(floorId, issue)) !== undefined) {
          return "it fixes the broken default branch";
        }
      }
      return undefined;
    },
    isFix: async (floorId, issue) =>
      (await store.breakOfFix(floorId, issue)) !== undefined,
    async since(floorId, sha) {
      const floor = await inUse(floorId);
      if (floor?.mergeWatch !== true) {
        return "unwatched";
      }
      await look(floorId);
      return alone(floorId, async () => {
        const watch = await store.watch(floorId);
        if ((await store.openBreak(floorId)) !== undefined) {
          return "broken";
        }
        if (watch?.hasCi === false) {
          return "unwatched";
        }
        const client = github.repository(floor.repository);
        const head = (await client.getBranch(floor.defaultBranch))?.sha;
        if (head === undefined || watch === undefined) {
          return "waiting";
        }
        const shas = branchCommits(await client.listCommits(head), head).map(
          (commit) => commit.sha,
        );
        const at = shas.indexOf(sha);
        const results = reader(floor, client, head, () => watch.reruns);
        for (const after of at === -1 ? shas : shas.slice(0, at + 1)) {
          const states = [...(await results.of(after)).values()].map(
            ({ state }) => state,
          );
          if (states.length > 0 && !states.includes("running")) {
            return "green";
          }
        }
        return "waiting";
      });
    },
    async atHead(floorId, settled) {
      const floor = await inUse(floorId);
      if (floor === undefined) {
        return undefined;
      }
      const client = github.repository(floor.repository);
      if (floor.mergeWatch) {
        await look(floorId);
      }
      return alone(floorId, async () => {
        const sha = (await client.getBranch(floor.defaultBranch))?.sha;
        if (sha === undefined) {
          return undefined;
        }
        const watch = await store.watch(floorId);
        if (!floor.mergeWatch || watch?.hasCi === false) {
          return { state: "unwatched", sha };
        }
        if ((await store.openBreak(floorId)) !== undefined) {
          return { state: "broken", sha };
        }
        const commits = branchCommits(await client.listCommits(sha), sha);
        const results = reader(floor, client, sha, () => watch?.reruns ?? []);
        for (const commit of commits.slice(0, maxEarlierCommits)) {
          const states = [...(await results.of(commit.sha)).values()].map(
            ({ state }) => state,
          );
          if (states.length > 0) {
            return states.includes("running")
              ? { state: "waiting", sha }
              : { state: "green", sha: commit.sha };
          }
          if (!settled) {
            break;
          }
        }
        return { state: "waiting", sha };
      });
    },
  };
}
