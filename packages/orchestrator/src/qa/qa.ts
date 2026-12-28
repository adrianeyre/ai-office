import type { EventBus } from "@ai-office/events";
import type {
  GitHubApp,
  Issue,
  PullRequest,
  Repository,
} from "@ai-office/github";
import {
  createRedactor,
  qaResultLabels,
  type GitIdentity,
  type PipelineStage,
  type Redactor,
} from "@ai-office/shared";

import { briefCommands } from "../brief-output/prompt.ts";
import {
  baseOf,
  branchOf,
  type BatchBranches,
} from "../batches/one-pull-request.ts";
import {
  pauseReason,
  pauseStatus,
  type Pause,
} from "../context/fresh-start.ts";
import { modelOf } from "../agents/agents.ts";
import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { WhyThisWorkOf } from "../batches/why.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import { AgentBlockedError } from "../coder/coder.ts";
import type { VisualEvidenceKeeper } from "../evidence/evidence.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { TrailerAgent } from "../git/identity.ts";
import { createPushRun, type PushSecretsOf } from "../git/push-run.ts";
import { SecretInPushError } from "../git/secret-scan.ts";
import type { IntakeQueue } from "../intake/intake.ts";
import type { ModelClient } from "../models/client.ts";
import type { Notices } from "../notices/notices.ts";
import {
  keepGuidelineProposal,
  type GuidelineProposals,
} from "../guidelines/proposals.ts";
import { keepProposals, type RepositoryMemory } from "../memory/memory.ts";
import {
  keepRoleProposals,
  memoryFiles,
  type SharedMemory,
} from "../memory/shared.ts";
import { guidelineFiles } from "../guidelines/prompt.ts";
import type { IssueSpecOf } from "../grilling/issue-spec.ts";
import { changedFiles, type TaskGuidelines } from "../guidelines/tasks.ts";
import { agentMemoryWithin, type PromptBudgetOf } from "../memory/budget.ts";
import { nextRoleAt, stageAfter, type Pipeline } from "../pipeline/pipeline.ts";
import { roleOfAgent } from "../roles/roles.ts";
import { memoryRoleStore, type RoleStore } from "../roles/store.ts";
import type {
  ProgressComment,
  ProgressComments,
} from "../progress/progress.ts";
import {
  conflictPositions,
  describeConflict,
  qaConflictOf,
} from "../review/conflict.ts";
import { createEscalation } from "../review/escalation.ts";
import {
  countedQaReports,
  countedVerdicts,
  ownerRounds,
} from "../review/owner-rounds.ts";
import type { ReviewLoopStore } from "../review/store.ts";
import type { QualityStore } from "../quality/store.ts";
import type { SandboxRun, SandboxRunner } from "../sandbox/runner.ts";
import type { HandOvers } from "../work/hand-over.ts";
import type { TestStrengthMeter } from "../test-strength/measure.ts";
import {
  requiredGaps,
  settled,
  testStrengthComment,
} from "../test-strength/report.ts";
import type { BudgetMeter } from "../regression-budgets/measure.ts";
import {
  budgetFailures,
  budgetsComment,
} from "../regression-budgets/report.ts";
import type { ExecuteWork } from "../work/queue.ts";
import type { WorkItem } from "../work/store.ts";
import {
  everyRoundLinks,
  overallRoundCap,
  qaRoundCap,
  roundsSoFar,
} from "./caps.ts";
import { askAgain } from "./ask-again.ts";
import { qaFailedHandoff, qaPassedHandoff } from "./handoff.ts";
import { qaPrompt, qaReportFormFor } from "./prompt.ts";
import {
  parseQaReport,
  recordedFinding,
  withFailures,
  type QaCriterion,
  type QaFailure,
  type QaReport,
} from "./report.ts";

// The QA flow (PRD FR-19, FR-28; §5 scenario 4): work queued at `needs-qa`
// is done by the Floor's QA Agent in a sandbox on the pull request's
// branch, once every required reviewer approved. It takes the reviewers'
// Handoff, runs the Floor's test command, adds tests where the change has
// none (AI Office pushes them), exercises a web UI with Playwright when
// there is one, and reports pass, or fail with the steps that reproduce
// it. The App comments the result on the pull request. A run that ends
// without its report is asked for it once more (`ask-again.ts`); a second
// answer without one blocks the Agent.
//
// A pass moves the issue on (to docs, or `ready-to-merge` when the Floor
// has no docs Agent), or, on a Floor with a designer, hands it to the
// designer at the same stage, to review its UI (`design/design.ts`). A
// failure goes back to the coder as a Handoff, until
// QA's own Round Cap (3), or the overall cap on the pull request's rounds
// of review and QA together: reaching either hands the pull request to the
// Owner (`needs-human` and an action Notice linking each round), as the
// Review Loop's Round Cap does; the Owner's rounds of review count toward
// neither (Steering work in flight PRD, FR-185). Below them, QA failing again, as before,
// what every reviewer approved twice in a row is a conflict between Roles
// (FR-30), handed to the Owner with both positions rather than looping. A
// QA Agent paused at a Token Cap stops at the run's end, as the coder does,
// and its work waits for it. Its prompt has the repository's memory
// (FR-53), and the entries its report proposes for it are kept for the
// Manager to curate. Its sandbox has the office-wide and Role memory
// mounted read-only (FR-54, FR-55), and what its report proposes for its
// Role's memory waits for a decision.
// Its sandbox also has the Owner's Guidelines for the task mounted
// read-only (Guidelines PRD, FR-105, FR-106): those for every task, those
// the issue's labels ask for, and those for the files the pull request changes.
// For an issue filed from a Spec, it is given the issue's Acceptance
// Criteria as the Owner approved them, writes one property-based test for
// each (an example test where a property does not fit), and reports each
// by its id, passed or failed (Guidelines, Specs and Hooks PRD, FR-116).
// A criterion without a test fails, and so does the round: the issue goes
// back to the coder, naming it. An issue filed from no Spec is checked as
// it was.
//
// On a Floor that measures Test Strength (its own PRD), the Floor's tests
// are first run on a throwaway copy with each Planted Break in place. QA is
// given those no test noticed, to fill with tests; once its tests are
// pushed, plain code runs them on the real code and on each break. What is
// left is in QA's comment. Where the Floor requires it, a gap neither
// filled nor excused fails the round, as QA failing does.
//
// On a Floor with Regression Budgets (their own PRD), the head as the coder
// left it is also built and served beside the commit it was made from. One
// over its budget fails the round in the same way, naming the cause.

export interface QaFlowOptions {
  /**
   * Whether the Floor's repository has a `verify` Skill of its own, which
   * QA's sandbox is given (FR-151): QA then follows it. Without it, none.
   */
  readonly verifySkill?: (floorId: string) => Promise<boolean>;
  readonly floors: FloorStore;
  readonly agents: AgentStore;
  readonly github: GitHubApp;
  readonly pipeline: Pipeline;
  readonly notices: Notices;
  readonly events: EventBus;
  readonly runner: SandboxRunner;
  /**
   * Lets the Owner give the work to another Agent while a session runs
   * (Issues page PRD, FR-810); it cannot be handed over without it.
   */
  readonly handOvers?: Pick<HandOvers, "offer">;
  /**
   * Asks an Agent whose run ended without its report for it once more,
   * through the AI Gateway (`ask-again.ts`).
   */
  readonly models: ModelClient;
  /** Who a Floor's commits are by (FR-68). */
  readonly gitIdentity: (floorId: string) => Promise<GitIdentity>;
  /** Each AI Provider's default Model, for commits' `Agent:` trailers. */
  readonly defaultModels?: () => Promise<DefaultModels>;
  /** Where branches are made ready to push, one directory each. */
  readonly scratchDir: string;
  /** Where to push a repository; its GitHub page plus `.git` by default. */
  readonly pushUrl?: (repository: Repository) => string;
  /**
   * Each Floor's Secrets, opened (ADR 0023): a branch holding any one's
   * value is not pushed (FR-193). None looked for without it.
   */
  readonly floorSecrets?: PushSecretsOf;
  /** The Review Loop's verdicts, QA's results and Handoffs. */
  readonly reviews: ReviewLoopStore;
  /**
   * Keeps the screenshots QA and a designer take of the screens a pull
   * request changes (Seeing the change PRD, FR-250 to FR-256). Without it,
   * none are asked for.
   */
  readonly evidence?: VisualEvidenceKeeper;
  /**
   * Measures Test Strength, on the Floors that turned it on (its PRD,
   * FR-413 to FR-424). Without it, QA is as it was.
   */
  readonly testStrength?: {
    readonly meter: TestStrengthMeter;
    readonly store: Pick<QualityStore, "recordTestStrength">;
  };
  /**
   * Measures the Regression Budgets, on the Floors that turned them on
   * (their PRD, FR-546 to FR-557). Without it, none are.
   */
  readonly regressionBudgets?: BudgetMeter;
  /** Where the next stage's work, or the coder's fix, is queued. */
  readonly queue?: IntakeQueue;
  /** Keeps the issue told of the Agent's progress (FR-21), if given. */
  readonly progress?: ProgressComments;
  /** Whether an Agent is paused at a Token Cap (FR-33). */
  readonly capPaused?: (agentId: string) => boolean;
  /** Removes credentials from what is posted on GitHub. */
  readonly redactor?: Redactor;
  /** The repository's memory: read for the prompt, and proposed to (FR-53). */
  readonly memory?: RepositoryMemory;
  /**
   * The office-wide and Role memory: mounted into the sandbox, and the
   * Role's proposed to (FR-54, FR-55).
   */
  readonly sharedMemory?: SharedMemory;
  /**
   * Keeps the Guideline an Agent proposes in its Handoff or report, for
   * the Owner (Guidelines, Specs and Hooks PRD, FR-110).
   */
  readonly guidelineProposals?: Pick<GuidelineProposals, "propose">;
  /**
   * How much of the memory and the Skills an Agent's prompt carries, for
   * its Model (the prompt budget); as much as AI Office keeps without it.
   */
  readonly promptBudget?: PromptBudgetOf;
  /**
   * The Owner's Guidelines for each task (Guidelines PRD, FR-105 to
   * FR-108), mounted into the sandbox: by the files the pull request
   * changes (the designer's, by the files the Plan expects the issue to
   * change). None without it.
   */
  readonly guidelines?: Pick<TaskGuidelines, "forTask">;
  /**
   * The Spec each issue was filed from, as the Owner approved it in its
   * session, never as the repository has it (Guidelines, Specs and Hooks
   * PRD, FR-116): its criteria quoted in the prompt, each reported on.
   * None without it.
   */
  readonly specs?: IssueSpecOf;
  /**
   * Why each issue exists, when it is worked in a Batch (Steering work in
   * flight PRD, FR-173): its Goal, the Batch's other issues and the Plan's
   * notes on it, told in the prompt. None without it, or outside a Batch.
   */
  readonly whyOf?: WhyThisWorkOf;
  /**
   * The office Role library (FR-98): each task reads its Agent's Role
   * from it as the task starts. The built-in Roles when absent.
   */
  readonly roles?: Pick<RoleStore, "get">;
  readonly now?: () => Date;
  /** Told of what went wrong after the work was done or given up. */
  readonly onError?: (error: unknown) => void;
  /**
   * The Batches handed over "in one PR" (ADR 0010): their issues are
   * worked on their Batch's branch and pull request.
   */
  readonly batchBranches?: BatchBranches;
}

/** How a round of QA ended. */
export type QaOutcome =
  /** Its checks passed: on to the next stage. */
  | "passed"
  /** They failed, below the caps: back to the coder. */
  | "failed"
  /** They failed at QA's Round Cap, or the overall cap: to the Owner. */
  | "capped"
  /** They failed, as before, what every reviewer approved twice: to the Owner. */
  | "conflict";

/** The longest reason a Notice's title carries. */
const maxReason = 150;

const reasonOf = (error: unknown): string => {
  const message = (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim();
  return message.length <= maxReason
    ? message
    : `${message.slice(0, maxReason - 1)}…`;
};

const title = (text: string): string =>
  text.length <= 200 ? text : `${text.slice(0, 199)}…`;

/** A criterion's line in QA's comment: "- R1.2 failed: no test reported". */
const criterionLine = ({ id, result, untested }: QaCriterion): string =>
  `- ${id} ${result === "pass" ? "passed" : untested ? "failed: no test reported" : "failed"}`;

/**
 * QA's comment on the pull request: its result, summary, each Acceptance
 * Criterion's result for an issue filed from a Spec, and steps.
 */
export function qaCommentOf(
  agent: TrailerAgent,
  round: { readonly number: number; readonly cap: number },
  report: QaReport,
  added: number,
): string {
  return [
    `**${qaResultLabels[report.result]}** by ${agent.name} (QA, ${agent.aiProvider} ${agent.model}) in AI Office, QA round ${String(round.number)} of ${String(round.cap)}.`,
    "",
    report.summary,
    ...(report.criteria === undefined || report.criteria.length === 0
      ? []
      : [
          "",
          "### Acceptance Criteria",
          "",
          ...report.criteria.map(criterionLine),
        ]),
    ...(report.verification === undefined
      ? []
      : [
          "",
          "### The repository's verify Skill",
          "",
          report.verification.followed
            ? "Followed."
            : `Not followed${report.verification.why === "" ? "." : `: ${report.verification.why}`}`,
          ...(report.verification.failedSteps.length === 0
            ? report.verification.followed
              ? ["", "Every step passed."]
              : []
            : [
                "",
                "Steps that failed:",
                ...report.verification.failedSteps.map((step) => `- ${step}`),
              ]),
        ]),
    ...(added === 0
      ? []
      : [
          "",
          `Tests added: ${String(added)} ${added === 1 ? "commit" : "commits"} on this branch.`,
        ]),
    ...(report.failures ?? []).flatMap(({ what, causes }) => [
      "",
      `**${what}**`,
      ...(causes.length === 0
        ? []
        : ["", ...causes.map((cause) => `- ${cause}`)]),
    ]),
    // The Agent's own checks may have passed.
    ...(report.result === "pass" ||
    (report.failures !== undefined && report.steps === "")
      ? []
      : [
          "",
          "### Steps to reproduce",
          "",
          report.steps === "" ? "None given." : report.steps,
        ]),
  ].join("\n");
}

export function createQaFlow(options: QaFlowOptions): ExecuteWork {
  const { floors, github, pipeline, notices, events, reviews } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const escalate = createEscalation({ github, pipeline, notices });
  const pushRun = createPushRun(options);
  // Saving work to hand it over: a push refused then changes nothing, so
  // the issue is not handed to the Owner for it (FR-810).
  const saveRun = createPushRun({
    github,
    events,
    gitIdentity: options.gitIdentity,
    scratchDir: options.scratchDir,
    ...(options.pushUrl === undefined ? {} : { pushUrl: options.pushUrl }),
    ...(options.floorSecrets === undefined
      ? {}
      : { floorSecrets: options.floorSecrets }),
  });
  const report = (error: unknown): void => {
    options.onError?.(error);
  };

  const status = (
    floor: FloorRecord,
    agent: AgentRecord,
    issue: number,
    value: "working" | "idle" | "blocked" | "capped" | "paused",
    reason?: string,
  ) =>
    events.publish({
      type: "agent.status_changed",
      version: 1,
      floorId: floor.id,
      agentId: agent.id,
      status: value,
      ...(value === "idle" ? {} : { issue }),
      ...(reason === undefined ? {} : { reason }),
    });

  /** Raises "Agent blocked" for the issue, naming why. */
  const blocked = async (
    floor: FloorRecord,
    issue: Issue,
    text: string,
    agent?: AgentRecord,
    pullRequest?: PullRequest,
  ): Promise<void> => {
    await notices
      .raise({
        kind: "action",
        title: title(text),
        floorId: floor.id,
        ...(agent === undefined ? {} : { agentId: agent.id }),
        issue: { number: issue.number, url: issue.htmlUrl },
        ...(pullRequest === undefined
          ? {}
          : {
              pullRequest: {
                number: pullRequest.number,
                url: pullRequest.htmlUrl,
              },
            }),
      })
      .catch(report);
  };

  /** Lets the issue go, leaving it at its stage. */
  const letGo = async (
    floor: FloorRecord,
    issue: number,
    agent: AgentRecord,
  ): Promise<void> => {
    await pipeline
      .position(floor, issue)
      .then(({ held }) =>
        held ? pipeline.release(floor, issue, agent.id) : undefined,
      )
      .catch(report);
  };

  /**
   * Ends the round on what QA found: on to the next stage, back to the
   * coder, or to the Owner at a cap.
   */
  const conclude = async (input: {
    readonly floor: FloorRecord;
    readonly issue: Issue;
    readonly pullRequest: PullRequest;
    readonly agent: AgentRecord;
    readonly round: number;
    readonly found: QaReport;
    readonly added: number;
  }): Promise<{
    readonly outcome: QaOutcome;
    readonly stage: PipelineStage;
  }> => {
    const { floor, issue, pullRequest, agent, round, found, added } = input;
    if (found.result === "pass") {
      const team = await options.agents.list(floor.id);
      const stages = team.map(({ stage }) => stage);
      const roles = team.map(({ role }) => role);
      // A designer reviews the UI next, on the same stage.
      const designer = nextRoleAt("needs-qa", roles);
      const next =
        designer === undefined
          ? stageAfter("needs-qa", stages, roles)
          : "needs-qa";
      const reviewers = await reviews.latestHandoff(
        floor.id,
        issue.number,
        "needs-qa",
      );
      await reviews.recordHandoff({
        floorId: floor.id,
        issue: issue.number,
        stage: next,
        fromAgentId: agent.id,
        summary: qaPassedHandoff({
          round,
          qa: agent.name,
          report: found,
          added,
          reviewers: reviewers?.summary,
        }),
        createdAt: now(),
      });
      if (designer === undefined) {
        await pipeline.move(floor, issue.number, next, { agentId: agent.id });
      } else {
        await pipeline.release(floor, issue.number, agent.id);
      }
      // The designer's work, docs', or the Merge Policy's at ready-to-merge.
      await options.queue?.enqueue({
        floorId: floor.id,
        issue: issue.number,
        stage: next,
        ...(designer === undefined ? {} : { role: designer }),
      });
      return { outcome: "passed", stage: next };
    }

    const verdicts = await reviews.verdicts(floor.id, issue.number);
    const reports = await reviews.qaReports(floor.id, issue.number);
    const pr = `PR #${String(pullRequest.number)} (#${String(issue.number)})`;
    // The Owner's rounds count toward no cap (FR-185): neither their
    // rounds of review nor the QA that followed them.
    const owners = await ownerRounds(reviews, floor.id, issue.number);
    const countedReports = countedQaReports(reports, verdicts, owners);
    const countedQa = countedReports.length;
    const ownersQa = reports.length - countedQa;
    const counted = roundsSoFar(
      countedVerdicts(verdicts, owners),
      countedReports,
    );
    const cap =
      countedQa >= qaRoundCap
        ? `QA Round Cap reached: ${pr} still fails QA after ${String(countedQa)} ${countedQa === 1 ? "round" : "rounds"}${ownersQa === 0 ? "" : `, besides the Owner's ${String(ownersQa)}`}.`
        : counted >= overallRoundCap(floor.roundCap)
          ? `Overall cap reached: ${pr} still fails after ${String(counted)} rounds of review and QA.`
          : undefined;
    if (cap !== undefined) {
      await escalate({
        floor,
        issue,
        pullRequest,
        reason: cap,
        links: everyRoundLinks(verdicts, reports, pullRequest.htmlUrl),
        agentId: agent.id,
      });
      return { outcome: "capped", stage: "needs-human" };
    }
    // QA and the reviewers disagree: the Owner decides, seeing both.
    const conflict = qaConflictOf({ verdicts, reports });
    if (conflict !== undefined) {
      const team = await options.agents.list(floor.id);
      await escalate({
        floor,
        issue,
        pullRequest,
        reason: describeConflict(conflict, pr),
        links: everyRoundLinks(verdicts, reports, pullRequest.htmlUrl),
        positions: conflictPositions({
          conflict,
          verdicts,
          reports,
          nameOf: (agentId) =>
            team.find(({ id }) => id === agentId)?.name ?? "A reviewer",
        }),
        agentId: agent.id,
      });
      return { outcome: "conflict", stage: "needs-human" };
    }
    // The coder fixes what fails, on the same branch.
    await reviews.recordHandoff({
      floorId: floor.id,
      issue: issue.number,
      stage: "needs-work",
      fromAgentId: agent.id,
      summary: qaFailedHandoff({
        round,
        roundCap: qaRoundCap,
        qa: agent.name,
        report: found,
        added,
      }),
      createdAt: now(),
    });
    await pipeline.move(floor, issue.number, "needs-work", {
      agentId: agent.id,
    });
    await options.queue?.enqueue({
      floorId: floor.id,
      issue: issue.number,
      stage: "needs-work",
    });
    return { outcome: "failed", stage: "needs-work" };
  };

  /**
   * The work's end while its Agent is paused at a Token Cap: the issue is
   * let go and the work waits in the queue until the Agent resumes.
   */
  const pausedAt = async (
    floor: FloorRecord,
    agent: AgentRecord,
    issue: number,
    progress: ProgressComment | undefined,
    pause: Pause = { kind: "token_cap" },
  ): Promise<"requeued"> => {
    const reason = pauseReason(agent.name, pause);
    await letGo(floor, issue, agent);
    void progress?.finish({ outcome: "paused", reason });
    await status(floor, agent, issue, pauseStatus(pause), reason).catch(report);
    return "requeued";
  };

  /**
   * The work's end once the Owner gave it to another Agent (FR-810): the
   * issue is let go, and the work goes back in the queue, for that Agent.
   */
  const handedOver = async (
    floor: FloorRecord,
    agent: AgentRecord,
    issue: number,
    progress: ProgressComment | undefined,
  ): Promise<"requeued"> => {
    await letGo(floor, issue, agent);
    void progress?.finish({
      outcome: "paused",
      reason: `you gave ${agent.name}'s work to another Agent, who goes on from it`,
    });
    await status(floor, agent, issue, "idle").catch(report);
    return "requeued";
  };

  return async (work: WorkItem, signal: AbortSignal) => {
    if (work.stage !== "needs-qa") {
      throw new Error(`The QA flow works needs-qa, not ${work.stage}.`);
    }
    const floor = await floors.get(work.floorId);
    // An archived Floor's work stops (FR-9).
    if (floor?.archivedAt !== null) {
      return "failed";
    }
    const client = github.repository(floor.repository);
    const issue = await client.getIssue(work.issue);
    const agent = (await options.agents.list(floor.id)).find(
      ({ id }) => id === work.agentId,
    );
    if (agent === undefined) {
      await blocked(
        floor,
        issue,
        `Agent blocked: no QA Agent can check #${String(issue.number)}. Add or resume one on this Floor.`,
      );
      return "failed";
    }
    const position = await pipeline.position(floor, issue.number);
    if (position.stage !== "needs-qa") {
      // It moved on (or out) since it was queued: nothing to do.
      return "finished";
    }
    // Its own branch, or its Batch's when it goes in one pull request.
    const { branch, batch } = await branchOf(
      options.batchBranches,
      floor.id,
      issue,
    );
    const [pullRequest] = await client.listPullRequests({ head: branch });
    if (pullRequest === undefined) {
      await blocked(
        floor,
        issue,
        `Agent blocked: #${String(issue.number)} is waiting for QA, but has no open pull request.`,
        agent,
      );
      return "failed";
    }
    // A restart may have left it held for this same work.
    if (!position.held) {
      await pipeline.hold(floor, issue.number, agent.id);
    }
    const role = await roleOfAgent(options.roles ?? memoryRoleStore(), agent);
    const trailer: TrailerAgent = {
      name: agent.name,
      role: agent.role,
      aiProvider: agent.aiProvider,
      model: modelOf(agent, await options.defaultModels?.()) ?? "",
    };
    await status(floor, agent, issue.number, "working");
    // A round interrupted by a restart is the same round again.
    const round = (await reviews.qaReports(floor.id, issue.number)).length + 1;
    // The reviewers' Handoff reaches QA as it starts.
    const handed = await reviews.latestHandoff(
      floor.id,
      issue.number,
      "needs-qa",
    );
    if (handed !== undefined) {
      await events.publish({
        type: "handoff",
        version: 1,
        floorId: floor.id,
        issue: issue.number,
        fromAgentId: handed.fromAgentId,
        toAgentId: agent.id,
        stage: "needs-qa",
        summary: handed.summary,
      });
    }
    const progress = options.progress?.start({
      floor,
      issue: issue.number,
      agent,
      stage: "needs-qa",
    });

    const memory = await options.memory?.read(floor);
    const agentMemory = await options.sharedMemory?.forAgent(
      floor.id,
      agent.role,
    );
    // How much of the memory and the Skills its Model's prompt carries.
    const budget = await options.promptBudget?.(
      agent.aiProvider,
      trailer.model,
    );
    // The Owner's Guidelines for it, by the files the pull request changes.
    const guidelines = await options.guidelines?.forTask({
      floor,
      task: "qa",
      agentId: agent.id,
      issue: { number: issue.number, labels: issue.labels },
      files: changedFiles(
        client,
        pullRequest,
        batch === undefined ? undefined : baseOf(batch, issue.number),
      ),
      ...(budget === undefined ? {} : { budget: budget.guidelines }),
    });
    // The Spec it was filed from, as the Owner approved it (FR-116).
    const spec = await options.specs?.(floor.id, issue.number);
    // Why it exists, when it is worked in a Batch (FR-173).
    const why = await options.whyOf?.(floor.id, issue.number);
    // The repository's own verify Skill, which QA follows (FR-151).
    const verifySkill =
      (await options.verifySkill?.(floor.id).catch(() => false)) === true;
    /** The issue's own part of a Batch's shared branch. */
    const since = batch === undefined ? undefined : baseOf(batch, issue.number);
    // Test Strength, on the head as the coder left it (FR-413).
    const tested =
      options.testStrength !== undefined &&
      floor.testStrength !== "off" &&
      floor.testCommand.trim() !== ""
        ? {
            ...options.testStrength,
            work: {
              floor,
              pullRequest,
              branch,
              ...(since === undefined ? {} : { since }),
              headSha: pullRequest.head.sha,
              signal,
            },
          }
        : undefined;
    // Its report, with each criterion's result for an issue from a Spec,
    // and whether it followed the verify Skill, where there is one.
    let breakIds: ReadonlySet<string> = new Set();
    const parse = (text: string | null): QaReport | undefined =>
      parseQaReport(text, spec?.criteria, verifySkill, breakIds);
    let run: SandboxRun | undefined;
    try {
      const measured = await tested?.meter.measure(tested.work);
      const unnoticed = measured?.unnoticed ?? [];
      breakIds = new Set(unnoticed.map(({ id }) => id));
      const measuredBudgets = floor.regressionBudgets
        ? await options.regressionBudgets?.measure({
            floor,
            issue: issue.number,
            pullRequest,
            branch,
            headSha: pullRequest.head.sha,
            signal,
          })
        : undefined;
      const budgets =
        measuredBudgets === undefined
          ? undefined
          : redactor.redact(measuredBudgets);
      const offered = options.handOvers?.offer(work.id, async (kept) => {
        if (kept.commits.length > 0) {
          await saveRun({
            floor,
            agentId: agent.id,
            trailer,
            issue: issue.number,
            run: kept,
            signal,
          });
        }
      });
      run = await options.runner
        .run({
          floor: {
            id: floor.id,
            repository: floor.repository,
            defaultBranch: floor.defaultBranch,
            setupCommand: floor.setupCommand,
          },
          brief: briefCommands(floor),
          agent: {
            id: agent.id,
            role: agent.role,
            aiProvider: agent.aiProvider,
            model: trailer.model,
            effort: agent.effort,
          },
          issue: { number: issue.number, title: issue.title },
          branch,
          stage: "qa",
          prompt: qaPrompt({
            role,
            floor,
            agent: { ...trailer, extraInstructions: agent.extraInstructions },
            issue,
            branch,
            ...(batch === undefined
              ? {}
              : {
                  shared: {
                    batchId: batch.batchId,
                    since: baseOf(batch, issue.number) ?? null,
                  },
                }),
            pullRequest: pullRequest.number,
            round: { number: round, cap: qaRoundCap },
            ...(handed === undefined ? {} : { handoff: handed.summary }),
            ...(guidelines === undefined ? {} : { guidelines }),
            ...(spec === undefined ? {} : { spec }),
            ...(why === undefined ? {} : { why }),
            ...(verifySkill ? { verifySkill } : {}),
            ...(options.evidence === undefined
              ? {}
              : { takesScreenshots: true }),
            ...(unnoticed.length === 0 ? {} : { unnoticedBreaks: unnoticed }),
            ...(memory === undefined ? {} : { memory }),
            ...(agentMemory === undefined ? {} : { agentMemory }),
            ...(budget === undefined ? {} : { budget }),
          }),
          ...(agentMemory === undefined
            ? {}
            : { memory: memoryFiles(agentMemoryWithin(agentMemory, budget)) }),
          ...(guidelines === undefined
            ? {}
            : { guidelines: guidelineFiles(guidelines) }),
          ...(options.evidence === undefined ? {} : { takesScreenshots: true }),
          ...(budget === undefined ? {} : { skillsBudget: budget.skills }),
          gitIdentity: await options.gitIdentity(floor.id),
          signal,
          ...(offered === undefined ? {} : { handOver: offered }),
        })
        .finally(() => offered?.close());
      if (run.handedOver === true) {
        return await handedOver(floor, agent, issue.number, progress);
      }
      const push = async () =>
        run === undefined || run.commits.length === 0
          ? undefined
          : await pushRun({
              floor,
              agentId: agent.id,
              trailer,
              issue: issue.number,
              run,
              signal,
            });
      if (run.escalated) {
        // Paused at the Fresh Start cap (FR-86): keep the tests it added.
        await push();
        return await pausedAt(floor, agent, issue.number, progress, {
          kind: "fresh_starts",
          count: run.freshStarts,
        });
      }
      if (options.capPaused?.(agent.id) === true) {
        // Paused at a Token Cap while it worked: keep the tests it added.
        await push();
        return await pausedAt(floor, agent, issue.number, progress);
      }
      // A run that ends without its report is asked for it once more.
      const reported =
        parse(run.lastText) ??
        (await askAgain({
          models: options.models,
          agent,
          model: trailer.model,
          issue: issue.number,
          pullRequest: pullRequest.number,
          tag: "qa-report",
          form: qaReportFormFor(spec, verifySkill, breakIds.size > 0),
          lastText: run.lastText,
          parse,
          signal,
        }));
      if (reported === undefined) {
        throw new AgentBlockedError(
          `${agent.name} gave no QA result on PR #${String(pullRequest.number)}, even when asked again.`,
        );
      }
      // The tests it added go on the pull request's branch first.
      const published = await push();
      const added = published?.commits.length ?? 0;
      const headSha = published?.sha ?? pullRequest.head.sha;
      const failures: QaFailure[] = [];
      // What became of each break no test noticed: filled only when plain
      // code sees a test of QA's notice it (FR-421), whatever QA says.
      const strength =
        tested === undefined || measured === undefined
          ? undefined
          : settled(
              measured.result,
              await tested.meter.check({
                ...tested.work,
                checkedSha: headSha,
                breaks: unnoticed,
              }),
              reported.excuses ?? new Map(),
            );
      if (strength !== undefined && floor.testStrength === "required") {
        const gaps = requiredGaps(strength);
        if (gaps.length > 0) {
          failures.push({
            what: `This Floor requires Test Strength, and no test notices ${gaps.length === 1 ? "this break" : `these ${String(gaps.length)} breaks`}: add a test that does, or change the code so that one can.`,
            causes: gaps,
          });
        }
      }
      if (budgets !== undefined) {
        failures.push(...budgetFailures(budgets));
      }
      const found = withFailures(reported, failures);
      // The screens it captured, which never decide the round (FR-252).
      const screenshots =
        (await options.evidence?.keep({
          floorId: floor.id,
          issue: issue.number,
          pullRequest: pullRequest.number,
          agentId: agent.id,
          takenBy: "qa",
          run,
          defaultBranch: floor.defaultBranch,
          since: since ?? null,
          headSha,
        })) ?? [];
      const comment = await client.createComment(
        pullRequest.number,
        redactor.redactText(
          [
            qaCommentOf(
              trailer,
              { number: round, cap: qaRoundCap },
              found,
              added,
            ),
            ...(strength === undefined ? [] : testStrengthComment(strength)),
            ...(budgets === undefined ? [] : budgetsComment(budgets)),
            ...screenshots,
          ].join("\n"),
        ),
      );
      await reviews.recordQaReport({
        floorId: floor.id,
        issue: issue.number,
        pullRequest: pullRequest.number,
        round,
        agentId: agent.id,
        headSha,
        result: found.result,
        ...recordedFinding(found),
        commentUrl: comment.htmlUrl,
        createdAt: now(),
      });
      await events.publish({
        type: "qa.reported",
        version: 1,
        floorId: floor.id,
        agentId: agent.id,
        issue: issue.number,
        pullRequest: pullRequest.number,
        round,
        result: found.result,
        url: comment.htmlUrl,
      });
      if (strength !== undefined) {
        const gapsIn = (state: "filled" | "excused" | "unnoticed"): number =>
          strength.gaps.filter((gap) => gap.state === state).length;
        await tested?.store.recordTestStrength({
          floorId: floor.id,
          issue: issue.number,
          pullRequest: pullRequest.number,
          round,
          headSha: pullRequest.head.sha,
          checkedSha: headSha,
          result: redactor.redact(strength),
          createdAt: now(),
        });
        await events.publish({
          type: "test_strength.measured",
          version: 1,
          floorId: floor.id,
          agentId: agent.id,
          issue: issue.number,
          pullRequest: pullRequest.number,
          round,
          outcome: strength.outcome,
          reason: strength.reason,
          noticed: strength.noticed,
          tried: strength.tried,
          filled: gapsIn("filled"),
          excused: gapsIn("excused"),
          left: gapsIn("unnoticed"),
        });
      }
      if (budgets !== undefined) {
        await events.publish({
          type: "regression_budgets.measured",
          version: 1,
          floorId: floor.id,
          agentId: agent.id,
          issue: issue.number,
          pullRequest: pullRequest.number,
          headSha: budgets.headSha,
          findings: budgets.findings.map(({ kind, verdict, text }) => ({
            kind,
            verdict,
            text,
          })),
        });
      }
      await keepProposals(
        options.memory,
        {
          floorId: floor.id,
          issue: issue.number,
          agentId: agent.id,
          text: run.lastText,
          tag: "qa-report",
        },
        report,
      );
      await keepRoleProposals(
        options.sharedMemory,
        {
          floorId: floor.id,
          issue: issue.number,
          agentId: agent.id,
          role: agent.role,
          text: run.lastText,
          tag: "qa-report",
        },
        report,
      );
      await keepGuidelineProposal(
        options.guidelineProposals,
        {
          floorId: floor.id,
          issue: issue.number,
          agentId: agent.id,
          text: run.lastText,
          tag: "qa-report",
        },
        report,
      );
      const ended = await conclude({
        floor,
        issue,
        pullRequest,
        agent,
        round,
        found,
        added,
      });
      void progress?.finish({
        outcome: "qa",
        passed: found.result === "pass",
        stage: ended.stage,
        pullRequest: { number: pullRequest.number, url: pullRequest.htmlUrl },
      });
      await status(floor, agent, issue.number, "idle");
      return "finished";
    } catch (error) {
      // The issue is let go either way, so the next attempt can hold it.
      await letGo(floor, issue.number, agent);
      if (signal.aborted) {
        void progress?.finish({ outcome: "stopped" });
        // AI Office is stopping: the work is queued again when it starts.
        await status(floor, agent, issue.number, "idle").catch(report);
        throw error;
      }
      if (options.capPaused?.(agent.id) === true) {
        // Its agent tool stopped at the Gateway's refusal: not blocked.
        return await pausedAt(floor, agent, issue.number, progress);
      }
      const reason = reasonOf(error);
      void progress?.finish({ outcome: "blocked", reason });
      await status(floor, agent, issue.number, "blocked", reason).catch(report);
      // A push refused for a Floor Secret raised its own Notice (FR-193).
      if (error instanceof SecretInPushError) {
        return "failed";
      }
      await blocked(
        floor,
        issue,
        `Agent blocked: ${agent.name} on QA of #${String(issue.number)}: ${reason}`,
        agent,
        pullRequest,
      );
      return "failed";
    } finally {
      await run?.discard().catch(report);
    }
  };
}
