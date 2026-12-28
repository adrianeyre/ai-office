import { createHash } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import { isGitHubError, type GitHubApp, type Issue } from "@ai-office/github";
import {
  batchErrorCodes,
  createRedactor,
  floorErrorCodes,
  intakeLabel,
  maxCommandIssues,
  roleName,
  plainLine,
  sizeOfLabels,
  type StartableIssue,
  whiteboardPath,
  type BatchGoal,
  type BatchStart,
  type ForecastResult,
  type IntakeSettings,
  type IssueSize,
  maxPlanChangeRequestLength,
  type PlanChangeRequest,
  type PlanCheck,
  type PlanDraft,
  type PlanEdit,
  type PlanFiled,
  type PlanRevision,
  type PlanItem,
  type PlanLeftOut,
  type Redactor,
  type TokenUsageRow,
  type WrapUp,
  type WrapUpDesignCheck,
  type WrapUpOutcome,
  type OutsideWay,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type {
  AssignedAgents,
  PlanCoders,
} from "../assigned-agents/assigned-agents.ts";
import type { AssignedLookup } from "../assigned-agents/lookup.ts";
import type { Corrections } from "../corrections/corrections.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import { FloorError } from "../floors/errors.ts";
import type { Forecasts } from "../capacity/forecast.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { approvedIssue, UnapprovedIssueError } from "../intake/approved.ts";
import { fromOwner, pickUpIssue, type IntakeQueue } from "../intake/intake.ts";
import { managerGitHub, type ManagerChatIssues } from "../manager/authority.ts";
import { issueList } from "../manager/commands.ts";
import { loads } from "../manager/dispatch.ts";
import type { Triage, WorkRole } from "../manager/triage.ts";
import type { IssueSpec, IssueSpecOf } from "../grilling/issue-spec.ts";
import type { TaskGuidelines } from "../guidelines/tasks.ts";
import type { RepositoryMemory } from "../memory/memory.ts";
import type { ModelClient, ModelMessage } from "../models/client.ts";
import type { ParsedAnswer } from "../review/verdict.ts";
import { NoticeError, type Notices } from "../notices/notices.ts";
import type { NoticeRecord } from "../notices/store.ts";
import { positionOf, type Pipeline } from "../pipeline/pipeline.ts";
import { createRounds } from "../rounds.ts";
import { batchBranch } from "../sandbox/branch.ts";
import type { WorkQueueStore } from "../work/store.ts";
import type { WorkTurns } from "../work/turns.ts";
import {
  designCheckPrompt,
  designCheckRetryMessage,
  parseDesignCheck,
} from "./design-check.ts";
import { BatchError } from "./errors.ts";
import {
  decidedFindings,
  needsPlanCheck,
  parsePlanCheck,
  parsePlanRevision,
  planCheckLines,
  planCheckPrompt,
  planCheckTimeoutMs,
  planInLines,
  revisionSection,
  sizeFromLabels,
  within,
  type RaisedFinding,
} from "./plan-check.ts";
import {
  acknowledgementTokens,
  kickoffPrompt,
  parseAcknowledgement,
} from "./kickoff.ts";
import { oneAtATime, onePullRequestLine } from "./one-pull-request.ts";
import { batchGoalOf } from "./why.ts";
import {
  givenBack,
  givenTo,
  changedOrder,
  planByRules,
  planFromDraft,
  planFromSpec,
  withSizes,
  plannableCoders,
  replanByRules,
  replanFromDraft,
  replanMidBatch,
  requestedFromDraft,
  type BatchChange,
  type EditedIssue,
  type PlanIssue,
  type PlanTeam,
} from "./plan.ts";
import {
  changedIssueBody,
  changedIssueNote,
  changedLeftOut,
  filedDroppedNote,
  readPlanChanges,
  renumbered,
  splitApprovedNote,
  splitIssues,
  splitNote,
  stillFiled,
  type ChangedIssue,
  type PlanChangesRead,
} from "./plan-changes.ts";
import { parsePlanDraft, planPrompt, planRetryMessage } from "./prompt.ts";
import {
  messageOfBatch,
  type AcknowledgementRecord,
  type BatchRecord,
  type BatchStore,
  type PlanContent,
  type PlanRecord,
} from "./store.ts";
import {
  batchOutcomes,
  issueRecord,
  issueRecordTypes,
  wrapUpLine,
  wrapUpOf,
  type IssueNow,
  type IssueRecord,
} from "./wrap-up.ts";

// Batches (PRD FR-25 (1), §5 scenario 1). "complete issues 1 to 5" in the
// Manager chat hands the Floor's Manager a Batch. The Manager reads the
// issues (with its own GitHub client, which only reads, labels and
// comments) and drafts a Plan with its Model, through the AI Gateway with
// its own Gateway Key: the order, the dependencies, the likely files and
// the assignments, which plain code checks and completes (`plan.ts`). An
// answer that is not a Plan is sent back once; when the Model cannot be
// asked or answers twice with no Plan, AI Office's own rules draft one
// (FR-17). The Plan is kept as version 1 of the Batch's Plan.
//
// Issue text is untrusted (PRD §4): only the Owner's issues go into a
// Batch (opened by the Owner, or labelled `ai-office` by them, or filed by
// the GitHub App as the Owner approved them in a Grilling Session, FR-81),
// and their text is redacted before the Model reads it. An issue that is closed,
// already in the pipeline or held by another open Batch is left out,
// saying why.
//
// With the Floor's plan approval on (the default), the Batch waits for
// the Owner to approve its Plan (FR-25.3). With it off, work starts at
// once: each issue whose dependencies are done (closed, by their merged
// pull requests) goes into the pipeline at `needs-work` through the
// Manager's triage, queued for the coder its Plan gives it to. The rest
// wait in the Batch, which checks every minute for issues to start. Intake
// leaves the issues a Batch holds alone.
//
// A Plan awaiting approval raises an action Notice, "Plan awaiting
// approval", whose "Open Plan" opens the Floor's whiteboard (FR-49). There
// the Owner can edit the Plan (reorder, drop and annotate its issues) and
// the Manager replans, as the next version: its Model, told the Owner's
// order (which it must keep), the issues dropped and the annotations, or
// else AI Office's rules. Dropped issues leave the Batch, so intake may
// take them again. Approving the latest version starts the work as it
// says, and closes the Notice. Edits and approvals name the version they
// were made on, so a Plan that changed meanwhile is never approved unseen.
// The Owner may instead send the Plan back with a note (FR-188), which the
// Manager replans against; where it can file issues, the replan may split
// an issue into new ones, drop one or add one (`plan-changes.ts`). The new
// issues are filed at once but held, like the issue split, until the Owner
// approves the version; approving it takes the split issue's `ai-office`
// label off, so its work is done once, as its parts.
//
// "skip 4" and "move 5 up" in the Manager chat change the Floor's open
// Batch holding the issue (FR-24, FR-25.4). Before approval they are edits
// like the whiteboard's, which the Manager replans. Once work is under way
// AI Office's rules replan it as the next version, without restarting
// finished work: the issues started keep their place and everything the
// Plan said of them, and only those still to start are skipped or
// reordered. Whatever the new version lets start, starts. Overlapping
// issues run one after another (FR-25.5): a later one starts once the
// earlier is closed by its merged pull request, and the coder flow rebases
// each branch onto the work merged meanwhile before review.
//
// On a Floor with several work Roles, the Plan may give an issue an ordered
// list of them (FR-25 (1); §5 scenario 11), which the Owner can reorder or
// cut down on the whiteboard before approving. As the issue starts, its
// Roles settle its triage's routing, and its turns are recorded: the first
// Role works it first, on its one branch, and hands it to the next; review
// starts after the last (`work/turns.ts`).
// Once the Plan is drafted, the Manager holds the Kickoff (FR-25.2,
// FR-60): each Agent the Plan assigns acknowledges it once, through its
// own Model and Gateway Key, with "OK" or one concern, which the
// whiteboard shows; an Agent that is paused, has no Model or cannot be
// asked is acknowledged for by AI Office's rules, with "OK". Agents do not
// converse. When every issue is closed or blocked (`wrap-up.ts`), the
// Batch finishes: its Wrap-up's results (each issue's outcome, pull
// request, rounds, tokens and estimated cost) are kept, a `batch.finished`
// event gathers the Agents again, and an info Notice tells the Owner
// (FR-25.6, FR-49). Where its merged issues were filed from a Spec with a
// design, the Manager's Model first compares each merged pull request with
// the Spec's `design.md` as the Owner approved it, and the Wrap-up says
// where the work departs from it (Guidelines, Specs and Hooks PRD, FR-117;
// `design-check.ts`); a check that cannot be made says why, and finishes
// the Batch all the same.
//
// A request the Owner makes in the Manager chat is a Batch too (FR-24,
// ADR 0004): the Manager files its issues, and hands them over with the
// Plan it settled in the chat (`ChatBatchRequest`), which plain code
// checks like any draft. The request stands as the Plan's approval, so its
// work starts at once whatever the Floor's plan approval says; "pause",
// "skip" and "move" work on it as on any other. Each chat request is its
// own Batch, running alongside the Floor's others, and only its Plan gives
// work to the Contractors in one-off Roles the Manager added for it: a
// Batch handed over by command plans without them. A chat request (or a
// `/goal`) may name the Floor's existing issues too (ADR 0012): only those
// the Manager filed count as the Owner's for that; the rest are checked
// as a command's are, and an issue left out leaves the settled Plan. Its
// approval is recorded as the Owner's, `batch.approved` naming the chat
// message that stands for it, and it goes in one pull request when the
// Owner's words asked. "stop" calls off the Floor's newest chat request
// Batch under way: its issues not started leave its Plan, the
// work running on the rest is cancelled and handed to the Owner at
// `needs-human`, and pull requests already opened are left as they are
// (`callOff`).
//
// "complete issues 1 to 10 in one PR" hands over a Batch whose issues go
// in one pull request (ADR 0010, `one-pull-request.ts`): its Plan runs one
// issue at a time, in its order, each starting once every issue before it
// is ready to merge (rather than closed, as its pull request merges only
// with theirs), and recording where the shared branch stood as it started.
// An issue handed to the Owner holds the rest, which never start, and the
// Batch finishes as its pull request merges or the Owner decides.
//
// Filing a Spec's issues starts their Batch (Guidelines, Specs and Hooks
// PRD, FR-115; `SpecBatchRequest`), "… in one PR" in one pull request. Its
// Plan follows `tasks.md`'s order and dependencies, by AI Office's rules
// with no model asked, and the tasks the Owner confirmed stand as its
// approval, recorded as the Owner's (`batch.approved` naming the session);
// unless the Owner edited the drafts after confirming the tasks: then it
// follows the Floor's plan approval, as a command's Batch does.

/** A Batch the Manager makes from one of the Owner's chat requests. */
export interface ChatBatchRequest {
  /** The Owner's chat message it is for. */
  readonly messageId: number;
  /**
   * The issues the Manager filed for it, which are the Owner's. The rest
   * are the Floor's existing issues the request names (ADR 0012), checked
   * as any Batch's are: one someone else opened is left out unless the
   * Owner labelled it ai-office.
   */
  readonly filed: readonly number[];
  /**
   * The Plan settled in the chat, by issue number: its order, dependencies,
   * likely files, Agents and work Roles, checked as any draft is.
   */
  readonly plan: PlanDraft;
  /**
   * A Recurring Goal's run (Scorecards PRD, FR-137; ADR 0018): its words
   * do not stand as the Plan's approval, which waits for the Owner on the
   * whiteboard, with an action Notice, whatever the Floor's plan approval.
   */
  readonly awaitsOwner?: boolean;
  /** Where the Owner asked from, when not in AI Office (ADR 0042). */
  readonly outside?: OutsideWay;
  /**
   * The Owner's words it was made for (Steering work in flight PRD,
   * FR-173): the chat request, the `/goal` or the Recurring Goal's, which
   * every Agent working its issues is told. A chat request otherwise.
   */
  readonly goal?: BatchGoal;
}

/**
 * The Batch of a Spec's issues, which "file the issues of session N"
 * starts once they are filed (Guidelines, Specs and Hooks PRD, FR-115).
 */
export interface SpecBatchRequest {
  /** The `/spec` Grilling Session whose issues it works. */
  readonly sessionId: number;
  /** The Spec's folder, `.agents/specs/<slug>`, as its Plan names it. */
  readonly folder: string;
  /**
   * The Spec's title, which every Agent working its issues is told as the
   * Batch's Goal (FR-173); its folder otherwise.
   */
  readonly title?: string;
  /**
   * Its issues, in `tasks.md`'s order (or the Owner's, for edited drafts),
   * each with the issues its task depends on: its Plan follows them, with
   * no model asked.
   */
  readonly issues: readonly {
    readonly issue: number;
    readonly dependsOn: readonly number[];
  }[];
  /**
   * Whether the Owner's confirmation of the tasks stands as the Plan's
   * approval: the drafts were filed as the tasks made them. Otherwise
   * (the Owner edited them after confirming the tasks) the Plan follows
   * the Floor's plan approval, as a command's does.
   */
  readonly approved: boolean;
}

/**
 * One Floor's part of a Joint Batch (its PRD, FR-329), whose combined Plan
 * the Owner approved: its Plan is settled there, and the approval stands.
 */
export interface JointBatchPart {
  readonly jointBatchId: number;
  /** The Owner's words, which every Agent working it is told. */
  readonly goal: string;
  /**
   * The issues filed for it, in the combined Plan's order, each with those
   * of this Floor it depends on. Those on others are `JointBatchGate`'s.
   */
  readonly issues: readonly {
    readonly issue: number;
    readonly dependsOn: readonly number[];
    readonly files: readonly string[];
  }[];
}

/** What a Joint Batch has a say in, of the ordinary Batches that work it. */
export interface JointBatchGate {
  /**
   * Whether the issue may start (FR-330): what it depends on, on any Floor,
   * merged into a green branch. True for an issue of no Joint Batch.
   */
  mayStart(floorId: string, issue: number): Promise<boolean>;
  /**
   * Whether the Batch of these issues stays open though one is blocked: it
   * waits for the Owner to replan the rest or stop (FR-332).
   */
  holdsOpen(floorId: string, issues: readonly number[]): Promise<boolean>;
}

/** How the Owner asked for a Batch to be worked. */
export interface BatchOptions {
  /** Its issues go in one pull request, from one branch (ADR 0010). */
  readonly onePullRequest?: boolean;
  /** The Batch of a Spec's issues, whose Plan is its tasks' (FR-115). */
  readonly spec?: SpecBatchRequest;
  /** One Floor's part of a Joint Batch (FR-329). */
  readonly joint?: JointBatchPart;
  /**
   * The issues the Owner ticked on the Manager Screen (its PRD, FR-487; ADR
   * 0034), whose summary stands as the Plan's approval, whatever the Floor's
   * plan approval, while the Plan keeps within it.
   */
  readonly start?: BatchStart;
  /**
   * The Agent the Owner named for its issues as they started them (Issues
   * page PRD, FR-808): their Assigned Agent from now on.
   */
  readonly agent?: Pick<AgentRecord, "id" | "role">;
}

/** What a Batch of these issues would be, before it is made (FR-486). */
export interface BatchPreview {
  /** Those it would work, with the text the Owner approved, redacted. */
  readonly issues: readonly Issue[];
  readonly leftOut: readonly PlanLeftOut[];
  /** The Plan AI Office's rules would draft, for its Forecast; none for no issue. */
  readonly plan: PlanContent | undefined;
}

/** What handing the Manager a Batch did. */
export type BatchOutcome =
  | {
      readonly batch: BatchRecord;
      readonly plan: PlanRecord;
      /** The issues whose work started with it. */
      readonly started: readonly number[];
      /** Why the Manager's Model did not draft the Plan, if it did not. */
      readonly fallback?: string;
      /**
       * The Spec whose issues it works (FR-115): its session, and whether
       * its confirmed tasks stand as the Plan's approval.
       */
      readonly spec?: {
        readonly sessionId: number;
        readonly approved: boolean;
      };
    }
  /** None of the issues named can be worked, so no Batch was made. */
  | { readonly batch: undefined; readonly leftOut: readonly PlanLeftOut[] };

export interface Batches {
  /**
   * Hands the Floor's Manager a Batch of `issues`, in the order named: the
   * Manager drafts its Plan, and with plan approval off its work starts.
   * With `request`, the issues the Manager filed for the Owner's chat
   * message, with the Plan it settled there: its work starts at once.
   * With `options.onePullRequest`, its issues go in one pull request.
   */
  create(
    floorId: string,
    issues: readonly number[],
    request?: ChatBatchRequest,
    options?: BatchOptions,
  ): Promise<BatchOutcome>;
  /**
   * What `create` would make of these issues now, starting nothing and
   * asking no Model: the same checks, for the Manager Screen's summary.
   */
  preview(
    floorId: string,
    issues: readonly number[],
    options?: Pick<BatchOptions, "onePullRequest">,
  ): Promise<BatchPreview>;
  /**
   * The Floor's open issues, newest first, for the Owner to tick (Manager
   * Screen PRD, FR-489): each with why it cannot be worked, by the checks
   * `create` makes, or null. Whether its text was edited since the Owner
   * approved it is checked once it is ticked (`preview`).
   */
  startable(floorId: string): Promise<StartableIssue[]>;
  /** `create`, answering what was done in words, for the Manager chat. */
  command(
    floorId: string,
    issues: readonly number[],
    options?: BatchOptions,
  ): Promise<string>;
  /** What `create` did, in the Manager chat's words: the Plan, and what started. */
  describe(floorId: string, outcome: BatchOutcome): Promise<string>;
  /** `PlanCoders`: changes one issue's coder in a Plan awaiting approval. */
  giveIssue: PlanCoders["giveIssue"];
  /**
   * Keeps the Owner's edits to a Batch's Plan awaiting approval (FR-25.3),
   * which the Manager replans as the next version.
   */
  edit(floorId: string, batchId: number, edit: PlanEdit): Promise<PlanChange>;
  /**
   * Sends a Batch's Plan awaiting approval back with the Owner's note
   * (Steering work in flight PRD, FR-188): the Manager replans against it
   * as the next version, which shows the note and still awaits approval.
   */
  requestChanges(
    floorId: string,
    batchId: number,
    request: PlanChangeRequest,
  ): Promise<PlanChange>;
  /**
   * Approves `version` of a Batch's Plan, its latest: the Batch's work
   * starts, each issue once the issues it depends on are done.
   */
  approve(
    floorId: string,
    batchId: number,
    version: number,
  ): Promise<PlanChange & { readonly started: readonly number[] }>;
  /**
   * Skips or moves issues of the Floor's open Batch holding them, from the
   * Manager chat (FR-24, FR-25.4): before approval as an edit the Manager
   * replans; once work is under way, replanned by AI Office's rules
   * without restarting what has started. Answers the new version and the
   * issues it let start.
   */
  change(
    floorId: string,
    change: BatchChange,
  ): Promise<PlanChange & { readonly started: readonly number[] }>;
  /** `change`, answering what was done in words, for the Manager chat. */
  changeCommand(floorId: string, change: BatchChange): Promise<string>;
  /**
   * Calls off the Floor's newest Batch under way that a chat request (or
   * `/goal`) started, as the Owner's "stop" asks (ADR 0012): its issues not
   * started leave its Plan, the work queued or running on the rest is
   * cancelled and handed to the Owner at `needs-human`, and issues closed
   * or with a pull request ready for the Owner are left as they are.
   */
  callOff(floorId: string): Promise<StopOutcome>;
  /** `callOff`, answering what was done in words, for the Manager chat. */
  callOffCommand(floorId: string): Promise<string>;
  /**
   * Ends a Joint Batch's part on a Floor (FR-333, FR-334): its issues not
   * started leave the Batch, and with `stopWork` the work on the rest stops
   * and goes to the Owner. Undefined when the Batch is not under way.
   */
  endJointPart(
    floorId: string,
    batchId: number,
    how: { readonly reason: string; readonly stopWork: boolean },
  ): Promise<StopOutcome | undefined>;
  /** The issues the Floor's open Batches hold back, not started yet. */
  held(floorId: string): Promise<ReadonlySet<number>>;
  /**
   * Starts each issue of every Batch in progress whose dependencies are
   * done, and finishes each whose issues are all closed or blocked;
   * answers those started, by Batch id.
   */
  check(): Promise<Map<number, number[]>>;
  /** Finishes the Batch if its issues are all closed or blocked: its Wrap-up. */
  finish(batchId: number): Promise<WrapUp | undefined>;
  /** Checks every minute, until stopped. */
  start(): void;
  /**
   * Checks now, as a GitHub webhook asks when a pull request closes (FR-8),
   * or straight after the check running. Resolves once it has finished.
   */
  trigger(): Promise<void>;
  /** Stops checking, waiting for a check in progress. */
  stop(): Promise<void>;
}

/** What "stop" did to a Batch (ADR 0012). */
export interface StopOutcome {
  readonly batch: BatchRecord;
  /** Its issues that had not started, which left its Plan. */
  readonly dropped: readonly number[];
  /** Its issues whose work was stopped and handed to the Owner. */
  readonly stopped: readonly number[];
  /** Its issues left as they were: closed, ready to merge or the Owner's already. */
  readonly leftAlone: readonly number[];
  /** Whether the Batch finished with it. */
  readonly finished: boolean;
}

/** A Batch, and the version of its Plan an edit or an approval left it with. */
export interface PlanChange {
  readonly batch: BatchRecord;
  readonly plan: PlanRecord;
  /** Why the Manager's Model did not replan the Owner's edits, if it did not. */
  readonly fallback?: string;
}

/** The Owner's edits, for the Manager to replan. */
interface Replanning {
  /** The version the Owner edited. */
  readonly previous: PlanRecord;
  /** The issues the Owner kept, in their order, with their annotations. */
  readonly kept: readonly EditedIssue[];
  /** The issues the Owner dropped from the Batch. */
  readonly dropped: readonly number[];
  /**
   * The note the Owner sent the version back with (redacted), asking for
   * changes (FR-188): the replan may then put the issues in any order.
   */
  readonly request?: string;
  /**
   * With `request`, where AI Office can file issues: the Batch's issues,
   * with their text, which the replan may split or drop, adding new ones
   * (§5 scenario 6), at most `room` of them.
   */
  readonly filing?: {
    readonly issues: readonly ChangedIssue[];
    readonly room: number;
  };
}

/** The action on a "Plan awaiting approval" Notice: open the whiteboard. */
export const openPlanAction = "open_plan";

/** The Batch a "Plan awaiting approval" Notice is about, from its action. */
export const batchOfNotice = (notice: NoticeRecord): number | undefined => {
  const href = notice.actions.find(({ id }) => id === openPlanAction)?.href;
  const batch =
    href === undefined
      ? null
      : new URL(href, "http://ai-office.invalid").searchParams.get("batch");
  return batch === null ? undefined : Number(batch);
};

export interface BatchesOptions {
  readonly floors: FloorStore;
  readonly agents: AgentStore;
  /** The GitHub App: the Manager reads with its own client of it. */
  readonly github: GitHubApp;
  /** Makes the Manager's model calls, through the AI Gateway. */
  readonly models: ModelClient;
  /** Each AI Provider's default Model, for a Manager without its own. */
  readonly defaultModels?: () => Promise<DefaultModels>;
  readonly store: BatchStore;
  /**
   * The work queued or running, which the Plan's assignments balance, and
   * which "stop" cancels.
   */
  readonly work: Pick<WorkQueueStore, "active">;
  /** Moves started issues to `needs-work`. */
  readonly pipeline: Pipeline;
  /** Where started issues' work is queued. */
  readonly queue: IntakeQueue;
  /**
   * Cancels one piece of work queued or running, as "stop" asks (ADR
   * 0012); without it, "stop" hands the issues to the Owner all the same.
   */
  readonly cancelWork?: (workId: number) => Promise<boolean>;
  readonly events: EventBus;
  readonly notices: Notices;
  /**
   * The Manager's triage, before an issue's work starts; and the Floor's
   * work Roles, which a Plan may give issues in turn.
   */
  readonly triage?: Triage;
  /**
   * The Agents the Owner chose for issues (Issues page PRD, FR-808, FR-809):
   * a Plan's coder for an issue is the one they chose, and `keep` records
   * the one they named as they started ticked issues.
   */
  readonly assigned?: {
    forPlan: AssignedLookup["forPlan"];
    keep: AssignedAgents["keepForStart"];
  };
  /** Where an issue's work Roles take their turns, as it starts (FR-25 (1)). */
  readonly turns?: Pick<WorkTurns, "plan">;
  /** The Owner's login, whose issues alone may be worked. */
  readonly settings: () => Promise<Pick<IntakeSettings, "ownerLogin">>;
  /**
   * The issues the GitHub App filed on a Floor as the Owner approved them
   * in a Grilling Session (FR-81): the Owner's, though the App opened them.
   */
  readonly approved?: (floorId: string) => Promise<ReadonlySet<number>>;
  /**
   * The Manager's one path for filing issues (ADR 0004): a replan against
   * the Owner's request for changes may file issues through it, splitting
   * an issue or adding one (FR-188). Without it, a replan keeps the
   * Batch's issues.
   */
  readonly issues?: Pick<ManagerChatIssues, "file">;
  /** The Joint Batches some of these Batches are part of; none without it. */
  readonly joint?: JointBatchGate;
  /** The Agents paused at a Token Cap: the Plan gives work to others first. */
  readonly pausedAgents?: () => readonly string[];
  /** Where AI Office is reached, for the Notice's link to the Manager chat. */
  readonly publicUrl?: string;
  /** Records what the Owner had put right (Learning from corrections PRD). */
  readonly corrections?: Corrections;
  /** Removes credentials from issue text before the Model reads it. */
  readonly redactor?: Redactor;
  /** The repository's memory, which the Manager reads to plan (FR-53). */
  readonly memory?: Pick<RepositoryMemory, "read">;
  /**
   * The Owner's Guidelines (Guidelines PRD, FR-105): the Manager follows
   * those for every task in its Plan, told of the rest. None without it.
   */
  readonly guidelines?: Pick<TaskGuidelines, "forTask">;
  /**
   * The Spec an issue was filed from, as the Owner approved it (FR-116):
   * a Wrap-up compares its merged work with the Spec's `design.md`
   * (FR-117). No design check without it.
   */
  readonly issueSpec?: IssueSpecOf;
  /**
   * What requests through the AI Gateway used in [`from`, `to`), for each
   * issue's tokens and estimated cost in a Wrap-up; none without it.
   */
  readonly usage?: (from: Date, to: Date) => Promise<TokenUsageRow[]>;
  /**
   * How long a Batch takes (Capacity and forecasts PRD, FR-240): the
   * Forecast is kept as its work starts, and its Wrap-up sets it beside
   * what happened. A Wrap-up has none without it.
   */
  readonly forecasts?: Forecasts;
  readonly now?: () => Date;
  /** How long a reviewer has to answer a Plan Check; two minutes. */
  readonly planCheckTimeoutMs?: number;
  /** How often to look for issues to start; a minute. */
  readonly intervalMs?: number;
  /** Told when an issue could not be started, or a check failed. */
  readonly onError?: (error: unknown) => void;
}

/** The most tokens the Manager's Plan may use. */
const maxAnswerTokens = 8192;
/** The most tokens a reviewer's Plan Check may use. */
const maxPlanCheckTokens = 2048;
/** The most tokens the Manager's design check may use. */
const maxDesignCheckTokens = 4096;
/** The longest title a chat answer quotes. */
const titleLength = 60;

const shorten = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length - 1)}…`;

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim();

export function createBatches(options: BatchesOptions): Batches {
  const { store, events, notices, models } = options;
  const github = managerGitHub(options.github);
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const report = (error: unknown): void => {
    options.onError?.(error);
  };

  /** One edit or approval of a Batch at a time. */
  const locks = new Map<number, Promise<unknown>>();
  const onBatch = <Value>(
    batchId: number,
    work: () => Promise<Value>,
  ): Promise<Value> => {
    const next = (locks.get(batchId) ?? Promise.resolve()).then(work, work);
    const settled: Promise<unknown> = next
      .catch(() => undefined)
      .then(() => {
        if (locks.get(batchId) === settled) {
          locks.delete(batchId);
        }
      });
    locks.set(batchId, settled);
    return next;
  };

  // The Notice's "Open Plan" only opens the whiteboard; the Notice closes
  // once the Plan is approved there.
  const unregister = notices.registerAction(openPlanAction, async (notice) => {
    const batchId = batchOfNotice(notice);
    const batch = batchId === undefined ? undefined : await store.get(batchId);
    if (batch?.status === "awaiting_approval") {
      throw new Error(
        "The Plan still awaits your approval: approve it on the whiteboard.",
      );
    }
  });

  /** One Batch's issues start at a time, so none starts twice. */
  let starting: Promise<unknown> = Promise.resolve();
  const exclusive = <Value>(work: () => Promise<Value>): Promise<Value> => {
    const next = starting.then(work, work);
    starting = next.catch(() => undefined);
    return next;
  };

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    if (floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `The Floor "${floor.name}" is archived.`,
      );
    }
    return floor;
  };

  /**
   * The Floor's team as a Batch's Plan may use it: a chat request's Batch
   * (`chat`) with the Contractors in one-off Roles and their Roles, any
   * other without them (ADR 0004).
   */
  const teamOf = async (
    floor: FloorRecord,
    chat = false,
  ): Promise<{
    manager: AgentRecord;
    agents: AgentRecord[];
    roles: WorkRole[];
  }> => {
    const agents = (await options.agents.list(floor.id)).filter(
      ({ contractor }) => chat || contractor?.oneOffRole !== true,
    );
    const manager = agents.find(({ role }) => role === "manager");
    if (manager === undefined) {
      throw new Error(`The Floor "${floor.name}" has no Manager to plan.`);
    }
    const roles = ((await options.triage?.workRoles(floor)) ?? []).filter(
      ({ oneOff }) => chat || oneOff !== true,
    );
    return { manager, agents, roles };
  };

  /**
   * The Floor's team, as a Plan shares work out across it, with the Size
   * of each of `issues` from its triage (Scorecards PRD, FR-133).
   */
  const planTeam = async (
    team: {
      agents: AgentRecord[];
      roles: WorkRole[];
    },
    floorId: string,
    issues: readonly number[],
  ): Promise<PlanTeam> => {
    const sizes = new Map<number, IssueSize>();
    for (const issue of issues) {
      const size = await options.triage?.size(floorId, issue);
      if (size != null) {
        sizes.set(issue, size);
      }
    }
    return {
      agents: team.agents,
      active: await options.work.active(),
      paused: options.pausedAgents?.() ?? [],
      roles: team.roles,
      sizes,
    };
  };

  /** The issues the Floor's open Batches hold back, by Batch. */
  const holding = async (floorId: string): Promise<Map<number, number>> => {
    const held = new Map<number, number>();
    for (const batch of await store.open(floorId)) {
      const plan = await store.latestPlan(batch.id);
      const started = new Set(
        (await store.started(batch.id)).map(({ issue }) => issue),
      );
      for (const { issue } of plan?.items ?? []) {
        if (!started.has(issue)) {
          held.set(issue, batch.id);
        }
      }
      // An issue split for a request for changes, out of the Plan, is
      // held until its parts are done: never worked twice.
      for (const issue of splitIssues(plan?.filed ?? [])) {
        held.set(issue, batch.id);
      }
    }
    return held;
  };

  /**
   * Reads the issues named: those the Batch can hold, redacted, and those
   * it leaves out, with why.
   */
  const readIssues = async (
    floor: FloorRecord,
    numbers: readonly number[],
    /** Issues the Manager just filed for the Owner's chat request: the Owner's. */
    filed: ReadonlySet<number> = new Set(),
  ): Promise<{ issues: Issue[]; leftOut: PlanLeftOut[] }> => {
    const { ownerLogin } = await options.settings();
    const held = await holding(floor.id);
    const approved = new Set([
      ...((await options.approved?.(floor.id)) ?? []),
      ...filed,
    ]);
    const repository = github.repository(floor.repository);
    const issues: Issue[] = [];
    const leftOut: PlanLeftOut[] = [];
    for (const number of numbers) {
      const leave = (reason: string) => leftOut.push({ issue: number, reason });
      let issue: Issue;
      try {
        issue = await repository.getIssue(number);
      } catch (error) {
        if (isGitHubError(error, 404)) {
          leave("it was not found on GitHub");
          continue;
        }
        throw error;
      }
      const otherBatch = held.get(number);
      if (issue.state === "closed") {
        leave("it is closed");
      } else if (
        !approved.has(number) &&
        !(await fromOwner(github, floor, issue, ownerLogin))
      ) {
        leave(
          "someone else opened it: label it ai-office yourself to include it",
        );
      } else if (otherBatch !== undefined) {
        leave(`it waits in Batch ${String(otherBatch)}`);
      } else {
        let stage: string | null;
        try {
          stage = positionOf(number, issue.labels).stage;
        } catch (error) {
          leave(reasonOf(error));
          continue;
        }
        if (stage === null) {
          // Planned from the text the Owner approved, not an edit since
          // (P1-5).
          let approved: Issue;
          try {
            approved = await approvedIssue(repository, number, ownerLogin);
          } catch (error) {
            if (!(error instanceof UnapprovedIssueError)) {
              throw error;
            }
            leave(
              "someone else edited it after you approved it: remove its ai-office label and add it again to approve it as it is",
            );
            continue;
          }
          issues.push({
            ...approved,
            title: redactor.redactText(approved.title),
            body: redactor.redactText(approved.body),
          });
        } else {
          leave(`it is already in the pipeline, at ${stage}`);
        }
      }
    }
    return { issues, leftOut };
  };

  /**
   * The Manager's Model's Plan, asked again once; or the rules'. With
   * `replanning`, the Manager replans the Owner's edits to a Plan instead,
   * and `issues` are those the Owner kept, in their order.
   */
  const draft = async (
    floor: FloorRecord,
    manager: AgentRecord,
    issues: readonly Issue[],
    team: PlanTeam,
    leftOut: readonly PlanLeftOut[],
    replanning?: Replanning,
    check?: {
      /** The Plan the reviewers checked. */
      readonly plan: PlanContent;
      readonly findings: readonly RaisedFinding[];
      readonly nameOf: (agentId: string | null) => string;
    },
  ): Promise<{
    plan: PlanContent;
    fallback?: string;
    decisions?: PlanRevision["decisions"];
    /** The issues a replan against the Owner's note splits, drops or adds. */
    changes?: PlanChangesRead;
  }> => {
    const named: PlanIssue[] = issues.map(({ number, title }) => ({
      number,
      title,
    }));
    const byRules = (fallback: string) => ({
      plan:
        replanning === undefined
          ? planByRules(named, team, leftOut, fallback)
          : replanByRules(
              replanning.previous,
              replanning.kept,
              team,
              leftOut,
              fallback,
            ),
      fallback,
    });
    if (!manager.enabled) {
      return byRules(`${manager.name} is paused`);
    }
    const defaults = await options.defaultModels?.();
    const model = modelOf(manager, defaults);
    if (model === undefined) {
      return byRules(
        `${manager.name} has no Model (choose a default Model for ${manager.aiProvider} in General Settings)`,
      );
    }
    const load = loads(team.active);
    const memory = await options.memory?.read(floor);
    const guidelines = await options.guidelines?.forTask({
      floor,
      task: "plan",
      agentId: manager.id,
    });
    const coderName = (agentId: string | null): string | null =>
      team.agents.find(({ id }) => id === agentId)?.name ?? null;
    const roleNames = (ids: readonly string[] | undefined): string[] =>
      (ids ?? []).map(
        (id) => team.roles?.find((role) => role.id === id)?.name ?? id,
      );
    const prompt = planPrompt({
      floor,
      manager,
      coders: plannableCoders(team.agents).map((coder) => ({
        name: coder.name,
        aiProvider: coder.aiProvider,
        model: modelOf(coder, defaults),
        load: load.get(coder.id) ?? 0,
      })),
      issues,
      roles: (team.roles ?? []).map((role) => ({
        name: role.name,
        description: role.description,
        coders: plannableCoders(team.agents)
          .filter((coder) => coder.role === role.id)
          .map(({ name }) => name),
      })),
      ...(guidelines === undefined ? {} : { guidelines }),
      ...(memory === undefined ? {} : { memory }),
      ...(replanning === undefined
        ? {}
        : {
            edit: {
              version: replanning.previous.version,
              issues: replanning.kept.map(({ number, annotation, roles }) => {
                const item = replanning.previous.items.find(
                  (candidate) => candidate.issue === number,
                );
                return {
                  number,
                  dependsOn: item?.dependsOn ?? [],
                  files: item?.files ?? [],
                  agent: coderName(item?.agentId ?? null),
                  roles: roleNames(roles),
                  note: item?.note ?? "",
                  annotation,
                };
              }),
              dropped: replanning.dropped,
              ...(replanning.request === undefined
                ? {}
                : { request: replanning.request }),
              ...(replanning.filing === undefined ? {} : { canFile: true }),
            },
          }),
    });
    // Revising once after a Plan Check (FR-166): the Plan it drafted, and
    // each finding to accept or decline.
    const user =
      check === undefined
        ? prompt.user
        : [
            prompt.user.trimEnd(),
            "",
            "## Your Plan, as the reviewers checked it",
            "",
            ...planInLines(check.plan, check.nameOf),
            "",
            ...revisionSection(check.findings),
            "",
          ].join("\n");
    const messages: ModelMessage[] = [{ role: "user", content: user }];
    let decisions: PlanRevision["decisions"] | undefined;
    let changes: PlanChangesRead | undefined;
    const read = (text: string): ParsedAnswer<PlanContent> => {
      // A replan against the Owner's note that may split, drop or add
      // issues: checked before anything is filed.
      if (
        check === undefined &&
        replanning?.request !== undefined &&
        replanning.filing !== undefined
      ) {
        const changed = readPlanChanges(
          text,
          replanning.filing.issues,
          replanning.request,
          replanning.filing.room,
          (written) => redactor.redactText(written),
          (planned, kept) => requestedFromDraft(planned, kept, team, leftOut),
        );
        if (!changed.ok) {
          return changed;
        }
        changes = changed.value;
        return { ok: true, value: changed.value.plan };
      }
      let parsedDraft: ParsedAnswer<PlanDraft>;
      if (check === undefined) {
        parsedDraft = parsePlanDraft(text);
      } else {
        const revision = parsePlanRevision(text, check.findings.length);
        if (!revision.ok) {
          return revision;
        }
        const { decisions: given, ...rest } = revision.value;
        decisions = given;
        parsedDraft = { ok: true, value: rest };
      }
      if (!parsedDraft.ok) {
        return parsedDraft;
      }
      if (replanning === undefined) {
        return planFromDraft(parsedDraft.value, named, team, leftOut);
      }
      return replanning.request === undefined
        ? replanFromDraft(parsedDraft.value, replanning.kept, team, leftOut)
        : requestedFromDraft(parsedDraft.value, replanning.kept, team, leftOut);
    };
    const ask = () =>
      models.complete({
        agentId: manager.id,
        model,
        system: prompt.system,
        messages,
        maxTokens: maxAnswerTokens,
      });
    try {
      const first = await ask();
      let planned = read(first.text);
      if (!planned.ok) {
        messages.push(
          { role: "assistant", content: first.text },
          { role: "user", content: planRetryMessage(planned.problem) },
        );
        planned = read((await ask()).text);
      }
      if (check !== undefined) {
        // A revision that cannot be kept leaves the checked Plan as it was.
        return planned.ok
          ? {
              plan: planned.value,
              ...(decisions === undefined ? {} : { decisions }),
            }
          : {
              plan: check.plan,
              fallback: `${manager.name} gave no valid revision: ${planned.problem}`,
            };
      }
      return planned.ok
        ? { plan: planned.value, ...(changes === undefined ? {} : { changes }) }
        : byRules(`${manager.name} gave no valid Plan: ${planned.problem}`);
    } catch (error) {
      if (check !== undefined) {
        return {
          plan: check.plan,
          fallback: `${manager.name} could not be asked to revise: ${reasonOf(error)}`,
        };
      }
      return byRules(`${manager.name} could not be asked: ${reasonOf(error)}`);
    }
  };

  /**
   * A Plan Check (FR-164 to FR-169), for a Batch of three or more issues
   * or one with a large issue: each required reviewer is asked once, given
   * two minutes; then the Manager revises the Plan once, accepting or
   * declining each finding with a reason. Undefined when none is needed.
   */
  const planCheck = async (
    floor: FloorRecord,
    manager: AgentRecord,
    issues: readonly Issue[],
    team: PlanTeam,
    leftOut: readonly PlanLeftOut[],
    drafted: PlanContent,
  ): Promise<{ plan: PlanContent; check: PlanCheck } | undefined> => {
    const sizes = await Promise.all(
      issues.map(async ({ number, labels }) => ({
        size:
          sizeFromLabels(labels) ??
          (await options.triage?.size(floor.id, number).catch(() => null)) ??
          null,
      })),
    );
    if (!needsPlanCheck(sizes)) {
      return undefined;
    }
    const onFloor = await options.agents.list(floor.id);
    const reviewers = floor.requiredReviewerAgentIds
      .map((id) => onFloor.find((agent) => agent.id === id))
      .filter((agent): agent is AgentRecord => agent?.enabled === true);
    if (reviewers.length === 0) {
      return undefined;
    }
    const defaults = await options.defaultModels?.();
    const nameOf = (agentId: string | null): string =>
      onFloor.find(({ id }) => id === agentId)?.name ?? "no coder yet";
    const timeoutMs = options.planCheckTimeoutMs ?? planCheckTimeoutMs;
    const answers = await Promise.all(
      reviewers.map(async (reviewer) => {
        const model = modelOf(reviewer, defaults);
        if (model === undefined) {
          return { reviewer, findings: undefined };
        }
        const guidelines = await options.guidelines
          ?.forTask({ floor, task: "plan", agentId: reviewer.id })
          .catch(() => undefined);
        const prompt = planCheckPrompt({
          floor,
          reviewer,
          manager,
          plan: drafted,
          nameOf,
          issues,
          ...(guidelines === undefined ? {} : { guidelines }),
        });
        try {
          // With its own Gateway Key, so it counts against its Token Caps.
          const reply = await within(
            models.complete({
              agentId: reviewer.id,
              model,
              system: prompt.system,
              messages: [{ role: "user", content: prompt.user }],
              maxTokens: maxPlanCheckTokens,
            }),
            timeoutMs,
          );
          const parsed = parsePlanCheck(reply.text);
          return {
            reviewer,
            findings: parsed.ok
              ? parsed.value.map((finding) => ({
                  ...finding,
                  text: redactor.redactText(finding.text),
                  agentId: reviewer.id,
                  reviewer: reviewer.name,
                }))
              : undefined,
          };
        } catch {
          return { reviewer, findings: undefined };
        }
      }),
    );
    const raised = answers.flatMap(({ findings }) => findings ?? []);
    const unchecked = answers.every(({ findings }) => findings === undefined);
    let plan = drafted;
    let decisions: PlanRevision["decisions"] | undefined;
    let otherwise = `${manager.name} gave no decision on it.`;
    if (raised.length > 0) {
      const revised = await draft(
        floor,
        manager,
        issues,
        team,
        leftOut,
        undefined,
        {
          plan: drafted,
          findings: raised,
          nameOf,
        },
      );
      plan = revised.plan;
      decisions = revised.decisions;
      if (revised.fallback !== undefined) {
        otherwise = `The Plan was kept as it was: ${revised.fallback}.`;
      }
    }
    return {
      plan,
      check: {
        reviewers: answers.map(({ reviewer, findings }) => ({
          agentId: reviewer.id,
          name: reviewer.name,
          answered: findings !== undefined,
        })),
        findings: decidedFindings(raised, decisions, otherwise),
        unchecked,
      },
    };
  };

  /**
   * Starts each of the Batch's issues whose dependencies are done, as its
   * latest Plan has them, and answers those started, in the Plan's order.
   * An issue closed meanwhile needs no work; one already in the pipeline is
   * counted as started; one the Manager's triage finds unclear waits for
   * the Owner, and is tried again later. Only while starting is held
   * (`exclusive`).
   */
  const startReady = async (
    floor: FloorRecord,
    batch: BatchRecord,
  ): Promise<Issue[]> => {
    const plan = await store.latestPlan(batch.id);
    if (plan === undefined) {
      return [];
    }
    const repository = github.repository(floor.repository);
    const read = new Map<number, Promise<Issue>>();
    const issueOf = (number: number): Promise<Issue> => {
      let issue = read.get(number);
      if (issue === undefined) {
        issue = repository.getIssue(number);
        read.set(number, issue);
      }
      return issue;
    };
    const started = new Set(
      (await store.started(batch.id)).map(({ issue }) => issue),
    );
    const startedNow: Issue[] = [];
    for (const [index, item] of plan.items.entries()) {
      if (started.has(item.issue)) {
        continue;
      }
      try {
        if (batch.onePullRequest) {
          // One at a time, in the Plan's order: once every issue before it
          // has passed its pipeline, or is closed (ADR 0010).
          const before = await Promise.all(
            plan.items.slice(0, index).map(({ issue }) => issueOf(issue)),
          );
          if (
            before.some(
              ({ number, state, labels }) =>
                state !== "closed" &&
                positionOf(number, labels).stage !== "ready-to-merge",
            )
          ) {
            continue;
          }
        } else {
          const dependencies = await Promise.all(item.dependsOn.map(issueOf));
          if (dependencies.some(({ state }) => state !== "closed")) {
            continue;
          }
        }
        const current = await issueOf(item.issue);
        if (current.state === "closed") {
          continue;
        }
        // In a Joint Batch, what it depends on may be on another Floor, and
        // must have merged into a green branch (its PRD, FR-330).
        if ((await options.joint?.mayStart(floor.id, item.issue)) === false) {
          continue;
        }
        // Where the Batch's shared branch stands as the issue starts: its
        // own work is what comes after.
        const base = batch.onePullRequest
          ? ((await repository.getBranch(batchBranch(batch.id)))?.sha ?? null)
          : null;
        if (positionOf(current.number, current.labels).stage !== null) {
          await store.markStarted(batch.id, item.issue, now(), base);
          continue;
        }
        // Triaged and started as the Owner approved it (P1-5): an issue
        // edited by someone else since waits, unstarted, until the Owner
        // labels it again.
        const issue = await approvedIssue(
          repository,
          item.issue,
          (await options.settings()).ownerLogin,
        );
        const roles = item.roles ?? [];
        // The Owner chose who works it: that Agent's Role is settled too.
        const given = await options.assigned?.forPlan(
          floor.id,
          item.issue,
          roles,
        );
        const givenRole =
          given == null || roles.length > 0
            ? undefined
            : (await options.agents.list(floor.id)).find(
                ({ id }) => id === given,
              )?.role;
        const planned = givenRole === undefined ? roles : [givenRole];
        if (
          options.triage !== undefined &&
          !(
            await options.triage.check(
              floor,
              issue,
              planned.length === 0 ? {} : { planned },
            )
          ).proceed
        ) {
          continue;
        }
        // Its work Roles take turns, from the first (FR-25 (1)).
        if (roles.length > 0) {
          await options.turns?.plan(floor.id, item.issue, roles, batch.id);
        }
        await pickUpIssue(
          {
            pipeline: options.pipeline,
            queue: options.queue,
            events,
          },
          floor,
          issue,
          given ?? item.agentId ?? undefined,
        );
        await store.markStarted(batch.id, item.issue, now(), base);
        startedNow.push(issue);
      } catch (error) {
        report(error);
      }
    }
    return startedNow;
  };
  const advance = (floor: FloorRecord, batch: BatchRecord): Promise<Issue[]> =>
    exclusive(() => startReady(floor, batch));

  /** Tells the Owner the Batch's work started (FR-49). */
  const announce = async (
    floor: FloorRecord,
    manager: AgentRecord,
    batch: BatchRecord,
    started: readonly number[],
    urls: ReadonlyMap<number, string>,
  ): Promise<void> => {
    await events.publish({
      type: "batch.started",
      version: 1,
      floorId: floor.id,
      batchId: batch.id,
      agentId: manager.id,
      issues: [...started],
    });
    try {
      await notices.raise({
        kind: "info",
        title:
          `Batch started on ${floor.name}: ${String(batch.issues.length)} issue${batch.issues.length === 1 ? "" : "s"}, ${
            started.length === 0
              ? "none ready to start yet"
              : `work started on ${issueList(started)}`
          }`.slice(0, 200),
        floorId: floor.id,
        agentId: manager.id,
        links: [
          ...(options.publicUrl === undefined
            ? []
            : [
                {
                  label: "The Plan, in the Manager chat",
                  url: `${options.publicUrl.replace(/\/$/, "")}/floors/${encodeURIComponent(floor.id)}/manager`,
                },
              ]),
          ...started.flatMap((issue) => {
            const url = urls.get(issue);
            return url === undefined
              ? []
              : [{ label: `#${String(issue)}`, url }];
          }),
        ].slice(0, 10),
      });
    } catch (error) {
      // The work has started; a Notice that cannot be raised undoes none of it.
      report(error);
    }
  };

  /**
   * One assigned Agent's acknowledgement of the Plan at the Kickoff: its
   * Model's "OK" or one concern, or AI Office's "OK" for it.
   */
  const acknowledgementOf = async (
    floor: FloorRecord,
    manager: AgentRecord,
    agent: AgentRecord,
    agents: readonly AgentRecord[],
    batch: BatchRecord,
    plan: PlanRecord,
  ): Promise<AcknowledgementRecord> => {
    const byRules = (): AcknowledgementRecord => ({
      agentId: agent.id,
      planVersion: plan.version,
      response: "ok",
      concern: null,
      by: "rules",
      createdAt: now(),
    });
    const model = modelOf(agent, await options.defaultModels?.());
    if (
      !agent.enabled ||
      model === undefined ||
      (options.pausedAgents?.() ?? []).includes(agent.id)
    ) {
      return byRules();
    }
    const workRoles = (await options.triage?.workRoles(floor)) ?? [];
    const prompt = kickoffPrompt({
      floor,
      manager,
      agent,
      batchId: batch.id,
      plan,
      nameOf: (agentId) =>
        agents.find(({ id }) => id === agentId)?.name ?? "no coder yet",
      roleNameOf: (role) =>
        workRoles.find(({ id }) => id === role)?.name ?? roleName(role),
    });
    try {
      const reply = await models.complete({
        agentId: agent.id,
        model,
        system: prompt.system,
        messages: [{ role: "user", content: prompt.user }],
        maxTokens: acknowledgementTokens,
      });
      const parsed = parseAcknowledgement(redactor.redactText(reply.text));
      return {
        ...byRules(),
        by: "model",
        response: parsed.response,
        concern: parsed.response === "concern" ? parsed.concern : null,
      };
    } catch (error) {
      report(error);
      return byRules();
    }
  };

  /** The next version of a Batch's Plan, whose issues keep their Sizes. */
  const addVersion: BatchStore["addPlan"] = async (batchId, plan, ...rest) => {
    const items = (await store.latestPlan(batchId))?.items ?? [];
    const floorId = (await store.get(batchId))?.floorId;
    return store.addPlan(
      batchId,
      withSizes(
        floorId === undefined ? plan : await withChosen(floorId, plan),
        (issue) => items.find((item) => item.issue === issue)?.size,
      ),
      ...rest,
    );
  };

  /** The Plan with each issue the Owner chose an Agent for given to them. */
  const withChosen = async (
    floorId: string,
    plan: PlanContent,
  ): Promise<PlanContent> => {
    if (options.assigned === undefined) {
      return plan;
    }
    const team = await options.agents.list(floorId);
    const items: PlanItem[] = [];
    for (const item of plan.items) {
      const agentId = await options.assigned.forPlan(
        floorId,
        item.issue,
        item.roles ?? [],
      );
      const agent = team.find(({ id }) => id === agentId);
      items.push(agent === undefined ? item : givenTo(item, agent));
    }
    return { ...plan, items };
  };

  /**
   * Gives one issue of a Plan awaiting approval to another coder, as its
   * next version; nothing else in it changes, and it still waits (Issues
   * page PRD, FR-809).
   */
  const giveIssue: Batches["giveIssue"] = (floorId, batchId, issue, agentId) =>
    onBatch(batchId, async () => {
      const floor = await floorOf(floorId);
      const batch = await store.get(batchId);
      const plan = await store.latestPlan(batchId);
      const item = plan?.items.find((each) => each.issue === issue);
      if (
        batch?.floorId !== floorId ||
        plan === undefined ||
        item === undefined ||
        batch.status !== "awaiting_approval"
      ) {
        throw new BatchError(
          batchErrorCodes.notAwaitingApproval,
          `#${String(issue)} is in no Plan that waits for approval any more.`,
        );
      }
      const { manager, ...members } = await teamOf(floor, true);
      const agent = members.agents.find(({ id }) => id === agentId);
      const given =
        agentId === null
          ? givenBack(item, await planTeam(members, floorId, [issue]))
          : agent === undefined
            ? undefined
            : givenTo(item, agent);
      if (given === undefined) {
        throw new BatchError(
          batchErrorCodes.invalidPlanEdit,
          "That Agent is not on this Floor.",
        );
      }
      const changed = await store.addPlan(
        batchId,
        {
          ...plan,
          items: plan.items.map((each) =>
            each.issue === issue ? given : each,
          ),
          editedFrom: plan.version,
        },
        manager.id,
        now(),
      );
      await events.publish({
        type: "batch.planned",
        version: 1,
        floorId,
        batchId,
        planVersion: changed.version,
        agentId: manager.id,
        draftedBy: changed.draftedBy,
        issues: changed.items.map((each) => each.issue),
        editedFrom: plan.version,
      });
    });

  /**
   * Keeps the Forecast of a Batch whose work is about to start, for its
   * Wrap-up (Capacity and forecasts PRD, FR-242). One that cannot be made
   * never holds the work up.
   */
  const keepFirstForecast = async (
    batch: BatchRecord,
    plan: PlanRecord,
  ): Promise<void> => {
    try {
      const forecast = (await options.forecasts?.ofBatch(batch, plan))
        ?.forecast;
      if (forecast?.known === true) {
        await store.keepForecast(batch.id, {
          time: forecast.time,
          tokens: forecast.tokens,
        });
      }
    } catch (error) {
      report(error);
    }
  };

  /**
   * The Kickoff (FR-25.2): the Manager presents the Plan, and each Agent it
   * assigns acknowledges it once, one after another, as the whiteboard
   * fills in. A Kickoff that fails part-way leaves the Batch as it is.
   */
  const kickoff = async (
    floor: FloorRecord,
    manager: AgentRecord,
    agents: readonly AgentRecord[],
    batch: BatchRecord,
    plan: PlanRecord,
  ): Promise<void> => {
    try {
      const assigned = [
        ...new Set(
          plan.items.flatMap(({ agentId }) =>
            agentId === null ? [] : [agentId],
          ),
        ),
      ].flatMap((agentId) => agents.filter(({ id }) => id === agentId));
      await events.publish({
        type: "batch.kickoff_started",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        planVersion: plan.version,
        agentId: manager.id,
        agentIds: assigned.map(({ id }) => id),
      });
      let concerns = 0;
      for (const agent of assigned) {
        const acknowledgement = await acknowledgementOf(
          floor,
          manager,
          agent,
          agents,
          batch,
          plan,
        );
        // Once per Agent: one already kept stands.
        if (!(await store.acknowledge(batch.id, acknowledgement))) {
          continue;
        }
        if (acknowledgement.response === "concern") {
          concerns += 1;
        }
        await events.publish({
          type: "batch.acknowledged",
          version: 1,
          floorId: floor.id,
          batchId: batch.id,
          planVersion: plan.version,
          agentId: agent.id,
          response: acknowledgement.response,
          ...(acknowledgement.concern === null
            ? {}
            : { concern: acknowledgement.concern }),
          by: acknowledgement.by,
        });
      }
      await events.publish({
        type: "batch.kickoff_ended",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        agentId: manager.id,
        concerns,
      });
    } catch (error) {
      report(error);
    }
  };

  /** What the event log says of each of the Batch's issues since it was made. */
  const recordsOf = async (
    floor: FloorRecord,
    batch: BatchRecord,
    issues: readonly number[],
  ): Promise<Map<number, IssueRecord>> => {
    const records = new Map<number, IssueRecord>();
    for (const issue of issues) {
      const history = await events.history({
        filter: { floorId: floor.id, issue, types: issueRecordTypes },
        from: batch.createdAt,
      });
      records.set(issue, issueRecord(history));
    }
    return records;
  };

  /**
   * The Manager's comparison of the merged pull requests `pullRequests`
   * with `spec`'s approved design (FR-117), asked again once if its answer
   * cannot be read; why not, when it cannot be made.
   */
  const checkDesign = async (
    floor: FloorRecord,
    batch: BatchRecord,
    spec: IssueSpec & { readonly design: string },
    pullRequests: readonly number[],
  ): Promise<WrapUpDesignCheck> => {
    const check = {
      folder: spec.folder,
      sessionId: spec.sessionId,
      pullRequests: [...pullRequests],
    };
    const failed = (problem: string): WrapUpDesignCheck => ({
      ...check,
      departures: [],
      problem: shorten(redactor.redactText(problem), 500),
    });
    const manager = (await options.agents.list(floor.id)).find(
      ({ id }) => id === batch.agentId,
    );
    if (manager === undefined) {
      return failed("the Floor's Manager is gone.");
    }
    if (!manager.enabled) {
      return failed(`${manager.name} is paused.`);
    }
    const model = modelOf(manager, await options.defaultModels?.());
    if (model === undefined) {
      return failed(
        `${manager.name} has no Model (choose a default Model for ${manager.aiProvider} in General Settings).`,
      );
    }
    try {
      const repository = github.repository(floor.repository);
      const merged = [];
      for (const number of pullRequests) {
        const files = await repository.listPullRequestFiles(number);
        merged.push({
          number,
          files: files.map((file) => ({
            ...file,
            patch: file.patch === null ? null : redactor.redactText(file.patch),
          })),
        });
      }
      const prompt = designCheckPrompt({
        floor,
        manager,
        folder: spec.folder,
        sessionId: spec.sessionId,
        design: redactor.redactText(spec.design),
        pullRequests: merged,
      });
      const messages: ModelMessage[] = [{ role: "user", content: prompt.user }];
      const ask = () =>
        models.complete({
          agentId: manager.id,
          model,
          system: prompt.system,
          messages,
          maxTokens: maxDesignCheckTokens,
          ...(pullRequests.length === 1 && pullRequests[0] !== undefined
            ? { pullRequest: pullRequests[0] }
            : {}),
        });
      const first = await ask();
      let read = parseDesignCheck(first.text);
      if (!read.ok) {
        messages.push(
          { role: "assistant", content: first.text },
          { role: "user", content: designCheckRetryMessage(read.problem) },
        );
        read = parseDesignCheck((await ask()).text);
      }
      return read.ok
        ? {
            ...check,
            departures: read.value.map((departure) =>
              redactor.redactText(departure),
            ),
            problem: null,
          }
        : failed(
            `${manager.name} gave no answer AI Office can read: ${read.problem}`,
          );
    } catch (error) {
      return failed(`${manager.name} could not be asked: ${reasonOf(error)}`);
    }
  };

  /**
   * The Batch's merged work compared with the design of each Spec its
   * merged issues were filed from (FR-117), a check per Spec; none when
   * no merged issue's Spec has a design.
   */
  const designChecksOf = async (
    floor: FloorRecord,
    batch: BatchRecord,
    outcomes: ReadonlyMap<number, WrapUpOutcome>,
    records: ReadonlyMap<number, IssueRecord>,
  ): Promise<WrapUpDesignCheck[] | undefined> => {
    const issueSpec = options.issueSpec;
    if (issueSpec === undefined) {
      return undefined;
    }
    const bySpec = new Map<
      number,
      {
        spec: IssueSpec & { readonly design: string };
        pullRequests: Set<number>;
      }
    >();
    for (const [issue, outcome] of outcomes) {
      const pullRequest = records.get(issue)?.pullRequest;
      if (outcome !== "merged" || pullRequest == null) {
        continue;
      }
      let spec: IssueSpec | undefined;
      try {
        spec = await issueSpec(floor.id, issue);
      } catch (error) {
        report(error);
        continue;
      }
      if (spec?.design === undefined) {
        continue;
      }
      const { design } = spec;
      const entry = bySpec.get(spec.sessionId) ?? {
        spec: { ...spec, design },
        pullRequests: new Set<number>(),
      };
      entry.pullRequests.add(pullRequest.number);
      bySpec.set(spec.sessionId, entry);
    }
    const checks: WrapUpDesignCheck[] = [];
    for (const { spec, pullRequests } of bySpec.values()) {
      checks.push(
        await checkDesign(
          floor,
          batch,
          spec,
          [...pullRequests].sort((a, b) => a - b),
        ),
      );
    }
    return checks.length === 0 ? undefined : checks;
  };

  /** Tells the Owner the Batch finished, with its Wrap-up's results (FR-49). */
  const announceWrapUp = async (
    floor: FloorRecord,
    batch: BatchRecord,
    wrapUp: WrapUp,
  ): Promise<void> => {
    try {
      await notices.raise({
        kind: "info",
        title:
          `Batch ${String(batch.id)} finished on ${floor.name}: ${wrapUpLine(wrapUp)}`.slice(
            0,
            200,
          ),
        floorId: floor.id,
        agentId: batch.agentId,
        links: [
          ...(options.publicUrl === undefined
            ? []
            : [
                {
                  label: "The Wrap-up, on the whiteboard",
                  url: `${options.publicUrl.replace(/\/$/, "")}${whiteboardPath(floor.id, batch.id)}`,
                },
              ]),
          // A Batch's one pull request, linked once (ADR 0010).
          ...[
            ...new Map(
              wrapUp.issues.flatMap(({ pullRequest }) =>
                pullRequest === null
                  ? []
                  : [[pullRequest.number, pullRequest.url] as const],
              ),
            ),
          ].map(([number, url]) => ({ label: `PR #${String(number)}`, url })),
        ].slice(0, 10),
      });
    } catch (error) {
      // The Batch has finished; the whiteboard shows its Wrap-up all the same.
      report(error);
    }
  };

  /**
   * Finishes the Batch if every issue of its latest Plan is closed or
   * blocked: its Wrap-up's results are kept, `batch.finished` gathers its
   * Agents for the Wrap-up, and an info Notice tells the Owner. Answers the
   * Wrap-up, or undefined while work remains (or it is not in progress).
   */
  const finishBatch = async (
    floor: FloorRecord,
    batch: BatchRecord,
  ): Promise<WrapUp | undefined> => {
    const plan = await store.latestPlan(batch.id);
    if (batch.status !== "in_progress" || plan === undefined) {
      return undefined;
    }
    const repository = github.repository(floor.repository);
    const issues = new Map<number, IssueNow>();
    for (const { issue } of plan.items) {
      const read = await repository.getIssue(issue);
      issues.set(issue, { state: read.state, labels: read.labels });
    }
    const numbers = plan.items.map(({ issue }) => issue);
    if (
      [...issues.values()].some(({ state }) => state !== "closed") &&
      (await options.joint?.holdsOpen(floor.id, numbers)) === true
    ) {
      return undefined;
    }
    const records = await recordsOf(floor, batch, numbers);
    // A pull request merged on GitHub, not by AI Office, is merged all the same.
    const mergedOnGitHub = new Set<number>();
    for (const [issue, record] of records) {
      if (
        issues.get(issue)?.state === "closed" &&
        !record.merged &&
        record.pullRequest !== null &&
        (await repository.getPullRequest(record.pullRequest.number)).merged
      ) {
        mergedOnGitHub.add(issue);
      }
    }
    const outcomes = batchOutcomes(
      // In one pull request, each issue waits on every issue before it.
      batch.onePullRequest
        ? plan.items.map((item, index) => ({
            issue: item.issue,
            dependsOn: plan.items.slice(0, index).map(({ issue }) => issue),
          }))
        : plan.items,
      issues,
      (issue) =>
        records.get(issue)?.merged === true || mergedOnGitHub.has(issue),
    );
    if (outcomes === undefined) {
      return undefined;
    }
    return conclude(floor, batch, plan, outcomes, records);
  };

  /** The first Forecast beside the time it took, for the Wrap-up (FR-242). */
  const forecastResult = async (
    batch: BatchRecord,
    plan: PlanRecord,
  ): Promise<{ forecast?: Omit<ForecastResult, "tokens"> }> => {
    try {
      const spent = await options.forecasts?.spent(batch, plan);
      return spent === undefined
        ? {}
        : {
            forecast: {
              first: batch.firstForecast,
              timeMs: spent.workMs,
              ownerMs: spent.ownerMs,
            },
          };
    } catch (error) {
      report(error);
      return {};
    }
  };

  /**
   * Finishes the Batch with these outcomes: its Wrap-up's results are
   * kept, `batch.finished` gathers its Agents, and an info Notice tells the
   * Owner. Undefined if it had finished meanwhile.
   */
  const conclude = async (
    floor: FloorRecord,
    batch: BatchRecord,
    plan: PlanRecord,
    outcomes: ReadonlyMap<number, WrapUpOutcome>,
    records: ReadonlyMap<number, IssueRecord>,
  ): Promise<WrapUp | undefined> => {
    const numbers = plan.items.map(({ issue }) => issue);
    const designChecks = await designChecksOf(floor, batch, outcomes, records);
    const at = now();
    const wrapUp = wrapUpOf({
      floorId: floor.id,
      planVersion: plan.version,
      items: plan.items,
      leftOut: plan.leftOut,
      outcomes,
      records,
      usage: (await options.usage?.(batch.createdAt, at)) ?? [],
      ...(designChecks === undefined ? {} : { designChecks }),
      ...(await forecastResult(batch, plan)),
    });
    if (!(await store.markFinished(batch.id, at, wrapUp))) {
      return undefined;
    }
    await events.publish({
      type: "batch.finished",
      version: 1,
      floorId: floor.id,
      batchId: batch.id,
      agentId: batch.agentId,
      agentIds: [
        ...new Set(
          plan.items.flatMap(({ agentId }) =>
            agentId === null ? [] : [agentId],
          ),
        ),
      ],
      issues: numbers,
      merged: wrapUp.totals.merged,
      closed: wrapUp.totals.closed,
      blocked: wrapUp.totals.blocked,
      notStarted: wrapUp.totals.notStarted,
      tokens: wrapUp.totals.tokens,
    });
    await announceWrapUp(floor, batch, wrapUp);
    return wrapUp;
  };

  /** Asks the Owner to approve the Batch's Plan on the whiteboard (FR-49). */
  const askApproval = async (
    floor: FloorRecord,
    manager: AgentRecord,
    batch: BatchRecord,
    urls: ReadonlyMap<number, string>,
  ): Promise<void> => {
    try {
      await notices.raise({
        kind: "action",
        title:
          `Plan awaiting approval on ${floor.name}: Batch ${String(batch.id)}, ${String(batch.issues.length)} issue${batch.issues.length === 1 ? "" : "s"}`.slice(
            0,
            200,
          ),
        floorId: floor.id,
        agentId: manager.id,
        links: batch.issues
          .flatMap((issue) => {
            const url = urls.get(issue);
            return url === undefined
              ? []
              : [{ label: `#${String(issue)}`, url }];
          })
          .slice(0, 10),
        actions: [
          {
            id: openPlanAction,
            label: "Open Plan",
            href: whiteboardPath(floor.id, batch.id),
          },
        ],
      });
    } catch (error) {
      // The Plan is kept, and the whiteboard shows it all the same.
      report(error);
    }
  };

  /** Closes the Batch's "Plan awaiting approval" Notices, as acted on. */
  const closeApproval = async (
    floorId: string,
    batchId: number,
  ): Promise<void> => {
    for (const notice of await notices.open({ floorId })) {
      if (batchOfNotice(notice) !== batchId) {
        continue;
      }
      try {
        await notices.act(notice.id, openPlanAction);
      } catch (error) {
        // Dismissed or closed meanwhile: nothing to close.
        if (!(error instanceof NoticeError)) {
          report(error);
        }
      }
    }
  };

  /**
   * The Floor's Batch `batchId`, awaiting approval, and its Plan, whose
   * latest version must be `version`; or why not.
   */
  const awaitingApproval = async (
    floor: FloorRecord,
    batchId: number,
    version: number,
  ): Promise<{ batch: BatchRecord; plan: PlanRecord }> => {
    const batch = await store.get(batchId);
    const plan =
      batch?.floorId === floor.id ? await store.latestPlan(batchId) : undefined;
    if (batch === undefined || plan === undefined) {
      throw new BatchError(
        batchErrorCodes.batchNotFound,
        "The Floor has no such Batch.",
      );
    }
    if (batch.status !== "awaiting_approval") {
      throw new BatchError(
        batchErrorCodes.notAwaitingApproval,
        `Batch ${String(batch.id)}'s Plan was already approved, and its work has started.`,
      );
    }
    if (plan.version !== version) {
      throw new BatchError(
        batchErrorCodes.planChanged,
        `The Plan has changed: version ${String(plan.version)} is the latest, not ${String(version)}. Read it again first.`,
      );
    }
    return { batch, plan };
  };

  /** Checks the Owner's edits fit `plan`, and that they change it. */
  const checkEdit = (plan: PlanRecord, changes: PlanEdit): void => {
    const refuse = (message: string) =>
      new BatchError(batchErrorCodes.invalidPlanEdit, message);
    const seen = new Set<number>();
    for (const { issue, roles } of changes.items) {
      const item = plan.items.find((candidate) => candidate.issue === issue);
      if (item === undefined) {
        throw refuse(`#${String(issue)} is not in the Plan.`);
      }
      if (seen.has(issue)) {
        throw refuse(`#${String(issue)} is in the edit twice.`);
      }
      seen.add(issue);
      // An issue's work Roles may be reordered or cut down, never added to.
      if (
        roles !== undefined &&
        (new Set(roles).size !== roles.length ||
          roles.some((role) => !(item.roles ?? []).includes(role)))
      ) {
        throw refuse(
          `#${String(issue)}'s work Roles can only be reordered or removed, each kept once: it has ${
            (item.roles ?? []).length === 0
              ? "none"
              : (item.roles ?? []).join(", ")
          }.`,
        );
      }
    }
    const sameRoles = (
      before: readonly string[] | undefined,
      after: readonly string[] | undefined,
    ): boolean =>
      after === undefined ||
      (after.length === (before ?? []).length &&
        after.every((role, at) => role === before?.[at]));
    const unchanged =
      changes.items.length === plan.items.length &&
      changes.items.every(({ issue, annotation, roles }, index) => {
        const item = plan.items[index];
        return (
          item?.issue === issue &&
          (item.annotation ?? "") === annotation &&
          sameRoles(item.roles, roles)
        );
      });
    if (unchanged) {
      throw refuse("The edit changes nothing in the Plan.");
    }
  };

  /**
   * The Manager's replan of the Owner's `changes` to `plan`, awaiting
   * approval, kept as the next version; `reason` is why the issues left out
   * of `changes` are dropped. Only while the Batch is held (`onBatch`).
   */
  const replanEdit = async (
    floor: FloorRecord,
    batch: BatchRecord,
    plan: PlanRecord,
    changes: PlanEdit,
    reason: string,
  ): Promise<PlanChange> => {
    checkEdit(plan, changes);
    const kept: EditedIssue[] = changes.items.map(
      ({ issue, annotation, roles }) => {
        const item = plan.items.find((candidate) => candidate.issue === issue);
        const kept = roles ?? item?.roles ?? [];
        return {
          number: issue,
          title: item?.title ?? "",
          annotation: redactor.redactText(annotation).trim(),
          ...(kept.length === 0 ? {} : { roles: kept }),
        };
      },
    );
    const dropped = plan.items
      .map(({ issue }) => issue)
      .filter((issue) => !kept.some(({ number }) => number === issue));
    const leftOut: PlanLeftOut[] = [
      ...plan.leftOut,
      ...dropped.map((issue) => ({ issue, reason })),
    ];
    const { manager, ...members } = await teamOf(
      floor,
      batch.chatMessageId !== null,
    );
    const team = await planTeam(
      members,
      floor.id,
      kept.map(({ number }) => number),
    );
    const replanning: Replanning = { previous: plan, kept, dropped };
    let drafted: { plan: PlanContent; fallback?: string };
    try {
      // The Manager reads the issues again, to replan from their text: the
      // text the Owner approved (P1-5).
      const repository = github.repository(floor.repository);
      const { ownerLogin } = await options.settings();
      const issues = await Promise.all(
        kept.map(async ({ number }) => {
          const issue = await approvedIssue(repository, number, ownerLogin);
          return {
            ...issue,
            title: redactor.redactText(issue.title),
            body: redactor.redactText(issue.body),
          };
        }),
      );
      drafted = await draft(floor, manager, issues, team, leftOut, replanning);
    } catch (error) {
      const fallback = `${manager.name} could not read the issues: ${reasonOf(error)}`;
      drafted = {
        plan: replanByRules(plan, kept, team, leftOut, fallback),
        fallback,
      };
    }
    // Issues filed for an earlier request for changes stay as filed while
    // they are planned.
    const content = {
      ...drafted.plan,
      editedFrom: plan.version,
      filed: stillFiled(
        plan.filed,
        [],
        drafted.plan.items.map(({ issue }) => issue),
      ),
    };
    const replanned = await addVersion(
      batch.id,
      batch.onePullRequest ? oneAtATime(content) : content,
      manager.id,
      now(),
    );
    await events.publish({
      type: "batch.planned",
      version: 1,
      floorId: floor.id,
      batchId: batch.id,
      planVersion: replanned.version,
      agentId: manager.id,
      draftedBy: replanned.draftedBy,
      issues: replanned.items.map(({ issue }) => issue),
      editedFrom: plan.version,
    });
    return {
      batch,
      plan: replanned,
      ...(drafted.fallback === undefined ? {} : { fallback: drafted.fallback }),
    };
  };

  const edit = (
    floorId: string,
    batchId: number,
    changes: PlanEdit,
  ): Promise<PlanChange> =>
    onBatch(batchId, async () => {
      const floor = await floorOf(floorId);
      const { batch, plan } = await awaitingApproval(
        floor,
        batchId,
        changes.version,
      );
      return replanEdit(
        floor,
        batch,
        plan,
        changes,
        "you dropped it from the Plan",
      );
    });

  /**
   * Files the new issues a replan against the Owner's note asks for
   * (FR-188, §5 scenario 6), in the Plan's order, as the Manager files a
   * chat request's (ADR 0004): labelled ai-office, with a note that no work
   * starts until the version is approved. Then notes the change on each
   * issue split, and on each issue filed earlier that it drops. Answers the
   * filed issues (redacted), their numbers by placeholder and the splits;
   * or why they could not all be filed, leaving any filed unplanned.
   */
  const fileChanges = async (
    floor: FloorRecord,
    manager: AgentRecord,
    batchId: number,
    version: number,
    note: string,
    changes: PlanChangesRead,
    planned: PlanContent,
  ): Promise<
    | {
        readonly ok: true;
        readonly issues: Issue[];
        readonly numbers: Map<number, number>;
        readonly splits: Map<number, number[]>;
        readonly filed: PlanFiled[];
      }
    | { readonly ok: false; readonly problem: string }
  > => {
    const numbers = new Map<number, number>();
    const issues: Issue[] = [];
    const filed: PlanFiled[] = [];
    const repository = github.repository(floor.repository);
    const filing = options.issues;
    const inOrder = planned.items.flatMap(({ issue, dependsOn }) => {
      const issueOfPlan = changes.newIssues.find(
        ({ placeholder }) => placeholder === issue,
      );
      return issueOfPlan === undefined ? [] : [{ issueOfPlan, dependsOn }];
    });
    try {
      if (filing === undefined) {
        throw new Error("AI Office cannot file issues here");
      }
      for (const { issueOfPlan, dependsOn } of inOrder) {
        const created = await filing.file(floor.repository, {
          title: shorten(issueOfPlan.title, 200),
          body: changedIssueBody({
            manager: manager.name,
            batchId,
            version: version - 1,
            note,
            splitFrom: issueOfPlan.replaces,
            body: issueOfPlan.body,
            acceptanceCriteria: issueOfPlan.acceptanceCriteria,
            blockedBy: dependsOn.map(
              (dependency) => numbers.get(dependency) ?? dependency,
            ),
          }),
          note: changedIssueNote(manager.name, batchId, version),
        });
        numbers.set(issueOfPlan.placeholder, created.number);
        filed.push({ issue: created.number, replaces: issueOfPlan.replaces });
        issues.push({
          ...created,
          title: redactor.redactText(created.title),
          body: redactor.redactText(created.body),
        });
      }
    } catch (error) {
      for (const { issue } of filed) {
        await repository
          .createComment(issue, filedDroppedNote(batchId, version))
          .catch(report);
      }
      return {
        ok: false,
        problem: `${manager.name} could not file the new issues: ${reasonOf(error)}${
          filed.length === 0
            ? ""
            : `; ${issueList(filed.map(({ issue }) => issue))} ${filed.length === 1 ? "was" : "were"} filed, and nothing works ${filed.length === 1 ? "it" : "them"}`
        }`,
      };
    }
    await store.addIssues(
      batchId,
      filed.map(({ issue }) => issue),
    );
    const splits = new Map<number, number[]>();
    for (const { issue, replaces } of filed) {
      if (replaces !== null) {
        splits.set(replaces, [...(splits.get(replaces) ?? []), issue]);
      }
    }
    // Each issue split, and each filed earlier that is dropped, is told
    // why; a note that cannot be left changes nothing.
    for (const [issue, into] of splits) {
      await repository
        .createComment(issue, splitNote(manager.name, batchId, version, into))
        .catch(report);
    }
    const latest = await store.latestPlan(batchId);
    for (const issue of changes.dropped) {
      if (latest?.filed.some((earlier) => earlier.issue === issue) === true) {
        await repository
          .createComment(issue, filedDroppedNote(batchId, version))
          .catch(report);
      }
    }
    return { ok: true, issues, numbers, splits, filed };
  };

  /**
   * The Owner sends `request.version` of a Plan awaiting approval back with
   * a note (FR-188): recorded as `plan.changes_requested`, then replanned
   * by the Manager against the note as the next version, which keeps it.
   * The Plan Check runs on that version as it would on any Plan (FR-164).
   * Nothing starts: the Batch still awaits approval.
   */
  const requestChanges = (
    floorId: string,
    batchId: number,
    request: PlanChangeRequest,
  ): Promise<PlanChange> =>
    onBatch(batchId, async () => {
      const floor = await floorOf(floorId);
      const { batch, plan } = await awaitingApproval(
        floor,
        batchId,
        request.version,
      );
      const refuse = (message: string) =>
        new BatchError(batchErrorCodes.invalidPlanEdit, message);
      const written = request.note.trim();
      if (written === "") {
        throw refuse("Say what to change: the note is empty.");
      }
      if (written.length > maxPlanChangeRequestLength) {
        throw refuse(
          `A note is at most ${String(maxPlanChangeRequestLength)} characters.`,
        );
      }
      const note = shorten(
        redactor.redactText(written).trim(),
        maxPlanChangeRequestLength,
      );
      const { manager, ...members } = await teamOf(
        floor,
        batch.chatMessageId !== null,
      );
      await events.publish({
        type: "plan.changes_requested",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        agentId: manager.id,
        planVersion: plan.version,
        note,
      });
      // The Owner had the Plan put right (Learning from corrections PRD,
      // FR-221): on the issue the note names, or the Plan's first.
      const named = [...note.matchAll(/#(\d+)\b/g)].map((match) =>
        Number(match[1]),
      );
      const onPlan = plan.items.map(({ issue }) => issue);
      const about = onPlan.find((number) => named.includes(number));
      const corrected = about ?? onPlan[0];
      if (corrected !== undefined) {
        await options.corrections?.record({
          floorId: floor.id,
          issue: corrected,
          source: "plan_changes",
          sourceKey: `plan:${String(batch.id)}:${String(plan.version)}:${createHash(
            "sha256",
          )
            .update(note)
            .digest("hex")
            .slice(0, 16)}`,
          path: null,
          text: note,
          createdAt: now(),
        });
      }
      // Every issue stays, with the Owner's annotations and its work Roles;
      // the Manager may reorder them as the note asks.
      const kept: EditedIssue[] = plan.items.map((item) => {
        const roles = item.roles ?? [];
        return {
          number: item.issue,
          title: item.title,
          annotation: item.annotation ?? "",
          ...(roles.length === 0 ? {} : { roles }),
        };
      });
      const numbers = kept.map(({ number }) => number);
      const team = await planTeam(members, floor.id, numbers);
      const replanning: Replanning = {
        previous: plan,
        kept,
        dropped: [],
        request: note,
      };
      let issues: Issue[] | undefined;
      let drafted: {
        plan: PlanContent;
        fallback?: string;
        changes?: PlanChangesRead;
      };
      try {
        // Read again, as for the Owner's edits (P1-5).
        const repository = github.repository(floor.repository);
        const { ownerLogin } = await options.settings();
        const read = await Promise.all(
          numbers.map(async (number) => {
            const issue = await approvedIssue(repository, number, ownerLogin);
            return {
              ...issue,
              title: redactor.redactText(issue.title),
              body: redactor.redactText(issue.body),
            };
          }),
        );
        issues = read;
        drafted = await draft(floor, manager, read, team, plan.leftOut, {
          ...replanning,
          // Where AI Office can file issues, the replan may split, drop or
          // add them as the note asks (§5 scenario 6).
          ...(options.issues === undefined
            ? {}
            : {
                filing: {
                  issues: kept.map((issue) => ({
                    ...issue,
                    body:
                      read.find(({ number }) => number === issue.number)
                        ?.body ?? "",
                  })),
                  room: Math.max(0, maxCommandIssues - batch.issues.length),
                },
              }),
        });
      } catch (error) {
        const fallback = `${manager.name} could not read the issues: ${reasonOf(error)}`;
        drafted = {
          plan: replanByRules(plan, kept, team, plan.leftOut, fallback),
          fallback,
        };
      }
      // The issues the replan splits, drops or adds: the new ones filed
      // now, labelled ai-office, and held with the rest until approval.
      const nextVersion = plan.version + 1;
      let filedNow: PlanFiled[] = [];
      let leftOut: readonly PlanLeftOut[] = plan.leftOut;
      const changes = drafted.changes;
      if (
        issues !== undefined &&
        changes !== undefined &&
        (changes.newIssues.length > 0 || changes.dropped.length > 0)
      ) {
        const filed = await fileChanges(
          floor,
          manager,
          batch.id,
          nextVersion,
          note,
          changes,
          drafted.plan,
        );
        if (filed.ok) {
          const removed = new Set([...changes.dropped, ...filed.splits.keys()]);
          issues = [
            ...issues.filter(({ number }) => !removed.has(number)),
            ...filed.issues,
          ];
          filedNow = filed.filed;
          leftOut = changedLeftOut(plan.leftOut, filed.splits, changes.dropped);
          drafted = {
            plan: { ...renumbered(drafted.plan, filed.numbers), leftOut },
          };
        } else {
          const fallback = filed.problem;
          drafted = {
            plan: replanByRules(plan, kept, team, plan.leftOut, fallback),
            fallback,
          };
        }
      }
      // AI Office's rules can't answer a note: they keep the version as it
      // was, and say so.
      if (
        drafted.fallback !== undefined &&
        drafted.plan.draftedBy === "rules"
      ) {
        drafted = {
          ...drafted,
          plan: {
            ...drafted.plan,
            summary: `AI Office's rules kept version ${String(plan.version)} as it was (${drafted.fallback}). The changes you asked for need the Manager: ask again once it can answer, or edit the Plan yourself.`,
          },
        };
      }
      // The Plan Check, when this version needs one; a revision keeps the
      // Owner's annotations.
      const checked =
        issues === undefined
          ? undefined
          : await planCheck(
              floor,
              manager,
              issues,
              team,
              leftOut,
              drafted.plan,
            );
      const planned: PlanContent =
        checked === undefined
          ? drafted.plan
          : {
              ...checked.plan,
              items: checked.plan.items.map((item) => {
                const annotation = kept.find(
                  ({ number }) => number === item.issue,
                )?.annotation;
                return annotation === undefined || annotation === ""
                  ? item
                  : { ...item, annotation };
              }),
            };
      const content: PlanContent = {
        ...planned,
        leftOut,
        editedFrom: plan.version,
        changesRequested: note,
        filed: stillFiled(
          plan.filed,
          filedNow,
          planned.items.map(({ issue }) => issue),
        ),
      };
      // The Batch's Plan Check is now this version's, or none.
      const replanned = await addVersion(
        batch.id,
        batch.onePullRequest ? oneAtATime(content) : content,
        manager.id,
        now(),
        checked?.check ?? null,
      );
      await events.publish({
        type: "batch.planned",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        planVersion: replanned.version,
        agentId: manager.id,
        draftedBy: replanned.draftedBy,
        issues: replanned.items.map(({ issue }) => issue),
        editedFrom: plan.version,
        changesRequested: true,
        ...(filedNow.length === 0
          ? {}
          : { filed: filedNow.map(({ issue }) => issue) }),
      });
      if (checked !== undefined) {
        await events.publish({
          type: "plan.checked",
          version: 1,
          floorId: floor.id,
          batchId: batch.id,
          agentId: manager.id,
          planVersion: replanned.version,
          reviewers: checked.check.reviewers.length,
          answered: checked.check.reviewers.filter(({ answered }) => answered)
            .length,
          findings: checked.check.findings.length,
          accepted: checked.check.findings.filter(({ accepted }) => accepted)
            .length,
          unchecked: checked.check.unchecked,
        });
      }
      const after = await store.get(batch.id);
      return {
        batch: after ?? batch,
        plan: replanned,
        ...(drafted.fallback === undefined
          ? {}
          : { fallback: drafted.fallback }),
      };
    });

  /**
   * The Floor's open Batch holding `issues` in its latest Plan, the newest
   * if more than one does; or why there is none.
   */
  const batchHolding = async (
    floor: FloorRecord,
    issues: readonly number[],
  ): Promise<BatchRecord> => {
    const holders = new Map<number, BatchRecord>();
    for (const batch of (await store.open(floor.id)).reverse()) {
      const plan = await store.latestPlan(batch.id);
      for (const { issue } of plan?.items ?? []) {
        if (issues.includes(issue) && !holders.has(issue)) {
          holders.set(issue, batch);
        }
      }
    }
    const missing = issues.filter((issue) => !holders.has(issue));
    if (missing.length > 0) {
      throw new BatchError(
        batchErrorCodes.batchNotFound,
        `${issueList(missing)} ${missing.length === 1 ? "is" : "are"} in none of ${floor.name}'s open Batches.`,
      );
    }
    const batches = [
      ...new Map(
        [...holders.values()].map((batch) => [batch.id, batch]),
      ).values(),
    ];
    const [batch] = batches;
    if (batch === undefined || batches.length > 1) {
      throw new BatchError(
        batchErrorCodes.invalidPlanEdit,
        `${issueList(issues)} are in different Batches, ${batches
          .map(({ id }) => String(id))
          .join(" and ")}: skip one Batch's issues at a time.`,
      );
    }
    return batch;
  };

  /** What a change did, in words: "skipped #4", "moved #5 up". */
  const changeDone = (requested: BatchChange, skipped: readonly number[]) =>
    requested.kind === "skip"
      ? `skipped ${issueList(skipped)}`
      : `moved #${String(requested.issue)} ${requested.direction}`;

  const change = async (
    floorId: string,
    requested: BatchChange,
  ): Promise<PlanChange & { started: number[] }> => {
    const floor = await floorOf(floorId);
    const holder = await batchHolding(
      floor,
      requested.kind === "skip" ? requested.issues : [requested.issue],
    );
    return onBatch(holder.id, async () => {
      const batch = await store.get(holder.id);
      const plan = await store.latestPlan(holder.id);
      if (batch === undefined || plan === undefined) {
        throw new BatchError(
          batchErrorCodes.batchNotFound,
          "The Floor has no such Batch.",
        );
      }
      const refuse = (problem: string) =>
        new BatchError(
          batchErrorCodes.invalidPlanEdit,
          `Batch ${String(batch.id)}: ${problem}`,
        );
      const order = plan.items.map(({ issue }) => issue);
      if (batch.status === "awaiting_approval") {
        // Before approval, an edit like the whiteboard's.
        const changed = changedOrder(order, new Set(), requested);
        if (!changed.ok) {
          throw refuse(changed.problem);
        }
        const replanned = await replanEdit(
          floor,
          batch,
          plan,
          {
            version: plan.version,
            items: changed.value.order.map((issue) => {
              const item = plan.items.find(
                (candidate) => candidate.issue === issue,
              );
              return {
                issue,
                annotation: item?.annotation ?? "",
                ...(item?.roles === undefined ? {} : { roles: item.roles }),
              };
            }),
          },
          "you skipped it",
        );
        return { ...replanned, started: [] };
      }
      // Under way: nothing that has started is touched, or starts twice.
      return exclusive(async () => {
        const started = new Set(
          (await store.started(batch.id)).map(({ issue }) => issue),
        );
        const changed = changedOrder(order, started, requested);
        if (!changed.ok) {
          throw refuse(changed.problem);
        }
        const { skipped } = changed.value;
        const { manager, ...members } = await teamOf(
          floor,
          batch.chatMessageId !== null,
        );
        const team = await planTeam(members, floor.id, order);
        const carryingOn = order.filter((issue) => started.has(issue));
        const content = replanMidBatch(
          plan,
          changed.value.order,
          started,
          team,
          [
            ...plan.leftOut,
            ...skipped.map((issue) => ({
              issue,
              reason: "you skipped it while the Batch was under way",
            })),
          ],
          `AI Office's rules replanned the Batch, as you ${changeDone(requested, skipped)} while its work was under way. ${
            carryingOn.length === 0
              ? "None of its issues had started yet."
              : `The issues already started (${issueList(carryingOn)}) carry on as they were, none of them restarted.`
          } The issues still to start keep their likely files, their coders and the issues they depend on that still come before them, in your order; issues that share a likely file run one after another.`,
        );
        const edited = { ...content, editedFrom: plan.version };
        const replanned = await addVersion(
          batch.id,
          batch.onePullRequest ? oneAtATime(edited) : edited,
          manager.id,
          now(),
        );
        await events.publish({
          type: "batch.planned",
          version: 1,
          floorId: floor.id,
          batchId: batch.id,
          planVersion: replanned.version,
          agentId: manager.id,
          draftedBy: replanned.draftedBy,
          issues: replanned.items.map(({ issue }) => issue),
          editedFrom: plan.version,
        });
        const startedNow = await startReady(floor, batch);
        return {
          batch,
          plan: replanned,
          started: startedNow.map(({ number }) => number),
        };
      });
    });
  };

  const callOff = async (floorId: string): Promise<StopOutcome> => {
    const floor = await floorOf(floorId);
    // The newest under way that a chat request, `/goal` or a start on the
    // Manager Screen began.
    const target = (await store.open(floor.id))
      .filter(
        (batch) =>
          batch.status === "in_progress" && messageOfBatch(batch) !== null,
      )
      .reduce<BatchRecord | undefined>(
        (newest, batch) =>
          newest === undefined || batch.id > newest.id ? batch : newest,
        undefined,
      );
    if (target === undefined) {
      throw new BatchError(
        batchErrorCodes.batchNotFound,
        `No Batch a request of yours started is under way on ${floor.name}, so there is nothing to stop.`,
      );
    }
    const outcome = await endUnstarted(floor, target.id, {
      reason: "you stopped the Batch before it started",
      summary: "you stopped it while its work was under way",
      stopWork: true,
    });
    if (outcome === undefined) {
      throw new BatchError(
        batchErrorCodes.batchNotFound,
        `Batch ${String(target.id)} has finished, so there is nothing to stop.`,
      );
    }
    return outcome;
  };

  /**
   * Takes the issues not started out of a Batch under way, saying why;
   * with `stopWork`, also stops the work on the rest and hands it to the
   * Owner. Undefined when the Batch is not under way.
   */
  const endUnstarted = (
    floor: FloorRecord,
    batchId: number,
    how: {
      /** Why each issue left the Batch, in the Plan's words. */
      readonly reason: string;
      /** Why AI Office's rules replanned it, after "as". */
      readonly summary: string;
      readonly stopWork: boolean;
    },
  ): Promise<StopOutcome | undefined> =>
    onBatch(batchId, () =>
      exclusive(async () => {
        const batch = await store.get(batchId);
        const plan = await store.latestPlan(batchId);
        if (batch?.status !== "in_progress" || plan === undefined) {
          return undefined;
        }
        const started = new Set(
          (await store.started(batch.id)).map(({ issue }) => issue),
        );
        const order = plan.items.map(({ issue }) => issue);
        const dropped = order.filter((issue) => !started.has(issue));
        const carryingOn = order.filter((issue) => started.has(issue));
        const { manager, ...members } = await teamOf(floor, true);
        if (dropped.length > 0 && carryingOn.length > 0) {
          // The issues not started leave the Plan, as "skip" would drop them.
          const content = replanMidBatch(
            plan,
            carryingOn,
            started,
            await planTeam(members, floor.id, carryingOn),
            [
              ...plan.leftOut,
              ...dropped.map((issue) => ({
                issue,
                reason: how.reason,
              })),
            ],
            `AI Office's rules replanned the Batch, as ${how.summary}: the issues not started (${issueList(dropped)}) were dropped, and the work on the rest ${how.stopWork ? "stopped" : "carries on"}.`,
          );
          const edited = { ...content, editedFrom: plan.version };
          const replanned = await addVersion(
            batch.id,
            batch.onePullRequest ? oneAtATime(edited) : edited,
            manager.id,
            now(),
          );
          await events.publish({
            type: "batch.planned",
            version: 1,
            floorId: floor.id,
            batchId: batch.id,
            planVersion: replanned.version,
            agentId: manager.id,
            draftedBy: replanned.draftedBy,
            issues: replanned.items.map(({ issue }) => issue),
            editedFrom: plan.version,
          });
        }
        // The work on the rest stops, and goes to the Owner; what is
        // closed, ready to merge or theirs already is left as it is.
        const repository = github.repository(floor.repository);
        const active = (await options.work.active()).filter(
          (item) => item.floorId === floor.id,
        );
        const stopped: number[] = [];
        const leftAlone: number[] = [];
        for (const issue of how.stopWork ? carryingOn : []) {
          const now = await repository.getIssue(issue);
          const stage =
            now.state === "closed" ? null : positionOf(issue, now.labels).stage;
          if (
            stage === null ||
            stage === "ready-to-merge" ||
            stage === "needs-human"
          ) {
            leftAlone.push(issue);
            continue;
          }
          for (const item of active.filter((work) => work.issue === issue)) {
            await options.cancelWork?.(item.id);
          }
          await options.pipeline.move(floor, issue, "needs-human");
          stopped.push(issue);
        }
        // With nothing started, it is over at once, none of it started.
        const wrapUp =
          carryingOn.length === 0
            ? await conclude(
                floor,
                batch,
                plan,
                new Map(order.map((issue) => [issue, "not_started" as const])),
                await recordsOf(floor, batch, order),
              )
            : await finishBatch(floor, batch);
        return {
          batch,
          dropped,
          stopped,
          leftAlone,
          finished: wrapUp !== undefined,
        };
      }),
    );

  /** What "stop" did, in the Manager chat's words. */
  const describeStop = (outcome: StopOutcome): string => {
    const { batch, dropped, stopped, leftAlone, finished } = outcome;
    const are = (issues: readonly number[]) =>
      issues.length === 1 ? "is" : "are";
    return [
      `Stopped Batch ${String(batch.id)}.`,
      ...(dropped.length === 0
        ? []
        : [
            `${issueList(dropped)} ${are(dropped)} dropped from it: ${dropped.length === 1 ? "it" : "they"} had not started.`,
          ]),
      ...(stopped.length === 0
        ? []
        : [
            `The work on ${issueList(stopped)} stopped, and ${stopped.length === 1 ? "it is" : "they are"} handed to you (needs-human).`,
          ]),
      ...(leftAlone.length === 0
        ? []
        : [
            `${issueList(leftAlone)} ${are(leftAlone)} left as ${leftAlone.length === 1 ? "it is" : "they are"}: done, or with a pull request for you to merge or close.`,
          ]),
      "Pull requests already opened are left as they are.",
      finished
        ? "The Batch has finished."
        : `The Batch finishes once you merge or close ${issueList(leftAlone)}.`,
    ].join(" ");
  };

  /**
   * As the Owner approves a version that splits issues (FR-188, §5
   * scenario 6): each issue split loses its ai-office label, so intake
   * never works it once its parts are done, with a note saying so. One
   * that cannot be changed stays held while the Batch is open.
   */
  const settleSplits = async (
    floor: FloorRecord,
    batchId: number,
    plan: PlanRecord,
  ): Promise<void> => {
    const repository = github.repository(floor.repository);
    for (const issue of splitIssues(plan.filed)) {
      const into = plan.filed
        .filter(({ replaces }) => replaces === issue)
        .map(({ issue: part }) => part);
      try {
        const current = await repository.getIssue(issue);
        if (current.labels.includes(intakeLabel)) {
          await repository.removeLabel(issue, intakeLabel);
        }
        await repository.createComment(
          issue,
          splitApprovedNote(batchId, plan.version, into),
        );
      } catch (error) {
        report(error);
      }
    }
  };

  const approve = (
    floorId: string,
    batchId: number,
    version: number,
  ): Promise<PlanChange & { started: number[] }> =>
    onBatch(batchId, async () => {
      const floor = await floorOf(floorId);
      const { batch, plan } = await awaitingApproval(floor, batchId, version);
      const { manager } = await teamOf(floor);
      const at = now();
      if (!(await store.markInProgress(batch.id, at))) {
        throw new BatchError(
          batchErrorCodes.notAwaitingApproval,
          `Batch ${String(batch.id)}'s Plan was already approved, and its work has started.`,
        );
      }
      const approved: BatchRecord = {
        ...batch,
        status: "in_progress",
        startedAt: at,
      };
      await events.publish({
        type: "batch.approved",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        planVersion: plan.version,
        agentId: manager.id,
      });
      await settleSplits(floor, batch.id, plan);
      await keepFirstForecast(approved, plan);
      const started = await advance(floor, approved);
      await announce(
        floor,
        manager,
        approved,
        started.map(({ number }) => number),
        new Map(started.map(({ number, htmlUrl }) => [number, htmlUrl])),
      );
      await closeApproval(floor.id, batch.id);
      return {
        batch: approved,
        plan,
        started: started.map(({ number }) => number),
      };
    });

  const create = async (
    floorId: string,
    numbers: readonly number[],
    request?: ChatBatchRequest,
    batchOptions: BatchOptions = {},
  ): Promise<BatchOutcome> => {
    const onePullRequest = batchOptions.onePullRequest === true;
    const { spec, joint, start } = batchOptions;
    const floor = await floorOf(floorId);
    const { manager, ...members } = await teamOf(floor, request !== undefined);
    // A Spec's issues were filed by the App as the Owner approved them.
    const { issues, leftOut } = await readIssues(
      floor,
      (spec ?? joint)?.issues.map(({ issue }) => issue) ?? numbers,
      new Set(
        request?.filed ??
          (spec ?? joint)?.issues.map(({ issue }) => issue) ??
          [],
      ),
    );
    if (issues.length === 0) {
      return { batch: undefined, leftOut };
    }
    const team = await planTeam(
      members,
      floor.id,
      issues.map(({ number }) => number),
    );
    // A chat request's Plan was settled in the chat; plain code checks it,
    // and the Manager drafts one only if it does not hold. The issues left
    // out leave its Plan, and the issues it waits on.
    const kept = new Set(issues.map(({ number }) => number));
    // So is a Joint Batch's part, settled in its combined Plan.
    const settledPlan: PlanDraft | undefined =
      joint === undefined
        ? request?.plan
        : {
            summary: `${floor.name}'s part of Joint Batch ${String(joint.jointBatchId)}, as its approved Plan has it.`,
            issues: joint.issues.map((item) => ({
              issue: item.issue,
              dependsOn: [...item.dependsOn],
              files: [...item.files],
              agent: null,
              note: "",
            })),
          };
    const settled =
      settledPlan === undefined
        ? undefined
        : planFromDraft(
            {
              ...settledPlan,
              issues: settledPlan.issues
                .filter(({ issue }) => kept.has(issue))
                .map((item) => ({
                  ...item,
                  dependsOn: item.dependsOn.filter((issue) => kept.has(issue)),
                })),
            },
            issues.map(({ number, title }) => ({ number, title })),
            team,
            leftOut,
          );
    // A Spec's Plan is its tasks' order and dependencies, in plain code.
    const drafted =
      spec !== undefined
        ? {
            plan: planFromSpec(
              spec.issues.flatMap(({ issue, dependsOn }) => {
                const read = issues.find(({ number }) => number === issue);
                return read === undefined
                  ? []
                  : [
                      {
                        number: issue,
                        title: read.title,
                        dependsOn: dependsOn.filter((other) => kept.has(other)),
                      },
                    ];
              }),
              team,
              leftOut,
              spec.folder,
            ),
          }
        : settled?.ok
          ? { plan: settled.value }
          : await draft(floor, manager, issues, team, leftOut);
    // A Plan Check before the Kickoff (FR-164): the Manager's revision, if
    // any, is the Plan the Kickoff presents.
    // The Owner approved a Joint Batch's part as it is: each Floor's Manager
    // checked it before that (FR-327).
    const checked =
      joint === undefined
        ? await planCheck(floor, manager, issues, team, leftOut, drafted.plan)
        : undefined;
    const sized = withSizes(checked?.plan ?? drafted.plan, (issue) =>
      sizeOfLabels(issues.find(({ number }) => number === issue)?.labels ?? []),
    );
    const { agent: chosen } = batchOptions;
    const planned =
      chosen === undefined
        ? await withChosen(floor.id, sized)
        : {
            ...sized,
            items: sized.items.map((item) => givenTo(item, chosen)),
          };
    // The chat request stands as the Plan's approval (ADR 0004), as do a
    // Spec's confirmed tasks, unless the Owner edited its drafts since
    // (FR-115).
    // A Recurring Goal's never does (ADR 0018).
    const awaitsOwner = request?.awaitsOwner === true;
    // So does the summary the Owner read before **Start** (ADR 0034), while
    // the Plan keeps within it: one that adds an issue, or makes more pull
    // requests, waits for them whatever the Floor's plan approval.
    const withinSummary =
      start !== undefined &&
      planned.items.every(({ issue }) => start.issues.includes(issue)) &&
      (onePullRequest ? 1 : planned.items.length) <= start.pullRequests;
    const beyondSummary = start !== undefined && !withinSummary;
    const approvedAlready =
      (request !== undefined && !awaitsOwner) ||
      spec?.approved === true ||
      joint !== undefined ||
      withinSummary;
    const { batch, plan } = await store.create(
      {
        floorId: floor.id,
        issues: issues.map(({ number }) => number),
        status:
          awaitsOwner ||
          beyondSummary ||
          (floor.planApproval && !approvedAlready)
            ? "awaiting_approval"
            : "in_progress",
        agentId: manager.id,
        createdAt: now(),
        chatMessageId: request?.messageId ?? null,
        onePullRequest,
        planCheck: checked?.check ?? null,
        // What it was made for, which each Agent on its issues is told
        // (FR-173).
        goal: batchGoalOf(
          {
            request:
              joint === undefined
                ? request
                : { goal: { kind: "goal", text: joint.goal } },
            spec,
            issues: numbers,
            onePullRequest,
          },
          redactor,
        ),
        // A Recurring Goal's work queues behind the Owner's (FR-175).
        // The Owner's own, asked from outside (ADR 0042), does not.
        ...(awaitsOwner && request.outside === undefined
          ? { scheduled: true }
          : {}),
        ...(start === undefined ? {} : { start }),
      },
      onePullRequest ? oneAtATime(planned) : planned,
    );
    // Kept before any of its work is queued, which goes by it (FR-806).
    if (chosen !== undefined) {
      for (const { issue, roles } of plan.items) {
        await options.assigned?.keep(floor.id, issue, chosen, roles ?? []);
      }
    }
    await events.publish({
      type: "batch.planned",
      version: 1,
      floorId: floor.id,
      batchId: batch.id,
      planVersion: plan.version,
      agentId: manager.id,
      draftedBy: plan.draftedBy,
      issues: plan.items.map(({ issue }) => issue),
      // A Spec's issues filed (Guidelines, Specs and Hooks PRD, FR-115),
      // which a Hook may watch (FR-118), approved already or not.
      ...(spec === undefined ? {} : { specSessionId: spec.sessionId }),
    });
    if (checked !== undefined) {
      await events.publish({
        type: "plan.checked",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        agentId: manager.id,
        planVersion: plan.version,
        reviewers: checked.check.reviewers.length,
        answered: checked.check.reviewers.filter(({ answered }) => answered)
          .length,
        findings: checked.check.findings.length,
        accepted: checked.check.findings.filter(({ accepted }) => accepted)
          .length,
        unchecked: checked.check.unchecked,
      });
    }
    // The chat request is the Plan's approval, recorded as the Owner's
    // (ADR 0012), as the whiteboard's is; a Recurring Goal's is not.
    if (request !== undefined && !awaitsOwner) {
      await events.publish({
        type: "batch.approved",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        planVersion: plan.version,
        agentId: manager.id,
        messageId: request.messageId,
      });
    }
    // So are a Spec's confirmed tasks, recorded as the Owner's (FR-115), and
    // a Joint Batch's combined Plan, approved on the whiteboard (FR-328).
    if (spec?.approved === true || joint !== undefined) {
      await events.publish({
        type: "batch.approved",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        planVersion: plan.version,
        agentId: manager.id,
        ...(spec === undefined ? {} : { specSessionId: spec.sessionId }),
      });
    }
    // And the summary the Owner started ticked issues from (ADR 0034).
    if (withinSummary) {
      await events.publish({
        type: "batch.approved",
        version: 1,
        floorId: floor.id,
        batchId: batch.id,
        planVersion: plan.version,
        agentId: manager.id,
        messageId: start.messageId,
        start: { choice: "existing", summary: start.summary },
      });
    }
    if (batch.status === "in_progress") {
      await keepFirstForecast(batch, plan);
    }
    await kickoff(floor, manager, members.agents, batch, plan);
    let started: number[] = [];
    const urls = new Map(
      issues.map(({ number, htmlUrl }) => [number, htmlUrl]),
    );
    if (batch.status === "in_progress") {
      started = (await advance(floor, batch)).map(({ number }) => number);
      await announce(floor, manager, batch, started, urls);
    } else {
      await askApproval(floor, manager, batch, urls);
    }
    return {
      batch,
      plan,
      started,
      ...(drafted.fallback === undefined ? {} : { fallback: drafted.fallback }),
      ...(spec === undefined
        ? {}
        : { spec: { sessionId: spec.sessionId, approved: spec.approved } }),
    };
  };

  /**
   * The Floor's Agents' names, by id ("no coder yet" for none), each with
   * the work Roles an issue's Plan gives it, if any.
   */
  const namesOn = async (
    floorId: string,
  ): Promise<(agentId: string | null, roles?: readonly string[]) => string> => {
    const agents = await options.agents.list(floorId);
    const floor = await options.floors.get(floorId);
    const workRoles =
      floor === undefined
        ? []
        : ((await options.triage?.workRoles(floor)) ?? []);
    return (agentId, roles = []) =>
      `${agents.find(({ id }) => id === agentId)?.name ?? "no coder yet"}${
        roles.length === 0
          ? ""
          : ` (${roles
              .map(
                (role) => workRoles.find(({ id }) => id === role)?.name ?? role,
              )
              .join(", then ")})`
      }`;
  };

  const leftOutLines = (list: readonly PlanLeftOut[]): string[] =>
    list.map(({ issue, reason }) => `#${String(issue)}: ${reason}.`);

  /**
   * A Plan in the chat's words: its summary, its issues in order (marking
   * those in `started`), its parallel groups and what it leaves out.
   */
  const planLines = (
    plan: PlanRecord,
    nameOf: (agentId: string | null, roles?: readonly string[]) => string,
    started: ReadonlySet<number> = new Set(),
  ): string[] => [
    plan.summary,
    "",
    ...plan.items.flatMap((item, index) => {
      const overlaps = plan.overlaps
        .filter(({ issues }) => issues[1] === item.issue)
        .map(({ issues: [earlier] }) => earlier);
      return [
        `${String(index + 1)}. #${String(item.issue)} ${shorten(item.title, titleLength)}${
          started.has(item.issue) ? " (started)" : ""
        }: ${nameOf(item.agentId, item.roles)}${
          item.dependsOn.length === 0
            ? ""
            : `, after ${issueList(item.dependsOn)}`
        }${
          overlaps.length === 0
            ? ""
            : ` (shares files with ${issueList(overlaps)})`
        }.${
          item.files.length === 0
            ? ""
            : ` Likely files: ${item.files.join(", ")}.`
        }${item.note === "" ? "" : ` ${item.note}`}`,
      ];
    }),
    "",
    `In parallel: ${plan.parallel.map((group) => issueList(group)).join("; then ")}.`,
    ...(plan.leftOut.length === 0
      ? []
      : ["", "Left out:", ...leftOutLines(plan.leftOut)]),
    "",
  ];

  /** What the Manager chat answers: the Plan, and what started. */
  const describe = async (
    floorId: string,
    outcome: BatchOutcome,
  ): Promise<string> => {
    if (outcome.batch === undefined) {
      return [
        "No Batch was made: none of these issues can be worked.",
        "",
        ...leftOutLines(outcome.leftOut),
      ].join("\n");
    }
    const { batch, plan, started } = outcome;
    const nameOf = await namesOn(floorId);
    const manager = nameOf(batch.agentId);
    const done = new Set(started);
    const fromChat = batch.chatMessageId !== null;
    const lines = [
      `Batch ${String(batch.id)}: ${manager} drafted its Plan (version ${String(plan.version)})${
        plan.draftedBy === "rules" ? " by AI Office's rules" : ""
      }.`,
      "",
      ...planLines(plan, nameOf),
      ...planCheckLines(batch.planCheck),
      ...(batch.onePullRequest ? [onePullRequestLine(batch.id), ""] : []),
    ];
    // A Spec's drafts the Owner edited after confirming its tasks (FR-115).
    const edited = outcome.spec?.approved === false;
    if (batch.status === "awaiting_approval" && batch.start !== undefined) {
      lines.push(
        "This Plan goes beyond the summary you started, so its work starts once you approve it on the Floor's whiteboard.",
      );
    } else if (batch.status === "awaiting_approval") {
      lines.push(
        `${edited ? "You edited the issue drafts after confirming the Spec's tasks, so the Plan follows the Floor's plan approval. " : ""}Plan approval is on for this Floor, so work starts once you approve the Plan on the Floor's whiteboard, where you can first reorder, drop and annotate its issues, and I replan.`,
      );
    } else {
      const waiting = plan.items.filter(({ issue }) => !done.has(issue));
      lines.push(
        [
          `${
            fromChat
              ? "Your request stands as the Plan's approval"
              : batch.start !== undefined
                ? "The summary you started stands as the Plan's approval"
                : outcome.spec?.approved === true
                  ? "The Spec's tasks you confirmed stand as the Plan's approval"
                  : `${edited ? "You edited the issue drafts after confirming the Spec's tasks, so the Plan follows the Floor's plan approval, and " : ""}${edited ? "plan" : "Plan"} approval is off for this Floor`
          }, so work has started${
            started.length === 0 ? "" : ` on ${issueList(started)}`
          }.`,
          ...waiting.map(({ issue, dependsOn }) => {
            // In one pull request, each waits for every issue before it.
            const before = plan.items
              .slice(
                0,
                plan.items.findIndex((item) => item.issue === issue),
              )
              .map((item) => item.issue);
            if (batch.onePullRequest && before.length > 0) {
              return `#${String(issue)} starts once ${issueList(before)} ${before.length === 1 ? "is" : "are"} ready to merge.`;
            }
            return dependsOn.length === 0
              ? `#${String(issue)} did not start: see its triage on GitHub, or the Notice Board.`
              : `#${String(issue)} starts once ${issueList(dependsOn)} ${dependsOn.length === 1 ? "is" : "are"} closed.`;
          }),
        ].join(" "),
      );
    }
    return lines.join("\n");
  };

  /** What the Manager chat answers to a change: the new version, and what started. */
  const describeChange = async (
    floorId: string,
    requested: BatchChange,
    changed: PlanChange & { readonly started: readonly number[] },
  ): Promise<string> => {
    const { batch, plan } = changed;
    const nameOf = await namesOn(floorId);
    const skipped = plan.leftOut
      .map(({ issue }) => issue)
      .filter(
        (issue) =>
          requested.kind === "skip" && requested.issues.includes(issue),
      );
    const started = new Set(
      (await store.started(batch.id)).map(({ issue }) => issue),
    );
    const lines = [
      `Batch ${String(batch.id)}: you ${changeDone(requested, skipped)}, so ${nameOf(batch.agentId)} replanned it as version ${String(plan.version)}${
        plan.draftedBy === "rules" ? " by AI Office's rules" : ""
      }.`,
      "",
      ...planLines(plan, nameOf, started),
    ];
    if (batch.status === "awaiting_approval") {
      lines.push(
        "Work starts once you approve the Plan on the Floor's whiteboard.",
      );
    } else {
      const carryingOn = [...started].filter(
        (issue) => !changed.started.includes(issue),
      );
      lines.push(
        [
          carryingOn.length === 0
            ? "No work had started yet, so none was restarted."
            : `The work already started on ${issueList(carryingOn)} carries on, none of it restarted.`,
          ...(changed.started.length === 0
            ? []
            : [`Work started now on ${issueList(changed.started)}.`]),
        ].join(" "),
      );
    }
    return lines.join("\n");
  };

  const check = async (): Promise<Map<number, number[]>> => {
    const startedBy = new Map<number, number[]>();
    for (const batch of await store.open()) {
      if (batch.status !== "in_progress") {
        continue;
      }
      try {
        const floor = await options.floors.get(batch.floorId);
        // Work on archived Floors stops (FR-9).
        if (floor?.archivedAt !== null) {
          continue;
        }
        const started = await advance(floor, batch);
        if (started.length > 0) {
          startedBy.set(
            batch.id,
            started.map(({ number }) => number),
          );
        }
        await exclusive(() => finishBatch(floor, batch));
      } catch (error) {
        report(error);
      }
    }
    return startedBy;
  };

  const finish = async (batchId: number): Promise<WrapUp | undefined> => {
    const batch = await store.get(batchId);
    const floor =
      batch === undefined ? undefined : await options.floors.get(batch.floorId);
    // Work on archived Floors stops (FR-9).
    if (batch === undefined || floor?.archivedAt !== null) {
      return undefined;
    }
    return exclusive(() => finishBatch(floor, batch));
  };

  let unsubscribe: (() => void) | undefined;

  const rounds = createRounds({
    run: async () => {
      await check().catch(report);
    },
    intervalMs: () => Promise.resolve(options.intervalMs ?? 60_000),
  });

  const preview: Batches["preview"] = async (floorId, numbers, how = {}) => {
    const floor = await floorOf(floorId);
    const members = await teamOf(floor);
    const { issues, leftOut } = await readIssues(floor, numbers);
    if (issues.length === 0) {
      return { issues, leftOut, plan: undefined };
    }
    const team = await planTeam(
      members,
      floor.id,
      issues.map(({ number }) => number),
    );
    const plan = withSizes(
      planByRules(issues, team, leftOut, "it is a preview"),
      (issue) =>
        sizeOfLabels(
          issues.find(({ number }) => number === issue)?.labels ?? [],
        ),
    );
    return {
      issues,
      leftOut,
      plan: how.onePullRequest === true ? oneAtATime(plan) : plan,
    };
  };

  const startable: Batches["startable"] = async (floorId) => {
    const floor = await floorOf(floorId);
    const { ownerLogin } = await options.settings();
    const held = await holding(floor.id);
    const approved = new Set((await options.approved?.(floor.id)) ?? []);
    const listed = await github.repository(floor.repository).listIssues();
    const cannot = async (issue: Issue): Promise<string | null> => {
      const theirs = approved.has(issue.number)
        ? true
        : issue.author.toLowerCase() === ownerLogin.toLowerCase() ||
          (issue.labels.includes(intakeLabel) &&
            (await fromOwner(github, floor, issue, ownerLogin)));
      if (!theirs) {
        return "Someone else opened it. Add the ai-office label to it on GitHub yourself to have it worked.";
      }
      const batch = held.get(issue.number);
      if (batch !== undefined) {
        return `It is in Batch ${String(batch)} already.`;
      }
      try {
        return positionOf(issue.number, issue.labels).stage === null
          ? null
          : "It is being worked already.";
      } catch (error) {
        return reasonOf(error);
      }
    };
    const issues: StartableIssue[] = [];
    for (const issue of listed.toSorted((a, b) => b.number - a.number)) {
      issues.push({
        issue: issue.number,
        title: plainLine(redactor.redactText(issue.title)),
        url: issue.htmlUrl,
        cannot: await cannot(issue),
      });
    }
    return issues;
  };

  return {
    create,
    preview,
    startable,
    describe,
    async command(floorId, issues, batchOptions) {
      return describe(
        floorId,
        await create(floorId, issues, undefined, batchOptions),
      );
    },
    giveIssue,
    edit,
    requestChanges,
    approve,
    change,
    async changeCommand(floorId, requested) {
      return describeChange(
        floorId,
        requested,
        await change(floorId, requested),
      );
    },
    callOff,
    async callOffCommand(floorId) {
      return describeStop(await callOff(floorId));
    },
    endJointPart: async (floorId, batchId, how) =>
      endUnstarted(await floorOf(floorId), batchId, {
        ...how,
        summary: how.reason,
      }),
    async held(floorId) {
      return new Set((await holding(floorId)).keys());
    },
    check,
    finish,
    start() {
      if (unsubscribe !== undefined) {
        return;
      }
      rounds.start({ now: false });
      // A merge, or an issue handed to the Owner, may let the next issues
      // start or finish a Batch: checked at once rather than at the next
      // minute, as a round run straight after the one running (if any). So
      // may an issue ready to merge, in a Batch that goes in one pull
      // request (ADR 0010).
      unsubscribe = events.subscribe(
        ({ event }) => {
          if (
            event.type === "pull_request.merged" ||
            (event.type === "issue.label_changed" &&
              (event.to === "needs-human" || event.to === "ready-to-merge"))
          ) {
            void rounds.trigger();
          }
        },
        { types: ["pull_request.merged", "issue.label_changed"] },
      );
    },
    trigger: () => rounds.trigger(),
    async stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      unregister();
      await rounds.stop();
    },
  };
}
