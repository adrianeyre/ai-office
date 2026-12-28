import {
  type ChangedBy,
  type ConfigChange,
  type EventOfType,
  type EventType,
  type OfficeEvent,
} from "@ai-office/events/schema";
import {
  aiAccountLimitReasonLabels,
  alertKindNames,
  connectionTypeNames,
  callResultText,
  telegramDidText,
  contextUsageText,
  dayName,
  floorSecretStageNames,
  hookFailuresToTurnOff,
  hookTriggerText,
  issuePriorityLabels,
  moneyInBoth,
  newProductStepWords,
  previewStopReasonText,
  recurringGoalFailuresToTurnOff,
  recurringGoalSkipText,
  correctionRunSkipText,
  skillProposalSkipText,
  paidFeatureGroupName,
  paidFeatureGroups,
  paidFeatureNames,
  paidFeatures,
  type PaidFeature,
  type PaidFeatureGroup,
  reviewVerdictLabels,
  roleName,
  shortSha,
  type OwnerCommentAction,
  type RouteJudge,
  type TriageJudge,
  type WatchdogTrigger,
  visibleText,
  explorationOutcomeTexts,
  quarantineEndTexts,
  riskScoreLabels,
} from "@ai-office/shared";

import { formatBytes } from "./bytes.ts";

// How events read to the Owner: in the Activity Feed (PRD FR-52) and an
// Agent's live view. Text only; links are `sourceLinks`.

/** What a Hook's run was for: " on PR #14", " on #4", or nothing. */
const hookSubject = (event: {
  readonly issue?: number | undefined;
  readonly pullRequest?: number | undefined;
}): string =>
  event.pullRequest !== undefined
    ? ` on PR #${String(event.pullRequest)}`
    : event.issue !== undefined
      ? ` on #${String(event.issue)}`
      : "";

/** Each event type, as a short label. */
export const eventTypeLabels: Record<EventType, string> = {
  "floor.created": "Floor added",
  "floor.archived": "Floor archived",
  "floor.stopped": "Floor stopped",
  "floor.continued": "Floor continued",
  "floor.renamed": "Floor renamed",
  "new_product.started": "New product started",
  "new_product.step_reached": "New product moved on",
  "new_product.removed": "New product removed",
  "agent.created": "Agent added",
  "agent.removed": "Agent removed",
  "agent.status_changed": "Agent status",
  "agent.queue_changed": "Agent queue",
  "agent.fresh_start": "Fresh Start",
  "agent.context_usage": "Context Usage",
  "contractor.added": "Contractor added",
  "contractor.kept": "Contractor kept",
  "contractor.left": "Contractor left",
  "issue.picked_up": "Issue picked up",
  "issue.triaged": "Issue triaged",
  "issue.flagged": "Issue flagged",
  "issue.routed": "Issue routed",
  "issue.assigned": "Issue assigned",
  "issue.agent_chosen": "Agent chosen",
  "issue.agent_choice_removed": "Agent choice removed",
  "issue.closed": "Issue closed",
  "issue.reopened": "Issue reopened",
  "repository.issues_changed": "Issues changed on GitHub",
  "issue.label_changed": "Stage changed",
  "manager.decision": "Manager decision",
  "manager.action_refused": "Manager refused",
  "manager.issue_filed": "Manager filed an issue",
  "batch.planned": "Plan drafted",
  "plan.checked": "Plan checked",
  "plan.changes_requested": "Changes requested",
  "batch.approved": "Plan approved",
  "batch.started": "Batch started",
  "batch.kickoff_started": "Kickoff started",
  "batch.acknowledged": "Plan acknowledged",
  "batch.kickoff_ended": "Kickoff ended",
  "batch.finished": "Batch finished",
  "status_update.given": "Status update given",
  "memory.proposed": "Memory proposed",
  "memory.curated": "Memory curated",
  "memory.office_changed": "Office-wide memory changed",
  "memory.role_proposed": "Role memory proposed",
  "memory.role_changed": "Role memory changed",
  "guideline.approved": "Guideline approved",
  "guideline.awaiting": "Guideline awaiting approval",
  "guideline.dismissed": "Guideline change dismissed",
  "guideline.proposed": "Guideline proposed",
  "guideline.over_budget": "Guidelines over budget",
  "hook.added": "Hook added",
  "hook.changed": "Hook changed",
  "hook.removed": "Hook deleted",
  "hook.run_started": "Hook run started",
  "hook.run_finished": "Hook run finished",
  "hook.run_skipped": "Hook run skipped",
  "recurring_goal.added": "Recurring Goal added",
  "recurring_goal.changed": "Recurring Goal changed",
  "recurring_goal.removed": "Recurring Goal deleted",
  "recurring_goal.run_started": "Recurring Goal run started",
  "recurring_goal.run_skipped": "Recurring Goal run skipped",
  "recurring_goal.run_finished": "Recurring Goal run finished",
  "recurring_goal.run_failed": "Recurring Goal run failed",
  "corrections.run_finished": "Corrections read",
  "corrections.run_skipped": "Corrections run skipped",
  "corrections.run_failed": "Corrections run failed",
  "skill_proposal.run_finished": "Looked for Skills to propose",
  "skill_proposal.run_skipped": "Skill Proposals skipped",
  "skill_proposal.run_failed": "Skill Proposals failed",
  "skill_proposal.proposed": "Skill proposed",
  "skill_proposal.opened": "Proposed Skill opened",
  "skill_proposal.rejected": "Proposed Skill rejected",
  "request.adopted": "Request adopted",
  "request.dismissed": "Requests dismissed",
  "coder_trial.started": "Coder Trial started",
  "coder_trial.ended": "Coder Trial ended",
  "reviewer_trial.started": "Reviewer Trial started",
  "reviewer_trial.ended": "Reviewer Trial ended",
  "bottleneck_report.written": "Bottleneck Report written",
  "bottleneck_report.applied": "Bottleneck suggestion applied",
  "model_recommendation.approved": "Model Recommendation approved",
  "competing_attempts.started": "Competing Attempts started",
  "competing_attempts.chosen": "Competing attempt chosen",
  "competing_attempts.worked_once": "Worked once, not competing",
  "dependency_upkeep.filed": "Dependency upgrades filed",
  "dependency_upkeep.nothing_to_do": "No dependency to upgrade",
  "dependency_upkeep.skipped": "Dependency Upkeep skipped",
  "dependency_upkeep.failed": "Dependency Upkeep failed",
  "campaign.started": "Campaign started",
  "campaign.sample_approved": "Campaign's sample approved",
  "campaign.group_started": "Campaign group started",
  "campaign.group_ended": "Campaign group ended",
  "campaign.paused": "Campaign paused",
  "campaign.resumed": "Campaign resumed",
  "campaign.stopped": "Campaign stopped",
  "campaign.ended": "Campaign ended",
  "security_alert.filed": "Security alert filed",
  "security_alert.added": "Security alert added to its issue",
  "security_alert.settled": "Security alerts closed",
  "security_alert.read_failed": "Security alerts not read",
  "sweep.ran": "Sweep ran",
  "sandbox.started": "Sandbox started",
  "sandbox.stopped": "Sandbox stopped",
  "sandbox.text": "Agent output",
  "sandbox.tool_call": "Tool call",
  "sandbox.diff": "File changed",
  "grilling.session_changed": "Grilling Session",
  "grilling.fact_finding_started": "Fact-finding started",
  "grilling.fact_finding_stopped": "Fact-finding stopped",
  "grilling.documents_written": "Grilling documents written",
  "grilling.pull_request_opened": "Grilling pull request opened",
  "grilling.issue_filed": "Grilling issue filed",
  "repository.changed": "Repository changed",
  "branch.pushed": "Branch pushed",
  "push.refused_secret": "Push refused: Floor Secret",
  "pull_request.opened": "Pull request opened",
  "owner.comment": "Owner Comment",
  "pull_request.merged": "Pull request merged",
  "release.published": "Release published",
  "deployment.approved": "Deployment approved",
  "deployment.started": "Deployment started",
  "deployment.ended": "Deployment ended",
  "production_error.filed": "Production Error filed",
  "production_error.settled": "Production Error resolved",
  "production_error.cause_confirmed": "Cause of a Production Error confirmed",
  "production_watch.limit_reached": "Production Errors over the limit",
  "production_watch.read_failed": "Production Errors not read",
  "rollout.started": "Staged Rollout started",
  "rollout.suggested": "Staged Rollout suggestion",
  "rollout.changed": "Flag changed",
  "rollout.finished": "Staged Rollout finished",
  "outcome.counting": "Outcome Check counting",
  "outcome.asked": "Outcome Check due",
  "outcome.result": "Outcome Check result",
  "pull_request.held_back": "Pull request held back",
  "merge_watch.broken": "Default branch broken",
  "merge_watch.check_rerun": "Check re-run",
  "merge_watch.rerun_finished": "Re-run finished",
  "merge_watch.merge_held": "Merge held",
  "merge_watch.revert_opened": "Revert opened",
  "merge_watch.chosen": "Your choice for the default branch",
  "merge_watch.green": "Default branch green again",
  "joint_batch.changed": "Joint Batch",
  "review.posted": "Review posted",
  "review.dependent_code": "Dependent Code",
  "review.proof_held": "Proof held",
  "review.proof_failed": "Proof didn't hold",
  "review.proof_could_not_run": "Proof couldn't run",
  "review.premise_round": "Premise Round",
  "qa.reported": "QA result",
  "design.reported": "Design review",
  "visual_evidence.captured": "Visual Evidence",
  "test_strength.measured": "Test Strength",
  "pull_request.risk_scored": "Risk Score",
  "regression_budgets.measured": "Regression Budgets",
  "flaky_test.proposed": "Flaky test found",
  "flaky_test.quarantined": "Test quarantined",
  "flaky_test.declined": "Quarantine declined",
  "flaky_test.quarantine_ended": "Quarantine ended",
  "flaky_test.failure_ignored": "Flaky failure ignored",
  "exploration.started": "Exploratory QA started",
  "exploration.ended": "Exploratory QA ended",
  "exploration.finding_decided": "Exploratory QA finding decided",
  "preview.starting": "Preview starting",
  "preview.running": "Preview running",
  "preview.stopped": "Preview stopped",
  "preview.failed": "Preview failed",
  handoff: "Handoff",
  "model_call.completed": "Model call",
  "notice.raised": "Notice raised",
  "notice.dismissed": "Notice dismissed",
  "notice.acted_on": "Notice acted on",
  "cap.warning": "Token Cap warning",
  "cap.reached": "Token Cap reached",
  "ai_account.token_health": "AI Account token",
  "ai_account.limit_changed": "AI Account limit",
  "ai_account.window_refreshed": "Usage window refreshed",
  "config.changed": "Settings changed",
  "skill.added": "Skill added",
  "skill.changed": "Skill changed",
  "skill.removed": "Skill removed",
  "role.created": "Role made",
  "role.changed": "Role changed",
  "role.removed": "Role deleted",
  "floor_template.added": "Floor Template added",
  "floor_template.changed": "Floor Template changed",
  "floor_template.removed": "Floor Template deleted",
  "mcp_server.added": "MCP Server added",
  "mcp_server.removed": "MCP Server removed",
  "mcp_server.called": "MCP Server called",
  "connection.added": "Connection added",
  "connection.changed": "Connection changed",
  "connection.removed": "Connection removed",
  "connection.failing": "Connection failing",
  "connection.recovered": "Connection recovered",
  "connection.delivery_expired": "Delivery given up",
  "telegram.linked": "Telegram linked",
  "telegram.unlinked": "Telegram unlinked",
  "telegram.message_acted": "Telegram message",
  "phone.number_confirmed": "Number confirmed",
  "phone.number_removed": "Number removed",
  "phone.pin_set": "Phone PIN set",
  "phone.call_ended": "Call ended",
  "google.signed_in": "Signed in to Google",
  "google.signed_out": "Signed out of Google",
  "google.grant_revoked": "Google sign-in revoked",
  "runner.enrolled": "Runner enrolled",
  "runner.removed": "Runner removed",
  "runner.connected": "Runner connected",
  "runner.lost": "Runner lost",
  "backup.started": "Backup started",
  "backup.passed": "Backup made and tested",
  "backup.failed": "Backup failed",
  "sign_in.succeeded": "Signed in",
  "sign_in.failed": "Sign-in failed",
  "sign_in.locked_out": "Sign-ins locked out",
  signed_out: "Signed out",
  "gateway_key.failed": "Gateway Key refused",
  "gateway_key.locked_out": "Gateway Keys locked out",
};

/** The event types, grouped as the Activity Feed's type filter lists them. */
export const eventTypeGroups: readonly {
  readonly label: string;
  readonly types: readonly EventType[];
}[] = [
  {
    label: "Floors",
    types: [
      "floor.created",
      "floor.archived",
      "floor.renamed",
      "floor.stopped",
      "floor.continued",
      "new_product.started",
      "new_product.step_reached",
      "new_product.removed",
    ],
  },
  {
    label: "Agents",
    types: [
      "agent.created",
      "agent.removed",
      "agent.status_changed",
      "agent.queue_changed",
      "agent.fresh_start",
      "agent.context_usage",
      "contractor.added",
      "contractor.kept",
      "contractor.left",
    ],
  },
  {
    label: "Issues",
    types: [
      "issue.picked_up",
      "issue.triaged",
      "issue.flagged",
      "issue.routed",
      "owner.comment",
      "issue.assigned",
      "issue.agent_chosen",
      "issue.agent_choice_removed",
      "issue.closed",
      "issue.reopened",
      "repository.issues_changed",
      "issue.label_changed",
      "grilling.issue_filed",
      "handoff",
    ],
  },
  {
    label: "Manager",
    types: [
      "manager.decision",
      "manager.action_refused",
      "manager.issue_filed",
      "grilling.session_changed",
      "status_update.given",
    ],
  },
  {
    label: "Batches",
    types: [
      "batch.planned",
      "plan.checked",
      "plan.changes_requested",
      "batch.approved",
      "batch.started",
      "batch.kickoff_started",
      "batch.acknowledged",
      "batch.kickoff_ended",
      "batch.finished",
    ],
  },
  {
    label: "Memory",
    types: [
      "memory.proposed",
      "memory.curated",
      "memory.office_changed",
      "memory.role_proposed",
      "memory.role_changed",
    ],
  },
  {
    label: "Guidelines",
    types: [
      "guideline.approved",
      "guideline.awaiting",
      "guideline.dismissed",
      "guideline.proposed",
      "guideline.over_budget",
      "corrections.run_finished",
      "corrections.run_skipped",
      "corrections.run_failed",
    ],
  },
  {
    label: "Skill Proposals",
    types: [
      "skill_proposal.run_finished",
      "skill_proposal.run_skipped",
      "skill_proposal.run_failed",
      "skill_proposal.proposed",
      "skill_proposal.opened",
      "skill_proposal.rejected",
    ],
  },
  {
    label: "Request inbox",
    types: ["request.adopted", "request.dismissed"],
  },
  {
    label: "Coder trials",
    types: ["coder_trial.started", "coder_trial.ended"],
  },
  {
    label: "Reviewer trials",
    types: ["reviewer_trial.started", "reviewer_trial.ended"],
  },
  {
    label: "Model Recommendations",
    types: ["model_recommendation.approved"],
  },
  {
    label: "Bottleneck Reports",
    types: ["bottleneck_report.written", "bottleneck_report.applied"],
  },
  {
    label: "Competing Attempts",
    types: [
      "competing_attempts.started",
      "competing_attempts.chosen",
      "competing_attempts.worked_once",
    ],
  },
  {
    label: "Security alerts",
    types: [
      "security_alert.filed",
      "security_alert.added",
      "security_alert.settled",
      "security_alert.read_failed",
    ],
  },
  {
    label: "Dependency Upkeep",
    types: [
      "dependency_upkeep.filed",
      "dependency_upkeep.nothing_to_do",
      "dependency_upkeep.skipped",
      "dependency_upkeep.failed",
    ],
  },
  {
    label: "Campaigns",
    types: [
      "campaign.started",
      "campaign.sample_approved",
      "campaign.group_started",
      "campaign.group_ended",
      "campaign.paused",
      "campaign.resumed",
      "campaign.stopped",
      "campaign.ended",
    ],
  },
  {
    label: "Hooks",
    types: [
      "hook.added",
      "hook.changed",
      "hook.removed",
      "hook.run_started",
      "hook.run_finished",
      "hook.run_skipped",
    ],
  },
  {
    label: "Recurring Goals",
    types: [
      "recurring_goal.added",
      "recurring_goal.changed",
      "recurring_goal.removed",
      "recurring_goal.run_started",
      "recurring_goal.run_skipped",
      "recurring_goal.run_finished",
      "recurring_goal.run_failed",
    ],
  },
  { label: "Sweeps", types: ["sweep.ran"] },
  {
    label: "Sandboxes",
    types: [
      "sandbox.started",
      "sandbox.stopped",
      "sandbox.text",
      "sandbox.tool_call",
      "sandbox.diff",
      "grilling.fact_finding_started",
      "grilling.fact_finding_stopped",
    ],
  },
  {
    label: "Pull requests",
    types: [
      "repository.changed",
      "branch.pushed",
      "push.refused_secret",
      "pull_request.opened",
      "grilling.documents_written",
      "grilling.pull_request_opened",
      "review.posted",
      "review.dependent_code",
      "review.proof_held",
      "review.proof_failed",
      "review.proof_could_not_run",
      "review.premise_round",
      "qa.reported",
      "design.reported",
      "visual_evidence.captured",
      "test_strength.measured",
      "pull_request.risk_scored",
      "regression_budgets.measured",
      "flaky_test.proposed",
      "flaky_test.quarantined",
      "flaky_test.declined",
      "flaky_test.quarantine_ended",
      "flaky_test.failure_ignored",
      "exploration.started",
      "exploration.ended",
      "exploration.finding_decided",
      "preview.starting",
      "preview.running",
      "preview.stopped",
      "preview.failed",
      "pull_request.merged",
      "pull_request.held_back",
    ],
  },
  { label: "Releases", types: ["release.published"] },
  {
    label: "Deployments",
    types: ["deployment.approved", "deployment.started", "deployment.ended"],
  },
  {
    label: "Production Watch",
    types: [
      "production_error.filed",
      "production_error.settled",
      "production_error.cause_confirmed",
      "production_watch.limit_reached",
      "production_watch.read_failed",
    ],
  },
  {
    label: "Staged Rollouts",
    types: [
      "rollout.started",
      "rollout.suggested",
      "rollout.changed",
      "rollout.finished",
    ],
  },
  {
    label: "Outcome Checks",
    types: ["outcome.counting", "outcome.asked", "outcome.result"],
  },
  {
    label: "Merge Watch",
    types: [
      "merge_watch.broken",
      "merge_watch.check_rerun",
      "merge_watch.rerun_finished",
      "merge_watch.merge_held",
      "merge_watch.revert_opened",
      "merge_watch.chosen",
      "merge_watch.green",
    ],
  },
  { label: "Joint Batches", types: ["joint_batch.changed"] },
  { label: "Model calls", types: ["model_call.completed"] },
  {
    label: "Notices",
    types: ["notice.raised", "notice.dismissed", "notice.acted_on"],
  },
  { label: "Token Caps", types: ["cap.warning", "cap.reached"] },
  {
    label: "AI Accounts",
    types: [
      "ai_account.token_health",
      "ai_account.limit_changed",
      "ai_account.window_refreshed",
    ],
  },
  { label: "Settings", types: ["config.changed"] },
  { label: "Skills", types: ["skill.added", "skill.changed", "skill.removed"] },
  { label: "Roles", types: ["role.created", "role.changed", "role.removed"] },
  {
    label: "Floor Templates",
    types: [
      "floor_template.added",
      "floor_template.changed",
      "floor_template.removed",
    ],
  },
  {
    label: "Connections",
    types: [
      "connection.added",
      "connection.changed",
      "connection.removed",
      "connection.failing",
      "connection.recovered",
      "connection.delivery_expired",
      "telegram.linked",
      "telegram.unlinked",
      "telegram.message_acted",
      "phone.number_confirmed",
      "phone.number_removed",
      "phone.pin_set",
      "phone.call_ended",
      "google.signed_in",
      "google.signed_out",
      "google.grant_revoked",
    ],
  },
  {
    label: "Runners",
    types: [
      "runner.enrolled",
      "runner.removed",
      "runner.connected",
      "runner.lost",
    ],
  },
  {
    label: "Backups",
    types: ["backup.started", "backup.passed", "backup.failed"],
  },
  {
    label: "MCP Servers",
    types: ["mcp_server.added", "mcp_server.removed", "mcp_server.called"],
  },
  {
    label: "Sign-ins",
    types: [
      "sign_in.succeeded",
      "sign_in.failed",
      "sign_in.locked_out",
      "signed_out",
    ],
  },
  {
    label: "Gateway Keys",
    types: ["gateway_key.failed", "gateway_key.locked_out"],
  },
];

/** Each Stage, as the text names it. */
const stageNames = {
  work: "work",
  review: "review",
  qa: "QA",
  docs: "docs",
} as const;

/** A Role's fields, as `role.changed` lists them. */
const roleFieldNames: Partial<Record<string, string>> = {
  name: "name",
  stage: "Stage",
  description: "routing description",
  instructions: "instructions",
  skills: "Skills",
  deskDressing: "desk dressing",
  aiProvider: "suggested AI Provider",
  model: "suggested Model",
};

/** A Floor Template's parts, as `floor_template.changed` lists them. */
const templatePartNames: Partial<Record<string, string>> = {
  name: "name",
  description: "description",
  icon: "icon",
  theme: "3D theme",
  roles: "Roles and counts",
  settings: "settings",
  manager: "Manager's guidance",
  labels: "labels",
  skills: "Skills",
};

/** What a Floor Template not yet reviewed waits for. */
const waitsForReview =
  "; it waits for review before a Floor can be added from it.";

/** What the text needs to know beyond the event: names for ids. */
export interface EventNames {
  /** An Agent's name, or its id when unknown. */
  readonly agent: (agentId: string) => string;
  /** A Floor's name as the Owner chose it, or its id when unknown. */
  readonly floor?: (floorId: string) => string;
}

const idNames: EventNames = { agent: (agentId) => agentId };

const tokens = (count: number | null): string =>
  count === null ? "?" : count.toLocaleString("en-GB");

/** What a Runner had when it left goes back in the queue. */
const wentBack = (leases: number): string =>
  leases === 0
    ? ""
    : `: ${leases === 1 ? "1 piece" : `${String(leases)} pieces`} of work went back in the queue`;

const percent = (share: number): string =>
  `${String(Math.round(share * 100))}%`;

const stage = (label: string | null): string => label ?? "no stage";

/** `#1, #2 and #3`. */
const issueList = (issues: readonly number[]): string => {
  const named = issues.map((issue) => `#${String(issue)}`);
  return named.length <= 1
    ? named.join("")
    : `${named.slice(0, -1).join(", ")} and ${named.at(-1) ?? ""}`;
};

/** Who judged a triage, as the end of its sentence. */
const judgedBy: Record<TriageJudge, string> = {
  model: "",
  decision_model: " (by the Decision Model)",
  rules: " (by AI Office's rules)",
  owner: " (the Owner's choice)",
};

/** How a work Role was chosen, as the end of its sentence. */
const routedBy: Record<RouteJudge, string> = {
  model: "",
  label: " (by its role label)",
  owner: " (the Owner's choice)",
  plan: " (by its Batch's Plan)",
};

/** What AI Office did with an Owner Comment (FR-187). */
const ownerCommentDone: Record<OwnerCommentAction, string> = {
  recorded: "noted",
  answered_triage: "triage runs again with the answer",
  sent_back: "sent back to the coder",
  nothing_to_send_back: "nothing to send back",
  failed: "it could not be acted on",
};

/** Why the watchdog decided, as the end of its sentence. */
const watchdogReasons: Record<WatchdogTrigger, string> = {
  stalled: "it had stalled",
  failing: "it kept failing",
  near_cap: "its Review Loop is near its Round Cap",
};

/** One sentence (or line) saying what happened. */
const configScopeNames: Record<EventOfType<"config.changed">["scope"], string> =
  {
    office: "Office",
    floor: "Floor",
    agent: "Agent",
    gateway: "AI Gateway",
    security: "Security",
    communications: "Communications Agent",
    google: "Google sign-in",
    mcp: "MCP Servers",
  };

/** Who changed a setting (FR-179), for people. */
export function changedByText(by: ChangedBy): string {
  switch (by.kind) {
    case "password":
      return by.name;
    case "api_key":
      return `API key ${by.name}`;
    case "manager":
      return "the Manager";
    case "system":
      return "AI Office";
  }
}

/** A setting's key, for people: a Token Cap or Spend Cap by its period. */
export const settingName = (key: string): string => {
  const cap = /^(?:issues\.(\d+)\.)?tokenCaps\.(daily|monthly)$/.exec(key);
  if (cap !== null) {
    return `${cap[1] === undefined ? "" : `#${cap[1]} `}${cap[2] ?? ""} Token Cap`;
  }
  const spend = /^spendCaps\.(daily|monthly)$/.exec(key);
  if (spend !== null) {
    return `${spend[1] ?? ""} Spend Cap`;
  }
  const paid = /^paidFeatures\.(.+)\.(enabled|limit)$/.exec(key);
  if (paid !== null) {
    const [, of = "", what] = paid;
    return what === "limit"
      ? `Monthly limit of ${paidFeatureGroups.some((group) => group === of) ? paidFeatureGroupName(of as PaidFeatureGroup) : of}`
      : paidFeatures.some((feature) => feature === of)
        ? paidFeatureNames[of as PaidFeature]
        : of;
  }
  if (key === "dictation.model") {
    return "Dictation Model";
  }
  return key === "spendCaps.unpricedModels"
    ? "Models with no price under Spend Caps"
    : key;
};

type SettingValue = Extract<ConfigChange, { before: unknown }>["before"];

/** A setting's value, for people. */
export const settingValue = (value: SettingValue): string => {
  if (value === null) {
    return "none";
  }
  if (typeof value === "boolean") {
    return value ? "on" : "off";
  }
  if (typeof value === "number") {
    return value.toLocaleString("en-GB");
  }
  if (typeof value === "string") {
    return value === "" ? '""' : value;
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? "none" : value.map(settingValue).join(", ");
  }
  // A Spend Cap, in the currency it was given in and US dollars.
  const { amount, currency, limitUsd } = value;
  if (
    typeof amount === "number" &&
    typeof currency === "string" &&
    typeof limitUsd === "number"
  ) {
    return moneyInBoth(amount, currency, limitUsd);
  }
  const entries = Object.entries(value);
  return entries.length === 0
    ? "none"
    : entries
        .map(([key, each]) => `${key}: ${settingValue(each ?? null)}`)
        .join(", ");
};

/**
 * One setting's change (FR-178), for people; named `name` when given, as a
 * Role's field is.
 */
export const describeSettingChange = (
  change: ConfigChange,
  name: string = settingName(change.key),
): string => {
  if ("hidden" in change) {
    return `${name} changed, value hidden`;
  }
  if ("characters" in change) {
    const { before, after } = change.characters;
    return `${name} changed (${before.toLocaleString("en-GB")} → ${after.toLocaleString("en-GB")} characters)`;
  }
  return `${name} ${settingValue(change.before)} → ${settingValue(change.after)}`;
};

/**
 * A `config.changed` event (FR-180): "Floor web-shop: daily Token Cap
 * 2,000,000 → 5,000,000, by API key ci-tools". One from before values
 * were recorded names its keys.
 */
function describeConfigChange(
  event: EventOfType<"config.changed">,
  names: Required<EventNames>,
): string {
  const putBack = event.putsBack === undefined ? "" : "put back ";
  const by =
    event.by === undefined
      ? putBack && ", put back"
      : `, ${putBack}by ${changedByText(event.by)}`;
  if (event.changes === undefined || event.changes.length === 0) {
    return `${configScopeNames[event.scope]} settings changed: ${event.keys.join(", ")}${by}.`;
  }
  const subject =
    event.scope === "agent" && event.agentId !== undefined
      ? names.agent(event.agentId)
      : event.scope === "floor" && event.floorId !== undefined
        ? `Floor ${names.floor(event.floorId)}`
        : configScopeNames[event.scope];
  return `${subject}: ${event.changes.map((change) => describeSettingChange(change)).join("; ")}${by}`;
}

/** ", by …" for an event that records who made it; empty otherwise. */
const byText = (by: ChangedBy | undefined): string =>
  by === undefined ? "" : `, by ${changedByText(by)}`;

/** A Skill's field, as `skill.changed` records it: a file by its path. */
const skillFieldName = (key: string): string =>
  key.startsWith("files.") ? key.slice("files.".length) : key;

/**
 * A `role.changed` event: "Role "Merchandiser": instructions changed
 * (1,204 → 1,388 characters), by Adrian's laptop. It reaches 2 Agents from
 * their next task." One from before values were recorded names its fields.
 */
function describeRoleChange(event: EventOfType<"role.changed">): string {
  const reaches = `It reaches ${
    event.agents === 1 ? "1 Agent" : `${String(event.agents)} Agents`
  } from their next task.`;
  if (event.changes === undefined || event.changes.length === 0) {
    return `Role "${event.name}" changed: ${event.keys.map((key) => roleFieldNames[key] ?? key).join(", ")}${byText(event.by)}. ${reaches}`;
  }
  return `Role "${event.name}": ${event.changes
    .map((change) =>
      describeSettingChange(change, roleFieldNames[change.key] ?? change.key),
    )
    .join("; ")}${byText(event.by)}. ${reaches}`;
}

/**
 * A `skill.changed` event: "Skill "pdf-processing" edited: SKILL.md
 * changed (1,204 → 1,388 characters), by API key ci-tools."
 */
function describeSkillChange(event: EventOfType<"skill.changed">): string {
  const what = {
    edited: "edited",
    reviewed: "reviewed and enabled",
    enabled: "enabled",
    disabled: "disabled",
    updated: "updated from its source, and waits for your review",
    restored: `taken back to version ${String(event.restoredFrom ?? "")}`,
    configured: "replaced by a configuration import",
  }[event.change];
  // Turned on or off says it all; new files say what changed.
  const changes =
    ["edited", "updated", "restored", "configured"].includes(event.change) &&
    event.changes !== undefined
      ? event.changes.map((change) =>
          describeSettingChange(change, skillFieldName(change.key)),
        )
      : [];
  return `Skill "${event.name}" ${what}${
    changes.length === 0 ? "" : `: ${changes.join("; ")}`
  }${byText(event.by)}.`;
}

export function describeEvent(
  event: OfficeEvent,
  names: EventNames = idNames,
): string {
  const agent = names.agent;
  const floor = names.floor ?? ((floorId: string) => floorId);
  switch (event.type) {
    case "floor.created":
      return `Floor "${event.name}" added for ${event.repository}${
        event.template === undefined
          ? ""
          : `, from the ${event.template.name} Floor Template`
      }.`;
    case "floor.archived":
      return `Floor "${floor(event.floorId)}" archived.`;
    case "floor.stopped":
      return `Everything stopped on Floor "${floor(event.floorId)}".`;
    case "floor.continued":
      return `Floor "${floor(event.floorId)}" carries on working.`;
    case "floor.renamed":
      return `Floor "${event.previousName}" renamed "${event.name}".`;
    case "new_product.started":
      return `You started a new product, "${event.name}".`;
    case "new_product.step_reached":
      return event.step === "ready"
        ? `The new product "${event.name}" is ready for its first issue.`
        : `The new product "${event.name}" reached a new step: ${newProductStepWords[event.step].toLowerCase()}.`;
    case "new_product.removed":
      return `You removed the new product "${event.name}" before it was ready.`;
    case "agent.created":
      return `${event.name} joined as ${roleName(event.role)} (${event.model === "" ? event.aiProvider : `${event.aiProvider} ${event.model}`}).`;
    case "agent.removed":
      return `${agent(event.agentId)} was removed.`;
    // Contractors (FR-10, ADR 0004): Agents the Manager adds for a Batch.
    case "contractor.added":
      return `${agent(event.managerId)} added ${event.name}, a Contractor in ${
        event.oneOff
          ? `a one-off ${event.roleName} Role`
          : `the ${event.roleName} Role`
      }, ${
        event.kind === "research"
          ? "to research a chat request"
          : event.batchId === undefined
            ? "for a chat request's Batch"
            : `for Batch ${String(event.batchId)}`
      }.`;
    case "contractor.kept":
      return `The Owner kept ${agent(event.agentId)} on the team: no longer a Contractor.`;
    case "contractor.left":
      return `${event.name} left${
        event.batchId === undefined
          ? ""
          : `: Batch ${String(event.batchId)} needs it no more`
      }.`;
    case "agent.status_changed":
      return `${agent(event.agentId)} is ${event.status}${
        event.issue === undefined ? "" : ` on #${String(event.issue)}`
      }${event.reason === undefined ? "" : `: ${event.reason}`}.`;
    case "agent.queue_changed":
      return `${String(event.queued)} ${event.queued === 1 ? "task waits" : "tasks wait"} for ${agent(event.agentId)}.`;
    case "agent.fresh_start":
      return `${agent(event.agentId)} made a Fresh Start${
        event.issue === undefined ? "" : ` on #${String(event.issue)}`
      } (${
        event.trigger === "manual"
          ? "by hand"
          : `Context Usage ${percent(event.contextUsage)}`
      }).`;
    case "agent.context_usage":
      return event.active
        ? `${agent(event.agentId)}'s Context Usage is ${
            event.contextUsage === null
              ? "unknown"
              : contextUsageText(event.contextUsage)
          }${event.issue === undefined ? "" : ` on #${String(event.issue)}`}.`
        : `${agent(event.agentId)}'s session ended.`;
    case "issue.picked_up":
      return `Picked up #${String(event.issue)}: ${event.title}`;
    case "issue.triaged":
      return event.outcome === "clear"
        ? `${agent(event.agentId)} triaged #${String(event.issue)}: clear to work, ${issuePriorityLabels[event.priority].toLowerCase()} priority${event.size === undefined ? "" : `, ${event.size}`}${judgedBy[event.judgedBy]}.`
        : `${agent(event.agentId)} triaged #${String(event.issue)}: not clear enough to work, so it waits for the Owner${judgedBy[event.judgedBy]}.`;
    case "issue.flagged":
      return `${agent(event.agentId)} flagged #${String(event.issue)}: it looks like ${
        event.kind === "issue"
          ? `a duplicate of #${event.ref}`
          : event.kind === "pull_request"
            ? `pull request #${event.ref} fixed it already`
            : `commit ${event.ref.slice(0, 7)} fixed it already`
      }, so it waits for the Owner. "${event.reason}"`;
    case "issue.routed":
      return `${agent(event.agentId)} gave #${String(event.issue)} to the ${event.roleName} Role${routedBy[event.routedBy]}.`;
    case "owner.comment":
      return `The Owner commented on ${
        event.pullRequest === undefined
          ? `#${String(event.issue)}`
          : `pull request #${String(event.pullRequest)} for #${String(event.issue)}`
      }${
        event.path === undefined
          ? ""
          : ` at ${event.path}${event.line === undefined ? "" : `:${String(event.line)}`}`
      }: ${ownerCommentDone[event.action]}. "${event.text}"`;
    case "issue.assigned":
      return `#${String(event.issue)} assigned to ${agent(event.agentId)}.`;
    case "issue.agent_chosen":
      return `You gave #${String(event.issue)} to ${agent(event.agentId)}${
        event.handedOver && event.fromAgentId !== undefined
          ? `, who goes on from ${agent(event.fromAgentId)}'s work`
          : ""
      }.`;
    case "issue.agent_choice_removed":
      return `You let the Manager choose who works #${String(event.issue)}, not ${agent(event.agentId)} alone.`;
    case "issue.closed":
      return `#${String(event.issue)} was closed.`;
    case "issue.reopened":
      return `#${String(event.issue)} was opened again.`;
    case "repository.issues_changed":
      return `${String(event.changed)} ${event.changed === 1 ? "issue" : "issues"} changed on GitHub.`;
    case "issue.label_changed":
      return `#${String(event.issue)} moved from ${stage(event.from)} to ${stage(event.to)}${
        event.agentId === undefined ? "" : ` by ${agent(event.agentId)}`
      }.`;
    case "manager.decision": {
      const manager = agent(event.agentId);
      const work = `#${String(event.issue)} (${event.stage})`;
      const from =
        event.fromAgentId === undefined
          ? ""
          : ` from ${agent(event.fromAgentId)}`;
      const to =
        event.toAgentId === undefined ? "" : ` to ${agent(event.toAgentId)}`;
      const done: Record<typeof event.action, string> = {
        retry: `retried ${work}`,
        reassign: `reassigned ${work}${from}${to}`,
        relabel: `moved #${String(event.issue)} from ${event.stage} to ${event.to ?? "another stage"}`,
        pause: `paused ${
          event.fromAgentId === undefined
            ? "an Agent"
            : agent(event.fromAgentId)
        } after ${work}`,
        escalate: `escalated ${work} to the Owner${
          event.to === undefined ? "" : `, moving it to ${event.to}`
        }`,
      };
      return `${manager} ${done[event.action]}, as ${watchdogReasons[event.trigger]}.`;
    }
    case "manager.action_refused":
      return `${agent(event.agentId)} was refused "${event.action}"${
        event.issue === undefined ? "" : ` on #${String(event.issue)}`
      }: a Manager may never merge, change repository settings or raise a cap.`;
    case "plan.checked":
      return event.unchecked
        ? `No reviewer answered the Plan Check of Batch ${String(event.batchId)}, so its Plan went ahead unchecked.`
        : `${String(event.answered)} of ${String(event.reviewers)} reviewers checked Batch ${String(event.batchId)}'s Plan: ${String(event.findings)} ${event.findings === 1 ? "finding" : "findings"}, ${String(event.accepted)} accepted by ${agent(event.agentId)} in version ${String(event.planVersion)}.`;
    case "plan.changes_requested":
      return `The Owner asked ${agent(event.agentId)} for changes to version ${String(event.planVersion)} of Batch ${String(event.batchId)}'s Plan: "${event.note}"`;
    case "batch.planned":
      return `${agent(event.agentId)} ${
        event.editedFrom === undefined
          ? "drafted"
          : event.changesRequested === true
            ? `replanned the changes the Owner asked for to version ${String(event.editedFrom)} as`
            : `replanned the Owner's edits to version ${String(event.editedFrom)} as`
      } version ${String(event.planVersion)} of Batch ${String(event.batchId)}'s Plan${
        event.draftedBy === "rules" ? ", by AI Office's rules" : ""
      }${
        event.specSessionId === undefined
          ? ""
          : `, for the issues filed from the Spec of Grilling Session ${String(event.specSessionId)}`
      }: ${issueList(event.issues)}.${
        event.filed === undefined
          ? ""
          : ` It filed ${issueList(event.filed)} for them, unworked until the Owner approves it.`
      }`;
    case "batch.approved":
      return event.specSessionId !== undefined
        ? `Approved by the tasks you confirmed in the Spec of Grilling Session ${String(event.specSessionId)}: version ${String(event.planVersion)} of Batch ${String(event.batchId)}'s Plan, by ${agent(event.agentId)}.`
        : event.start !== undefined
          ? `Approved as you pressed Start: version ${String(event.planVersion)} of Batch ${String(event.batchId)}'s Plan, by ${agent(event.agentId)}. You read: “${visibleText(event.start.summary)}”`
          : event.messageId === undefined
            ? `The Owner approved version ${String(event.planVersion)} of Batch ${String(event.batchId)}'s Plan, by ${agent(event.agentId)}.`
            : `Approved by your request in Manager chat: version ${String(event.planVersion)} of Batch ${String(event.batchId)}'s Plan, by ${agent(event.agentId)}.`;
    case "batch.started":
      return event.issues.length === 0
        ? `Batch ${String(event.batchId)} started; each of its issues waits for the issues it depends on.`
        : `Batch ${String(event.batchId)} started: work started on ${issueList(event.issues)}.`;
    case "batch.kickoff_started":
      return `${agent(event.agentId)} presented version ${String(event.planVersion)} of Batch ${String(event.batchId)}'s Plan at the Kickoff${
        event.agentIds.length === 0
          ? ", with no Agents assigned to acknowledge it"
          : ` to ${event.agentIds.map(agent).join(", ")}`
      }.`;
    case "batch.acknowledged":
      return `${agent(event.agentId)} acknowledged Batch ${String(event.batchId)}'s Plan${
        event.response === "ok"
          ? `: OK${event.by === "rules" ? " (by AI Office's rules)" : ""}.`
          : ` with a concern: ${event.concern ?? ""}`
      }`;
    case "batch.kickoff_ended":
      return `Batch ${String(event.batchId)}'s Kickoff ended${
        event.concerns === 0
          ? ", with no concerns."
          : `: ${String(event.concerns)} concern${event.concerns === 1 ? "" : "s"} on the whiteboard.`
      }`;
    case "batch.finished": {
      const parts = [
        `${String(event.merged)} of ${String(event.issues.length)} merged`,
        ...(event.closed > 0 ? [`${String(event.closed)} closed`] : []),
        ...(event.blocked > 0 ? [`${String(event.blocked)} blocked`] : []),
        ...(event.notStarted > 0
          ? [`${String(event.notStarted)} not started`]
          : []),
      ];
      return `Batch ${String(event.batchId)} finished: ${parts.join(", ")}; ${event.tokens.toLocaleString("en")} tokens. ${agent(event.agentId)} presented the Wrap-up.`;
    }
    case "status_update.given":
      return event.trigger === "hourly"
        ? `${agent(event.agentId)} gave the Floor's hourly Status update, as its Agents work: ${String(event.agentIds.length + 1)} ${event.agentIds.length === 0 ? "Agent" : "Agents"} in the last hour, and today.`
        : `${agent(event.agentId)} gave the Floor's Status update${event.trigger === "daily" ? ", as it was opened first today" : ""}: ${String(event.agentIds.length + 1)} ${event.agentIds.length === 0 ? "Agent" : "Agents"} on ${dayName(event.reportedDay)}, and today.`;
    case "memory.proposed":
      return `${agent(event.agentId)} proposed ${
        event.entries.length === 1
          ? "an entry"
          : `${String(event.entries.length)} entries`
      } for the repository's memory: ${event.entries
        .map((entry) => `"${entry}"`)
        .join("; ")}.`;
    case "memory.curated": {
      const why =
        event.reason === "batch"
          ? `as Batch ${String(event.batchId ?? "?")} ended`
          : "in its weekly tidy-up";
      const by = event.curatedBy === "rules" ? ", by AI Office's rules" : "";
      return event.pullRequest === undefined
        ? `${agent(event.agentId)} curated the repository's memory ${why}${by}: nothing changed (${String(event.proposals)} ${event.proposals === 1 ? "proposal" : "proposals"} taken).`
        : `${agent(event.agentId)} curated the repository's memory ${why}${by}, in PR #${String(event.pullRequest)}: ${String(event.entries)} ${event.entries === 1 ? "entry" : "entries"}, ${String(event.added)} added and ${String(event.removed)} removed, from ${String(event.proposals)} ${event.proposals === 1 ? "proposal" : "proposals"}.`;
    }
    case "memory.office_changed":
      return `The Owner changed the office-wide memory: ${String(event.added)} ${event.added === 1 ? "line" : "lines"} added and ${String(event.removed)} removed (${event.characters.toLocaleString("en-GB")} characters now).`;
    case "memory.role_proposed": {
      const entries =
        event.entries.length === 0
          ? "nothing"
          : `${event.entries.length === 1 ? "an entry" : `${String(event.entries.length)} entries`} (${event.entries
              .map((entry) => `"${entry}"`)
              .join("; ")})`;
      const refused =
        event.refused === 0
          ? ""
          : `; ${event.refused === 1 ? "one was" : `${String(event.refused)} were`} refused for looking like a credential`;
      return `${agent(event.agentId)} proposed ${entries} for the ${roleName(event.role)} memory, on #${String(event.issue)}${refused}.`;
    }
    case "memory.role_changed": {
      const who =
        event.by === "owner"
          ? "The Owner"
          : agent(event.agentId ?? "the Manager");
      const what = {
        recommended: "recommended",
        accepted: "accepted",
        rejected: "rejected",
        removed: "removed",
      }[event.change];
      const from = event.change === "removed" ? "from" : "for";
      return `${who} ${what} "${event.text}" ${from} the ${roleName(event.role)} memory${
        event.reason === undefined
          ? ""
          : `: ${event.reason.replace(/[.!?]+$/, "")}`
      }.`;
    }
    case "guideline.approved":
      return `Guideline "${event.name}" approved: ${
        {
          owner_merge:
            event.pullRequest === undefined
              ? "the Owner merged the pull request that changed it"
              : `the Owner merged PR #${String(event.pullRequest)}, which changed it`,
          owner_push: "the Owner pushed the commit that changed it",
          owner_admin: "the Owner approved it in the Floor admin",
        }[event.approval]
      }. Agents follow this version.`;
    case "guideline.awaiting":
      return `Guideline "${event.name}" changed${
        event.sha === undefined ? "" : ` in ${event.sha.slice(0, 7)}`
      }, which the Owner neither merged nor pushed: it awaits the Owner's approval, and Agents keep the last version the Owner approved.`;
    case "guideline.dismissed":
      return `The Owner dismissed the change to Guideline "${event.name}": Agents keep the last version the Owner approved.`;
    case "guideline.proposed":
      return `${agent(event.agentId)} proposed ${
        event.new ? "a new Guideline" : "a change to Guideline"
      } "${event.name}" ${
        event.corrections === undefined
          ? `on #${String(event.issue)}`
          : `from ${String(event.corrections)} Corrections that repeat`
      }: it waits for the Owner in the Floor admin, and no Agent gets it unless the Owner merges it.`;
    case "guideline.over_budget": {
      const names = event.leftOut.map((name) => `"${name}"`);
      const list =
        names.length === 1
          ? (names[0] ?? "")
          : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
      const task = {
        work: "work",
        review: "review",
        qa: "QA",
        docs: "docs",
        design: "design review",
        triage: "triage",
        plan: "Plan",
        chat: "chat",
      }[event.task];
      return `${
        event.agentId === undefined ? "A" : `${agent(event.agentId)}'s`
      } ${task}${
        event.issue === undefined ? "" : ` of #${String(event.issue)}`
      } left out Guideline${event.leftOut.length === 1 ? "" : "s"} ${list}: the Guidelines it was to follow have ${event.characters.toLocaleString("en-GB")} characters, over the ${event.budget.toLocaleString("en-GB")} a prompt carries.`;
    }
    case "recurring_goal.added":
      return `The Owner added the Recurring Goal "${event.name}", which comes round ${event.frequency}.`;
    case "recurring_goal.changed":
      return event.by === "failures"
        ? `The Recurring Goal "${event.name}" turned itself off after ${String(recurringGoalFailuresToTurnOff)} failed runs in a row: the Owner can turn it on again in the Floor admin.`
        : `The Owner changed the Recurring Goal "${event.name}" (${event.fields.join(", ")})${
            event.fields.includes("enabled")
              ? event.enabled
                ? ": it is on."
                : ": it is off."
              : "."
          }`;
    case "recurring_goal.removed":
      return `The Owner deleted the Recurring Goal "${event.name}".`;
    case "recurring_goal.run_started":
      return `The Recurring Goal "${event.name}" started a run${event.by === "owner" ? ", as the Owner asked" : ", on its schedule"}.`;
    case "recurring_goal.run_skipped":
      return `The Recurring Goal "${event.name}" skipped a run: ${recurringGoalSkipText[event.reason]}.`;
    case "recurring_goal.run_finished":
      return event.batchId === null
        ? `The Recurring Goal "${event.name}" ran its Sweep and filed ${event.issues.map((number) => `#${String(number)}`).join(", ")}, which wait for the Owner: it proposed no Plan.`
        : `The Recurring Goal "${event.name}" filed ${event.issues.length === 0 ? "no new issues" : event.issues.map((number) => `#${String(number)}`).join(", ")} and proposed Batch ${String(event.batchId)}'s Plan, which waits for the Owner's approval.`;
    case "recurring_goal.run_failed":
      return `The Recurring Goal "${event.name}" failed: ${event.reason}.${event.turnedOff ? " It turned itself off." : ""}`;
    case "corrections.run_finished":
      return `The Manager read ${event.corrections === 1 ? "1 Correction" : `${String(event.corrections)} Corrections`} for the week and ${
        event.proposals === 0
          ? "found nothing that repeats: it proposed no Guideline"
          : `proposed ${event.proposals === 1 ? "a Guideline" : `${String(event.proposals)} Guidelines`}, which wait for the Owner`
      }.`;
    case "corrections.run_skipped":
      return `The weekly run over Corrections was skipped: ${correctionRunSkipText[event.reason]}.`;
    case "corrections.run_failed":
      return `The weekly run over Corrections failed: ${event.reason}.`;
    case "skill_proposal.run_finished":
      return `The Manager read ${event.issues === 1 ? "1 merged issue" : `${String(event.issues)} merged issues`} for steps that repeat and ${event.proposed ? "proposed a Skill, which waits for the Owner" : "proposed no Skill"}.${event.dropped === 0 ? "" : ` ${event.dropped === 1 ? "1 other was" : `${String(event.dropped)} others were`} dropped by its checks.`}`;
    case "skill_proposal.run_skipped":
      return `The weekly look for Skills to propose was skipped: ${skillProposalSkipText[event.reason]}.`;
    case "skill_proposal.run_failed":
      return `The weekly look for Skills to propose failed: ${event.reason}.`;
    case "skill_proposal.proposed":
      return `The Manager proposed ${event.new ? "a new Skill" : "a change to the Skill"}, ${event.name}, from the same steps on ${event.issues.map((issue) => `#${String(issue)}`).join(", ")}. It waits for the Owner.`;
    case "skill_proposal.opened":
      return `The Owner opened the proposed Skill ${event.name} as PR #${String(event.pullRequest)}.`;
    case "skill_proposal.rejected":
      return `The Owner rejected the proposed Skill ${event.name}.`;
    case "request.adopted":
      return `The Owner adopted request #${String(event.from)} in their own words, as issue #${String(event.issue)}.${event.reporterTold === null ? "" : event.reporterTold ? " The reporter was told." : " The reporter could not be told."}`;
    case "request.dismissed":
      return `The Owner dismissed ${event.issues.length === 1 ? "request" : "requests"} ${event.issues.map((issue) => `#${String(issue)}`).join(", ")} from the inbox.`;
    case "reviewer_trial.started":
      return `A Reviewer Trial of ${event.models.join(", ")} started over ${String(event.knownBugs)} Known Bugs on ${String(event.pullRequests)} pull ${event.pullRequests === 1 ? "request" : "requests"}.`;
    case "reviewer_trial.ended": {
      const over = `${String(event.compared)} of ${String(event.pullRequests)} pull ${event.pullRequests === 1 ? "request" : "requests"} compared`;
      return {
        finished: `The Reviewer Trial finished: ${over}.`,
        out_of_tokens: `The Reviewer Trial reached its token limit: ${over}.`,
        stopped: `The Reviewer Trial was stopped: ${over}.`,
        interrupted: `AI Office restarted during the Reviewer Trial: ${over}.`,
        failed: `The Reviewer Trial failed: ${event.reason} (${over})`,
      }[event.status];
    }
    case "coder_trial.started":
      return `A Coder Trial of ${event.models.join(", ")} started over ${String(event.issues)} finished issues, with a limit of ${event.tokenLimit.toLocaleString("en-GB")} tokens.`;
    case "coder_trial.ended": {
      const over = `${String(event.compared)} of ${String(event.issues)} issues compared`;
      return {
        finished: `The Coder Trial finished: ${over}.`,
        out_of_tokens: `The Coder Trial reached its token limit: ${over}.`,
        capped: `The Coder Trial reached a Token Cap or Spend Cap: ${over}.`,
        stopped: `The Coder Trial was stopped: ${over}.`,
        interrupted: `AI Office restarted during the Coder Trial: ${over}.`,
        failed: `The Coder Trial failed: ${event.reason} (${over})`,
      }[event.status];
    }
    case "model_recommendation.approved":
      return `The Owner approved a Model Recommendation: ${event.to} in place of ${event.from} for ${event.size} issues.`;
    case "bottleneck_report.written":
      return `The Bottleneck Report on the week of ${event.week} was written, over ${String(event.issues)} finished ${event.issues === 1 ? "issue" : "issues"}. ${event.suggestion === null ? "It suggests no change." : "It suggests one change."}`;
    case "bottleneck_report.applied":
      return `The Owner applied the Bottleneck Report's suggestion: ${event.change}`;
    case "competing_attempts.started":
      return `${event.models.join(", ")} each began an attempt at #${String(event.issue)}. The best carries on.`;
    case "competing_attempts.chosen":
      return `${event.model}'s attempt at #${String(event.issue)} (${event.letter} of ${String(event.attempts)}) carries on: ${event.reason}`;
    case "competing_attempts.worked_once":
      return `#${String(event.issue)} is worked once, not by ${String(event.attempts)} Competing Attempts: what is left of a ${event.reason === "token_cap" ? "Token Cap" : "Spend Cap"} might not cover them all.`;
    case "security_alert.filed":
      return `Issue #${String(event.issue)} was filed for ${event.alerts === 1 ? `a ${event.severity} security alert` : `${String(event.alerts)} security alerts, the worst ${event.severity}`}: ${event.subject}. It waits for the Owner.`;
    case "security_alert.added":
      return `${event.alerts === 1 ? "Another security alert was" : `${String(event.alerts)} more security alerts were`} added to issue #${String(event.issue)}: ${event.subject}.`;
    case "security_alert.settled":
      return `The security alerts of issue #${String(event.issue)} have all closed on GitHub: ${event.subject}.${event.closed ? " AI Office closed the issue." : ""}`;
    case "security_alert.read_failed":
      return `${alertKindNames[event.kind].name} could not be read: ${event.reason}.`;
    case "dependency_upkeep.filed":
      return `Issue #${String(event.issue)} was filed for this week's ${String(event.upgrades)} dependency ${event.upgrades === 1 ? "upgrade" : "upgrades"}. ${String(event.leftOut)} left out, ${String(event.majors)} major ${event.majors === 1 ? "version" : "versions"} listed.`;
    case "dependency_upkeep.nothing_to_do":
      return `No dependency has an upgrade to make this week. ${String(event.leftOut)} left out, ${String(event.majors)} major ${event.majors === 1 ? "version" : "versions"} listed.`;
    case "dependency_upkeep.skipped":
      return `Dependency Upkeep made no pull request: the last one's issue, #${String(event.issue)}, is still open.`;
    case "dependency_upkeep.failed":
      return `Dependency Upkeep failed: ${event.reason}`;
    case "campaign.started":
      return `The Campaign “${event.name}” started, over ${String(event.places)} ${event.places === 1 ? "file" : "files"}.`;
    case "campaign.sample_approved":
      return `The Owner merged the sample of the Campaign “${event.name}”, PR #${String(event.pullRequest)}. The rest follow it.`;
    case "campaign.group_started":
      return `The Campaign “${event.name}” began ${event.sample ? "its sample" : `group ${String(event.group)}`}, ${String(event.files)} ${event.files === 1 ? "file" : "files"}, as issue #${String(event.issue)}.`;
    case "campaign.group_ended":
      return `Group ${String(event.group)} of the Campaign “${event.name}”, issue #${String(event.issue)}, ${event.outcome === "merged" ? "merged." : `failed: ${event.reason}`}`;
    case "campaign.paused":
      return `The Owner paused the Campaign “${event.name}”.`;
    case "campaign.resumed":
      return `The Owner resumed the Campaign “${event.name}”.`;
    case "campaign.stopped":
      return `The Campaign “${event.name}” stopped, as two groups failed in a row. The last: ${event.reason}`;
    case "campaign.ended":
      return `The Campaign “${event.name}” ${event.outcome === "finished" ? "finished" : "was ended by the Owner"}: ${String(event.done)} done, ${String(event.left)} left.`;
    case "sweep.ran": {
      const by =
        event.by === "owner" ? "the Owner ran" : "a Recurring Goal ran";
      const notAgain =
        event.notFiledAgain === 0
          ? ""
          : ` ${String(event.notFiledAgain)} it found ${event.notFiledAgain === 1 ? "is" : "are"} open already, so ${event.notFiledAgain === 1 ? "it was" : "they were"} not filed again.`;
      if (event.outcome === "failed") {
        return `The /${event.sweep} Sweep ${by} failed: ${event.reason ?? "no reason given"}.`;
      }
      return event.outcome === "nothing_new"
        ? `The /${event.sweep} Sweep ${by} filed nothing new.${notAgain}`
        : `The /${event.sweep} Sweep ${by} filed ${event.filed.map((number) => `#${String(number)}`).join(", ")}, labelled sweep:${event.sweep}, for the Owner to hand over.${notAgain}`;
    }
    case "hook.added":
      return `The Owner added the Hook "${event.name}": ${hookTriggerText({
        trigger: event.trigger,
        stage: null,
        labels: [],
        filePatterns: [],
      })}.`;
    case "hook.changed":
      return event.by === "failures"
        ? `The Hook "${event.name}" turned itself off after ${String(hookFailuresToTurnOff)} failed runs in a row: the Owner can turn it on again in the Floor admin.`
        : `The Owner changed the Hook "${event.name}" (${event.fields.join(", ")})${
            event.fields.includes("enabled")
              ? event.enabled
                ? ": it is on"
                : ": it is off"
              : ""
          }.`;
    case "hook.removed":
      return `The Owner deleted the Hook "${event.name}".`;
    case "hook.run_started":
      return `${
        event.agentId === undefined ? "No Agent" : agent(event.agentId)
      } started running /${event.skillName} for the Hook "${event.name}"${hookSubject(event)}.`;
    case "hook.run_finished":
      return event.outcome === "succeeded"
        ? `${
            event.agentId === undefined ? "The" : `${agent(event.agentId)}'s`
          } run of the Hook "${event.name}"${hookSubject(event)} finished${
            event.url === undefined
              ? ""
              : ", and its answer is posted on GitHub"
          }.`
        : `${
            event.agentId === undefined ? "A" : `${agent(event.agentId)}'s`
          } run of the Hook "${event.name}"${hookSubject(event)} failed${
            event.error === undefined
              ? ""
              : `: ${event.error.replace(/[.!?]+$/, "")}`
          }${
            event.turnedOff
              ? `. That is ${String(event.failures)} in a row, so the Hook is off now.`
              : "."
          }`;
    case "hook.run_skipped":
      return `The Hook "${event.name}" did not run${hookSubject(event)}: ${
        event.reason === "rate_limited"
          ? "it has made all the runs it may this hour"
          : event.reason === "paid_feature"
            ? "Webhook Hooks are off, or at their monthly limit"
            : "a run of it is going on the same issue or pull request"
      }.`;
    case "sandbox.started":
      return `${agent(event.agentId)} started a sandbox for #${String(event.issue)} on ${event.branch}.`;
    case "sandbox.stopped":
      return `${agent(event.agentId)}'s sandbox for #${String(event.issue)} ${
        {
          finished: "finished",
          failed: "failed",
          cancelled: "was cancelled",
          timed_out: "timed out",
          fresh_start: "stopped for a Fresh Start",
          handed_over: "stopped, to give its work to another Agent",
        }[event.outcome]
      }.`;
    case "grilling.session_changed": {
      const session = `Grilling Session ${String(event.sessionId)}`;
      const round = `round ${String(event.round)}`;
      const open = `${String(event.openQuestions)} ${event.openQuestions === 1 ? "question" : "questions"} open`;
      const settled = `${String(event.decisions)} ${event.decisions === 1 ? "decision" : "decisions"} settled`;
      return {
        started: `${agent(event.agentId)} started ${session}, in the meeting room.`,
        round: `${agent(event.agentId)} asked ${round} of ${session}: ${open}, ${settled}.`,
        settled: `${session}, ${round}: ${open}, ${settled}.`,
        paused: `${session} was paused in ${round}, with ${open} and ${settled}.`,
        resumed: `${session} was resumed in ${round}, with ${open} and ${settled}.`,
        ended: `${session} ended with ${settled}.`,
      }[event.change];
    }
    case "grilling.fact_finding_started":
      return `${agent(event.agentId)} started a read-only sandbox to find a fact for Grilling Session ${String(event.sessionId)}.`;
    case "grilling.fact_finding_stopped":
      return `${agent(event.agentId)}'s read-only sandbox for Grilling Session ${String(event.sessionId)} ${
        {
          found: "found the fact",
          unanswered: "finished without an answer",
          failed: "failed",
          cancelled: "was cancelled",
          timed_out: "timed out",
        }[event.outcome]
      }.`;
    case "sandbox.text":
      return event.text;
    case "sandbox.tool_call":
      return `${event.name} ${event.args}`;
    case "sandbox.diff":
      return `${agent(event.agentId)} changed ${event.path} (+${String(event.added)} −${String(event.removed)}).`;
    case "repository.changed":
      return `GitHub reported ${
        {
          push: "a push",
          pull_request: "a pull request change",
          check_run: "a check run",
          check_suite: "a check suite",
        }[event.change]
      } on the Floor's repository.`;
    case "branch.pushed":
      return `${event.branch} pushed for #${String(event.issue)} with ${String(event.commits)} new ${event.commits === 1 ? "commit" : "commits"} by ${agent(event.agentId)}${
        event.rebase === undefined
          ? ""
          : event.rebase.outcome === "up_to_date"
            ? `, already on ${event.rebase.onto}`
            : event.rebase.outcome === "rebased"
              ? `, rebased onto ${event.rebase.onto} at ${event.rebase.base.slice(0, 7)}`
              : `, not rebased onto ${event.rebase.onto}: ${event.rebase.files === undefined || event.rebase.files.length === 0 ? "it conflicts" : `${event.rebase.files.join(", ")} conflict`}`
      }.`;
    case "push.refused_secret":
      return `${event.branch} not pushed for #${String(event.issue)}, by ${agent(event.agentId)}: ${event.found
        .map(
          ({ name, file }) =>
            `Floor Secret ${name} is in ${file ?? "a commit message"}`,
        )
        .join("; ")}. Handed to the Owner.`;
    case "pull_request.opened":
      return `Pull request #${String(event.pullRequest)} opened for #${String(event.issue)}, by ${agent(event.agentId)}.`;
    case "grilling.documents_written":
      return `${agent(event.agentId)} wrote ${String(event.files)} ${event.files === 1 ? "document" : "documents"} of Grilling Session ${String(event.sessionId)} on ${event.branch}.`;
    case "grilling.pull_request_opened":
      return `Pull request #${String(event.pullRequest)} opened with the documents of Grilling Session ${String(event.sessionId)}, by ${agent(event.agentId)}.`;
    case "manager.issue_filed":
      return `${agent(event.agentId)} filed issue #${String(event.issue)} "${event.title}" for the Owner's chat request.`;
    case "grilling.issue_filed":
      return `Issue #${String(event.issue)} "${event.title}" filed from Grilling Session ${String(event.sessionId)}, drafted by ${agent(event.agentId)}${event.blockedBy.length === 0 ? "" : `, blocked by ${event.blockedBy.map((number) => `#${String(number)}`).join(", ")}`}.`;
    case "pull_request.merged":
      return `Pull request #${String(event.pullRequest)} for #${String(event.issue)} merged by the GitHub App, ${event.by === "owner" ? "as the Owner approved it" : "as the Merge Policy allowed"}.`;
    case "release.published":
      return `${event.tag} released, as the Owner approved it, with ${String(event.pullRequests)} pull request${event.pullRequests === 1 ? "" : "s"}${event.anyway ? ", though a check on its commit had not passed" : ""}.`;
    case "deployment.approved":
      return `The Owner approved ${event.rollback ? "rolling" : "deploying"} ${event.name} ${event.rollback ? "back " : ""}to ${event.sha.slice(0, 7)}.`;
    case "deployment.started":
      return `${event.rollback ? "Rolling" : "Deploying"} ${event.name} ${event.rollback ? "back " : ""}to ${event.sha.slice(0, 7)}, ${event.rollback ? "without" : "with"} ${String(event.pullRequests)} pull request${event.pullRequests === 1 ? "" : "s"}.`;
    case "deployment.ended":
      return `The ${event.rollback ? "rollback" : "Deployment"} of ${event.sha.slice(0, 7)} to ${event.name} ${{ succeeded: "succeeded", failed: "failed", cancelled: "was cancelled", unknown: "has no known end" }[event.state]}.`;
    case "production_error.filed":
      return `Issue #${String(event.issue)} was filed for a Production Error seen ${event.occurrences === 1 ? "once" : `${String(event.occurrences)} times`}${event.returned ? ", which came back after its fix" : ""}. It waits for the Owner.`;
    case "production_error.settled":
      return `The Production Error of issue #${String(event.issue)} is resolved in Sentry.${event.closed ? " AI Office closed the issue." : ""}`;
    case "production_error.cause_confirmed":
      return event.pullRequest === null
        ? `The Owner took back the cause of issue #${String(event.issue)}'s Production Error.`
        : `The Owner confirmed that pull request #${String(event.pullRequest)} caused issue #${String(event.issue)}'s Production Error.`;
    case "production_watch.limit_reached":
      return `${String(event.limit)} Production Error${event.limit === 1 ? " was" : "s were"} filed today, the Floor's limit. ${String(event.waiting)} more wait${event.waiting === 1 ? "s" : ""}.`;
    case "production_watch.read_failed":
      return `Production Errors could not be read: ${event.reason}.`;
    case "rollout.started":
      return `The Owner started a Staged Rollout of ${event.flag}${event.issue === undefined ? "" : ` for issue #${String(event.issue)}`}.`;
    case "rollout.suggested":
      return `${{ widen: `Widening ${event.flag} to ${String(event.percent)}% is suggested`, turn_off: `Turning ${event.flag} off is suggested`, too_few: `Too few errors to tell how ${event.flag} is doing` }[event.verdict]}: ${String(event.before)} errors before the last step, ${String(event.since)} since.`;
    case "rollout.changed":
      return `${event.flag} went from ${String(event.from)}% to ${String(event.to)}% in production, as the Owner approved it.`;
    case "rollout.finished":
      return `${event.flag} is fully rolled out. Issue #${String(event.issue)} takes it out of the code.`;
    case "outcome.counting":
      return `The work of the Spec ${event.spec} is live. Its outcome is looked at on ${event.dueAt.slice(0, 10)}.`;
    case "outcome.asked":
      return `The Owner was asked for the figures of the Spec ${event.spec}'s outcome.`;
    case "outcome.result":
      return `The outcome of the Spec ${event.spec} ${{ met: "was met", missed: "was missed", cant_tell: "can't be told" }[event.result]}: ${event.figures}. The figure does not show what caused it.`;
    case "pull_request.held_back": {
      const why = [
        ...(event.path === undefined || event.pattern === undefined
          ? event.rules.includes("owner_only_path")
            ? ["it changes an Owner-only Path"]
            : []
          : [
              `it changes ${event.path}, an Owner-only Path (${event.pattern})`,
            ]),
        ...(event.lines === undefined || event.limit === undefined
          ? []
          : [
              `it changes ${event.lines.toLocaleString("en-GB")} lines, over the Floor's limit of ${event.limit.toLocaleString("en-GB")}`,
            ]),
      ];
      return `Pull request #${String(event.pullRequest)} for #${String(event.issue)} was not merged automatically${why.length === 0 ? "" : `, as ${why.join(", and ")}`}: it went to the Owner.`;
    }
    case "merge_watch.broken": {
      const suspects = event.suspects.map(({ pullRequest, sha }) =>
        pullRequest === undefined
          ? `the push ${sha.slice(0, 7)}`
          : `PR #${String(pullRequest)}`,
      );
      return `The default branch, ${event.branch}, is broken: ${event.checks.join(", ")} ${event.checks.length === 1 ? "fails" : "fail"} at ${event.sha.slice(0, 7)}.${suspects.length === 0 ? "" : ` Suspects: ${suspects.join(", ")}.`}`;
    }
    case "merge_watch.check_rerun":
      return `${event.check} failed on the default branch at ${event.sha.slice(0, 7)}, and is being re-run once.`;
    case "merge_watch.rerun_finished":
      return event.result === "passed"
        ? `${event.check} passed when re-run at ${event.sha.slice(0, 7)}: a flaky failure, so the default branch is not broken.`
        : `${event.check} failed again when re-run at ${event.sha.slice(0, 7)}.`;
    case "merge_watch.merge_held":
      return `Pull request #${String(event.pullRequest)} for #${String(event.issue)} is held: the default branch is broken (${event.checks.join(", ")}).`;
    case "merge_watch.revert_opened":
      return `Pull request #${String(event.pullRequest)} opened to revert pull request #${String(event.reverts)}. Only the Owner merges it.`;
    case "merge_watch.chosen":
      return event.choice === "revert"
        ? `The Owner merged the revert${event.pullRequest === undefined ? "" : `, pull request #${String(event.pullRequest)}`}.`
        : event.choice === "fix"
          ? `The Owner asked for a fix${event.issue === undefined ? "" : `: issue #${String(event.issue)} was filed, at the front of the queue`}.`
          : "The Owner will fix the default branch. Automatic merges stay paused until it is green.";
    case "merge_watch.green":
      return `The default branch, ${event.branch}, is green again at ${event.sha.slice(0, 7)}.`;
    case "joint_batch.changed": {
      const joint = `Joint Batch ${String(event.jointBatchId)}`;
      const version =
        event.planVersion === undefined
          ? ""
          : ` version ${String(event.planVersion)} of`;
      return {
        planning: `The leading Manager is planning ${joint} across its Floors.`,
        planned: `Every Floor's Manager has checked${version} the Plan of ${joint}: it waits for the Owner.`,
        not_planned: `${joint} could not be planned, so nothing new was filed.`,
        approved: `The Owner approved${version} the Plan of ${joint}: each Floor's issues are filed, and its Batch starts.`,
        discarded: `The Owner discarded${version} the Plan of ${joint}.`,
        failed: `An issue of ${joint} needs the Owner: only what depends on it waits.`,
        recovered: `Nothing holds ${joint} back any more.`,
        stopped: `The Owner stopped ${joint}. What merged stays.`,
        finished: `${joint} finished.`,
      }[event.change];
    }
    case "review.posted":
      return `${agent(event.agentId)} reviewed pull request #${String(event.pullRequest)} for #${String(event.issue)} (round ${String(event.round)}): ${reviewVerdictLabels[event.verdict].toLowerCase()}, with ${String(event.blocking)} blocking ${event.blocking === 1 ? "comment" : "comments"} and ${String(event.nits)} ${event.nits === 1 ? "nit" : "nits"}.`;
    case "review.dependent_code": {
      const names = `${event.namesTotal.toLocaleString("en-GB")} ${event.namesTotal === 1 ? "name" : "names"}`;
      const seconds = `${(event.durationMs / 1000).toFixed(1)} s`;
      const why = event.reason === undefined ? "" : ` (${event.reason})`;
      return `Dependent Code for PR #${String(event.pullRequest)}: ${names}, ${
        event.outcome === "searched"
          ? `${event.matches.toLocaleString("en-GB")} ${event.matches === 1 ? "match" : "matches"}, ${event.shown.toLocaleString("en-GB")} shown`
          : event.outcome === "timed_out"
            ? `the search ran out of time${why}`
            : `the search failed${why}`
      }, ${seconds}`;
    }
    case "review.proof_held":
    case "review.proof_failed":
    case "review.proof_could_not_run": {
      const what = `${agent(event.agentId)}'s ${event.kind === "test" ? "Test" : "Command"} Proof on ${event.path} line ${String(event.line)} of pull request #${String(event.pullRequest)} for #${String(event.issue)} (round ${String(event.round)})`;
      if (event.type === "review.proof_held") {
        return `${what} held: \`${event.command}\` showed the failure, so the comment blocks.`;
      }
      if (event.type === "review.proof_failed") {
        return `${what} didn't hold: \`${event.command}\` didn't show the failure, so the comment is Unproven.`;
      }
      return `${what} couldn't run (${event.reason === "timed_out" ? "it timed out" : event.reason === "command_not_found" ? "its command was not found" : "the sandbox could not make the copy"}), so the comment is Unproven.`;
    }
    case "review.premise_round":
      return event.outcome === "tested"
        ? `${agent(event.agentId)} worked a Premise Round on pull request #${String(event.pullRequest)} for #${String(event.issue)} (round ${String(event.round)}): ${event.premise === "" ? "it wrote no premise" : `"${event.premise}"`}.`
        : `The Review Loop on pull request #${String(event.pullRequest)} for #${String(event.issue)} stalled again after its Premise Round (round ${String(event.round)}), so it went to the Owner.`;
    case "qa.reported":
      return `${agent(event.agentId)} checked pull request #${String(event.pullRequest)} for #${String(event.issue)} (QA round ${String(event.round)}): ${event.result === "pass" ? "passed" : "failed"}.`;
    case "design.reported":
      return `${agent(event.agentId)} reviewed the UI of pull request #${String(event.pullRequest)} for #${String(event.issue)} (design round ${String(event.round)}): ${event.result === "pass" ? "approved" : "changes requested"}.`;
    case "visual_evidence.captured": {
      const what = `pull request #${String(event.pullRequest)} for #${String(event.issue)}`;
      return event.outcome === "captured"
        ? `${agent(event.agentId)} captured ${String(event.screens)} ${event.screens === 1 ? "screen" : "screens"} of ${what}.`
        : event.outcome === "no_screens"
          ? `${agent(event.agentId)} took no screenshots of ${what}: it changes no screens.`
          : `${agent(event.agentId)} could take no screenshots of ${what}.`;
    }
    case "test_strength.measured": {
      const what = `pull request #${String(event.pullRequest)} for #${String(event.issue)}`;
      if (event.outcome !== "measured") {
        return event.outcome === "nothing_to_measure"
          ? `Test Strength of ${what}: nothing to measure.`
          : `Test Strength of ${what} was not measured: ${event.reason}.`;
      }
      const gaps = [
        ...(event.filled === 0 ? [] : [`${String(event.filled)} filled by QA`]),
        ...(event.excused === 0
          ? []
          : [`${String(event.excused)} excused by QA`]),
        ...(event.left === 0 ? [] : [`${String(event.left)} left`]),
      ];
      return `The tests of ${what} noticed ${String(event.noticed)} of ${String(event.tried)} Planted Breaks${gaps.length === 0 ? "" : ` (${gaps.join(", ")})`}.`;
    }
    case "pull_request.risk_scored":
      return `Pull request #${String(event.pullRequest)} for #${String(event.issue)} is ${riskScoreLabels[event.score]} risk at ${shortSha(event.headSha)}: ${event.reasons.join(" ")}`;
    case "regression_budgets.measured":
      return `Regression Budgets of pull request #${String(event.pullRequest)} for #${String(event.issue)}: ${event.findings.map(({ text }) => text).join(" ")}`;
    case "flaky_test.proposed":
      return `\`${event.test}\` both failed and passed on ${String(event.commits)} commits: a Quarantine waits for you.`;
    case "flaky_test.quarantined":
      return `You put \`${event.test}\` in Quarantine until ${event.endsAt.slice(0, 10)}: #${String(event.issue)} is to fix it.`;
    case "flaky_test.declined":
      return `You kept \`${event.test}\` blocking.`;
    case "flaky_test.quarantine_ended":
      return `The Quarantine of \`${event.test}\` ended: ${quarantineEndTexts[event.reason]}.`;
    case "flaky_test.failure_ignored":
      return `The failed check ${event.check} was ignored at ${shortSha(event.sha)}${event.pullRequest === undefined ? "" : ` on pull request #${String(event.pullRequest)}`}: only quarantined tests failed (${event.tests.map((test) => `\`${test}\``).join(", ")}).`;
    case "exploration.started":
      return `${agent(event.agentId)} began exploring the Preview of pull request #${String(event.pullRequest)} for #${String(event.issue)}.`;
    case "exploration.ended":
      return `${agent(event.agentId)} explored pull request #${String(event.pullRequest)} for #${String(event.issue)} and found ${event.findings === 0 ? "nothing" : `${String(event.findings)} ${event.findings === 1 ? "fault" : "faults"}`}. ${explorationOutcomeTexts[event.outcome]}`;
    case "exploration.finding_decided":
      return event.issue === undefined
        ? `You dismissed what Exploratory QA found on pull request #${String(event.pullRequest)}: ${event.title}.`
        : `You made what Exploratory QA found on pull request #${String(event.pullRequest)} issue #${String(event.issue)}: ${event.title}.`;
    case "preview.starting":
      return `A Preview of pull request #${String(event.pullRequest)} is starting, at ${shortSha(event.headSha)}.`;
    case "preview.running":
      return `The Preview of pull request #${String(event.pullRequest)} is running, at ${shortSha(event.headSha)}.`;
    case "preview.stopped":
      return `The Preview of pull request #${String(event.pullRequest)} stopped: ${previewStopReasonText[event.reason]}.`;
    case "preview.failed":
      return `The Preview of pull request #${String(event.pullRequest)} failed: ${event.reason}`;
    case "handoff":
      // The Owner's own, sending work back to the coder (ADR 0022).
      return `${event.fromAgentId === "owner" ? "The Owner" : agent(event.fromAgentId)} handed #${String(event.issue)} to ${agent(event.toAgentId)} (${event.stage}): ${event.summary.changed}`;
    case "model_call.completed": {
      const caller =
        event.agentId !== undefined
          ? agent(event.agentId)
          : (event.ownerTool ?? "AI Office");
      return `${caller} called ${event.aiProvider}${
        event.model === null ? "" : ` ${event.model}`
      }: ${tokens(event.inputTokens)} in, ${tokens(event.outputTokens)} out (${String(event.status)}, ${String(event.latencyMs)} ms).`;
    }
    case "notice.raised":
      return `${event.kind === "action" ? "Action" : "Info"} Notice: ${event.title}`;
    case "notice.dismissed":
      return "A Notice was dismissed.";
    case "notice.acted_on":
      return `A Notice was acted on (${event.action}).`;
    case "cap.warning":
    case "cap.reached": {
      const who =
        event.level === "office"
          ? "The Office"
          : event.level === "floor"
            ? event.floorId === undefined
              ? "A Floor"
              : `Floor "${floor(event.floorId)}"`
            : event.level === "agent"
              ? event.agentId === undefined
                ? (event.ownerTool ?? "An Agent")
                : agent(event.agentId)
              : `#${String(event.issue ?? "")}`;
      const share = event.cap === 0 ? 1 : event.used / event.cap;
      return event.type === "cap.reached"
        ? `${who} reached its ${event.period} Token Cap (${tokens(event.used)} of ${tokens(event.cap)} tokens).`
        : `${who} used ${percent(share)} of its ${event.period} Token Cap (${tokens(event.used)} of ${tokens(event.cap)} tokens).`;
    }
    case "ai_account.token_health":
      return event.reauthenticationNeeded
        ? `${event.name} needs you to sign in again: its token could not be refreshed (${event.health}).`
        : `${event.name}'s token is ${event.health}, until ${new Date(event.expiresAt).toLocaleString()}.`;
    case "ai_account.limit_changed":
      return `${
        event.reason === null || event.until === null
          ? `${event.name} is serving again.`
          : `${event.name} is held back until ${new Date(event.until).toLocaleString()}: ${aiAccountLimitReasonLabels[event.reason].toLowerCase()}.`
      }${
        event.providerAvailable
          ? ""
          : ` No ${event.aiProvider} AI Account is left to serve.`
      }`;
    case "ai_account.window_refreshed": {
      const names = event.windows
        .map((window) => (window === "five_hour" ? "five-hour" : "weekly"))
        .join(" and ");
      const windows =
        event.windows.length > 1
          ? `new ${names} windows`
          : `a new ${names} window`;
      return event.served
        ? `Auto-refresh started ${windows} on ${event.name}${
            event.resetsAt === null
              ? "."
              : `; the five-hour window resets at ${new Date(event.resetsAt).toLocaleString()}.`
          }`
        : `Auto-refresh's request to ${event.name} was not served, so no new ${names} window started. It is sent again only once a later window resets.`;
    }
    case "mcp_server.added":
      return `MCP Server "${event.serverName}" added. Nobody may use it until you let them.`;
    case "mcp_server.removed":
      return `MCP Server "${event.serverName}" removed.`;
    case "mcp_server.called": {
      // The tool's name is the server's own text.
      const used = `${visibleText(event.tool)} with ${event.serverName}${
        event.issue === undefined ? "" : ` for #${String(event.issue)}`
      }`;
      switch (event.outcome) {
        case "ok":
          return `${agent(event.agentId)} used ${used}.`;
        case "tool_error":
          return `${agent(event.agentId)} used ${used}, and it said it could not do it.`;
        case "failed":
          return `${agent(event.agentId)} tried ${used}, and it went wrong.`;
        case "refused":
          return `${agent(event.agentId)} was refused ${used}.`;
        case "not_answered":
          return `${agent(event.agentId)} asked for ${used}, and was not answered in time.`;
      }
    }
    // Every outcome answers above.
    // eslint-disable-next-line no-fallthrough
    case "config.changed":
      if (event.floorSecret !== undefined) {
        const { name, stages, change } = event.floorSecret;
        const given = stages
          .map((stage) => floorSecretStageNames[stage])
          .join(" and ");
        const by =
          event.by === undefined ? "" : `, by ${changedByText(event.by)}`;
        return change === "deleted"
          ? `Floor Secret ${name} deleted; it was given to ${given} sandboxes${by}.`
          : `Floor Secret ${name} ${change === "added" ? "added" : "changed"}: given to ${given} sandboxes${by}.`;
      }
      return describeConfigChange(event, { ...names, floor });
    case "skill.added":
      return event.template === undefined
        ? `Skill "${event.name}" ${
            {
              upload: "uploaded",
              git: "imported from Git",
              editor: "written in the editor",
              template: "added by a Floor Template",
            }[event.source]
          }${event.enabled ? "." : "; it waits for review before it can be enabled."}`
        : `Skill "${event.name}" added to the library by the ${event.template.name} Floor Template.`;
    case "skill.changed":
      return describeSkillChange(event);
    case "skill.removed":
      return `Skill "${event.name}" removed.`;
    case "role.created":
      return event.template === undefined
        ? `Role "${event.name}" made${
            event.duplicatedFrom === null
              ? ""
              : ` as a copy of ${roleName(event.duplicatedFrom)}`
          }, in the ${stageNames[event.stage]} Stage.`
        : `Role "${event.name}" added to the library by the ${event.template.name} Floor Template, in the ${stageNames[event.stage]} Stage.`;
    case "role.changed":
      return describeRoleChange(event);
    case "role.removed":
      return `Role "${event.name}" deleted, with its Role memory.`;
    case "floor_template.added":
      return `Floor Template "${event.name}" ${
        event.source === "duplicate" && event.duplicatedFrom !== null
          ? `made as a copy of ${event.duplicatedFrom.name}`
          : event.source === "floor" && event.floorId !== null
            ? `saved from the ${floor(event.floorId)} Floor's set-up`
            : event.source === "git"
              ? "imported from Git"
              : event.source === "file"
                ? "imported from a file"
                : "added"
      }${event.enabled ? "." : waitsForReview}`;
    case "floor_template.changed":
      return {
        edited: `Floor Template "${event.name}" changed: ${event.keys.map((key) => templatePartNames[key] ?? key).join(", ")}.`,
        reviewed: `Floor Template "${event.name}" reviewed and enabled: a Floor can be added from it.`,
        replaced: `Floor Template "${event.name}" replaced by a configuration import${waitsForReview}`,
      }[event.change];
    case "floor_template.removed":
      return `Floor Template "${event.name}" deleted. Floors added from it keep everything it set up.`;
    case "connection.added":
      return `Connection "${event.name}" added (${connectionTypeNames[event.connectionType]}).`;
    case "connection.changed":
      return event.keys.length === 1 && event.paused !== undefined
        ? `Connection "${event.name}" ${event.paused ? "paused" : "resumed"}.`
        : `Connection "${event.name}" changed: ${event.keys.join(", ")}.`;
    case "connection.removed":
      return `Connection "${event.name}" deleted.`;
    case "connection.failing":
      return event.reason === "google_sign_in_revoked"
        ? `Connection "${event.name}" is failing: Google refused AI Office's sign-in.`
        : `Connection "${event.name}" is failing: ${String(event.failures)} deliveries in a row failed.`;
    case "connection.recovered":
      return `Connection "${event.name}" recovered: a delivery arrived.`;
    case "phone.number_confirmed":
      return "The Owner's number was confirmed: AI Office may text and ring it.";
    case "phone.number_removed":
      return "The Owner's number was removed: nothing is texted or rung.";
    case "phone.pin_set":
      return "The Phone PIN was set.";
    case "phone.call_ended":
      return `AI Office rang the Owner: ${callResultText[event.result]}.`;
    case "telegram.linked":
      return "A Telegram account was linked: its messages reach the Managers.";
    case "telegram.unlinked":
      return "The Telegram account was unlinked: its messages do nothing now.";
    case "telegram.message_acted":
      return `A message came from Telegram: ${telegramDidText[event.did]}.`;
    case "connection.delivery_expired":
      return `A delivery to Connection "${event.name}" was given up after ${String(event.attempts)} attempts in 24 hours.`;
    case "google.signed_in":
      return `Signed in to Google for the Google Connections, granting ${
        event.scopes.length === 1
          ? "1 scope"
          : `${String(event.scopes.length)} scopes`
      }: ${event.scopes.join(", ") || "none"}.`;
    case "google.signed_out":
      return "Signed out of Google: the Google Connections publish nothing until the Owner signs in again.";
    case "google.grant_revoked":
      return `Google refused AI Office's sign-in (revoked or expired): ${
        event.connections === 1
          ? "1 Google Connection is"
          : `${String(event.connections)} Google Connections are`
      } failing until the Owner signs in again.`;
    case "runner.enrolled":
      return `The Owner enrolled the Runner ${event.name}.`;
    case "runner.removed":
      return `The Owner removed the Runner ${event.name}${wentBack(event.leases)}.`;
    case "runner.connected":
      return `The Runner ${event.name} connected.`;
    case "runner.lost":
      return `${
        event.reason === "silent"
          ? `The Runner ${event.name} was silent for too long and counts as lost`
          : `The Runner ${event.name} stopped`
      }${wentBack(event.leases)}.`;
    case "backup.started":
      return event.trigger === "owner"
        ? "A Backup was started by the Owner."
        : "The daily Backup was started.";
    case "backup.passed":
      return `A Backup (${formatBytes(event.sizeBytes)}) was sent to ${event.destination}, and restored successfully in a test.`;
    case "backup.failed":
      return `A Backup failed: ${event.reason}`;
    case "sign_in.succeeded":
      return `The Owner signed in from ${event.ip}${
        event.secondFactor === undefined
          ? ""
          : event.secondFactor === "totp"
            ? " with a TOTP code"
            : " with a recovery code"
      }.`;
    case "sign_in.failed":
      return `A sign-in from ${event.ip} failed${
        event.secondFactor === undefined ? "" : " at the second factor"
      }.`;
    case "sign_in.locked_out":
      return `Sign-ins from ${event.ip} are locked out for ${String(event.lockoutSeconds)} seconds.`;
    case "signed_out":
      return event.everywhere
        ? "The Owner signed out everywhere."
        : "The Owner signed out.";
    case "gateway_key.failed":
      return `A Gateway Key not in use was presented at /v1 from ${event.ip}.`;
    case "gateway_key.locked_out":
      return `Gateway Keys from ${event.ip} are refused at /v1 for ${String(event.lockoutSeconds)} seconds, after repeated keys not in use.`;
  }
}
