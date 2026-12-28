import type { Database } from "@ai-office/db";
import {
  databaseCapacityStore,
  memoryCapacityStore,
  type CapacityStore,
} from "./capacity/store.ts";
import {
  databaseFloorStopStore,
  memoryFloorStopStore,
  type FloorStopStore,
} from "./floors/stops.ts";
import { builtInRoles } from "@ai-office/shared";

import {
  databaseStorageStore,
  memoryStorageStore,
  type StorageStore,
} from "./storage/storage.ts";
import {
  databaseAgentStore,
  memoryAgentStore,
  type AgentStore,
  type MemoryAgentStore,
} from "./agents/store.ts";
import {
  databaseAiProviderSettingsStore,
  memoryAiProviderSettingsStore,
  type AiProviderSettingsStore,
} from "./ai-providers/ai-providers.ts";
import {
  databaseBatchStore,
  memoryBatchStore,
  type BatchStore,
} from "./batches/store.ts";
import {
  databaseCapPauseStore,
  memoryCapPauseStore,
  type CapPauseStore,
} from "./caps/pauses.ts";
import {
  databaseSpendCapStore,
  memorySpendCapStore,
  type SpendCapStore,
} from "./caps/spend-store.ts";
import {
  databaseTokenCapStore,
  memoryTokenCapStore,
  type TokenCapStore,
} from "./caps/store.ts";
import {
  databaseJointBatchStore,
  memoryJointBatchStore,
  type JointBatchStore,
} from "./joint-batches/store.ts";
import {
  databaseMergeWatchStore,
  memoryMergeWatchStore,
  type MergeWatchStore,
} from "./merge-watch/store.ts";
import {
  databaseFloorStore,
  memoryFloorStore,
  type FloorStore,
} from "./floors/store.ts";
import {
  databaseRepositoryStore,
  memoryRepositoryStore,
  type RepositoryStore,
} from "./floors/repositories.ts";
import {
  databaseDecisionStore,
  memoryDecisionStore,
  type DecisionStore,
} from "./manager/decision-store.ts";
import {
  databaseGrillingStore,
  memoryGrillingStore,
  type GrillingStore,
} from "./grilling/store.ts";
import {
  databaseStatusUpdateStore,
  memoryStatusUpdateStore,
  type StatusUpdateStore,
} from "./manager/status-update.ts";
import {
  databaseDirectChatStore,
  memoryDirectChatStore,
  type DirectChatStore,
} from "./direct-chats/store.ts";
import {
  databaseManagerChatSessionStore,
  memoryManagerChatSessionStore,
  type ManagerChatSessionStore,
} from "./manager/chat-session-store.ts";
import {
  databaseChatAttachmentStore,
  memoryChatAttachmentStore,
  type ChatAttachmentStore,
} from "./manager/attachments.ts";
import {
  databaseManagerChatStore,
  memoryManagerChatStore,
  type ManagerChatStore,
} from "./manager/store.ts";
import {
  databaseDismissedMatchStore,
  memoryDismissedMatchStore,
  type DismissedMatchStore,
} from "./manager/match-store.ts";
import {
  databaseTriageStore,
  memoryTriageStore,
  type TriageStore,
} from "./manager/triage-store.ts";
import {
  databaseOwnerCommentStore,
  memoryOwnerCommentStore,
  type OwnerCommentStore,
} from "./owner-comments/store.ts";
import {
  databaseMemoryStore,
  memoryMemoryStore,
  type MemoryStore,
} from "./memory/store.ts";
import {
  databaseOfficeMemoryStore,
  memoryOfficeMemoryStore,
  type OfficeMemoryStore,
} from "./memory/office-store.ts";
import {
  databaseNoticeStore,
  memoryNoticeStore,
  type NoticeStore,
} from "./notices/store.ts";
import {
  databaseReviewLoopStore,
  memoryReviewLoopStore,
  type ReviewLoopStore,
} from "./review/store.ts";
import {
  databaseSkillStore,
  memorySkillStore,
  type SkillStore,
} from "./skills/store.ts";
import {
  databaseFloorSkillToggleStore,
  memoryFloorSkillToggleStore,
  type FloorSkillToggleStore,
} from "./skills/toggles.ts";
import {
  databaseRepositorySkillReviewStore,
  memoryRepositorySkillReviewStore,
  type RepositorySkillReviewStore,
} from "./skills/reviews.ts";
import {
  databaseGuidelineStore,
  memoryGuidelineStore,
  type GuidelineStore,
} from "./guidelines/store.ts";
import {
  databaseGuidelineProposalStore,
  memoryGuidelineProposalStore,
  type GuidelineProposalStore,
} from "./guidelines/proposal-store.ts";
import {
  databaseCorrectionStore,
  memoryCorrectionStore,
  type CorrectionStore,
} from "./corrections/store.ts";
import {
  databaseManagerScreenStore,
  memoryManagerScreenStore,
  type ManagerScreenStore,
} from "./manager-screen/store.ts";
import {
  databaseNewProductStore,
  memoryNewProductStore,
  type NewProductStore,
} from "./new-products/store.ts";
import {
  databaseSecurityAlertStore,
  memorySecurityAlertStore,
  type SecurityAlertStore,
} from "./security-alerts/store.ts";
import {
  databaseOfficeSearchStore,
  memoryOfficeSearchStore,
  type OfficeSearchStore,
} from "./office-search/store.ts";
import {
  databaseRequestInboxStore,
  memoryRequestInboxStore,
  type RequestInboxStore,
} from "./request-inbox/store.ts";
import {
  databaseCoderTrialStore,
  memoryCoderTrialStore,
  type CoderTrialStore,
} from "./coder-trials/store.ts";
import {
  databaseBottleneckReportStore,
  memoryBottleneckReportStore,
  type BottleneckReportStore,
} from "./bottleneck-reports/store.ts";
import {
  databaseCodeMapStore,
  memoryCodeMapStore,
  type CodeMapStore,
} from "./code-map/store.ts";
import {
  databaseCompetitionStore,
  memoryCompetitionStore,
  type CompetitionStore,
} from "./competing-attempts/store.ts";
import {
  databaseCampaignStore,
  memoryCampaignStore,
  type CampaignStore,
} from "./campaigns/store.ts";
import {
  databaseDependencyUpkeepStore,
  memoryDependencyUpkeepStore,
  type DependencyUpkeepStore,
} from "./dependency-upkeep/store.ts";
import {
  databaseReviewerTrialStore,
  memoryReviewerTrialStore,
  type ReviewerTrialStore,
} from "./reviewer-trials/store.ts";
import {
  databaseRunnerStore,
  memoryRunnerStore,
  type RunnerStore,
} from "./runners/store.ts";
import {
  databaseHookStore,
  memoryHookStore,
  type HookStore,
} from "./hooks/store.ts";
import {
  databaseSkillProposalStore,
  memorySkillProposalStore,
  type SkillProposalStore,
} from "./skill-proposals/store.ts";
import {
  databasePaidFeatureStore,
  memoryPaidFeatureStore,
  type PaidFeatureStore,
} from "./paid-features/store.ts";
import {
  databasePreviewStore,
  memoryPreviewStore,
  type PreviewStore,
} from "./previews/store.ts";
import {
  databaseRecurringGoalStore,
  memoryRecurringGoalStore,
  type RecurringGoalStore,
} from "./recurring-goals/store.ts";
import {
  databaseDeploymentStore,
  memoryDeploymentStore,
  type DeploymentStore,
} from "./deployments/store.ts";
import {
  databaseProductionWatchStore,
  memoryProductionWatchStore,
  type ProductionWatchStore,
} from "./production-watch/store.ts";
import {
  databaseOutcomeStore,
  memoryOutcomeStore,
  type OutcomeStore,
} from "./outcome-checks/store.ts";
import {
  databaseRolloutStore,
  memoryRolloutStore,
  type RolloutStore,
} from "./staged-rollouts/store.ts";
import {
  databaseServiceTokenStore,
  memoryServiceTokenStore,
  type ServiceTokenStore,
} from "./service-tokens/service-tokens.ts";
import {
  databaseReleaseStore,
  memoryReleaseStore,
  type ReleaseStore,
} from "./releases/store.ts";
import {
  databaseVisualEvidenceStore,
  memoryVisualEvidenceStore,
  type VisualEvidenceStore,
} from "./evidence/store.ts";
import {
  databaseExplorationStore,
  memoryExplorationStore,
  type ExplorationStore,
} from "./exploratory-qa/store.ts";
import {
  databaseFlakyTestStore,
  memoryFlakyTestStore,
  type FlakyTestStore,
} from "./flaky-tests/store.ts";
import {
  databaseBriefOutputStore,
  memoryBriefOutputStore,
  type BriefOutputStore,
} from "./brief-output/store.ts";
import {
  databaseQualityStore,
  memoryQualityStore,
  type QualityStore,
} from "./quality/store.ts";
import {
  databaseScorecardStore,
  memoryScorecardStore,
  type ScorecardStore,
} from "./scorecard/store.ts";
import {
  databaseRoleStore,
  memoryRoleStore,
  type MemoryRoleStore,
  type RoleStore,
} from "./roles/store.ts";
import {
  databaseFloorTemplateStore,
  memoryFloorTemplateStore,
  type FloorTemplateStore,
} from "./templates/store.ts";
import {
  databaseWorkTurnsStore,
  memoryWorkTurnsStore,
  type WorkTurnsStore,
} from "./work/turns.ts";
import {
  databaseGitHubConnectionStore,
  memoryGitHubConnectionStore,
  type GitHubConnectionStore,
} from "./github-connections/store.ts";
import {
  databaseFloorSecretStore,
  memoryFloorSecretStore,
  type FloorSecretStore,
} from "./floor-secrets/store.ts";
import {
  databaseOfficeSettingsStore,
  memoryOfficeSettingsStore,
  type OfficeSettingsStore,
} from "./office/settings.ts";

import {
  databaseAssignedAgentStore,
  memoryAssignedAgentStore,
  type AssignedAgentStore,
} from "./assigned-agents/store.ts";
import {
  databaseIssueCopyStore,
  memoryIssueCopyStore,
  type IssueCopyStore,
} from "./issues/store.ts";
import {
  databaseBackupStore,
  memoryBackupStore,
  type BackupStore,
} from "./backups/store.ts";

/**
 * Where the Office's settings (and its AI Providers'), Floors, Agents, the
 * Role library, Notices, Token Caps, Spend Caps and the Agents paused at them, the
 * Review Loop's verdicts and Handoffs, Skills and each Floor's Skill settings, the
 * Manager chats, the Manager's triage of issues and its decision log,
 * Batches with their Plans, the turns of an issue's work Roles,
 * repository memory's proposals and curations, and the office-wide and
 * Role memory live.
 */
export interface OfficeStores {
  readonly office: OfficeSettingsStore;
  readonly aiProviders: AiProviderSettingsStore;
  readonly floors: FloorStore;
  readonly agents: AgentStore;
  /** The office Role library (FR-98). */
  readonly roles: RoleStore;
  /** The Owner's own Floor Templates (FR-101). */
  readonly floorTemplates: FloorTemplateStore;
  readonly notices: NoticeStore;
  /** What waits for headroom, and what the Owner started anyway. */
  readonly capacity: CapacityStore;
  readonly tokenCaps: TokenCapStore;
  readonly capPauses: CapPauseStore;
  readonly spendCaps: SpendCapStore;
  /** The switches, limits and use of Paid Features. */
  readonly paidFeatures: PaidFeatureStore;
  /** The Floors where the Owner stopped everything. */
  readonly floorStops: FloorStopStore;
  readonly reviews: ReviewLoopStore;
  readonly skills: SkillStore;
  readonly managerChat: ManagerChatStore;
  /** The files and images the Owner attaches to Manager chat messages (FR-24). */
  readonly chatAttachments: ChatAttachmentStore;
  /** Each Manager chat conversation's agent session (ADR 0004). */
  readonly managerChatSessions: ManagerChatSessionStore;
  /** Direct chats with each Agent, and the Terminal. */
  readonly directChats: DirectChatStore;
  /** Each Floor's Grilling Sessions (FR-77, FR-82). */
  readonly grilling: GrillingStore;
  /** Each Floor's Status updates, one a day (FR-23a). */
  readonly statusUpdates: StatusUpdateStore;
  readonly triage: TriageStore;
  /** The matches of the duplicate check the Owner turned down. */
  readonly dismissedMatches: DismissedMatchStore;
  /** Each default branch watched, and each time one broke (Merge Watch). */
  readonly mergeWatch: MergeWatchStore;
  /** Goals worked across several Floors (Joint Batches PRD). */
  readonly jointBatches: JointBatchStore;
  /** The Owner Comments acted on, and each Floor's last poll (ADR 0022). */
  readonly ownerComments: OwnerCommentStore;
  readonly decisions: DecisionStore;
  readonly floorSkills: FloorSkillToggleStore;
  /** The repository Skills the Owner reviewed on each Floor (P1-10). */
  readonly repositorySkillReviews: RepositorySkillReviewStore;
  /**
   * The Guideline versions the Owner approved on each Floor, and those
   * awaiting approval or dismissed (ADR 0014).
   */
  readonly guidelines: GuidelineStore;
  /** The Guidelines Agents proposed on each Floor, for the Owner (FR-110). */
  readonly guidelineProposals: GuidelineProposalStore;
  /**
   * Each Floor's Corrections, and the weekly runs that look for those that
   * repeat (Learning from corrections PRD, FR-222, FR-223).
   */
  readonly corrections: CorrectionStore;
  /** The Skills the weekly run proposed, and the runs that look for them. */
  readonly skillProposals: SkillProposalStore;
  /** What was started and chosen on the Manager Screen (its PRD). */
  readonly managerScreen: ManagerScreenStore;
  /** The products being set up from an idea (New Products PRD). */
  readonly newProducts: NewProductStore;
  /** The issues filed for GitHub's Security Alerts (FR-345). */
  readonly securityAlerts: SecurityAlertStore;
  /** The Request Inbox's issues the Owner adopted or dismissed (FR-358). */
  readonly requestInbox: RequestInboxStore;
  /** The Agents the Owner chose for issues (Issues page PRD, FR-804). */
  readonly assignedAgents: AssignedAgentStore;
  /** AI Office's own copy of each Floor's issues (FR-797). */
  readonly issueCopy: IssueCopyStore;
  readonly reviewerTrials: ReviewerTrialStore;
  readonly coderTrials: CoderTrialStore;
  /** Each Floor's weekly Bottleneck Reports (FR-626). */
  readonly bottleneckReports: BottleneckReportStore;
  /** The Code Map of each Floor's repository (Code Map PRD, FR-629). */
  readonly codeMap: CodeMapStore;
  /** Competing Attempts and what each did (its PRD, FR-645). */
  readonly competitions: CompetitionStore;
  /** Each Floor's Dependency Upkeep and its runs. */
  readonly dependencyUpkeep: DependencyUpkeepStore;
  /** Each Floor's Campaigns, their Places and groups. */
  readonly campaigns: CampaignStore;
  readonly runners: RunnerStore;
  /** Office Search's index (Office search PRD, FR-360). */
  readonly search: OfficeSearchStore;
  /** Each Floor's Hooks and their runs (Guidelines PRD, FR-118 to FR-121). */
  readonly hooks: HookStore;
  /** How each piece of work turned out, for the Scorecard (FR-126). */
  readonly scorecards: ScorecardStore;
  /** The screenshots of what pull requests change (Seeing the change PRD). */
  readonly visualEvidence: VisualEvidenceStore;
  /** Each pull request's Test Strength, Risk Score and Regression Budgets. */
  readonly quality: QualityStore;
  readonly briefOutput: BriefOutputStore;
  /** Each Floor's flaky tests and their Quarantines (ADR 0040). */
  readonly flakyTests: FlakyTestStore;
  /** What Exploratory QA found in each pull request (ADR 0041). */
  readonly explorations: ExplorationStore;
  /** Each pull request's latest Preview (Seeing the change PRD). */
  readonly previews: PreviewStore;
  /** Each Floor's Recurring Goals and their runs (FR-136). */
  readonly recurringGoals: RecurringGoalStore;
  /** Each Floor's release proposals (Releases PRD, FR-381). */
  readonly releases: ReleaseStore;
  /** Each Floor's Deployments (their PRD, FR-441, FR-442). */
  readonly deployments: DeploymentStore;
  /** The Sentry and Unleash tokens, sealed (FR-449, FR-506). */
  readonly serviceTokens: ServiceTokenStore;
  /** The Production Errors read and filed (their PRD, FR-450 to FR-460). */
  readonly productionWatch: ProductionWatchStore;
  /** Staged Rollouts (their PRD, FR-507). */
  readonly rollouts: RolloutStore;
  /** Outcome Checks (their PRD, FR-519). */
  readonly outcomes: OutcomeStore;
  readonly batches: BatchStore;
  /** The turns of the work Roles a Plan gives an issue (FR-25 (1)). */
  readonly workTurns: WorkTurnsStore;
  readonly memory: MemoryStore;
  readonly officeMemory: OfficeMemoryStore;
  /** How much each kind of history takes, and deleting the oldest. */
  readonly storage: StorageStore;
  /** The GitHub Apps and access tokens the Owner added (ADR 0011). */
  readonly githubConnections: GitHubConnectionStore;
  /** The repositories they reached when GitHub was last asked. */
  readonly githubRepositories: RepositoryStore;
  /** Each Floor's Floor Secrets, their values sealed (ADR 0023). */
  readonly floorSecrets: FloorSecretStore;
  /** The Backups' settings, and each Backup made (Backups PRD). */
  readonly backups: BackupStore;
}

/**
 * The `office_settings`, `ai_provider_settings`, `floors`, `agents`, `roles`,
 * `floor_templates`,
 * `notices`, `issue_token_caps`, `agent_cap_pauses`, `spend_caps`, `spend_cap_pauses`, `review_verdicts`,
 * `qa_reports`, `design_reviews`, `handoffs`, `skills`, `floor_skill_toggles`,
 * `repository_skill_reviews`, `approved_guidelines`, `guideline_changes`,
 * `guideline_proposals`, `corrections`, `guideline_proposal_corrections`,
 * `correction_runs`, `correction_schedules`, `manager_starts`,
 * `manager_next_steps`, `new_products`, `hooks`, `hook_runs`, `hook_push_heads`,
 * `scorecard_records`, `test_strengths`, `risk_scores`, `budget_results`,
 * `flaky_tests`, `flaky_test_evidence`, `explorations`,
 * `exploratory_findings`, `exploratory_recordings`, `recurring_goals`, `recurring_goal_runs`,
 * `release_proposals`,
 * `deployments`, `deployment_watches`,
 * `service_tokens`, `production_watches`, `production_errors`,
 * `production_error_issues`, `production_error_counts`,
 * `manager_chat_messages`, `grilling_sessions`, `status_updates`, `issue_triage`,
 * `dismissed_matches`, `merge_watches`, `merge_breaks`, `joint_batches`,
 * `joint_batch_plans`, `joint_batch_issues`, `owner_comments`,
 * `owner_comment_polls`, `manager_decisions`, `batches`,
 * `plans`, `batch_issues`, `issue_work_turns`, `memory_proposals`,
 * `memory_curations`,
 * `office_memory`, `role_memory`, `github_connections`, `floor_secrets`,
 * `backup_settings` and `backups`
 * tables; and the
 * storage the histories take.
 */
export const databaseStores = (db: Database): OfficeStores => ({
  office: databaseOfficeSettingsStore(db),
  aiProviders: databaseAiProviderSettingsStore(db),
  floors: databaseFloorStore(db),
  agents: databaseAgentStore(db),
  roles: databaseRoleStore(db),
  floorTemplates: databaseFloorTemplateStore(db),
  notices: databaseNoticeStore(db),
  tokenCaps: databaseTokenCapStore(db),
  capPauses: databaseCapPauseStore(db),
  spendCaps: databaseSpendCapStore(db),
  paidFeatures: databasePaidFeatureStore(db),
  floorStops: databaseFloorStopStore(db),
  reviews: databaseReviewLoopStore(db),
  skills: databaseSkillStore(db),
  managerChat: databaseManagerChatStore(db),
  chatAttachments: databaseChatAttachmentStore(db),
  managerChatSessions: databaseManagerChatSessionStore(db),
  directChats: databaseDirectChatStore(db),
  grilling: databaseGrillingStore(db),
  statusUpdates: databaseStatusUpdateStore(db),
  triage: databaseTriageStore(db),
  dismissedMatches: databaseDismissedMatchStore(db),
  mergeWatch: databaseMergeWatchStore(db),
  jointBatches: databaseJointBatchStore(db),
  ownerComments: databaseOwnerCommentStore(db),
  decisions: databaseDecisionStore(db),
  floorSkills: databaseFloorSkillToggleStore(db),
  repositorySkillReviews: databaseRepositorySkillReviewStore(db),
  guidelines: databaseGuidelineStore(db),
  guidelineProposals: databaseGuidelineProposalStore(db),
  corrections: databaseCorrectionStore(db),
  skillProposals: databaseSkillProposalStore(db),
  managerScreen: databaseManagerScreenStore(db),
  newProducts: databaseNewProductStore(db),
  securityAlerts: databaseSecurityAlertStore(db),
  requestInbox: databaseRequestInboxStore(db),
  assignedAgents: databaseAssignedAgentStore(db),
  issueCopy: databaseIssueCopyStore(db),
  reviewerTrials: databaseReviewerTrialStore(db),
  coderTrials: databaseCoderTrialStore(db),
  bottleneckReports: databaseBottleneckReportStore(db),
  codeMap: databaseCodeMapStore(db),
  competitions: databaseCompetitionStore(db),
  dependencyUpkeep: databaseDependencyUpkeepStore(db),
  campaigns: databaseCampaignStore(db),
  runners: databaseRunnerStore(db),
  search: databaseOfficeSearchStore(db),
  hooks: databaseHookStore(db),
  scorecards: databaseScorecardStore(db),
  capacity: databaseCapacityStore(db),
  visualEvidence: databaseVisualEvidenceStore(db),
  quality: databaseQualityStore(db),
  briefOutput: databaseBriefOutputStore(db),
  flakyTests: databaseFlakyTestStore(db),
  explorations: databaseExplorationStore(db),
  previews: databasePreviewStore(db),
  recurringGoals: databaseRecurringGoalStore(db),
  releases: databaseReleaseStore(db),
  deployments: databaseDeploymentStore(db),
  serviceTokens: databaseServiceTokenStore(db),
  productionWatch: databaseProductionWatchStore(db),
  rollouts: databaseRolloutStore(db),
  outcomes: databaseOutcomeStore(db),
  batches: databaseBatchStore(db),
  workTurns: databaseWorkTurnsStore(db),
  memory: databaseMemoryStore(db),
  officeMemory: databaseOfficeMemoryStore(db),
  storage: databaseStorageStore(db),
  githubConnections: databaseGitHubConnectionStore(db),
  githubRepositories: databaseRepositoryStore(db),
  floorSecrets: databaseFloorSecretStore(db),
  backups: databaseBackupStore(db),
});

/** Office settings, Floors, Agents, Notices, caps, Skills and chats in memory: for tests. */
export function memoryStores(): OfficeStores & {
  readonly floors: ReturnType<typeof memoryFloorStore>;
  readonly agents: MemoryAgentStore;
  readonly roles: MemoryRoleStore;
  readonly floorTemplates: ReturnType<typeof memoryFloorTemplateStore>;
  readonly notices: ReturnType<typeof memoryNoticeStore>;
  readonly capPauses: ReturnType<typeof memoryCapPauseStore>;
  readonly floorStops: ReturnType<typeof memoryFloorStopStore>;
  readonly reviews: ReturnType<typeof memoryReviewLoopStore>;
  readonly skills: ReturnType<typeof memorySkillStore>;
  readonly managerChat: ReturnType<typeof memoryManagerChatStore>;
  readonly chatAttachments: ReturnType<typeof memoryChatAttachmentStore>;
  readonly managerChatSessions: ReturnType<
    typeof memoryManagerChatSessionStore
  >;
  readonly directChats: ReturnType<typeof memoryDirectChatStore>;
  readonly grilling: ReturnType<typeof memoryGrillingStore>;
  readonly triage: ReturnType<typeof memoryTriageStore>;
  readonly mergeWatch: ReturnType<typeof memoryMergeWatchStore>;
  readonly ownerComments: ReturnType<typeof memoryOwnerCommentStore>;
  readonly decisions: ReturnType<typeof memoryDecisionStore>;
  readonly hooks: ReturnType<typeof memoryHookStore>;
  readonly scorecards: ReturnType<typeof memoryScorecardStore>;
  readonly recurringGoals: ReturnType<typeof memoryRecurringGoalStore>;
  readonly releases: ReturnType<typeof memoryReleaseStore>;
  readonly batches: ReturnType<typeof memoryBatchStore>;
  readonly workTurns: ReturnType<typeof memoryWorkTurnsStore>;
  readonly memory: ReturnType<typeof memoryMemoryStore>;
  readonly officeMemory: ReturnType<typeof memoryOfficeMemoryStore>;
  readonly githubConnections: ReturnType<typeof memoryGitHubConnectionStore>;
  readonly floorSecrets: ReturnType<typeof memoryFloorSecretStore>;
} {
  const officeMemory = memoryOfficeMemoryStore();
  // As in the database: a Role an Agent fills stays, and a deleted Role's
  // Role memory goes with it.
  const roles = memoryRoleStore(builtInRoles, {
    inUse: async (id) => ((await agents.countByRole()).get(id) ?? 0) > 0,
    onRemove: (id) => {
      const kept = officeMemory.roleEntries.filter(({ role }) => role !== id);
      officeMemory.roleEntries.splice(0, Infinity, ...kept);
    },
  });
  const agents = memoryAgentStore(roles);
  // A message's attachments are bound to it as it is kept (FR-24).
  const chatAttachments = memoryChatAttachmentStore();
  // Read by Office Search's index too.
  const floors = memoryFloorStore(agents);
  const managerChat = memoryManagerChatStore({ attachments: chatAttachments });
  const directChats = memoryDirectChatStore();
  const notices = memoryNoticeStore();
  const batches = memoryBatchStore();
  return {
    office: memoryOfficeSettingsStore(),
    aiProviders: memoryAiProviderSettingsStore(),
    floors,
    agents,
    roles,
    floorTemplates: memoryFloorTemplateStore(),
    notices,
    tokenCaps: memoryTokenCapStore(),
    capPauses: memoryCapPauseStore(),
    spendCaps: memorySpendCapStore(),
    paidFeatures: memoryPaidFeatureStore(),
    floorStops: memoryFloorStopStore(),
    reviews: memoryReviewLoopStore(),
    skills: memorySkillStore(),
    managerChat,
    chatAttachments,
    managerChatSessions: memoryManagerChatSessionStore(),
    directChats,
    grilling: memoryGrillingStore(),
    statusUpdates: memoryStatusUpdateStore(),
    triage: memoryTriageStore(),
    dismissedMatches: memoryDismissedMatchStore(),
    mergeWatch: memoryMergeWatchStore(),
    jointBatches: memoryJointBatchStore(),
    ownerComments: memoryOwnerCommentStore(),
    decisions: memoryDecisionStore(),
    floorSkills: memoryFloorSkillToggleStore(),
    repositorySkillReviews: memoryRepositorySkillReviewStore(),
    guidelines: memoryGuidelineStore(),
    guidelineProposals: memoryGuidelineProposalStore(),
    corrections: memoryCorrectionStore(),
    skillProposals: memorySkillProposalStore(),
    managerScreen: memoryManagerScreenStore(),
    newProducts: memoryNewProductStore(),
    securityAlerts: memorySecurityAlertStore(),
    requestInbox: memoryRequestInboxStore(),
    assignedAgents: memoryAssignedAgentStore(),
    issueCopy: memoryIssueCopyStore(),
    reviewerTrials: memoryReviewerTrialStore(),
    coderTrials: memoryCoderTrialStore(),
    bottleneckReports: memoryBottleneckReportStore(),
    codeMap: memoryCodeMapStore(),
    competitions: memoryCompetitionStore(),
    dependencyUpkeep: memoryDependencyUpkeepStore(),
    campaigns: memoryCampaignStore(),
    runners: memoryRunnerStore(),
    search: memoryOfficeSearchStore({
      floors,
      managerChat,
      directChats,
      notices,
      batches,
    }),
    hooks: memoryHookStore(),
    scorecards: memoryScorecardStore(),
    capacity: memoryCapacityStore(),
    visualEvidence: memoryVisualEvidenceStore(),
    quality: memoryQualityStore(),
    briefOutput: memoryBriefOutputStore(),
    flakyTests: memoryFlakyTestStore(),
    explorations: memoryExplorationStore(),
    previews: memoryPreviewStore(),
    recurringGoals: memoryRecurringGoalStore(),
    releases: memoryReleaseStore(),
    deployments: memoryDeploymentStore(),
    serviceTokens: memoryServiceTokenStore(),
    productionWatch: memoryProductionWatchStore(),
    rollouts: memoryRolloutStore(),
    outcomes: memoryOutcomeStore(),
    batches,
    workTurns: memoryWorkTurnsStore(),
    memory: memoryMemoryStore(),
    officeMemory,
    storage: memoryStorageStore(),
    githubConnections: memoryGitHubConnectionStore(),
    githubRepositories: memoryRepositoryStore(),
    floorSecrets: memoryFloorSecretStore(),
    backups: memoryBackupStore(),
  };
}
