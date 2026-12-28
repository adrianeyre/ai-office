import {
  startingChoices,
  aiAccountLimitReasons,
  alertKinds,
  alertSeverities,
  attemptLetters,
  chosenByKinds,
  workedOnceReasons,
  endedDeploymentStates,
  environmentKinds,
  outcomeResults,
  backupTriggers,
  connectionTypes,
  callResults,
  telegramDids,
  floorSecretStages,
  issueMatchKinds,
  issuePriorities,
  maxMatchReasonLength,
  issueSizes,
  maxCommandIssues,
  maxDismissedRequests,
  coderTrialStatuses,
  bottleneckOutcomes,
  bottleneckSuggestionKinds,
  reviewerTrialStatuses,
  recurringGoalFrequencies,
  recurringGoalSkipReasons,
  correctionRunSkipReasons,
  skillProposalSkipReasons,
  maxMemoryEntries,
  maxMemoryEntryLength,
  maxMemoryProposals,
  memoryCurationReasons,
  memoryCurators,
  mergeWatchChoices,
  jointBatchChanges,
  maxOfficeMemoryLength,
  maxRoleMemoryReasonLength,
  roleMemoryDeciders,
  planDrafters,
  acknowledgers,
  kickoffResponses,
  maxKickoffConcernLength,
  maxPlanChangeRequestLength,
  managerActions,
  qaResults,
  designResults,
  evidenceOutcomes,
  previewStopReasons,
  reviewVerdicts,
  roleIdSchema,
  routeJudges,
  skillSources,
  stages,
  floorTemplateSources,
  templateIdSchema,
  tokenHealths,
  usageWindows,
  triageJudges,
  triageOutcomes,
  watchdogTriggers,
  grillingSessionStatuses,
  guidelineApprovals,
  guidelineNamePattern,
  guidelineTasks,
  hookSkipReasons,
  hookTriggers,
  contractorKinds,
  daySchema,
  statusUpdateTriggers,
  maxProofCommandLength,
  maxProofOutput,
  maxSweepIssues,
  maxOwnerCommentEventText,
  newProductKinds,
  newProductSteps,
  ownerCommentActions,
  ownerCommentKinds,
  sweepOutcomes,
  sweepRunners,
  sweepSkillNames,
  testStrengthOutcomes,
  riskScores,
  budgetKinds,
  budgetVerdicts,
  quarantineEndReasons,
  explorationOutcomes,
} from "@ai-office/shared";
import { z } from "zod";

import {
  changedByToken,
  isCredentialKey,
  maxShownValueLength,
  valueLength,
} from "./config-change.ts";

// Every event AI Office emits (PRD §8, FR-52), as one Zod discriminated
// union on `type`. The Activity Feed, the monitors, the wall boards and the
// animations are all projections of these.
//
// Each event carries the `version` of its type's schema. To change a type
// incompatibly, add its next version beside the old one, as a nested
// `z.discriminatedUnion("version", [v1, v2])` in place of the single
// schema, and publish the new one: stored events of the old version still
// parse, so the log can always be read back.
//
// Events hold names, ids and counts; never a credential. Whatever they do
// hold is redacted by the bus before it is stored or delivered.
//
// This module uses only Zod and `@ai-office/shared`, so the web app can
// import it (`@ai-office/events/schema`).

const floorId = z.string().min(1);
const agentId = z.string().min(1);
/** A GitHub issue (or pull request) number on the Floor's repository. */
const issue = z.number().int().positive();
const count = z.number().int().min(0);
/** The most Agents a Status update gathers: a Floor's, with room to spare. */
const maxStatusUpdateAgents = 200;

/** The most text one streamed event carries; longer text is cut. */
export const maxStreamText = 8000;

/** What an Agent is doing, as the Office shows it (PRD FR-62). */
export const agentStatuses = [
  "idle",
  "working",
  "waiting",
  "paused",
  "capped",
  "blocked",
  "errored",
] as const;

/** A Token Cap's level (PRD FR-32). */
export const capLevels = ["office", "floor", "agent", "issue"] as const;

const event = <Type extends string, Shape extends z.ZodRawShape>(
  type: Type,
  shape: Shape,
) => z.strictObject({ type: z.literal(type), version: z.literal(1), ...shape });

// Floors
/** The Floor Template something came from (FR-97), as it was then. */
const fromTemplate = z.strictObject({
  id: templateIdSchema,
  name: z.string().min(1),
});
const floorCreated = event("floor.created", {
  floorId,
  name: z.string().min(1),
  /** `owner/name` on GitHub. */
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  /**
   * The Floor Template it was set up from; absent on Floors added before
   * Floor Templates, which count as Development.
   */
  template: fromTemplate.optional(),
});
const floorArchived = event("floor.archived", { floorId });
/**
 * A New Product (its PRD, FR-545): started on this Floor; one of its steps
 * reached, `ready` the last; or removed before it was ready.
 */
const newProduct = {
  floorId,
  productId: z.string().min(1),
  name: z.string().min(1),
};
const newProductStarted = event("new_product.started", {
  ...newProduct,
  kind: z.enum(newProductKinds),
});
const newProductStepReached = event("new_product.step_reached", {
  ...newProduct,
  step: z.enum(newProductSteps),
});
const newProductRemoved = event("new_product.removed", newProduct);
/**
 * The Owner stopped everything on a Floor from the Meeting Room: its
 * running work went back in the queue, and none starts until it continues.
 */
const floorStopped = event("floor.stopped", { floorId });
/** The Owner let a stopped Floor's Agents carry on with their work. */
const floorContinued = event("floor.continued", { floorId });
/**
 * The Owner renamed a Floor (FR-7): what the Office shows for it. Its id,
 * and so its addresses, stay as they were.
 */
const floorRenamed = event("floor.renamed", {
  floorId,
  name: z.string().min(1),
  previousName: z.string().min(1),
});

// Agents
const agentCreated = event("agent.created", {
  floorId,
  agentId,
  name: z.string().min(1),
  /** Its Role: a library Role's id, or `manager`. */
  role: z.string().min(1),
  aiProvider: z.string().min(1),
  /** Empty on any AI Provider: it is given one when a task starts. */
  model: z.string(),
});
const agentRemoved = event("agent.removed", { floorId, agentId });
const agentStatusChanged = event("agent.status_changed", {
  floorId,
  agentId,
  status: z.enum(agentStatuses),
  issue: issue.optional(),
  reason: z.string().optional(),
});
/** How many tasks wait for the Agent: the pile of tickets on its desk (FR-62). */
const agentQueueChanged = event("agent.queue_changed", {
  floorId,
  agentId,
  queued: count,
});
/** PRD FR-86, FR-87. */
const agentFreshStart = event("agent.fresh_start", {
  floorId,
  agentId,
  issue: issue.optional(),
  trigger: z.enum(["threshold", "manual"]),
  /** The Context Usage that led to it, from 0 to 1. */
  contextUsage: z.number().min(0).max(1),
});

/**
 * An Agent's Context Usage changed (PRD FR-84, FR-85): the input tokens of
 * its latest model call in its current session over its Model's context
 * window, sent when its whole percentage changes; or its session ended.
 */
const agentContextUsage = event("agent.context_usage", {
  floorId,
  agentId,
  issue: issue.optional(),
  /** False once its session has ended: there is nothing to show. */
  active: z.boolean(),
  /** The latest call's Model and input tokens, cached ones included. */
  model: z.string().min(1).optional(),
  inputTokens: count.optional(),
  /** Its Model's context window from the catalogue; null when unknown. */
  contextWindow: z.number().int().positive().nullable().optional(),
  /** From 0 to 1; null when unknown or the session has ended. */
  contextUsage: z.number().min(0).max(1).nullable(),
});

// Issues (PRD FR-8, FR-18)
const issuePickedUp = event("issue.picked_up", {
  floorId,
  issue,
  title: z.string(),
  url: z.url(),
});
/**
 * The Manager's triage of an issue (PRD FR-23): clear to work at a
 * priority, or unclear and waiting for the Owner.
 */
const issueTriaged = event("issue.triaged", {
  floorId,
  issue,
  /** The Floor's Manager. */
  agentId,
  outcome: z.enum(triageOutcomes),
  priority: z.enum(issuePriorities),
  /**
   * Its Size (Scorecards PRD, FR-132); absent on a triage from before
   * Sizes.
   */
  size: z.enum(issueSizes).optional(),
  judgedBy: z.enum(triageJudges),
});
/**
 * Triage's duplicate check flagged an issue (Duplicate check PRD, FR-312):
 * it looks like it repeats another open issue, or is already fixed, and
 * waits for the Owner.
 */
const issueFlagged = event("issue.flagged", {
  floorId,
  issue,
  /** The Floor's Manager. */
  agentId,
  /** What it repeats (`issue`), or what fixed it. */
  kind: z.enum(issueMatchKinds),
  /** The issue's or pull request's number, or the commit's SHA. */
  ref: z.string().min(1),
  url: z.url(),
  reason: z.string().min(1).max(maxMatchReasonLength),
});
/**
 * The work Role chosen for an issue on a Floor with several (PRD FR-23,
 * ADR 0003): by the Manager's triage, a `role:<name>` label, or the Owner
 * on the Notice that asked them.
 */
const issueRouted = event("issue.routed", {
  floorId,
  issue,
  /** The Floor's Manager. */
  agentId,
  role: roleIdSchema,
  /** The Role's name, as it was then. */
  roleName: z.string().min(1),
  routedBy: z.enum(routeJudges),
});
const issueAssigned = event("issue.assigned", { floorId, issue, agentId });

// The Agent the Owner chooses for an issue (Issues page PRD, FR-813): each
// choice, change and removal is the Owner's own, never the Manager's.
const assignedFor = z.enum(["work", "qa", "docs"]);
const issueAgentChosen = event("issue.agent_chosen", {
  floorId,
  issue,
  agentId,
  /** The Stage it is for. */
  stage: assignedFor,
  /** Whom the Owner had chosen before, or whose work was handed over. */
  fromAgentId: agentId.optional(),
  /** Work under way was saved, and goes on with this Agent (FR-810). */
  handedOver: z.boolean(),
  by: z.literal("owner"),
});
const issueAgentChoiceRemoved = event("issue.agent_choice_removed", {
  floorId,
  issue,
  /** Who was chosen: from now on the Manager chooses (FR-811). */
  agentId,
  stage: assignedFor,
  by: z.literal("owner"),
});

// What AI Office's copy of a Floor's issues saw change on GitHub (Issues
// page PRD, FR-797, FR-800).
const issueClosed = event("issue.closed", { floorId, issue, url: z.url() });
const issueReopened = event("issue.reopened", { floorId, issue, url: z.url() });
const repositoryIssuesChanged = event("repository.issues_changed", {
  floorId,
  /** How many issues were new, changed or gone. */
  changed: z.number().int().positive(),
});
const issueLabelChanged = event("issue.label_changed", {
  floorId,
  issue,
  /** The Agent that moved it; absent when AI Office itself did. */
  agentId: agentId.optional(),
  from: z.string().nullable(),
  to: z.string().nullable(),
});

// The Manager's watchdog (PRD FR-23): each decision it takes, which is
// also a comment on the issue, and each action refused as beyond its
// authority (merging, changing repository settings, raising a cap).
const managerDecision = event("manager.decision", {
  floorId,
  issue,
  /** The Floor's Manager. */
  agentId,
  action: z.enum(managerActions),
  trigger: z.enum(watchdogTriggers),
  /** The stage of the work it concerns, such as `needs-work`. */
  stage: z.string().min(1),
  /** The Agent whose work it took away, or paused. */
  fromAgentId: agentId.optional(),
  /** The Agent it gave the work to. */
  toAgentId: agentId.optional(),
  /** The stage it moved the issue to, such as `needs-human`. */
  to: z.string().min(1).optional(),
});
// Contractors (PRD FR-10, FR-24, ADR 0004): an Agent a Manager adds to its
// Floor for one Batch, at a desk of its own, and which leaves once no
// running Batch needs it, unless the Owner keeps it on the team. Its
// `agent.created` and `agent.removed` events come too.
const contractorAdded = event("contractor.added", {
  floorId,
  /** The Contractor. */
  agentId,
  name: z.string().min(1),
  /** Its Role: a library Role's id, or its one-off Role's. */
  role: z.string().min(1),
  /** Its Role's name, as people read it. */
  roleName: z.string().min(1),
  /** Whether its Role is a one-off the Manager wrote for its task. */
  oneOff: z.boolean(),
  kind: z.enum(contractorKinds),
  /** The Batch it was added for; absent for research. */
  batchId: z.number().int().positive().optional(),
  /** The Floor's Manager, who added it. */
  managerId: agentId,
});
/** The Owner kept a Contractor on the team: it is an ordinary Agent now. */
const contractorKept = event("contractor.kept", { floorId, agentId });
/** A Contractor left its Floor: its desk goes with it. */
const contractorLeft = event("contractor.left", {
  floorId,
  agentId,
  name: z.string().min(1),
  /** The Batch it was added for; absent for research. */
  batchId: z.number().int().positive().optional(),
});
// An issue the Manager filed for one of the Owner's chat requests (FR-24,
// ADR 0004), labelled `ai-office`, which only its Batch starts.
const managerIssueFiled = event("manager.issue_filed", {
  floorId,
  issue,
  /** The Floor's Manager. */
  agentId,
  title: z.string().min(1),
  url: z.string().min(1),
  /** The Owner's chat message it was filed for. */
  messageId: z.number().int().positive(),
});
// Batches (PRD FR-25): the Owner hands a Manager a Batch, whose Plan it
// drafts (each version of it), and whose work then starts.
const batchId = z.number().int().positive();
const batchIssues = z.array(issue).min(1).max(maxCommandIssues);
const batchPlanned = event("batch.planned", {
  floorId,
  batchId,
  /** The Plan's version: 1 for the Manager's first draft. */
  planVersion: z.number().int().positive(),
  /** The Floor's Manager. */
  agentId,
  draftedBy: z.enum(planDrafters),
  /** The Batch's issues, in the Plan's order. */
  issues: batchIssues,
  /** The version the Owner edited on the whiteboard, which this replans. */
  editedFrom: z.number().int().positive().optional(),
  /**
   * The Owner sent version `editedFrom` back with a note, which this
   * replans against (FR-188); absent for any other version.
   */
  changesRequested: z.literal(true).optional(),
  /**
   * The issues the Manager filed for that note (FR-188, §5 scenario 6):
   * those it split an issue into, or the note added; absent for none.
   * Labelled ai-office, they wait unworked until the version is approved.
   */
  filed: z.array(issue).min(1).max(maxCommandIssues).optional(),
  /**
   * The `/spec` Grilling Session whose issues the Batch was made for, as
   * they were filed (FR-115); absent for any other Batch, and on replans.
   */
  specSessionId: z.number().int().positive().optional(),
});
// A Plan Check (Proofs, Plan Checks and Sweeps PRD, FR-164 to FR-169):
// the Floor's required reviewers checked a Batch's Plan before its Kickoff,
// and the Manager revised it once, accepting or declining each finding.
// `unchecked` when no reviewer answered, so the Plan went ahead as drafted.
const planChecked = event("plan.checked", {
  floorId,
  batchId,
  /** The Floor's Manager. */
  agentId,
  /** The version of the Plan its Kickoff presents: the revision, if any. */
  planVersion: z.number().int().positive(),
  /** The reviewers asked, and how many answered in time. */
  reviewers: count,
  answered: count,
  findings: count,
  accepted: count,
  unchecked: z.boolean(),
});
// The Owner sends a Plan awaiting approval back from the whiteboard with a
// note (Steering work in flight PRD, FR-188): the Manager replans against
// it as the next version (`batch.planned`), which still awaits approval.
const planChangesRequested = event("plan.changes_requested", {
  floorId,
  batchId,
  /** The Floor's Manager, who replans. */
  agentId,
  /** The version sent back. */
  planVersion: z.number().int().positive(),
  /** The Owner's note, redacted. */
  note: z.string().min(1).max(maxPlanChangeRequestLength),
});
// The Owner approves a Batch's Plan on the whiteboard (FR-25.3), or by
// asking for its work in the Manager chat (ADR 0004, ADR 0012), or by
// confirming the tasks of the Spec whose issues it works (Guidelines,
// Specs and Hooks PRD, FR-115); its work then starts (`batch.started`).
const batchApproved = event("batch.approved", {
  floorId,
  batchId,
  /** The version of its Plan approved. */
  planVersion: z.number().int().positive(),
  /** The Floor's Manager, whose Plan it is. */
  agentId,
  /**
   * The Owner's chat message whose request (or `/goal`) stands as the
   * approval; absent when the Owner approved it on the whiteboard.
   */
  messageId: z.number().int().positive().optional(),
  /**
   * The `/spec` Grilling Session whose confirmed tasks stand as the
   * approval (FR-115); absent for any other Batch.
   */
  specSessionId: z.number().int().positive().optional(),
  /**
   * The summary the Owner read before **Start** on the Manager Screen,
   * which stands as the approval (ADR 0034), and the choice it was for;
   * absent for any other Batch.
   */
  start: z
    .object({
      choice: z.enum(startingChoices),
      summary: z.string().min(1).max(1000),
    })
    .optional(),
});
const batchStarted = event("batch.started", {
  floorId,
  batchId,
  /** The Floor's Manager. */
  agentId,
  /** The issues whose work started with it; the rest wait for others. */
  issues: z.array(issue).max(maxCommandIssues),
});
// The Kickoff (FR-25.2, FR-60): the Plan's assigned Agents gather in the
// meeting room, where the Manager presents the Plan; each acknowledges it
// once, "OK" or one concern; then they go back to their desks.
const batchKickoffStarted = event("batch.kickoff_started", {
  floorId,
  batchId,
  /** The version of the Plan presented. */
  planVersion: z.number().int().positive(),
  /** The Floor's Manager, who presents it. */
  agentId,
  /** The Agents the Plan assigns, who acknowledge it. */
  agentIds: z.array(agentId).max(maxCommandIssues),
});
const batchAcknowledged = event("batch.acknowledged", {
  floorId,
  batchId,
  planVersion: z.number().int().positive(),
  /** The Agent acknowledging. */
  agentId,
  response: z.enum(kickoffResponses),
  /** The concern, one line, for `concern`. */
  concern: z.string().min(1).max(maxKickoffConcernLength).optional(),
  by: z.enum(acknowledgers),
});
const batchKickoffEnded = event("batch.kickoff_ended", {
  floorId,
  batchId,
  /** The Floor's Manager. */
  agentId,
  /** How many Agents raised a concern. */
  concerns: count,
});
// The Wrap-up (FR-25.6, FR-60): every issue of the Batch is closed or
// blocked, and its results are presented, the Agents gathered again.
const batchFinished = event("batch.finished", {
  floorId,
  batchId,
  /** The Floor's Manager. */
  agentId,
  /** The Agents the Plan assigned, who gather for the Wrap-up. */
  agentIds: z.array(agentId).max(maxCommandIssues),
  /** The Batch's issues. */
  issues: batchIssues,
  merged: count,
  closed: count,
  blocked: count,
  notStarted: count,
  /** Tokens the Batch's issues used. */
  tokens: count,
});
// A Status update (FR-23a): the Floor gathers in the meeting room and each
// Agent says what it did on the last working day (or, hourly, in the last
// hour) and plans today. What they say is in the Manager chat; the event
// holds the days and who.
const statusUpdateGiven = event("status_update.given", {
  floorId,
  /** The Floor's Manager, who stands at the whiteboard. */
  agentId,
  /** The Floor's other Agents, who sit at the table and speak in turn. */
  agentIds: z.array(agentId).max(maxStatusUpdateAgents),
  /** The Owner's day it was given on, `YYYY-MM-DD`. */
  day: daySchema,
  /** The day it reports on; for an hourly one, the day it was given. */
  reportedDay: daySchema,
  trigger: z.enum(statusUpdateTriggers),
  /** Its message in the Manager chat. */
  messageId: z.number().int().positive(),
});
// Repository memory (PRD FR-53, FR-56): an Agent proposes entries in its
// Handoff, and the Floor's Manager curates them into a pull request. Every
// change to memory is in the Activity Feed.
const memoryProposed = event("memory.proposed", {
  floorId,
  agentId,
  issue,
  /** The entries proposed, each one line, redacted. */
  entries: z
    .array(z.string().min(1).max(maxMemoryEntryLength))
    .min(1)
    .max(maxMemoryProposals),
});
const memoryCurated = event("memory.curated", {
  floorId,
  /** The Floor's Manager. */
  agentId,
  reason: z.enum(memoryCurationReasons),
  /** The Batch that ended, for `batch`. */
  batchId: batchId.optional(),
  curatedBy: z.enum(memoryCurators),
  /** The entries the memory keeps, and how many came and went. */
  entries: z.number().int().min(0).max(maxMemoryEntries),
  added: count,
  removed: count,
  /** The proposals it took. */
  proposals: count,
  /** The pull request it opened or updated; none when nothing changed. */
  pullRequest: issue.optional(),
  url: z.url().optional(),
});
// Guidelines (Guidelines, Specs and Hooks PRD, FR-103, FR-111; ADR 0014):
// a version of one of a Floor's Guidelines the Owner approved, one waiting
// for the Owner's approval (Agents keep the last approved one meanwhile),
// and one the Owner dismissed. Each names the Guideline and its version by
// its content's hash, never its text.
const guidelineName = z.string().regex(guidelineNamePattern).max(255);
/** The SHA-256 of the version's whole file. */
const guidelineHash = z.string().regex(/^[0-9a-f]{64}$/);
const gitSha = z.string().regex(/^[0-9a-f]{40,64}$/);
const guidelineApproved = event("guideline.approved", {
  floorId,
  name: guidelineName,
  contentHash: guidelineHash,
  approval: z.enum(guidelineApprovals),
  /** The commit that last changed it; absent for the Floor admin's. */
  sha: gitSha.optional(),
  /** The Owner's pull request that merged it, for `owner_merge`. */
  pullRequest: issue.optional(),
  /** That pull request, or that commit, on GitHub. */
  url: z.url().optional(),
});
const guidelineAwaiting = event("guideline.awaiting", {
  floorId,
  name: guidelineName,
  contentHash: guidelineHash,
  /** The commit that last changed it, which the Owner neither merged nor pushed. */
  sha: gitSha.optional(),
  /** That commit on GitHub. */
  url: z.url().optional(),
});
const guidelineDismissed = event("guideline.dismissed", {
  floorId,
  name: guidelineName,
  contentHash: guidelineHash,
});
// An Agent proposed a new or changed Guideline in its Handoff or QA report
// (FR-110, FR-111). It waits for the Owner, who may open it as a pull
// request; no model accepts one, and no Agent gets it until the Owner
// merges it. Named by its content's hash, never its text.
const guidelineProposed = event("guideline.proposed", {
  floorId,
  /** The Agent that proposed it. */
  agentId,
  /** The issue whose Handoff, or QA report, proposed it. */
  issue,
  name: guidelineName,
  contentHash: guidelineHash,
  /** Whether it is a new Guideline: none of that name was approved. */
  new: z.boolean(),
  /** How many Corrections the weekly run proposed it for, if it did. */
  corrections: count.optional(),
});
// The Manager's weekly run over a Floor's Corrections (Learning from
// corrections PRD, FR-223 to FR-229): what it read and how many Guidelines it
// proposed, each a `guideline.proposed` too; that it was skipped; or that it
// failed. No Correction's words are in them.
const correctionRunId = z.number().int().positive();
const correctionsRunFinished = event("corrections.run_finished", {
  floorId,
  runId: correctionRunId,
  corrections: count,
  proposals: count,
  tokens: count,
});
const correctionsRunSkipped = event("corrections.run_skipped", {
  floorId,
  runId: correctionRunId,
  reason: z.enum(correctionRunSkipReasons),
});
const correctionsRunFailed = event("corrections.run_failed", {
  floorId,
  runId: correctionRunId,
  reason: z.string().min(1).max(500),
  tokens: count,
});
// Skill Proposals (their PRD, FR-765): what the weekly run's second part
// read and whether it proposed a Skill; that it was skipped, or failed; and
// each proposal, by the Skill's name and never its text, until the Owner
// opened it as a pull request or rejected it.
const proposedSkillName = z.string().min(1).max(64);
const skillProposalRunFinished = event("skill_proposal.run_finished", {
  floorId,
  runId: correctionRunId,
  /** How many merged issues it read. */
  issues: count,
  proposed: z.boolean(),
  /** How many Skills that repeat were dropped by its checks (FR-761). */
  dropped: count,
  tokens: count,
});
const skillProposalRunSkipped = event("skill_proposal.run_skipped", {
  floorId,
  runId: correctionRunId,
  reason: z.enum(skillProposalSkipReasons),
});
const skillProposalRunFailed = event("skill_proposal.run_failed", {
  floorId,
  runId: correctionRunId,
  reason: z.string().min(1).max(500),
  tokens: count,
});
const skillProposed = event("skill_proposal.proposed", {
  floorId,
  /** The Manager. */
  agentId,
  name: proposedSkillName,
  /** Whether it is a new Skill, rather than a change to one. */
  new: z.boolean(),
  /** The merged issues it came from. */
  issues: z.array(issue).min(1).max(100),
});
const skillProposalOpened = event("skill_proposal.opened", {
  floorId,
  name: proposedSkillName,
  pullRequest: issue,
  url: z.url(),
});
const skillProposalRejected = event("skill_proposal.rejected", {
  floorId,
  name: proposedSkillName,
  issues: z.array(issue).min(1).max(100),
});
// The Request Inbox (Request inbox PRD, FR-359): an issue somebody else
// opened (`from`) adopted as a new one in the Owner's words, and those the
// Owner dismissed. Numbers only: none of the originals' text.
const requestAdopted = event("request.adopted", {
  floorId,
  /** The new issue. */
  issue,
  url: z.url(),
  from: issue,
  /** Whether the reporter was told; null when the Owner chose not to. */
  reporterTold: z.boolean().nullable(),
});
const requestDismissed = event("request.dismissed", {
  floorId,
  issues: z.array(issue).min(1).max(maxDismissedRequests),
});
// Reviewer Trials (Reviewer trials PRD, FR-379): one started, and ended with
// how many of its pull requests every Model reviewed.
const trialId = z.number().int().positive();
const reviewerTrialStarted = event("reviewer_trial.started", {
  floorId,
  trialId,
  models: z.array(z.string()).min(1),
  knownBugs: count,
  pullRequests: count,
  tokenLimit: count,
});
const reviewerTrialEnded = event("reviewer_trial.ended", {
  floorId,
  trialId,
  status: z.enum(reviewerTrialStatuses).exclude(["running"]),
  /** The pull requests its results are of. */
  compared: count,
  pullRequests: count,
  tokens: count,
  /** Why it failed; empty otherwise. */
  reason: z.string().max(300),
});
// Coder Trials (Coder Trials PRD, FR-476).
const coderTrialStarted = event("coder_trial.started", {
  floorId,
  trialId,
  agentId: z.string(),
  models: z.array(z.string()).min(2),
  issues: count,
  tokenLimit: count,
});
const coderTrialEnded = event("coder_trial.ended", {
  floorId,
  trialId,
  status: z.enum(coderTrialStatuses).exclude(["running"]),
  /** The issues its results are of. */
  compared: count,
  issues: count,
  tokens: count,
  reason: z.string().max(300),
});
// The Bottleneck Report (its own PRD, FR-625): a week's written, with what it
// suggests and how an earlier suggestion turned out, and one applied.
const reportId = z.number().int().positive();
const bottleneckReportWritten = event("bottleneck_report.written", {
  floorId,
  reportId,
  /** The Monday the week began on. */
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The issues finished in it. */
  issues: count,
  suggestion: z.enum(bottleneckSuggestionKinds).nullable(),
  /** How an applied suggestion turned out, when this report judged one. */
  judged: z.enum(bottleneckOutcomes).nullable(),
});
// Model Recommendations (their own PRD, FR-615): one the Owner approved.
const modelRecommendationApproved = event("model_recommendation.approved", {
  floorId,
  agentId: z.string(),
  size: z.enum(issueSizes),
  /** Today's Model for that Size, and the one approved. */
  from: z.string(),
  to: z.string(),
  /** What was expected: merged rate in points, and the saving in percent. */
  points: z.number(),
  percentCheaper: z.number(),
});
const bottleneckReportApplied = event("bottleneck_report.applied", {
  floorId,
  reportId,
  /** What was changed, as a sentence. */
  change: z.string().min(1).max(500),
});
// Competing Attempts (its PRD, FR-647): an issue several Models began to
// try, the attempt that carries on, and an issue worked once because a cap
// left too little for them all. `reason` is a Model's words, redacted.
const competingAttemptsStarted = event("competing_attempts.started", {
  floorId,
  agentId,
  issue,
  models: z.array(z.string()).min(1),
});
const competingAttemptsChosen = event("competing_attempts.chosen", {
  floorId,
  agentId,
  issue,
  letter: z.enum(attemptLetters),
  model: z.string(),
  attempts: count,
  by: z.enum(chosenByKinds),
  reason: z.string().max(500),
  /** What the attempts and the choosing used together. */
  tokens: count,
});
const competingAttemptsWorkedOnce = event("competing_attempts.worked_once", {
  floorId,
  agentId,
  issue,
  attempts: count,
  reason: z.enum(workedOnceReasons),
});
// Security Alerts (Security alerts PRD, FR-351): an issue filed for them,
// more added to one, one whose alerts have all closed on GitHub (and
// whether AI Office closed it too), and alerts that could not be read.
// `subject` is the package, or the rule and file: untrusted, redacted.
const securityAlertSubject = z.string().max(300);
const securityAlertFiled = event("security_alert.filed", {
  floorId,
  issue,
  url: z.url(),
  severity: z.enum(alertSeverities),
  subject: securityAlertSubject,
  alerts: count,
});
const securityAlertAdded = event("security_alert.added", {
  floorId,
  issue,
  url: z.url(),
  severity: z.enum(alertSeverities),
  subject: securityAlertSubject,
  alerts: count,
});
const securityAlertSettled = event("security_alert.settled", {
  floorId,
  issue,
  url: z.url(),
  subject: securityAlertSubject,
  closed: z.boolean(),
});
const securityAlertReadFailed = event("security_alert.read_failed", {
  floorId,
  kind: z.enum(alertKinds),
  reason: z.string().min(1).max(500),
});
// Dependency Upkeep (Dependency Upkeep PRD, FR-660): a week's upgrades
// filed as an issue, a week with none, one not run as an earlier one is
// still open, and one that failed.
const dependencyUpkeepFiled = event("dependency_upkeep.filed", {
  floorId,
  issue,
  url: z.url(),
  upgrades: count,
  leftOut: count,
  majors: count,
});
const dependencyUpkeepNothing = event("dependency_upkeep.nothing_to_do", {
  floorId,
  leftOut: count,
  majors: count,
});
const dependencyUpkeepSkipped = event("dependency_upkeep.skipped", {
  floorId,
  /** The earlier one's, still open. */
  issue,
});
const dependencyUpkeepFailed = event("dependency_upkeep.failed", {
  floorId,
  reason: z.string().min(1).max(500),
});
// Migration Campaigns (Migration Campaigns PRD, FR-673): each one started,
// its sample merged by the Owner, each group begun and ended, and it
// paused, resumed, stopped as two groups in a row failed, or ended.
const campaignId = z.number().int().positive();
const campaignName = z.string().min(1).max(100);
const campaignStarted = event("campaign.started", {
  floorId,
  campaignId,
  name: campaignName,
  /** The files to change, without those the Owner left out. */
  places: count,
});
const campaignSampleApproved = event("campaign.sample_approved", {
  floorId,
  campaignId,
  name: campaignName,
  issue,
  pullRequest: z.number().int().positive(),
});
const campaignGroupStarted = event("campaign.group_started", {
  floorId,
  campaignId,
  name: campaignName,
  issue,
  url: z.url(),
  group: z.number().int().positive(),
  sample: z.boolean(),
  files: count,
});
const campaignGroupEnded = event("campaign.group_ended", {
  floorId,
  campaignId,
  name: campaignName,
  issue,
  group: z.number().int().positive(),
  outcome: z.enum(["merged", "failed"]),
  /** Why it failed; empty otherwise. */
  reason: z.string().max(300),
});
const campaignPaused = event("campaign.paused", {
  floorId,
  campaignId,
  name: campaignName,
});
const campaignResumed = event("campaign.resumed", {
  floorId,
  campaignId,
  name: campaignName,
});
const campaignStopped = event("campaign.stopped", {
  floorId,
  campaignId,
  name: campaignName,
  reason: z.string().max(300),
});
const campaignEnded = event("campaign.ended", {
  floorId,
  campaignId,
  name: campaignName,
  /** `finished` with nothing left; `ended` by the Owner. */
  outcome: z.enum(["finished", "ended"]),
  done: count,
  left: count,
});
// A task's Guidelines were longer together than the characters a prompt
// carries (FR-108): those left out are named, never quoted.
const guidelineOverBudget = event("guideline.over_budget", {
  floorId,
  /** The work, the designer's, or the Manager's triage, Plan or chat. */
  task: z.enum(guidelineTasks),
  /** The Agent the task is for. */
  agentId: agentId.optional(),
  /** The issue it is for, when it is for one. */
  issue: issue.optional(),
  /** The most characters of Guidelines its prompt carries. */
  budget: count,
  /** How many characters the Guidelines it was to follow had together. */
  characters: count,
  /** The Guidelines left out, largest first. */
  leftOut: z.array(guidelineName).min(1),
});
// Hooks (Guidelines, Specs and Hooks PRD, FR-118 to FR-121; ADR 0016): the
// Owner's own rules on a Floor, each having an Agent run a Skill when a
// chosen event happens. Every change and every run is an event; each
// names the Hook by its id and its name as it was then, never what its
// Skill or the Agent's answer said.
const hookId = z.number().int().positive();
const hookName = z.string().min(1).max(60);
const hookRunShape = {
  floorId,
  hookId,
  name: hookName,
  trigger: z.enum(hookTriggers),
  /** The issue the event was about, if one. */
  issue: issue.optional(),
  /** The pull request the event was about, if one. */
  pullRequest: issue.optional(),
};
/** The Owner added a Hook in the Floor admin, or by importing configuration. */
const hookAdded = event("hook.added", {
  floorId,
  hookId,
  name: hookName,
  trigger: z.enum(hookTriggers),
});
/**
 * A Hook changed: by the Owner, or turned off by its own failed runs
 * (`failures`, FR-120). `enabled` is whether it is on now.
 */
const hookChanged = event("hook.changed", {
  floorId,
  hookId,
  name: hookName,
  /** Which of its fields changed, such as `enabled` or `filePatterns`. */
  fields: z.array(z.string().min(1).max(40)).min(1).max(20),
  by: z.enum(["owner", "failures"]),
  enabled: z.boolean(),
});
const hookRemoved = event("hook.removed", { floorId, hookId, name: hookName });
/** An Agent started a Hook's run: the Skill it follows. */
const hookRunStarted = event("hook.run_started", {
  ...hookRunShape,
  runId: z.number().int().positive(),
  /** The Agent running it; absent when none could be found to. */
  agentId: agentId.optional(),
  skillName: z.string().min(1).max(64),
});
/**
 * A Hook's run ended. A failed one raises an info Notice; the
 * `hookFailuresToTurnOff`th in a row turns the Hook off (`turnedOff`).
 */
const hookRunFinished = event("hook.run_finished", {
  ...hookRunShape,
  runId: z.number().int().positive(),
  agentId: agentId.optional(),
  outcome: z.enum(["succeeded", "failed"]),
  /** Why it failed, for a failed run. */
  error: z.string().min(1).max(500).optional(),
  /** Its failed runs in a row, this one included; 0 after a success. */
  failures: count,
  turnedOff: z.boolean(),
  /** The comment the GitHub App posted its answer as, if one. */
  url: z.url().optional(),
});
/**
 * An event matched a Hook that did not run for it (FR-120): it had made
 * its runs for the hour, or a run of it was going on the same issue or
 * pull request.
 */
const hookRunSkipped = event("hook.run_skipped", {
  ...hookRunShape,
  reason: z.enum(hookSkipReasons),
});
// Recurring Goals (Scorecards PRD, FR-136 to FR-141; ADR 0018): each one
// the Owner adds, changes or deletes, each turned off by its own failed
// runs, and each run: started, skipped (and why), planned (it filed issues
// and proposed a Plan, which waits for the Owner) or failed.
const recurringGoalId = z.number().int().positive();
const recurringGoalName = z.string().min(1).max(100);
const recurringGoalAdded = event("recurring_goal.added", {
  floorId,
  recurringGoalId,
  name: recurringGoalName,
  frequency: z.enum(recurringGoalFrequencies),
});
const recurringGoalChanged = event("recurring_goal.changed", {
  floorId,
  recurringGoalId,
  name: recurringGoalName,
  /** Which of its fields changed, such as `enabled` or `schedule`. */
  fields: z.array(z.string().min(1).max(40)).min(1).max(10),
  by: z.enum(["owner", "failures"]),
  enabled: z.boolean(),
});
const recurringGoalRemoved = event("recurring_goal.removed", {
  floorId,
  recurringGoalId,
  name: recurringGoalName,
});
const recurringGoalRunShape = {
  floorId,
  recurringGoalId,
  name: recurringGoalName,
  runId: z.number().int().positive(),
};
/** A run started, on its schedule or by the Owner's Run now. */
const recurringGoalRunStarted = event("recurring_goal.run_started", {
  ...recurringGoalRunShape,
  by: z.enum(["schedule", "owner"]),
});
const recurringGoalRunSkipped = event("recurring_goal.run_skipped", {
  ...recurringGoalRunShape,
  reason: z.enum(recurringGoalSkipReasons),
});
/** A run filed its issues and proposed a Plan, which waits for the Owner. */
const recurringGoalRunFinished = event("recurring_goal.run_finished", {
  ...recurringGoalRunShape,
  /** The Batch whose Plan it proposed; null for a Sweep's run (FR-148). */
  batchId: z.number().int().positive().nullable(),
  issues: z.array(issue).max(maxCommandIssues),
  tokens: count,
});
/**
 * A run failed: an info Notice says why, and the
 * `recurringGoalFailuresToTurnOff`th in a row turns it off (`turnedOff`).
 */
const recurringGoalRunFailed = event("recurring_goal.run_failed", {
  ...recurringGoalRunShape,
  reason: z.string().min(1).max(500),
  failures: count,
  turnedOff: z.boolean(),
  tokens: count,
});
// Sweeps (Proofs, Plan Checks and Sweeps PRD, FR-145 to FR-148): each run
// of one, by the Owner in the Manager chat or by a Recurring Goal, with the
// issues it filed (labelled `sweep:<name>`, in no Batch) and how many it
// did not file again because an open issue of its label has that title.
const sweepRan = event("sweep.ran", {
  floorId,
  sweep: z.enum(sweepSkillNames),
  by: z.enum(sweepRunners),
  outcome: z.enum(sweepOutcomes),
  filed: z.array(issue).max(maxSweepIssues),
  notFiledAgain: count,
  /** Why it failed, for a failed run. */
  reason: z.string().min(1).max(500).optional(),
  /** The Recurring Goal that ran it, when one did. */
  recurringGoalId: recurringGoalId.optional(),
});
// Office-wide and Role memory (PRD FR-54, FR-55, FR-56): the Owner edits
// the office-wide memory; Agents propose Role memory in their Handoffs, the
// Floor's Manager recommends or rejects each entry, and only the Owner
// accepts one (ADR 0005), or rejects it. Every
// change is in the Activity Feed. The office-wide memory's text stays in
// the office admin: its event counts what changed.
const memoryOfficeChanged = event("memory.office_changed", {
  /** Lines added and removed, compared line by line. */
  added: count,
  removed: count,
  /** How long it is now. */
  characters: z.number().int().min(0).max(maxOfficeMemoryLength),
});
const roleMemoryEntry = z.string().min(1).max(maxMemoryEntryLength);
const memoryRoleProposed = event("memory.role_proposed", {
  floorId,
  agentId,
  issue,
  role: roleIdSchema,
  /** The entries kept for a decision, each one line. */
  entries: z.array(roleMemoryEntry).max(maxMemoryProposals),
  /** How many were refused for looking like a credential. */
  refused: z.number().int().min(0).max(maxMemoryProposals),
});
const memoryRoleChanged = event("memory.role_changed", {
  floorId,
  role: roleIdSchema,
  entryId: z.number().int().positive(),
  text: roleMemoryEntry,
  /**
   * `recommended`: the Manager recommends it to the Owner, who alone
   * accepts (ADR 0005); `removed`: the Owner took an accepted entry out.
   */
  change: z.enum(["recommended", "accepted", "rejected", "removed"]),
  by: z.enum(roleMemoryDeciders),
  /** The Floor's Manager, when it decided. */
  agentId: agentId.optional(),
  reason: z.string().min(1).max(maxRoleMemoryReasonLength).optional(),
});
const managerActionRefused = event("manager.action_refused", {
  floorId,
  issue: issue.optional(),
  /** The Floor's Manager. */
  agentId,
  /** What it was asked to do, such as `merge` or `raise_cap`. */
  action: z.string().min(1).max(100),
});

// Sandboxes (PRD FR-19)
const sandboxStarted = event("sandbox.started", {
  floorId,
  agentId,
  issue,
  sandboxId: z.string().min(1),
  branch: z.string().min(1),
});
const sandboxStopped = event("sandbox.stopped", {
  floorId,
  agentId,
  issue,
  sandboxId: z.string().min(1),
  /**
   * `fresh_start`: ended for a Fresh Start, a new session following;
   * `handed_over`: ended for the Owner to give the work to another Agent.
   */
  outcome: z.enum([
    "finished",
    "failed",
    "cancelled",
    "timed_out",
    "handed_over",
    "fresh_start",
  ]),
  exitCode: z.number().int().nullable(),
});

// A Grilling Session's course (PRD FR-78, FR-82, FR-83), as the Manager
// chat keeps it: started, paused, resumed, a round asked, answers or
// decisions settled within a round, and ended. The Office shows the
// Manager in the meeting room while one runs, with the round and the
// decisions on the whiteboard behind it. They hold counts, never a
// question, an answer or a decision.
export const grillingSessionChanges = [
  "started",
  "paused",
  "resumed",
  "round",
  "settled",
  "ended",
] as const;
export type GrillingSessionChange = (typeof grillingSessionChanges)[number];
const grillingSessionChanged = event("grilling.session_changed", {
  floorId,
  /** The Floor's Manager, who runs the session. */
  agentId,
  sessionId: z.number().int().positive(),
  change: z.enum(grillingSessionChanges),
  /** The session's status once changed. */
  status: z.enum(grillingSessionStatuses),
  /** The latest round asked; 0 before the first. */
  round: count,
  /** The questions of that round still open. */
  openQuestions: count,
  /** The decisions settled so far. */
  decisions: count,
});
// A Grilling Session's fact-finding (PRD FR-79): the Manager, or an Agent
// it delegates to, reads the Floor's code, docs and issues in a read-only
// sandbox to answer one of the Manager's own questions, for no issue.
// Nothing from it is pushed, and its clone is deleted.
const grillingFactFindingStarted = event("grilling.fact_finding_started", {
  floorId,
  /** The Agent sent to find the fact: the Manager, or one it delegated to. */
  agentId,
  sessionId: z.number().int().positive(),
  sandboxId: z.string().min(1),
});
const grillingFactFindingStopped = event("grilling.fact_finding_stopped", {
  floorId,
  agentId,
  sessionId: z.number().int().positive(),
  sandboxId: z.string().min(1),
  /** `found`: it answered; `unanswered`: it finished without an answer. */
  outcome: z.enum(["found", "unanswered", "failed", "cancelled", "timed_out"]),
});
// A Grilling Session's documents (PRD FR-80): as decisions settle, AI
// Office, as the GitHub App, commits the PRD, ADRs, glossary and process
// docs on the session's own branch; when the session ends it opens one
// pull request with all of them. They hold no document text.
const grillingDocumentsWritten = event("grilling.documents_written", {
  floorId,
  /** The Floor's Manager, whose commit it is. */
  agentId,
  sessionId: z.number().int().positive(),
  /** Such as `ai-office/grilling-3`. */
  branch: z.string().min(1),
  /** The commit the branch now points at. */
  sha: z.string().regex(/^[0-9a-f]{40,64}$/),
  /** How many files it changed. */
  files: count,
});
const grillingPullRequestOpened = event("grilling.pull_request_opened", {
  floorId,
  agentId,
  sessionId: z.number().int().positive(),
  branch: z.string().min(1),
  pullRequest: issue,
  url: z.url(),
});
// A Grilling Session's issues (PRD FR-81): the GitHub App filed one of the
// issues the Owner approved, labelled `ai-office`, after those it is
// blocked by.
const grillingIssueFiled = event("grilling.issue_filed", {
  floorId,
  /** The Floor's Manager, who drafted it. */
  agentId,
  sessionId: z.number().int().positive(),
  issue,
  title: z.string(),
  url: z.url(),
  /** The issues filed before it that it is blocked by. */
  blockedBy: z.array(issue),
});

// What the Agent in a sandbox says and does, streamed live (PRD FR-58: the
// monitor shows its terminal output and tool calls).
const sandboxShape = {
  floorId,
  agentId,
  issue,
  sandboxId: z.string().min(1),
};
const sandboxText = event("sandbox.text", {
  ...sandboxShape,
  text: z.string().max(maxStreamText),
});
const sandboxToolCall = event("sandbox.tool_call", {
  ...sandboxShape,
  /** The tool, such as `Bash`. */
  name: z.string().min(1),
  /** Its main argument, such as the command, cut to fit. */
  args: z.string().max(maxStreamText),
});

/**
 * A file the Agent changed (PRD FR-58: the monitor shows its diffs), as
 * the change's lines: `-` for each removed, `+` for each added, and `@@`
 * between separate changes to the file.
 */
const sandboxDiff = event("sandbox.diff", {
  ...sandboxShape,
  /** The file, as the agent tool named it. */
  path: z.string().min(1).max(1000),
  diff: z.string().max(maxStreamText),
  /** How many lines were added and removed, counting any cut from `diff`. */
  added: count,
  removed: count,
});

// Branches and pull requests (PRD FR-19, FR-21, FR-52): AI Office pushes
// each issue's branch and opens its pull request, as the GitHub App.
/** What GitHub tells AI Office of a Floor's repository by webhook. */
export const repositoryChanges = [
  "push",
  "pull_request",
  "check_run",
  "check_suite",
] as const;
/**
 * GitHub sent a webhook (FR-8) saying a Floor's repository changed: a
 * push, a pull request, a check run or a check suite. It says only when
 * to look again, as every webhook does; nothing of its payload is kept.
 */
const repositoryChanged = event("repository.changed", {
  floorId,
  change: z.enum(repositoryChanges),
});
const branchPushed = event("branch.pushed", {
  floorId,
  agentId,
  issue,
  /** Such as `ai-office/4-add-a-basket`. */
  branch: z.string().min(1),
  /** The commit the branch now points at. */
  sha: z.string().regex(/^[0-9a-f]{40,64}$/),
  /** How many new commits it carries. */
  commits: count,
  /**
   * Before review, what rebasing it onto the default branch as GitHub had
   * it did (FR-25.5): nothing to do, rebased, or given up on conflicts.
   */
  rebase: z
    .object({
      outcome: z.enum(["up_to_date", "rebased", "conflict"]),
      /** The default branch, such as `main`. */
      onto: z.string().min(1),
      /** The default branch's commit it was compared with. */
      base: z.string().regex(/^[0-9a-f]{40,64}$/),
      /** The files that conflicted, for a conflict. */
      files: z.array(z.string().min(1).max(1000)).max(100).optional(),
    })
    .optional(),
});
// A push refused (Steering work in flight PRD, FR-193, FR-195; ADR 0023):
// the branch held the value of one of the Floor's Secrets, so nothing was
// pushed and the issue went to the Owner at `needs-human`. It names each
// secret and the file it was in (null: a commit's message), never a value.
const pushRefusedSecret = event("push.refused_secret", {
  floorId,
  agentId,
  issue,
  branch: z.string().min(1),
  found: z
    .array(
      z.object({
        name: z.string().min(1).max(128),
        file: z.string().min(1).max(1000).nullable(),
      }),
    )
    .min(1)
    .max(100),
});
const pullRequestOpened = event("pull_request.opened", {
  floorId,
  agentId,
  issue,
  pullRequest: issue,
  url: z.url(),
  branch: z.string().min(1),
});
// An Owner Comment (Steering work in flight PRD, FR-187; ADR 0022): the
// Owner wrote `@ai-office …` on a Floor's issue or its pull request, and AI
// Office acted on it, reacting 👀 on GitHub. It names the issue, what was
// done, and the comment's first characters as created, redacted.
const ownerComment = event("owner.comment", {
  floorId,
  issue,
  /** The pull request it was written on, when it was on one. */
  pullRequest: issue.optional(),
  kind: z.enum(ownerCommentKinds),
  /** GitHub's id for it, within its kind. */
  commentId: z.number().int().positive(),
  action: z.enum(ownerCommentActions),
  text: z.string().max(maxOwnerCommentEventText),
  url: z.url(),
  /** An inline review comment's file and line. */
  path: z.string().min(1).max(1000).optional(),
  line: z.number().int().positive().optional(),
});
// The Merge Policy (PRD FR-29, FR-49): the GitHub App merges a pull
// request, automatically as the Floor's Merge Policy lets it (`app`), or
// as the Owner approved it from its Notice (`owner`).
const pullRequestMerged = event("pull_request.merged", {
  floorId,
  issue,
  pullRequest: issue,
  url: z.url(),
  /** The merge commit. */
  sha: z.string().regex(/^[0-9a-f]{40,64}$/),
  by: z.enum(["app", "owner"]),
});
// Deployments (their PRD, FR-448): the Owner approved one for production, or
// a rollback; one started; and how one ended. The run's logs are linked,
// never copied.
const deployment = {
  floorId,
  deploymentId: z.string().min(1).max(100),
  environment: z.enum(environmentKinds),
  /** What the Owner calls the Environment. */
  name: z.string().min(1).max(100),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  rollback: z.boolean(),
};
const deploymentApproved = event("deployment.approved", deployment);
const deploymentStarted = event("deployment.started", {
  ...deployment,
  pullRequests: count,
});
const deploymentEnded = event("deployment.ended", {
  ...deployment,
  state: z.enum(endedDeploymentStates),
  pullRequests: count,
  /** Its run on GitHub; absent when none was found. */
  url: z.url().optional(),
});
// Production Watch (its PRD, FR-462): an error filed as an issue, its issue
// closed or told that Sentry has it resolved, the day's limit reached, a
// reading that failed three times in a row, and the Owner's word on the
// pull request that caused one. The error's own message is in none.
const productionError = {
  floorId,
  issue,
  url: z.url(),
};
const productionErrorFiled = event("production_error.filed", {
  ...productionError,
  occurrences: count,
  /** Whether it came back after its last issue was closed. */
  returned: z.boolean(),
});
const productionErrorSettled = event("production_error.settled", {
  ...productionError,
  closed: z.boolean(),
});
const productionErrorCause = event("production_error.cause_confirmed", {
  ...productionError,
  /** Null when the Owner took it back. */
  pullRequest: issue.nullable(),
});
const productionWatchLimit = event("production_watch.limit_reached", {
  floorId,
  limit: count,
  waiting: count,
});
const productionWatchFailed = event("production_watch.read_failed", {
  floorId,
  reason: z.string().min(1).max(500),
});
// Staged Rollouts (their PRD, FR-517): one started, a suggestion with its
// figures, a flag changed as the Owner chose, and one finished with the
// issue that takes the flag out of the code.
const rolloutFlag = z.string().min(1).max(100);
const rolloutStarted = event("rollout.started", {
  floorId,
  flag: rolloutFlag,
  issue: issue.optional(),
});
const rolloutSuggested = event("rollout.suggested", {
  floorId,
  flag: rolloutFlag,
  verdict: z.enum(["widen", "turn_off", "too_few"]),
  percent: count,
  before: count,
  since: count,
});
const rolloutChanged = event("rollout.changed", {
  floorId,
  flag: rolloutFlag,
  from: count,
  to: count,
});
const rolloutFinished = event("rollout.finished", {
  floorId,
  flag: rolloutFlag,
  issue,
  url: z.url(),
});
// Outcome Checks (their PRD, FR-524): the days began to count, the Owner was
// asked for the figures, and the result, which says nothing of the cause.
const outcomeSpec = z.string().min(1).max(200);
const outcomeCounting = event("outcome.counting", {
  floorId,
  spec: outcomeSpec,
  dueAt: z.iso.datetime({ offset: true }),
});
const outcomeAsked = event("outcome.asked", { floorId, spec: outcomeSpec });
const outcomeResult = event("outcome.result", {
  floorId,
  spec: outcomeSpec,
  result: z.enum(outcomeResults),
  /** The figures, in words. */
  figures: z.string().max(300),
});
/**
 * The Owner approved a release, and it is on GitHub (Releases PRD, FR-393):
 * its tag, the commit tagged, and how many pull requests it covers.
 */
const releasePublished = event("release.published", {
  floorId,
  tag: z.string().min(1).max(100),
  url: z.url(),
  sha: z.string().regex(/^[0-9a-f]{40,64}$/),
  pullRequests: count,
  /** The Owner released it though a check had failed or was running. */
  anyway: z.boolean(),
});
/**
 * The Floor's own rules kept a pull request from being merged
 * automatically (Scorecards PRD, FR-123, FR-125): it changes an
 * Owner-only Path, or more lines than the Floor's limit. It goes to the
 * Owner, as its Notice says.
 */
const pullRequestHeldBack = event("pull_request.held_back", {
  floorId,
  issue,
  pullRequest: issue,
  url: z.url(),
  /** Which of the Floor's rules held it back. */
  rules: z.array(z.enum(["owner_only_path", "changed_lines"])).min(1),
  /** The first changed file an Owner-only Path matched, and that glob. */
  path: z.string().min(1).max(1000).optional(),
  pattern: z.string().min(1).max(255).optional(),
  /** The lines it changes, and the Floor's limit, when over it. */
  lines: count.optional(),
  limit: z.number().int().positive().optional(),
});

// Merge Watch (its own PRD, FR-214): how the default branch stands after
// what merged or was pushed to it. A Suspect is a pull request, by its
// number, or a direct push, by its commit.
const watchedSha = z.string().regex(/^[0-9a-f]{40,64}$/);
const checkName = z.string().min(1).max(300);
/** A check that passed before now fails, or another one does (FR-203). */
const mergeWatchBroken = event("merge_watch.broken", {
  floorId,
  branch: z.string().min(1),
  /** The commit the first of the checks failed on. */
  sha: watchedSha,
  url: z.url(),
  checks: z.array(checkName).min(1).max(50),
  /** The most likely cause first (FR-210). */
  suspects: z
    .array(
      z.strictObject({
        pullRequest: issue.optional(),
        sha: watchedSha,
        url: z.url(),
      }),
    )
    .max(50),
});
/** A failed check is re-run, once (FR-204). */
const mergeWatchCheckRerun = event("merge_watch.check_rerun", {
  floorId,
  sha: watchedSha,
  check: checkName,
  /** The run that failed. */
  url: z.url(),
});
/** How the re-run ended: a pass makes the first failure a flaky one. */
const mergeWatchRerunFinished = event("merge_watch.rerun_finished", {
  floorId,
  sha: watchedSha,
  check: checkName,
  url: z.url(),
  result: z.enum(["passed", "failed"]),
});
/** A pull request the gate let merge waits for the branch (FR-207). */
const mergeWatchMergeHeld = event("merge_watch.merge_held", {
  floorId,
  issue,
  pullRequest: issue,
  url: z.url(),
  checks: z.array(checkName).min(1).max(50),
});
/** The GitHub App opened a pull request reverting the Suspect (FR-211). */
const mergeWatchRevertOpened = event("merge_watch.revert_opened", {
  floorId,
  pullRequest: issue,
  url: z.url(),
  /** The pull request it reverts. */
  reverts: issue,
});
/** What the Owner chose for the break (FR-212). */
const mergeWatchChosen = event("merge_watch.chosen", {
  floorId,
  choice: z.enum(mergeWatchChoices),
  /** The revert merged or closed, when there was one. */
  pullRequest: issue.optional(),
  /** The issue filed for the coder. */
  issue: issue.optional(),
});
/** Every check that broke the branch passes on its head (FR-205). */
const mergeWatchGreen = event("merge_watch.green", {
  floorId,
  branch: z.string().min(1),
  sha: watchedSha,
});

// A Joint Batch (its own PRD, FR-323 to FR-336): published on each of its
// Floors, so every whiteboard that shows it follows.
const jointBatchChanged = event("joint_batch.changed", {
  floorId,
  jointBatchId: z.number().int().positive(),
  /** The Floor its Goal was typed on. */
  leadFloorId: floorId,
  change: z.enum(jointBatchChanges),
  /** The version of its Plan this is about, once it has one. */
  planVersion: z.number().int().positive().optional(),
});

// Reviews (PRD FR-20, FR-27): a reviewer Agent's verdict, posted on the
// pull request by the GitHub App.
const reviewPosted = event("review.posted", {
  floorId,
  agentId,
  issue,
  pullRequest: issue,
  /** The round of the Review Loop, from 1. */
  round: z.number().int().positive(),
  verdict: z.enum(reviewVerdicts),
  /** How many of its comments are blocking, and how many nits. */
  blocking: count,
  nits: count,
  /** The review on GitHub. */
  url: z.url(),
});

/** The most names a `review.dependent_code` event lists. */
export const maxDependentCodeEventNames = 50;
// Dependent Code (PRD FR-201): a review round's one search for lines
// elsewhere in the repository that use a name its pull request changes or
// removes. It never holds the lines themselves.
const reviewDependentCode = event("review.dependent_code", {
  floorId,
  issue,
  pullRequest: issue,
  /** The round of the Review Loop, from 1. */
  round: z.number().int().positive(),
  outcome: z.enum(["searched", "failed", "timed_out"]),
  /** The names searched for: the first of them, and how many in all. */
  names: z.array(z.string().max(200)).max(maxDependentCodeEventNames),
  namesTotal: count,
  /** The matches found, and the most of them any reviewer was shown. */
  matches: count,
  shown: count,
  durationMs: count,
  /** Why it failed or ran out of time. */
  reason: z.string().max(500).optional(),
});

// Proofs (Proofs, Plan Checks and Sweeps PRD, FR-152 to FR-159; ADR
// 0021): each Command or Test Proof a blocking comment carried, run on a
// throwaway copy of the pull request's head in the coder's sandbox, with
// its command and the first 4,000 characters of its output, masked where
// it looks like a credential.
const proofShape = {
  floorId,
  /** The reviewer whose comment it proves. */
  agentId,
  issue,
  pullRequest: issue,
  round: z.number().int().positive(),
  kind: z.enum(["command", "test"]),
  /** The file and line its comment is on. */
  path: z.string().min(1).max(500),
  line: z.number().int().positive(),
  command: z.string().min(1).max(maxProofCommandLength),
  output: z.string().max(maxProofOutput),
};
/** Its output contained the text it expected: the comment blocks. */
const reviewProofHeld = event("review.proof_held", proofShape);
/** It ran and its output did not: the comment is Unproven. */
const reviewProofFailed = event("review.proof_failed", proofShape);
/**
 * It couldn't run: it timed out, its command was not found, or the
 * sandbox could not make the copy. The comment is Unproven.
 */
const reviewProofCouldNotRun = event("review.proof_could_not_run", {
  ...proofShape,
  reason: z.enum(["timed_out", "command_not_found", "no_copy"]),
});
// Premise Rounds (FR-160 to FR-163): the round a stalled Review Loop gives
// its coder to test the assumption its fixes shared, before a second stall
// hands it to the Owner. `tested` once the coder delivers it, with the
// premise it wrote, the command that tested it and that command's output;
// `stalled_again` when the round after it stalls too, quoting the premise.
const reviewPremiseRound = event("review.premise_round", {
  floorId,
  /** The coder given it. */
  agentId,
  issue,
  pullRequest: issue,
  /** The Premise Round's round of the Review Loop. */
  round: z.number().int().positive(),
  outcome: z.enum(["tested", "stalled_again"]),
  premise: z.string().max(1000),
  command: z.string().max(maxProofCommandLength),
  output: z.string().max(maxProofOutput),
});
// QA (PRD FR-28): the QA Agent's result for a round of QA, commented on
// the pull request by the GitHub App.
const qaReported = event("qa.reported", {
  floorId,
  agentId,
  issue,
  pullRequest: issue,
  /** The round of QA, from 1. */
  round: z.number().int().positive(),
  result: z.enum(qaResults),
  /** The comment on GitHub. */
  url: z.url(),
});

// Design review (PRD FR-10, FR-18): a designer Agent's result for a round
// of reviewing the screenshots of a pull request's UI, commented on the
// pull request by the GitHub App.
const designReported = event("design.reported", {
  floorId,
  agentId,
  issue,
  pullRequest: issue,
  /** The round of design review, from 1. */
  round: z.number().int().positive(),
  result: z.enum(designResults),
  /** The comment on GitHub. */
  url: z.url(),
});

// Visual Evidence (Seeing the change PRD, FR-250 to FR-253): the screens of
// a pull request QA, or a designer, captured and AI Office kept.
const visualEvidenceCaptured = event("visual_evidence.captured", {
  floorId,
  agentId,
  issue,
  pullRequest: issue,
  outcome: z.enum(evidenceOutcomes),
  /** How many screens; none when there were none or it could not. */
  screens: z.number().int().min(0),
});

// Test Strength (its own PRD, FR-424): what a round of QA measured of the
// tests, before the QA Agent added any, and what became of each gap.
const testStrengthMeasured = event("test_strength.measured", {
  floorId,
  agentId,
  issue,
  pullRequest: issue,
  round: z.number().int().positive(),
  outcome: z.enum(testStrengthOutcomes),
  /** Why it was not measured; empty when it was. */
  reason: z.string(),
  noticed: z.number().int().min(0),
  tried: z.number().int().min(0),
  /** The breaks unnoticed at first: filled, excused and left. */
  filled: z.number().int().min(0),
  excused: z.number().int().min(0),
  left: z.number().int().min(0),
});

// The Risk Score of a pull request's head (its own PRD, FR-425 to FR-434).
const pullRequestRiskScored = event("pull_request.risk_scored", {
  floorId,
  issue,
  pullRequest: issue,
  headSha: z.string().min(1),
  score: z.enum(riskScores),
  /** Every rule that decided it, in words. */
  reasons: z.array(z.string()),
});

// Regression Budgets (their own PRD, FR-557): what a round of QA measured
// of the product, against the default branch.
const regressionBudgetsMeasured = event("regression_budgets.measured", {
  floorId,
  agentId,
  issue,
  pullRequest: issue,
  headSha: z.string().min(1),
  findings: z.array(
    z.strictObject({
      kind: z.enum(budgetKinds),
      verdict: z.enum(budgetVerdicts),
      text: z.string(),
    }),
  ),
});

// Flaky tests and their Quarantines (Flaky Test Quarantine PRD, FR-569).
const flakyTestShape = { floorId, test: z.string().min(1) };
const flakyTestProposed = event("flaky_test.proposed", {
  ...flakyTestShape,
  /** On how many commits it both failed and passed. */
  commits: z.number().int().positive(),
});
/** The Owner approved it, and its issue was filed. */
const flakyTestQuarantined = event("flaky_test.quarantined", {
  ...flakyTestShape,
  issue,
  endsAt: z.iso.datetime({ offset: true }),
});
/** The Owner keeps it blocking. */
const flakyTestDeclined = event("flaky_test.declined", flakyTestShape);
const flakyTestQuarantineEnded = event("flaky_test.quarantine_ended", {
  ...flakyTestShape,
  reason: z.enum(quarantineEndReasons),
});
/** A failed check was ignored: only tests in Quarantine failed in it. */
const flakyTestFailureIgnored = event("flaky_test.failure_ignored", {
  floorId,
  check: z.string().min(1),
  sha: z.string().min(1),
  tests: z.array(z.string().min(1)).min(1),
  /** The pull request it is on; absent on the default branch. */
  pullRequest: issue.optional(),
});

// Exploratory QA (its own PRD, FR-579).
const explorationShape = {
  floorId,
  agentId,
  issue,
  pullRequest: issue,
  headSha: z.string().min(1),
};
const explorationStarted = event("exploration.started", explorationShape);
const explorationEnded = event("exploration.ended", {
  ...explorationShape,
  outcome: z.enum(explorationOutcomes),
  findings: z.number().int().min(0),
  tokens: z.number().int().min(0),
});
/** The Owner made a finding an issue, or dismissed it. */
const explorationFindingDecided = event("exploration.finding_decided", {
  floorId,
  pullRequest: issue,
  title: z.string().min(1),
  /** The issue it became; absent when it was dismissed. */
  issue: issue.optional(),
});

// Previews (Seeing the change PRD, FR-257 to FR-266): a pull request's
// branch, run for the Owner to use. What went wrong is redacted.
const previewShape = {
  floorId,
  pullRequest: issue,
  /** The commit it runs. */
  headSha: z.string().min(1),
};
/** The Owner asked for it: its container is being made. */
const previewStarting = event("preview.starting", previewShape);
/** Its app answers: the Owner can open it. */
const previewRunning = event("preview.running", previewShape);
const previewStopped = event("preview.stopped", {
  ...previewShape,
  reason: z.enum(previewStopReasons),
});
const previewFailed = event("preview.failed", {
  ...previewShape,
  reason: z.string().max(1000),
});

// Handoffs (PRD FR-26): a short structured summary, never a transcript.
const handoff = event("handoff", {
  floorId,
  issue,
  fromAgentId: agentId,
  toAgentId: agentId,
  /** The stage the issue moves to, such as `needs-review`. */
  stage: z.string().min(1),
  summary: z.strictObject({
    changed: z.string(),
    check: z.string(),
    risks: z.string(),
  }),
});

// Model calls through the AI Gateway (PRD FR-42), summarised.
const modelCallCompleted = event("model_call.completed", {
  floorId: floorId.optional(),
  agentId: agentId.optional(),
  /** The Owner tool that made it, for a call not made by an Agent. */
  ownerTool: z.string().min(1).optional(),
  issue: issue.optional(),
  aiAccount: z.string().nullable(),
  aiProvider: z.string().min(1),
  model: z.string().nullable(),
  status: z.number().int(),
  latencyMs: count,
  inputTokens: count.nullable(),
  outputTokens: count.nullable(),
  cacheReadTokens: count.nullable(),
  cacheWriteTokens: count.nullable(),
});

// Notices (PRD FR-48, FR-49)
const noticeRaised = event("notice.raised", {
  noticeId: z.string().min(1),
  kind: z.enum(["action", "info"]),
  title: z.string().min(1),
  floorId: floorId.optional(),
  agentId: agentId.optional(),
  issue: issue.optional(),
});
const noticeDismissed = event("notice.dismissed", {
  noticeId: z.string().min(1),
  floorId: floorId.optional(),
});
const noticeActedOn = event("notice.acted_on", {
  noticeId: z.string().min(1),
  floorId: floorId.optional(),
  /** Such as `approve_and_merge`, `raise_cap` or `resume`. */
  action: z.string().min(1),
});

// Token Caps (PRD FR-33): a warning at 80%, then reached at 100%.
const capShape = {
  level: z.enum(capLevels),
  period: z.enum(["daily", "monthly"]),
  floorId: floorId.optional(),
  agentId: agentId.optional(),
  ownerTool: z.string().min(1).optional(),
  issue: issue.optional(),
  /** Tokens used in the period so far. */
  used: count,
  cap: count,
};
const capWarning = event("cap.warning", capShape);
const capReached = event("cap.reached", capShape);

// AI Accounts (PRD FR-36): an OAuth account's token health, each time it
// changes: refreshed, expiring, expired, or needing the Owner to sign in
// again. Never the token.
const aiAccountTokenHealth = event("ai_account.token_health", {
  aiAccountId: z.string().min(1),
  /** The account's name, as the Owner knows it. */
  name: z.string().min(1),
  health: z.enum(tokenHealths),
  /** When the access token expires. */
  expiresAt: z.iso.datetime({ offset: true }),
  /** True when a refresh was refused: the Owner must sign in again. */
  reauthenticationNeeded: z.boolean(),
});

// AI Accounts (PRD FR-38, FR-39, FR-49): the AI Gateway starting or
// stopping holding an account back (rate-limited, overloaded or failing),
// and whether its AI Provider has an account left to serve it.
const aiAccountLimitChanged = event("ai_account.limit_changed", {
  aiAccountId: z.string().min(1),
  /** The account's name, as the Owner knows it. */
  name: z.string().min(1),
  aiProvider: z.string().min(1),
  /** Why it is held back now; null once it is not. */
  reason: z.enum(aiAccountLimitReasons).nullable(),
  /** Until when; null once it is not held back. */
  until: z.iso.datetime({ offset: true }).nullable(),
  /** False when no account of its AI Provider is left to serve. */
  providerAvailable: z.boolean(),
});

// AI Accounts (PRD FR-39): auto-refresh's minimal request to an account
// whose usage windows reset, to start a new one at once, and whether it
// did. It is sent once per window.
const aiAccountWindowRefreshed = event("ai_account.window_refreshed", {
  aiAccountId: z.string().min(1),
  /** The account's name, as the Owner knows it. */
  name: z.string().min(1),
  /** The windows that had reset. */
  windows: z.array(z.enum(usageWindows)).min(1),
  /** Whether its AI Provider served the request, starting a new window. */
  served: z.boolean(),
  /** When the new five-hour window resets, if the answer said. */
  resetsAt: z.iso.datetime({ offset: true }).nullable(),
});

// MCP Servers (MCP Servers PRD, FR-298; ADR 0027): one added or removed,
// and each call an Agent made to one's tool. An API key's calls are in the
// server's own history only. A changed setting or access is a
// `config.changed`. Never a credential, a call's inputs or its result.
const mcpServerShape = {
  serverId: z.string().min(1),
  serverName: z.string().min(1),
};
const mcpServerAdded = event("mcp_server.added", mcpServerShape);
const mcpServerRemoved = event("mcp_server.removed", mcpServerShape);
const mcpServerCalled = event("mcp_server.called", {
  ...mcpServerShape,
  floorId,
  agentId,
  issue: issue.optional(),
  tool: z.string().min(1).max(500),
  outcome: z.enum(["ok", "tool_error", "failed", "refused", "not_answered"]),
  durationMs: z.number().int().nonnegative(),
});

// Configuration changes (PRD FR-52, FR-178 to FR-180): which settings
// changed, each one's value before and after (`config-change.ts` builds
// them), and who changed them. A credential's value never: it is recorded
// as hidden. A value longer than 500 characters is recorded by its length.
// Events from before FR-178 carry `keys` alone, and still parse.

/** Who changed a setting (FR-179). */
export const changedBySchema = z.discriminatedUnion("kind", [
  /** The Owner, signed in with the Owner password of this label. */
  z.strictObject({ kind: z.literal("password"), name: z.string().min(1) }),
  /** The Owner, signed in with the API key of this name. */
  z.strictObject({ kind: z.literal("api_key"), name: z.string().min(1) }),
  /** The Manager, on its own. */
  z.strictObject({ kind: z.literal("manager") }),
  /** AI Office itself: a start, a migration, an automatic pause. */
  z.strictObject({ kind: z.literal("system") }),
]);
export type ChangedBy = z.infer<typeof changedBySchema>;

const configKey = z.string().min(1);
/** A setting's value; null for none. */
const configValue = z.json();
/** One setting's change (FR-178). */
export const configChangeSchema = z.union([
  z.strictObject({ key: configKey, before: configValue, after: configValue }),
  /** A credential: changed, value hidden. */
  z.strictObject({ key: configKey, hidden: z.literal(true) }),
  /** A long text: its length before and after, never its value. */
  z.strictObject({
    key: configKey,
    characters: z.strictObject({ before: count, after: count }),
  }),
]);
export type ConfigChange = z.infer<typeof configChangeSchema>;

const configChangedEvent = event("config.changed", {
  scope: z.enum([
    "office",
    "floor",
    "agent",
    "gateway",
    "security",
    "communications",
    "google",
    "mcp",
  ]),
  floorId: floorId.optional(),
  agentId: agentId.optional(),
  /**
   * Which AI Account, Combo or model mapping changed, by id, so it can be
   * put back; absent for anything else, and in older events.
   */
  subjectId: z.string().min(1).optional(),
  keys: z.array(z.string().min(1)).min(1),
  /** Each key's change; absent in events from before FR-178. */
  changes: z.array(configChangeSchema).max(200).optional(),
  /** Who made them; absent in events from before FR-179. */
  by: changedBySchema.optional(),
  /** The event whose change this put back (FR-220); absent for any other. */
  putsBack: z.number().int().positive().optional(),
  /**
   * A Floor Secret added, changed (its value, its Stages or both) or
   * deleted (FR-195): its name and the Stages it is (or was) ticked for,
   * never its value.
   */
  floorSecret: z
    .object({
      name: z.string().min(1),
      stages: z.array(z.enum(floorSecretStages)).min(1),
      change: z.enum(["added", "changed", "deleted"]),
    })
    .optional(),
}).check((context) => {
  // Never a credential's value, nor a value too long to show.
  for (const [index, change] of (context.value.changes ?? []).entries()) {
    if (!("before" in change)) {
      continue;
    }
    if (isCredentialKey(change.key)) {
      context.issues.push({
        code: "custom",
        input: change,
        path: ["changes", index],
        message: `"${change.key}" is a credential: its value is hidden.`,
      });
    } else if (
      valueLength(change.before) > maxShownValueLength ||
      valueLength(change.after) > maxShownValueLength
    ) {
      context.issues.push({
        code: "custom",
        input: change,
        path: ["changes", index],
        message: `"${change.key}" is too long to record: record its length.`,
      });
    }
  }
});

// Connections (PRD FR-93, FR-94): each one added, changed or removed, and
// each time one starts failing (5 deliveries in a row) or recovers, or a
// delivery is given up after 24 hours. Never its credentials, and never a
// successful delivery, which only its own log holds.
const connectionId = z.string().min(1);
const connectionName = z.string().min(1);
const connectionAdded = event("connection.added", {
  connectionId,
  name: connectionName,
  connectionType: z.enum(connectionTypes),
});
const connectionChanged = event("connection.changed", {
  connectionId,
  name: connectionName,
  /** What changed: `name`, `rules` or `paused`. */
  keys: z.array(z.string().min(1)).min(1),
  /** Whether it is paused now, when `paused` changed. */
  paused: z.boolean().optional(),
});
const connectionRemoved = event("connection.removed", {
  connectionId,
  name: connectionName,
});
const connectionFailing = event("connection.failing", {
  connectionId,
  name: connectionName,
  /** Failed deliveries in a row. */
  failures: count,
  /**
   * Why, when it is not that deliveries failed: Google refused the
   * Owner's Google sign-in, which marks every Google Connection failing.
   */
  reason: z.literal("google_sign_in_revoked").optional(),
  /** The action Notice raised about it. */
  noticeId: z.string().min(1),
});
const connectionRecovered = event("connection.recovered", {
  connectionId,
  name: connectionName,
});
const connectionDeliveryExpired = event("connection.delivery_expired", {
  connectionId,
  name: connectionName,
  deliveryId: z.string().min(1),
  attempts: z.number().int().positive(),
});

// Telegram (its PRD, FR-708, FR-719): the account linked to the bot and
// unlinked, and what each of its messages came to. Never whose account it
// is, nor a word of a message, which only the Manager chat holds.
const telegramLinked = event("telegram.linked", { connectionId });
const telegramUnlinked = event("telegram.unlinked", { connectionId });
const telegramMessageActed = event("telegram.message_acted", {
  did: z.enum(telegramDids),
  floorId: z.string().min(1).optional(),
});
// Texts and calls (their PRD, FR-721, FR-722, FR-738): the Owner's number
// confirmed or removed, the Phone PIN set, and what a call came to. Never
// the number, the PIN or what was said.
const phoneNumberConfirmed = event("phone.number_confirmed", { connectionId });
const phoneNumberRemoved = event("phone.number_removed", { connectionId });
const phonePinSet = event("phone.pin_set", { connectionId });
const phoneCallEnded = event("phone.call_ended", {
  connectionId,
  result: z.enum(callResults),
});

// Google sign-in (PRD FR-91): the Owner signs in to one Google account for
// the Google Connections, granting the scopes their services need; and
// Google refusing its refresh token (the grant revoked, or expired), which
// marks every Google Connection failing. The OAuth client's change is a
// `config.changed` with the scope `google`. Never a token or a secret.
const googleSignedIn = event("google.signed_in", {
  /** The scopes Google granted. */
  scopes: z.array(z.string().min(1)).max(20),
});
const googleSignedOut = event("google.signed_out", {});
const googleGrantRevoked = event("google.grant_revoked", {
  /** How many Google Connections it marked failing. */
  connections: count,
});

// Backups (Backups PRD, FR-276): each one started, and how it ended. It
// passed once a test restored it. A reason is redacted; none holds a
// credential or the passphrase.
const backupName = z.string().min(1);
const backupStarted = event("backup.started", {
  name: backupName,
  trigger: z.enum(backupTriggers),
});
const backupPassed = event("backup.passed", {
  name: backupName,
  trigger: z.enum(backupTriggers),
  sizeBytes: count,
  /** Where it was sent, in words. */
  destination: z.string().min(1),
});
const backupFailed = event("backup.failed", {
  name: backupName,
  trigger: z.enum(backupTriggers),
  reason: z.string().min(1),
});

// Runners (Remote sandbox runners PRD, FR-686): machines enrolled and
// removed, connected and lost. `leases` is how much work went back.
const runnerSubject = { runnerId: z.string().min(1), name: z.string().min(1) };
const runnerEnrolled = event("runner.enrolled", runnerSubject);
const runnerRemoved = event("runner.removed", {
  ...runnerSubject,
  leases: count,
});
const runnerConnected = event("runner.connected", runnerSubject);
const runnerLost = event("runner.lost", {
  ...runnerSubject,
  /** Silent for too long, or it stopped or started again itself. */
  reason: z.enum(["silent", "stopped"]),
  leases: count,
});

// The office Skill library (PRD FR-72, FR-76): every add, change and
// removal. A Skill is named; its contents stay in the library.
const skillId = z.string().min(1);
const skillName = z.string().min(1);
const skillAdded = event("skill.added", {
  skillId,
  name: skillName,
  source: z.enum(skillSources),
  /** Whether it starts enabled: an imported Skill waits for review. */
  enabled: z.boolean(),
  /**
   * The Floor Template that brought it into the library, as a Floor was
   * added from it; absent for a Skill the Owner added.
   */
  template: fromTemplate.optional(),
});
const skillChanged = event("skill.changed", {
  skillId,
  name: skillName,
  /**
   * `edited`: its files changed; `reviewed`: the Owner reviewed its full
   * contents, which enables it; `enabled` and `disabled`: turned on or off;
   * `updated`: its files replaced by its Git source's (FR-320); `restored`:
   * taken back to an earlier version (FR-318); `configured`: replaced by a
   * configuration import.
   */
  change: z.enum([
    "edited",
    "reviewed",
    "enabled",
    "disabled",
    "updated",
    "restored",
    "configured",
  ]),
  /** The version gone back to; only when `restored`. */
  restoredFrom: z.number().int().min(1).optional(),
  /**
   * Each field's change (FR-178), as `config.changed` records them: its
   * name, its description, each file's contents by path (`files.SKILL.md`),
   * whether it is enabled. Absent in events from before FR-178.
   */
  changes: z.array(configChangeSchema).max(200).optional(),
  /** Who made it (FR-179); absent in events from before FR-179. */
  by: changedBySchema.optional(),
});
const skillRemoved = event("skill.removed", { skillId, name: skillName });

// The office Role library (PRD FR-98, FR-101): every Role made, changed
// and deleted. A Role is named; a change records each field's before and
// after, as `config.changed` does, so long instructions by length alone.
const roleName = z.string().min(1);
const roleCreated = event("role.created", {
  roleId: roleIdSchema,
  name: roleName,
  stage: z.enum(stages),
  /** The Role it was duplicated from; null for one made from scratch. */
  duplicatedFrom: roleIdSchema.nullable(),
  /**
   * The Floor Template that brought it into the library, as a Floor was
   * added from it; absent for a Role the Owner made.
   */
  template: fromTemplate.optional(),
});
const roleChanged = event("role.changed", {
  roleId: roleIdSchema,
  name: roleName,
  /** Which of its fields changed. */
  keys: z.array(z.string().min(1)).min(1),
  /** How many Agents fill it: the change reaches each from its next task. */
  agents: count,
  /**
   * Each field's change (FR-178), as `config.changed` records them: its
   * instructions by their length once over 500 characters. Absent in
   * events from before FR-178.
   */
  changes: z.array(configChangeSchema).max(200).optional(),
  /** Who made it (FR-179); absent in events from before FR-179. */
  by: changedBySchema.optional(),
});
const roleRemoved = event("role.removed", {
  roleId: roleIdSchema,
  name: roleName,
});

// The Owner's own Floor Templates (PRD FR-101): every template added,
// changed and removed. A template is named; its contents stay in AI Office.
const floorTemplateAdded = event("floor_template.added", {
  templateId: templateIdSchema,
  name: z.string().min(1),
  /** Where it came from (never `built-in`, which ship with AI Office). */
  source: z.enum(floorTemplateSources),
  /** The template it was duplicated from, as it was then; null otherwise. */
  duplicatedFrom: fromTemplate.nullable(),
  /** The Floor whose set-up it was saved from; null otherwise. */
  floorId: floorId.nullable(),
  /** Whether a Floor can be added from it: an imported one waits for review. */
  enabled: z.boolean(),
});
const floorTemplateChanged = event("floor_template.changed", {
  templateId: templateIdSchema,
  name: z.string().min(1),
  /**
   * `edited`: the Owner changed it, naming which parts (`keys`);
   * `reviewed`: the Owner read its full contents and enabled it;
   * `replaced`: a configuration import brought new contents, which wait
   * for review.
   */
  change: z.enum(["edited", "reviewed", "replaced"]),
  /** Which of its parts changed, never what they say. */
  keys: z.array(z.string().min(1)),
});
const floorTemplateRemoved = event("floor_template.removed", {
  templateId: templateIdSchema,
  name: z.string().min(1),
});

// Sign-ins (PRD FR-4)
const signInShape = {
  ip: z.string().min(1),
  userAgent: z.string().nullable(),
  secondFactor: z.enum(["totp", "recovery_code"]).optional(),
};
const signInSucceeded = event("sign_in.succeeded", signInShape);
const signInFailed = event("sign_in.failed", signInShape);
const signInLockedOut = event("sign_in.locked_out", {
  ip: z.string().min(1),
  lockoutSeconds: z.number().int().positive(),
});
const signedOut = event("signed_out", { everywhere: z.boolean() });

// Gateway Keys not in use, presented at /v1 on the app's port, limited per
// client as sign-ins are (pen-testing I2-3)
const gatewayKeyFailed = event("gateway_key.failed", {
  ip: z.string().min(1),
  userAgent: z.string().nullable(),
});
const gatewayKeyLockedOut = event("gateway_key.locked_out", {
  ip: z.string().min(1),
  lockoutSeconds: z.number().int().positive(),
});

/** Any event AI Office emits. */
export const officeEventSchema = z.discriminatedUnion("type", [
  floorCreated,
  floorArchived,
  floorStopped,
  floorContinued,
  floorRenamed,
  newProductStarted,
  newProductStepReached,
  newProductRemoved,
  agentCreated,
  agentRemoved,
  agentStatusChanged,
  agentQueueChanged,
  agentFreshStart,
  agentContextUsage,
  issuePickedUp,
  issueTriaged,
  issueFlagged,
  issueRouted,
  issueAssigned,
  issueAgentChosen,
  issueAgentChoiceRemoved,
  issueClosed,
  issueReopened,
  repositoryIssuesChanged,
  issueLabelChanged,
  managerDecision,
  managerActionRefused,
  managerIssueFiled,
  contractorAdded,
  contractorKept,
  contractorLeft,
  batchPlanned,
  planChecked,
  planChangesRequested,
  batchApproved,
  batchStarted,
  batchKickoffStarted,
  batchAcknowledged,
  batchKickoffEnded,
  batchFinished,
  statusUpdateGiven,
  memoryProposed,
  memoryCurated,
  memoryOfficeChanged,
  memoryRoleProposed,
  memoryRoleChanged,
  guidelineApproved,
  guidelineAwaiting,
  guidelineDismissed,
  guidelineProposed,
  guidelineOverBudget,
  hookAdded,
  hookChanged,
  hookRemoved,
  hookRunStarted,
  hookRunFinished,
  hookRunSkipped,
  recurringGoalAdded,
  recurringGoalChanged,
  recurringGoalRemoved,
  recurringGoalRunStarted,
  recurringGoalRunSkipped,
  recurringGoalRunFinished,
  recurringGoalRunFailed,
  correctionsRunFinished,
  correctionsRunSkipped,
  correctionsRunFailed,
  skillProposalRunFinished,
  skillProposalRunSkipped,
  skillProposalRunFailed,
  skillProposed,
  skillProposalOpened,
  skillProposalRejected,
  requestAdopted,
  requestDismissed,
  reviewerTrialStarted,
  reviewerTrialEnded,
  coderTrialStarted,
  coderTrialEnded,
  bottleneckReportWritten,
  bottleneckReportApplied,
  modelRecommendationApproved,
  competingAttemptsStarted,
  competingAttemptsChosen,
  competingAttemptsWorkedOnce,
  securityAlertFiled,
  securityAlertAdded,
  securityAlertSettled,
  securityAlertReadFailed,
  dependencyUpkeepFiled,
  dependencyUpkeepNothing,
  dependencyUpkeepSkipped,
  dependencyUpkeepFailed,
  campaignStarted,
  campaignSampleApproved,
  campaignGroupStarted,
  campaignGroupEnded,
  campaignPaused,
  campaignResumed,
  campaignStopped,
  campaignEnded,
  sweepRan,
  sandboxStarted,
  sandboxStopped,
  sandboxText,
  sandboxToolCall,
  sandboxDiff,
  grillingSessionChanged,
  grillingFactFindingStarted,
  grillingFactFindingStopped,
  grillingDocumentsWritten,
  grillingPullRequestOpened,
  grillingIssueFiled,
  repositoryChanged,
  branchPushed,
  pushRefusedSecret,
  pullRequestOpened,
  ownerComment,
  pullRequestMerged,
  releasePublished,
  deploymentApproved,
  deploymentStarted,
  deploymentEnded,
  productionErrorFiled,
  productionErrorSettled,
  productionErrorCause,
  productionWatchLimit,
  productionWatchFailed,
  rolloutStarted,
  rolloutSuggested,
  rolloutChanged,
  rolloutFinished,
  outcomeCounting,
  outcomeAsked,
  outcomeResult,
  pullRequestHeldBack,
  mergeWatchBroken,
  mergeWatchCheckRerun,
  mergeWatchRerunFinished,
  mergeWatchMergeHeld,
  mergeWatchRevertOpened,
  mergeWatchChosen,
  mergeWatchGreen,
  jointBatchChanged,
  reviewPosted,
  reviewDependentCode,
  reviewProofHeld,
  reviewProofFailed,
  reviewProofCouldNotRun,
  reviewPremiseRound,
  qaReported,
  designReported,
  visualEvidenceCaptured,
  testStrengthMeasured,
  pullRequestRiskScored,
  regressionBudgetsMeasured,
  flakyTestProposed,
  flakyTestQuarantined,
  flakyTestDeclined,
  flakyTestQuarantineEnded,
  flakyTestFailureIgnored,
  explorationStarted,
  explorationEnded,
  explorationFindingDecided,
  previewStarting,
  previewRunning,
  previewStopped,
  previewFailed,
  handoff,
  modelCallCompleted,
  noticeRaised,
  noticeDismissed,
  noticeActedOn,
  capWarning,
  capReached,
  aiAccountTokenHealth,
  aiAccountLimitChanged,
  aiAccountWindowRefreshed,
  configChangedEvent,
  connectionAdded,
  connectionChanged,
  connectionRemoved,
  connectionFailing,
  connectionRecovered,
  connectionDeliveryExpired,
  telegramLinked,
  telegramUnlinked,
  telegramMessageActed,
  phoneNumberConfirmed,
  phoneNumberRemoved,
  phonePinSet,
  phoneCallEnded,
  googleSignedIn,
  googleSignedOut,
  googleGrantRevoked,
  backupStarted,
  backupPassed,
  backupFailed,
  runnerEnrolled,
  runnerRemoved,
  runnerConnected,
  runnerLost,
  mcpServerAdded,
  mcpServerRemoved,
  mcpServerCalled,
  skillAdded,
  skillChanged,
  skillRemoved,
  roleCreated,
  roleChanged,
  roleRemoved,
  floorTemplateAdded,
  floorTemplateChanged,
  floorTemplateRemoved,
  signInSucceeded,
  signInFailed,
  signInLockedOut,
  signedOut,
  gatewayKeyFailed,
  gatewayKeyLockedOut,
]);

export type OfficeEvent = z.infer<typeof officeEventSchema>;
export type EventType = OfficeEvent["type"];
export type EventOfType<Type extends EventType> = Extract<
  OfficeEvent,
  { type: Type }
>;

/** Every event type, in the order the union lists them. */
export const eventTypes = officeEventSchema.options.map(
  (option) => option.shape.type.value,
) as readonly EventType[];

/** An event as the log holds it: redacted, with its id and time. */
export interface StoredEvent {
  /** Grows with every event stored; a stream resumes after it. */
  readonly id: number;
  readonly occurredAt: Date;
  readonly event: OfficeEvent;
}

/** What an event is about, for filtering. */
export interface EventSubject {
  readonly floorId: string | null;
  /** Every Agent it concerns: a Handoff concerns two. */
  readonly agentIds: readonly string[];
  readonly issue: number | null;
}

export function subjectOf(event: OfficeEvent): EventSubject {
  const fields = event as Partial<
    Record<"floorId" | "agentId" | "fromAgentId" | "toAgentId", string>
  > & { issue?: number };
  return {
    floorId: fields.floorId ?? null,
    agentIds: [fields.agentId, fields.fromAgentId, fields.toAgentId].filter(
      (id): id is string => id !== undefined,
    ),
    issue: fields.issue ?? null,
  };
}

/**
 * The events that record who made them (FR-179): settings, and Roles and
 * Skills edited. The bus fills in `by` for each that does not name it, and
 * the "Changed by" filter matches them.
 */
export const changedByEventTypes = [
  "config.changed",
  "role.changed",
  "skill.changed",
] as const satisfies readonly EventType[];
export type ChangedByEventType = (typeof changedByEventTypes)[number];

/** Whether `event` is one that records who made it. */
export const recordsChangedBy = (
  event: OfficeEvent,
): event is EventOfType<ChangedByEventType> =>
  (changedByEventTypes as readonly EventType[]).includes(event.type);

/** Which events a subscriber or a stream wants; every field narrows it. */
export interface EventFilter {
  readonly floorId?: string | undefined;
  readonly agentId?: string | undefined;
  readonly issue?: number | undefined;
  /** Any of these types; every type when absent or empty. */
  readonly types?: readonly EventType[] | undefined;
  /**
   * Only the events by this changer (`config.changed`, `role.changed` and
   * `skill.changed`), as `changedByToken` writes it (FR-180).
   */
  readonly changedBy?: string | undefined;
}

export function matchesFilter(
  event: OfficeEvent,
  filter: EventFilter = {},
): boolean {
  const subject = subjectOf(event);
  return (
    (filter.floorId === undefined || subject.floorId === filter.floorId) &&
    (filter.agentId === undefined ||
      subject.agentIds.includes(filter.agentId)) &&
    (filter.issue === undefined || subject.issue === filter.issue) &&
    (filter.types === undefined ||
      filter.types.length === 0 ||
      filter.types.includes(event.type)) &&
    (filter.changedBy === undefined ||
      (recordsChangedBy(event) &&
        event.by !== undefined &&
        changedByToken(event.by) === filter.changedBy))
  );
}

export * from "./config-change.ts";
export * from "./put-back.ts";
