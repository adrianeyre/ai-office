import { setTimeout as delay } from "node:timers/promises";

import type { EventBus } from "@ai-office/events";
import {
  GitHubError,
  type GitHubApp,
  type Issue,
  type MergeMethod,
  type PullRequest,
  type RepositoryClient,
} from "@ai-office/github";
import {
  mergeActions,
  mergePolicyOverrides,
  mergesAutomatically,
  riskWithin,
  type IssueSize,
  type MergePolicy,
  type RiskAssessment,
} from "@ai-office/shared";

import type { AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import {
  endOf,
  writeBatchPullRequest,
  type BatchBranch,
  type BatchBranches,
} from "../batches/one-pull-request.ts";
import type { BatchStore } from "../batches/store.ts";
import type { ContextWindowOf } from "../context/window.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { IntakeQueue } from "../intake/intake.ts";
import type { MergeWatch } from "../merge-watch/merge-watch.ts";
import type { NoticeRecord } from "../notices/store.ts";
import { NoticeOutdatedError, type Notices } from "../notices/notices.ts";
import {
  createPipeline,
  positionOf,
  type Pipeline,
} from "../pipeline/pipeline.ts";
import { reviewersFor } from "../manager/dispatch.ts";
import { everyRoundLinks } from "../qa/caps.ts";
import { reviewersDiffLimit } from "../review/diff-limit.ts";
import { ownerRounds } from "../review/owner-rounds.ts";
import type { DiffLimit } from "../review/prompt.ts";
import type {
  QaReportRecord,
  ReviewLoopStore,
  VerdictRecord,
} from "../review/store.ts";
import { issueBranch } from "../sandbox/branch.ts";
import type { ExecuteWork } from "../work/queue.ts";
import type { WorkItem } from "../work/store.ts";
import {
  approvedBefore,
  ciHeldBack,
  ciOf,
  ciRunOf,
  heldBack,
  roundLeft,
  type CapReachedOnIssue,
  type CiState,
} from "./gate.ts";
import { ownerOnly } from "./owner-only.ts";
import { riskHeldBack } from "./risk.ts";
import type { IgnoredCheck, Quarantine } from "../flaky-tests/quarantine.ts";
import { ignoredText } from "../flaky-tests/words.ts";
import type { RiskScorer } from "./risk-scorer.ts";
import {
  changedLines,
  generatedRules,
  heldBackByFloor,
  markedGenerated,
  ownerOnlyPathChanged,
} from "./owner-only-paths.ts";

// The Merge Policy (PRD FR-29, FR-49; §5 scenario 3; ADR 0002): work queued
// at `ready-to-merge`, once a pull request has passed review, QA and docs,
// decides what becomes of it. No Agent does it and it uses no sandbox: it
// only asks GitHub, as the App.
//
// - **Send to me** (each Floor's default): an action Notice, "PR #N
//   awaiting your approval", links the pull request, the issue, its CI run
//   and each round of review and QA, and offers "Approve and merge".
// - **Auto-merge**: once CI on the head commit has finished (waited for,
//   up to half an hour), the App merges the pull request when the gate
//   (`gate.ts`) lets it: every required reviewer approved the head it
//   merges, no blocking comments remain, the required CI checks passed and
//   no cap was exceeded. An info Notice records it. Otherwise it goes to
//   the Owner as "send to me" does, the Notice saying why. When all that
//   stands in the way is commits pushed after the reviewers approved (QA's
//   tests, the designer's fixes, the docs Agent's changes), it goes back to
//   `needs-review` instead, while the Review Loop has a round left, and
//   its reviewers review them too (P1-1): nothing is merged by policy that
//   they were not shown. A pull request that changes what CI runs
//   (`owner-only.ts`) always goes to the Owner (P1-2): CI runs what the
//   pull request says, so neither it nor the reviewers are a check on it.
//   So does one that changes what later Agents read as memory, Skills or
//   their agent tool's instructions and settings (P1-3): the memory
//   changes only by the Owner's merge (FR-53), and a Skill only with the
//   Owner's review (FR-76). And so does one that changes the Floor's
//   Guidelines or Specs (FR-110; ADR 0014), the Notice naming them: an
//   Agent never changes its own rules. Beside these, each Floor's own
//   Owner-only Paths and changed-lines limit (`owner-only-paths.ts`;
//   Scorecards PRD, FR-122 to FR-125) send to the Owner a pull request
//   that changes a path the Owner chose, or more lines than the limit,
//   whatever its labels say; each is a `pull_request.held_back` event.
// - An issue a chat request's Batch holds always goes to the Owner (P2-3,
//   the Owner's decision in #199): the Plan behind it was written by the
//   Manager's session, after reading content anyone may have planted, and
//   no deterministic rule can tell that from what the Owner meant. The
//   request still starts its Batch at once (ADR 0004); only its merge
//   waits for the Owner, whatever the Floor's policy.
// - A Batch handed over "in one PR" (ADR 0010) has one pull request for
//   all its issues, which is considered only once every one of them is at
//   `ready-to-merge`: until then each issue that gets there waits, and one
//   handed to the Owner (`needs-human`) holds the whole pull request, as a
//   Notice says. The gate then asks of each issue what it asks of one: its
//   reviewers approved its own work, as it stood when the next issue began
//   (or at the head), with no blocking comments left and no cap exceeded;
//   its labels may send the whole pull request to the Owner. Once merged,
//   each issue's merge is recorded.
//
// - **Merge automatically up to a Risk Score** (Risk Score PRD, FR-431 to
//   FR-433; ADR 0030): auto-merge with one more condition. Every check and
//   hold above applies first and unchanged; then the pull request merges
//   only if the Risk Score of the head it merges is at most the Floor's
//   choice, and otherwise goes to the Owner with the score's reasons. A
//   score says nothing of another head, so a head pushed meanwhile is
//   scored again. The Owner's own `ai-office:auto-merge` waives the score,
//   as it waives the Floor's policy, and nothing else.
//
// A failed check blocks a merge, unless every test that failed in it is one
// the Owner put in Quarantine (Flaky Test Quarantine PRD, FR-565, FR-566):
// then it counts as if it had passed, and the Notice says which were
// ignored. GitHub's branch protection is as it was: a merge it refuses goes
// to the Owner (FR-567).
//
// On every Floor, whatever its policy, the pull request's Risk Score is
// worked out for the Owner to see (FR-434). It is worked out alongside:
// where the policy does not ask for it, nothing waits for it, and nothing
// changes when it cannot be.
//
// An issue overrides its Floor's policy with a label: `ai-office:manual`
// sends it to the Owner, and `ai-office:auto-merge` merges it
// automatically, but only when the Owner added that label (anyone may ask
// for the Owner's approval; only the Owner may waive it). With both, the
// Owner decides.
//
// While Merge Watch says the Floor's default branch is broken (its PRD,
// FR-207), nothing merges automatically there, whatever the labels say: a
// pull request the gate would merge is held instead, with an info Notice,
// and is looked at again, through the whole gate, once the branch is
// green. The Owner may still approve and merge. A pull request that fixes
// a broken branch always waits for the Owner (FR-213).
//
// "Approve and merge" has the App merge the pull request as the Owner
// approved it: the Owner is the human of last resort, so the gate is not
// asked again, though GitHub's branch protection still is. Each merge is a
// `pull_request.merged` event and an info Notice saying who merged it.
// The Owner approves one head (W1-6): the Notice names the head it was
// raised for, and only that head is merged. If the branch has moved on
// since, nothing is merged and a new Notice asks about the new head; if
// the issue has left `ready-to-merge`, nothing is merged at all. Either
// way the old Notice is closed, as it is when the pull request is sent to
// the Owner again for another head.

/** How long the gate waits for CI on an auto-merge Floor. */
export interface CiWait {
  /** How often it looks at CI again while it runs. */
  readonly pollMs: number;
  /** How long it waits for CI to finish before sending it to the Owner. */
  readonly timeoutMs: number;
  /**
   * How long it waits for a first check to start when none is required:
   * then a pull request with no CI at all goes to the Owner.
   */
  readonly startMs: number;
}

export const defaultCiWait: CiWait = {
  pollMs: 30_000,
  timeoutMs: 30 * 60_000,
  startMs: 5 * 60_000,
};

/** Why only the Owner merges a pull request; undefined when they need not. */
export type OwnerOnlyRule = (
  floorId: string,
  issues: readonly number[],
  pullRequest: number,
) => Promise<string | undefined>;

export interface MergeFlowOptions {
  readonly floors: FloorStore;
  readonly agents: AgentStore;
  readonly github: GitHubApp;
  readonly notices: Notices;
  readonly events: EventBus;
  /** The Review Loop's verdicts and QA's reports. */
  readonly reviews: ReviewLoopStore;
  /** Which issues a chat request's Batch holds: never merged by policy (P2-3). */
  readonly batches: Pick<BatchStore, "chatIssue">;
  /** Holds automatic merges while the default branch is broken (FR-207). */
  readonly mergeWatch?: Pick<MergeWatch, "hold" | "ownerOnly">;
  /**
   * What else only the Owner merges, as AI Office's own records have it:
   * Dependency Upkeep's pull requests (its PRD, FR-658) and a Campaign's
   * sample (its PRD, FR-664). Each is asked before any Merge Policy or
   * label, and says why.
   */
  readonly ownerOnly?: readonly OwnerOnlyRule[];
  /** The Batches handed over "in one PR", merged as one (ADR 0010). */
  readonly batchBranches?: BatchBranches;
  /** Moves an issue back to review; one on `github` and `events` otherwise. */
  readonly pipeline?: Pipeline;
  /** Where the reviewers' work is queued when it goes back to them. */
  readonly queue?: IntakeQueue;
  /** The Owner's GitHub login (FR-8): whose `ai-office:auto-merge` counts. */
  readonly ownerLogin: () => Promise<string>;
  /** Each AI Provider's default Model, for reviewers without their own. */
  readonly defaultModels?: () => Promise<DefaultModels>;
  /**
   * Each reviewer's Model's effective context window: a diff more than a
   * reviewer can be shown sends the pull request to the Owner, as the
   * review Stage does.
   */
  readonly contextWindow?: ContextWindowOf;
  /**
   * An issue's Size (Scorecards PRD, FR-133): the gate asks for the
   * approval of the required reviewers that take it, as its rounds were
   * reviewed by them.
   */
  readonly issueSize?: (
    floorId: string,
    issue: number,
  ) => Promise<IssueSize | null>;
  /** How long to wait for CI; the defaults otherwise. */
  readonly ci?: Partial<CiWait>;
  /** Waits `ms`, or rejects once `signal` aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /**
   * Which failed checks are only of tests the Owner put in Quarantine
   * (Flaky Test Quarantine PRD, FR-565, FR-566): they block nothing.
   * Without it every failure blocks.
   */
  readonly quarantine?: Pick<Quarantine, "allow">;
  /**
   * Works out each pull request's Risk Score (its PRD, FR-425). Without it
   * none is shown, and a Floor that merges up to one asks the Owner.
   */
  readonly risk?: RiskScorer;
  readonly now?: () => Date;
  /** Told when a Risk Score could not be worked out; the merge carries on. */
  readonly onError?: (error: unknown) => void;
}

/** Where CI is, with the failures a Quarantine has it ignore. */
type CiNow = CiState & { readonly ignored: readonly IgnoredCheck[] };

/** How the Merge Policy would take a pull request, its Risk Score aside. */
export interface MergeHolds {
  /** Why it goes to the Owner whatever its score, as phrases. */
  readonly holds: readonly string[];
  /** Whether the Owner's own label waives its score (FR-433). */
  readonly waived: boolean;
}

export interface MergeFlow {
  /** Does the work queued at `ready-to-merge`. */
  readonly execute: ExecuteWork;
  /** Removes the "Approve and merge" action's handler. */
  stop(): void;
  /**
   * CI changed on the Floor's repository, as a GitHub webhook says (FR-8):
   * the gate waiting for it there looks again now, not at its next poll.
   */
  ciChanged(floorId: string): void;
  /**
   * Scores again each pull request waiting for the Owner's approval on the
   * Floor whose head has changed since it was scored (FR-425).
   */
  rescore(floorId: string): Promise<void>;
  /**
   * What would hold a pull request back today, merged already or not, for
   * the look back (FR-434). It changes nothing.
   */
  holdsOf(
    floor: FloorRecord,
    issues: readonly number[],
    pullRequest: PullRequest,
  ): Promise<MergeHolds>;
}

/**
 * How the App merges: with a merge commit, never squashed or rebased, so
 * each of the Agents' commits stays as it was pushed, authored as the
 * Owner with its `Agent:` trailer (ADR 0002).
 */
const mergeMethod: MergeMethod = "merge";

/** The longest phrase from GitHub a Notice's title carries. */
const maxReason = 120;

const clip = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length - 1)}…`;

const sameLogin = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();

const hasLabel = (issue: Issue, label: string): boolean =>
  issue.labels.some((name) => sameLogin(name, label));

const phrases = (all: readonly string[]): string =>
  all.length <= 1
    ? (all[0] ?? "")
    : `${all.slice(0, -1).join("; ")}; and ${all.at(-1) ?? ""}`;

/** "PR #N awaiting your approval", and why, when auto-merge held it back. */
export const awaitingTitle = (
  pullRequest: number,
  reasons: readonly string[],
  label?: string,
): string => {
  const title = `PR #${String(pullRequest)} awaiting your approval`;
  if (reasons.length > 0) {
    return clip(
      `${title}: not merged automatically, as ${phrases(reasons)}.`,
      200,
    );
  }
  return label === undefined ? title : `${title} (${label})`;
};

/** "Approve and merge" for the head `sha`: it merges no other (W1-6). */
const approveAndMerge = (sha: string) => ({
  id: mergeActions.approveAndMerge,
  label: "Approve and merge",
  sha,
});

/**
 * The head a Notice's "Approve and merge" was offered for: null when it
 * offers none, undefined when it names no head (raised before W1-6).
 */
const approvedHead = (notice: NoticeRecord): string | null | undefined => {
  const action = notice.actions.find(
    ({ id }) => id === mergeActions.approveAndMerge,
  );
  return action === undefined ? null : action.sha;
};

const short = (sha: string): string => sha.slice(0, 7);

/** The policy for one issue: its Floor's, unless a label overrides it. */
interface IssuePolicy {
  readonly policy: MergePolicy;
  /** The label that set it, if one did. */
  readonly label?: string;
  /** Why a label was not followed, if one was not. */
  readonly ignored?: string;
  /** Why it goes to the Owner on a Floor that merges automatically. */
  readonly because?: string;
}

/** What a Floor's own rules held a pull request back for (FR-125). */
interface HeldBack {
  readonly rules: readonly ("owner_only_path" | "changed_lines")[];
  readonly path?: string;
  readonly pattern?: string;
  readonly lines?: number;
  readonly limit?: number;
}

/** Why a chat request's issue is not merged automatically (P2-3). */
export const chatIssueReason = "it was filed for a chat request";

export function createMergeFlow(options: MergeFlowOptions): MergeFlow {
  const { floors, github, notices, events, reviews } = options;
  const pipeline = options.pipeline ?? createPipeline({ github, events });
  const now = options.now ?? (() => new Date());
  const wait = { ...defaultCiWait, ...options.ci };
  const sleep =
    options.sleep ??
    ((ms: number, signal: AbortSignal) =>
      delay(ms, undefined, { signal }).then(() => undefined));

  /** Raises a Notice unless the same one is open on the Floor already. */
  const raiseOnce = async (
    notice: Parameters<Notices["raise"]>[0] & { readonly floorId: string },
    same: (open: NoticeRecord) => boolean,
  ): Promise<void> => {
    const open = await notices.open({ floorId: notice.floorId });
    if (!open.some(same)) {
      await notices.raise(notice);
    }
  };

  const policyOf = async (
    floor: FloorRecord,
    client: RepositoryClient,
    issue: Issue,
  ): Promise<IssuePolicy> => {
    const manual = mergePolicyOverrides.send_to_me;
    const auto = mergePolicyOverrides.auto_merge;
    if (hasLabel(issue, manual)) {
      return { policy: "send_to_me", label: manual };
    }
    const autoLabel = hasLabel(issue, auto);
    if (autoLabel) {
      const owner = await options.ownerLogin();
      const added = (await client.labelEvents(issue.number))
        .filter(
          ({ action, label }) => action === "labeled" && sameLogin(label, auto),
        )
        .at(-1);
      // The Owner's own label waives the Owner's approval, a chat
      // request's issue's too: only the Owner may.
      if (added !== undefined && sameLogin(added.actor, owner)) {
        return { policy: "auto_merge", label: auto };
      }
    }
    const ignored = autoLabel
      ? { ignored: `the ${auto} label was not added by you` }
      : {};
    if (await options.batches.chatIssue(floor.id, issue.number)) {
      return {
        policy: "send_to_me",
        ...(mergesAutomatically(floor.mergePolicy)
          ? { because: chatIssueReason }
          : {}),
        ...ignored,
      };
    }
    if (autoLabel) {
      return mergesAutomatically(floor.mergePolicy)
        ? { policy: floor.mergePolicy }
        : { policy: "send_to_me", ...ignored };
    }
    return { policy: floor.mergePolicy };
  };

  /** The latest pull request from `branch`, open or not. */
  const pullRequestOf = async (
    client: RepositoryClient,
    branch: string,
  ): Promise<PullRequest | undefined> =>
    (await client.listPullRequests({ state: "all", head: branch })).sort(
      (a, b) => b.number - a.number,
    )[0];

  /**
   * The issues of a Batch handed over "in one PR", once every one is ready
   * to merge (or closed); undefined while any is still on its way, or is
   * handed to the Owner, which holds the whole pull request and says so.
   */
  const batchReady = async (
    floor: FloorRecord,
    client: RepositoryClient,
    batch: BatchBranch,
  ): Promise<Issue[] | undefined> => {
    const issues: Issue[] = [];
    const waiting: number[] = [];
    for (const { issue: number } of batch.issues) {
      const each = await client.getIssue(number);
      if (each.state === "closed") {
        continue;
      }
      const stage = positionOf(each.number, each.labels).stage;
      if (stage === "needs-human") {
        const title = `Batch ${String(batch.batchId)}'s pull request is held: #${String(each.number)} is handed to you, and its issues merge together.`;
        await raiseOnce(
          {
            kind: "action",
            title,
            floorId: floor.id,
            issue: { number: each.number, url: each.htmlUrl },
          },
          (open) => open.title === title,
        );
        return undefined;
      }
      if (stage !== "ready-to-merge") {
        waiting.push(each.number);
      }
      issues.push(each);
    }
    return waiting.length > 0 ? undefined : issues;
  };

  /**
   * The policy for a Batch's one pull request: each issue's, and the
   * Owner's whenever any one of them goes to the Owner.
   */
  const batchPolicyOf = async (
    floor: FloorRecord,
    client: RepositoryClient,
    issues: readonly Issue[],
  ): Promise<IssuePolicy> => {
    const each = await Promise.all(
      issues.map((issue) => policyOf(floor, client, issue)),
    );
    const toOwner = each.find(({ policy }) => policy === "send_to_me");
    if (toOwner === undefined) {
      // One issue whose score the Owner did not waive is enough to ask it.
      return {
        policy: each.some(({ policy }) => policy === "auto_merge_up_to")
          ? "auto_merge_up_to"
          : "auto_merge",
      };
    }
    // The label of an issue that sends it to the Owner, such as `ai-office:manual`.
    const label = each.find(
      (policy) => policy.policy === "send_to_me" && policy.label !== undefined,
    )?.label;
    const ignored = each.find(
      (policy) => policy.ignored !== undefined,
    )?.ignored;
    const because = each.find(
      (policy) => policy.because !== undefined,
    )?.because;
    return {
      policy: "send_to_me",
      ...(label === undefined ? {} : { label }),
      ...(ignored === undefined ? {} : { ignored }),
      ...(because === undefined ? {} : { because }),
    };
  };

  /** Why only the Owner merges it, whatever its policy and labels. */
  const ownersOnlyFor: OwnerOnlyRule = async (floorId, issues, pullRequest) => {
    let because = await options.mergeWatch?.ownerOnly(
      floorId,
      issues,
      pullRequest,
    );
    for (const rule of options.ownerOnly ?? []) {
      because ??= await rule(floorId, issues, pullRequest);
    }
    return because;
  };

  /** Where CI is on the pull request's head now. */
  const ciNow = async (
    floor: FloorRecord,
    client: RepositoryClient,
    pullRequest: PullRequest,
    quiet = false,
  ): Promise<CiNow> => {
    const listed = await client.listCheckRuns(pullRequest.head.sha);
    const { runs, ignored } = (await options.quarantine?.allow(floor, listed, {
      pullRequest: pullRequest.number,
      quiet,
    })) ?? { runs: listed, ignored: [] };
    return {
      ...ciOf(runs, await client.requiredChecks(pullRequest.base)),
      ignored,
    };
  };

  /** What a Notice says of the failures ignored (FR-566). */
  const quarantined = (ignored: readonly IgnoredCheck[]) =>
    ignored.length === 0
      ? {}
      : {
          positions: [
            {
              label: "Failures ignored: tests in Quarantine",
              text: ignoredText(ignored),
            },
          ],
        };

  /** Token Caps reached on the issue's work, from the Activity Feed. */
  const capsReached = async (
    floor: FloorRecord,
    issue: number,
  ): Promise<CapReachedOnIssue[]> => {
    const team = await options.agents.list(floor.id);
    return (
      await events.history({
        filter: { floorId: floor.id, issue, types: ["cap.reached"] },
        limit: 200,
      })
    ).flatMap(({ event }) => {
      if (event.type !== "cap.reached") {
        return [];
      }
      const name = team.find(({ id }) => id === event.agentId)?.name;
      return [
        {
          period: event.period,
          ...(name === undefined ? {} : { agentName: name }),
        },
      ];
    });
  };

  /**
   * Why the files the pull request changes at its head send it to the
   * Owner, if they do: GitHub lists the files of whatever the head is, so
   * a head that moved as they were listed counts too.
   */
  const changesOwnerOnly = async (
    floor: FloorRecord,
    client: RepositoryClient,
    pullRequest: PullRequest,
    diffLimit: DiffLimit,
  ): Promise<{ reasons: string[]; heldBack: HeldBack | undefined }> => {
    const files = await client.listPullRequestFiles(pullRequest.number);
    const { head } = await client.getPullRequest(pullRequest.number);
    // The Floor's own rules (FR-122 to FR-125). Generated files are read
    // from the base branch's `.gitattributes`, only when there is a limit.
    const rules =
      floor.changedLinesLimit === null
        ? []
        : generatedRules(
            (await client
              .getFileContent(".gitattributes", pullRequest.base)
              .catch(() => undefined)) ?? "",
          );
    const generated = (path: string) => markedGenerated(rules, path);
    const byFloor = heldBackByFloor(files, floor, generated);
    const changed = ownerOnlyPathChanged(files, floor.ownerOnlyPaths);
    const lines =
      floor.changedLinesLimit === null
        ? undefined
        : changedLines(files, generated);
    const over =
      lines !== undefined &&
      floor.changedLinesLimit !== null &&
      lines > floor.changedLinesLimit
        ? { lines, limit: floor.changedLinesLimit }
        : undefined;
    return {
      reasons: [
        ...ownerOnly(files, diffLimit),
        ...byFloor,
        ...(head.sha === pullRequest.head.sha
          ? []
          : ["its head commit changed as it was being checked"]),
      ],
      heldBack:
        changed === undefined && over === undefined
          ? undefined
          : {
              rules: [
                ...(changed === undefined ? [] : ["owner_only_path" as const]),
                ...(over === undefined ? [] : ["changed_lines" as const]),
              ],
              ...(changed === undefined
                ? {}
                : { path: changed.path, pattern: changed.pattern }),
              ...over,
            },
    };
  };

  /**
   * The most of a diff the Floor's reviewers can be shown, as the review
   * Stage has them: the gate and the Batch's pull request body both ask it.
   */
  const diffLimitFor = async (floor: FloorRecord) =>
    reviewersDiffLimit(
      (await options.agents.list(floor.id)).filter(
        (agent) =>
          agent.enabled && floor.requiredReviewerAgentIds.includes(agent.id),
      ),
      await options.defaultModels?.(),
      options.contextWindow,
    );

  /**
   * What the gate makes of the pull request at its head, CI aside: why it
   * may not merge automatically, and whether its reviewers should review
   * it again instead, when all that stands in the way is commits pushed
   * after they approved it and the Review Loop has a round left for them.
   */
  const judged = async (
    floor: FloorRecord,
    client: RepositoryClient,
    issues: readonly Issue[],
    pullRequest: PullRequest,
    batch?: BatchBranch,
  ): Promise<{
    readonly reasons: string[];
    /** The issues whose reviewers should review it again. */
    readonly reviewAgain: Issue[];
    /** What the Floor's own rules held it back for, if they did. */
    readonly heldBack: HeldBack | undefined;
  }> => {
    const team = await options.agents.list(floor.id);
    const head = pullRequest.head.sha;
    const { reasons: common, heldBack: byFloor } = await changesOwnerOnly(
      floor,
      client,
      pullRequest,
      await diffLimitFor(floor),
    );
    const reasons = [...common];
    const again: Issue[] = [];
    let onlyAgain = common.length === 0;
    for (const issue of issues) {
      const verdicts = await reviews.verdicts(floor.id, issue.number);
      const last = Math.max(0, ...verdicts.map(({ round }) => round));
      // On a shared branch, an issue's reviewers approved its own work as
      // it stood when the next issue began, unless they approved the head.
      const end =
        batch === undefined ||
        verdicts.some(
          (verdict) => verdict.round === last && verdict.headSha === head,
        )
          ? undefined
          : endOf(batch, issue.number);
      const input = {
        head: end ?? head,
        reviewers: reviewersFor(
          floor.requiredReviewerAgentIds,
          team,
          (await options.issueSize?.(floor.id, issue.number)) ?? null,
        ).map((id) => ({
          id,
          name: team.find((agent) => agent.id === id)?.name ?? id,
        })),
        verdicts,
        reports: await reviews.qaReports(floor.id, issue.number),
        roundCap: floor.roundCap,
        ownerRounds: await ownerRounds(reviews, floor.id, issue.number),
        capsReached: await capsReached(floor, issue.number),
      };
      const held = heldBack(input);
      reasons.push(
        ...(batch === undefined
          ? held
          : held.map((reason) => `${reason} (#${String(issue.number)})`)),
      );
      if (held.length === 0) {
        continue;
      }
      if (
        held.length === 1 &&
        approvedBefore(input).length > 0 &&
        roundLeft(input)
      ) {
        again.push(issue);
      } else {
        onlyAgain = false;
      }
    }
    return { reasons, reviewAgain: onlyAgain ? again : [], heldBack: byFloor };
  };

  /** Aborted as the flow stops: a score nothing waits for ends with it. */
  const stopping = new AbortController();

  /** The pull request's Risk Score, or undefined with why it has none. */
  const scored = async (
    floor: FloorRecord,
    issues: readonly number[],
    pullRequest: PullRequest,
    batch: BatchBranch | undefined,
    signal: AbortSignal = stopping.signal,
  ): Promise<RiskAssessment | undefined> => {
    try {
      return await options.risk?.score(
        { floor, issues, pullRequest, batch },
        signal,
      );
    } catch (error) {
      signal.throwIfAborted();
      options.onError?.(error);
      return undefined;
    }
  };

  /**
   * Why the Risk Score keeps a pull request from merging on a Floor that
   * merges up to one (FR-432); undefined when it may merge.
   */
  const tooRisky = async (
    ...args: Parameters<typeof scored>
  ): Promise<string | undefined> => {
    const assessment = await scored(...args);
    if (assessment === undefined) {
      return "its Risk Score could not be worked out";
    }
    // Never one for another commit, whatever gave it.
    return assessment.headSha === args[2].head.sha &&
      riskWithin(assessment.score, args[0].mergeUpTo)
      ? undefined
      : riskHeldBack(assessment);
  };

  /**
   * Sends the issue back to its reviewers (P1-1), with the Handoff that
   * brought it to ready-to-merge: they review the head, the commits
   * pushed since they approved it included, and an approval brings it
   * back here.
   */
  const reviewAgain = async (floor: FloorRecord, issue: Issue) => {
    const handed = await reviews.latestHandoff(
      floor.id,
      issue.number,
      "ready-to-merge",
    );
    if (handed !== undefined) {
      await reviews.recordHandoff({
        ...handed,
        stage: "needs-review",
        createdAt: now(),
      });
    }
    await pipeline.move(floor, issue.number, "needs-review");
    await options.queue?.enqueue({
      floorId: floor.id,
      issue: issue.number,
      stage: "needs-review",
    });
  };

  /** Hands the pull request to the Owner: "PR #N awaiting your approval". */
  const sendToOwner = async (input: {
    readonly floor: FloorRecord;
    readonly issue: Issue;
    /** Every issue the pull request closes, when it is a Batch's one. */
    readonly issues?: readonly Issue[];
    readonly pullRequest: PullRequest;
    readonly reasons: readonly string[];
    readonly label?: string | undefined;
    readonly ci: CiNow;
    /** What the Floor's own rules held it back for, if they did. */
    readonly heldBack?: HeldBack | undefined;
  }): Promise<void> => {
    const { floor, issue, pullRequest } = input;
    const head = pullRequest.head.sha;
    // One Notice per head: the Owner is asked about this one, and one
    // raised for another head no longer stands (W1-6).
    const asking = (await notices.open({ floorId: floor.id })).filter(
      (open) =>
        open.pullRequest?.number === pullRequest.number &&
        approvedHead(open) !== null,
    );
    if (asking.some((open) => approvedHead(open) === head)) {
      return;
    }
    for (const stale of asking) {
      // Being acted on, it closes itself.
      await notices.dismiss(stale.id).catch(() => undefined);
    }
    if (input.heldBack !== undefined) {
      // Once per head, as its Notice is (FR-125).
      for (const { number } of input.issues ?? [issue]) {
        await events.publish({
          type: "pull_request.held_back",
          version: 1,
          floorId: floor.id,
          issue: number,
          pullRequest: pullRequest.number,
          url: pullRequest.htmlUrl,
          ...input.heldBack,
          rules: [...input.heldBack.rules],
        });
      }
    }
    const run = ciRunOf(input.ci);
    const verdicts: VerdictRecord[] = [];
    const reports: QaReportRecord[] = [];
    for (const { number } of input.issues ?? [issue]) {
      verdicts.push(...(await reviews.verdicts(floor.id, number)));
      reports.push(...(await reviews.qaReports(floor.id, number)));
    }
    await notices.raise({
      kind: "action",
      title: awaitingTitle(pullRequest.number, input.reasons, input.label),
      floorId: floor.id,
      issue: { number: issue.number, url: issue.htmlUrl },
      pullRequest: { number: pullRequest.number, url: pullRequest.htmlUrl },
      ...(run === undefined || !/^https?:\/\//.test(run.htmlUrl)
        ? {}
        : { ciRunUrl: run.htmlUrl }),
      links: everyRoundLinks(verdicts, reports, pullRequest.htmlUrl),
      ...quarantined(input.ci.ignored),
      actions: [approveAndMerge(head)],
    });
  };

  /** Records a merge: an event, and an info Notice saying who merged it. */
  const merged = async (input: {
    readonly floorId: string;
    readonly issue: { readonly number: number; readonly url: string };
    /** Every issue it closes, for a Batch's one pull request. */
    readonly issues?: readonly number[];
    readonly pullRequest: { readonly number: number; readonly url: string };
    readonly sha: string;
    readonly by: "app" | "owner";
    readonly ignored?: readonly IgnoredCheck[];
  }): Promise<void> => {
    const { floorId, issue, pullRequest, sha, by, ignored = [] } = input;
    for (const number of input.issues ?? [issue.number]) {
      await events.publish({
        type: "pull_request.merged",
        version: 1,
        floorId,
        issue: number,
        pullRequest: pullRequest.number,
        url: pullRequest.url,
        sha,
        by,
      });
    }
    await notices.raise({
      kind: "info",
      title:
        by === "app"
          ? `PR #${String(pullRequest.number)} merged automatically: every required reviewer approved and CI passed${ignored.length === 0 ? "" : ", but for tests in Quarantine"}.`
          : `PR #${String(pullRequest.number)} merged, as you approved it.`,
      floorId,
      issue,
      pullRequest,
      ...quarantined(ignored),
    });
  };

  /** Why GitHub would not merge it, as a phrase for the Notice. */
  const refusal = (error: unknown): string => {
    if (error instanceof GitHubError && error.status === 409) {
      return "its head commit changed as it was being merged";
    }
    const message = (error instanceof Error ? error.message : String(error))
      .replaceAll(/\s+/g, " ")
      .trim();
    return `GitHub refused to merge it (${clip(message, maxReason)})`;
  };

  /** What wakes each gate waiting for CI, by Floor. */
  const waiting = new Map<string, Set<() => void>>();

  /**
   * Sleeps until the next look at CI, or until a webhook says CI changed
   * on the Floor's repository.
   */
  const nap = async (floorId: string, signal: AbortSignal): Promise<void> => {
    const early = new AbortController();
    const wake = () => {
      early.abort();
    };
    const wakers = waiting.get(floorId) ?? new Set();
    waiting.set(floorId, wakers.add(wake));
    try {
      await sleep(wait.pollMs, AbortSignal.any([signal, early.signal]));
    } catch (error) {
      if (signal.aborted || !early.signal.aborted) {
        throw error;
      }
    } finally {
      wakers.delete(wake);
      if (wakers.size === 0) {
        waiting.delete(floorId);
      }
    }
  };

  /**
   * Waits for CI on the pull request's head to finish, up to the timeout,
   * and for a first check to start, up to its own. Each look reads the
   * pull request afresh, so a new head is waited for too.
   */
  const settled = async (
    floor: FloorRecord,
    client: RepositoryClient,
    number: number,
    signal: AbortSignal,
  ): Promise<{ pullRequest: PullRequest; ci: CiNow; waited: number }> => {
    const started = now().getTime();
    for (;;) {
      const pullRequest = await client.getPullRequest(number);
      const ci = await ciNow(floor, client, pullRequest);
      const waited = now().getTime() - started;
      const waiting =
        (ci.state === "pending" && waited < wait.timeoutMs) ||
        (ci.state === "none" && waited < wait.startMs);
      if (!waiting || pullRequest.state !== "open") {
        return { pullRequest, ci, waited: Math.round(waited / 60_000) };
      }
      await nap(floor.id, signal);
    }
  };

  const execute: ExecuteWork = async (work: WorkItem, signal: AbortSignal) => {
    if (work.stage !== "ready-to-merge") {
      throw new Error(
        `The Merge Policy works ready-to-merge, not ${work.stage}.`,
      );
    }
    const floor = await floors.get(work.floorId);
    // An archived Floor's work stops (FR-9).
    if (floor?.archivedAt !== null) {
      return "failed";
    }
    const client = github.repository(floor.repository);
    const issue = await client.getIssue(work.issue);
    if (positionOf(issue.number, issue.labels).stage !== "ready-to-merge") {
      // It moved (to the Owner, say) since it was queued: nothing to do.
      return "finished";
    }
    // A Batch's one pull request waits for every issue (ADR 0010).
    const batch = await options.batchBranches?.of(floor.id, issue.number);
    const issues =
      batch === undefined ? [issue] : await batchReady(floor, client, batch);
    if (issues === undefined) {
      return "finished";
    }
    const together =
      batch === undefined ? {} : { issues: issues.map(({ number }) => number) };
    const pullRequest = await pullRequestOf(
      client,
      batch?.branch ?? issueBranch(issue.number, issue.title),
    );
    if (pullRequest?.merged === true) {
      // Merged already: by the App before a restart, or by the Owner.
      return "finished";
    }
    if (pullRequest?.state !== "open") {
      const title = `#${String(issue.number)} is ready to merge, but has no open pull request.`;
      await raiseOnce(
        {
          kind: "action",
          title,
          floorId: floor.id,
          issue: { number: issue.number, url: issue.htmlUrl },
        },
        (open) => open.title === title,
      );
      return "failed";
    }
    if (batch !== undefined) {
      // Its body, written again: every issue's Evidence is in now.
      await writeBatchPullRequest({
        client,
        reviews,
        floorId: floor.id,
        base: floor.defaultBranch,
        batch,
        diffLimit: await diffLimitFor(floor),
      });
    }
    const ownPolicy =
      batch === undefined
        ? await policyOf(floor, client, issue)
        : await batchPolicyOf(floor, client, issues);
    // For the Owner to see, on every Floor (FR-434): nothing waits for it.
    const numbers = issues.map(({ number }) => number);
    if (ownPolicy.policy !== "auto_merge_up_to") {
      void scored(floor, numbers, pullRequest, batch).catch(() => undefined);
    }
    // A fix for the broken branch is the Owner's, whatever its labels say.
    const ownersOnly = await ownersOnlyFor(
      floor.id,
      numbers,
      pullRequest.number,
    );
    const policy: IssuePolicy =
      ownersOnly === undefined || ownPolicy.policy === "send_to_me"
        ? ownPolicy
        : { policy: "send_to_me", because: ownersOnly };

    if (policy.policy === "send_to_me") {
      if (ownPolicy.policy === "auto_merge_up_to") {
        void scored(floor, numbers, pullRequest, batch).catch(() => undefined);
      }
      await sendToOwner({
        floor,
        issue,
        issues,
        pullRequest,
        reasons: [policy.ignored, policy.because].filter(
          (reason) => reason !== undefined,
        ),
        label: policy.label,
        ci: await ciNow(floor, client, pullRequest),
      });
      return "finished";
    }

    // Auto-merge, if the gate lets it.
    const gate = await judged(floor, client, issues, pullRequest, batch);
    // One issue at a time, so no two fixes are ever pushed to one branch
    // at once: the rest are judged again when it is back (ADR 0010).
    const [again] = gate.reviewAgain;
    if (again !== undefined) {
      await reviewAgain(floor, again);
      return "finished";
    }
    /** What the Floor's Risk Score adds, for the head it would merge. */
    const byRisk = async (at: PullRequest): Promise<string[]> => {
      if (policy.policy !== "auto_merge_up_to") {
        return [];
      }
      const why = await tooRisky(floor, numbers, at, batch, signal);
      return why === undefined ? [] : [why];
    };
    const risk = await byRisk(pullRequest);
    const reasons = [...gate.reasons, ...risk];
    if (reasons.length > 0) {
      // Held back whatever CI says: the Owner hears now, not after CI.
      const ci = await ciNow(floor, client, pullRequest);
      const failed = ci.state === "failed" ? ciHeldBack(ci, 0) : undefined;
      await sendToOwner({
        floor,
        issue,
        issues,
        pullRequest,
        reasons: failed === undefined ? reasons : [...reasons, failed],
        ci,
        heldBack: gate.heldBack,
      });
      return "finished";
    }
    const checked = await settled(floor, client, pullRequest.number, signal);
    if (checked.pullRequest.state !== "open") {
      return "finished";
    }
    // A head pushed while CI ran is judged afresh: approved, or reviewed.
    const atHead =
      checked.pullRequest.head.sha === pullRequest.head.sha
        ? gate
        : await judged(floor, client, issues, checked.pullRequest, batch);
    const [againAtHead] = atHead.reviewAgain;
    if (againAtHead !== undefined) {
      await reviewAgain(floor, againAtHead);
      return "finished";
    }
    // So is its Risk Score: one for another commit is never used (FR-425).
    const riskAtHead =
      checked.pullRequest.head.sha === pullRequest.head.sha
        ? risk
        : await byRisk(checked.pullRequest);
    if (
      policy.policy !== "auto_merge_up_to" &&
      checked.pullRequest.head.sha !== pullRequest.head.sha
    ) {
      void scored(floor, numbers, checked.pullRequest, batch).catch(
        () => undefined,
      );
    }
    const ci = ciHeldBack(checked.ci, checked.waited);
    const unmet = [
      ...atHead.reasons,
      ...riskAtHead,
      ...(ci === undefined ? [] : [ci]),
    ];
    if (unmet.length > 0) {
      await sendToOwner({
        floor,
        issue,
        issues,
        pullRequest: checked.pullRequest,
        reasons: unmet,
        ci: checked.ci,
        heldBack: atHead.heldBack,
      });
      return "finished";
    }
    if (
      (await options.mergeWatch?.hold(floor.id, issue.number, {
        number: checked.pullRequest.number,
        url: checked.pullRequest.htmlUrl,
      })) !== undefined
    ) {
      // Merge Watch says so, and queues it here again once it is green.
      return "finished";
    }
    let sha: string;
    try {
      // Only the head CI passed on: a later push is checked first.
      ({ sha } = await client.mergePullRequest(checked.pullRequest.number, {
        method: mergeMethod,
        sha: checked.pullRequest.head.sha,
      }));
    } catch (error) {
      await sendToOwner({
        floor,
        issue,
        issues,
        pullRequest: checked.pullRequest,
        reasons: [refusal(error)],
        ci: checked.ci,
      });
      return "finished";
    }
    await merged({
      floorId: floor.id,
      issue: { number: issue.number, url: issue.htmlUrl },
      ...together,
      pullRequest: {
        number: checked.pullRequest.number,
        url: checked.pullRequest.htmlUrl,
      },
      sha,
      by: "app",
      ignored: checked.ci.ignored,
    });
    return "finished";
  };

  const rescore = async (floorId: string): Promise<void> => {
    const floor = await floors.get(floorId);
    if (options.risk === undefined || floor?.archivedAt !== null) {
      return;
    }
    const client = github.repository(floor.repository);
    const asking = new Map(
      (await notices.open({ floorId })).flatMap((notice) =>
        approvedHead(notice) === null ||
        notice.pullRequest === null ||
        notice.issue === null
          ? []
          : [[notice.pullRequest.number, notice.issue.number] as const],
      ),
    );
    for (const [number, issue] of asking) {
      const pullRequest = await client.getPullRequest(number);
      const known = await options.risk.scoredHead(floorId, number);
      if (pullRequest.state !== "open" || known === pullRequest.head.sha) {
        continue;
      }
      const batch = await options.batchBranches?.of(floorId, issue);
      await scored(
        floor,
        batch?.issues.map((each) => each.issue) ?? [issue],
        pullRequest,
        batch,
      );
    }
  };

  const holdsOf: MergeFlow["holdsOf"] = async (floor, issues, pullRequest) => {
    const client = github.repository(floor.repository);
    // As a Floor that merges automatically takes it, whatever this one does.
    const automatic: FloorRecord = {
      ...floor,
      mergePolicy: "auto_merge_up_to",
    };
    const [first = 0] = issues;
    const batch = await (
      options.batchBranches?.ever ?? options.batchBranches?.of
    )?.(floor.id, first);
    const each = await Promise.all(
      issues.map((number) => client.getIssue(number)),
    );
    const policy =
      batch === undefined && each[0] !== undefined
        ? await policyOf(automatic, client, each[0])
        : await batchPolicyOf(automatic, client, each);
    const ownersOnly = await ownersOnlyFor(
      floor.id,
      issues,
      pullRequest.number,
    );
    const { reasons } = await judged(
      automatic,
      client,
      each,
      pullRequest,
      batch,
    );
    const ci = ciHeldBack(await ciNow(floor, client, pullRequest, true), 0);
    return {
      holds: [
        ...(policy.policy === "send_to_me"
          ? [
              policy.because ??
                (policy.label === undefined
                  ? "its issue goes to you"
                  : `its issue has the \`${policy.label}\` label`),
            ]
          : []),
        ...(ownersOnly === undefined ? [] : [ownersOnly]),
        ...reasons,
        ...(ci === undefined ? [] : [ci]),
      ],
      waived: policy.policy === "auto_merge",
    };
  };

  /**
   * The branch has moved on from the head the Owner was asked about: a new
   * Notice asks about its head, and the old one is closed, unmerged.
   */
  const askAgain = async (
    notice: NoticeRecord & {
      readonly floorId: string;
      readonly issue: NonNullable<NoticeRecord["issue"]>;
    },
    current: PullRequest,
    asked: string | undefined,
  ): Promise<never> => {
    const head = current.head.sha;
    void rescore(notice.floorId).catch(() => undefined);
    await notices.raise({
      kind: "action",
      title: `PR #${String(current.number)} awaiting your approval: its branch moved on to ${short(head)} since you were last asked.`,
      floorId: notice.floorId,
      issue: notice.issue,
      pullRequest: { number: current.number, url: current.htmlUrl },
      links: [...notice.links],
      actions: [approveAndMerge(head)],
    });
    throw new NoticeOutdatedError(
      `Nothing was merged: PR #${String(current.number)}'s branch has moved on to ${short(head)} since ${asked === undefined ? "you were asked" : `you were asked about ${short(asked)}`}. A new Notice asks you about its head.`,
    );
  };

  // "Approve and merge": the App merges it, as the Owner approved it, and
  // only the head the Owner was asked about (W1-6).
  const stop = notices.registerAction(
    mergeActions.approveAndMerge,
    async (notice) => {
      const floor =
        notice.floorId === null ? undefined : await floors.get(notice.floorId);
      const { pullRequest, issue } = notice;
      if (floor === undefined || pullRequest === null || issue === null) {
        throw new Error("The Notice names no pull request on a Floor.");
      }
      const client = github.repository(floor.repository);
      const current = await client.getPullRequest(pullRequest.number);
      if (current.merged) {
        // Merged on GitHub already: nothing left to do.
        return;
      }
      if (current.state !== "open") {
        throw new Error(
          `PR #${String(current.number)} was closed without being merged.`,
        );
      }
      // A Batch's one pull request merges only with every issue ready (ADR 0010).
      const batch = await options.batchBranches?.of(floor.id, issue.number);
      const numbers = batch?.issues.map((each) => each.issue) ?? [issue.number];
      for (const number of numbers) {
        const now = await client.getIssue(number);
        const stage = positionOf(number, now.labels).stage;
        if (
          stage !== "ready-to-merge" &&
          !(number !== issue.number && now.state === "closed")
        ) {
          throw new NoticeOutdatedError(
            `Nothing was merged: #${String(number)} has left ready-to-merge${stage === null ? "" : ` (it is at ${stage})`} since you were asked, so this approval is for work that has moved on.`,
          );
        }
      }
      const asked = approvedHead(notice) ?? undefined;
      const outdated = { ...notice, floorId: floor.id, issue };
      if (asked !== current.head.sha) {
        return askAgain(outdated, current, asked);
      }
      let sha: string;
      try {
        // GitHub refuses it if the head moved since it was read.
        ({ sha } = await client.mergePullRequest(current.number, {
          method: mergeMethod,
          sha: asked,
        }));
      } catch (error) {
        if (error instanceof GitHubError && error.status === 409) {
          const moved = await client.getPullRequest(current.number);
          if (moved.head.sha !== asked && !moved.merged) {
            return askAgain(outdated, moved, asked);
          }
        }
        throw error;
      }
      await merged({
        floorId: floor.id,
        issue,
        ...(batch === undefined ? {} : { issues: numbers }),
        pullRequest: { number: current.number, url: current.htmlUrl },
        sha,
        by: "owner",
      });
    },
  );

  return {
    execute,
    stop() {
      stopping.abort();
      stop();
    },
    rescore,
    holdsOf,
    ciChanged(floorId) {
      // A push is told of the same way: a new head is scored afresh.
      void rescore(floorId).catch((error: unknown) => options.onError?.(error));
      for (const wake of waiting.get(floorId) ?? []) {
        wake();
      }
    },
  };
}
