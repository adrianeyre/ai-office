import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import proxyAddr from "@fastify/proxy-addr";
import fastifyStatic from "@fastify/static";
import {
  createCommunications,
  createGoogleAuth,
  defaultTransports,
  memoryCommunicationsStore,
  type Communications,
  type Phone,
  type Telegram,
  type GoogleAuth,
} from "@ai-office/communications";
import {
  createEventBus,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import {
  createAiAccounts,
  createCombos,
  createGatewayKeys,
  createModelCatalogue,
  createModelMappings,
  createPricing,
  createRequestHistory,
  limitKeyCheck,
  memoryAiAccountStore,
  memoryComboStore,
  memoryGatewayKeyStore,
  memoryMcpServerStore,
  memoryModelCatalogueStore,
  memoryModelMappingStore,
  memoryModelPriceStore,
  memoryRequestHistoryStore,
  type AiAccounts,
  type Combos,
  type GatewayKeys,
  type ModelCatalogue,
  type ModelMappings,
  type Pricing,
  type RequestHistory,
} from "@ai-office/gateway";
import {
  createLiveGitHub,
  GitHubNotConfiguredError,
  type GitHubApp,
} from "@ai-office/github";
import {
  createAssignedLookup,
  createIssueCopy,
  createIssues,
  createOpenDecisions,
  type AssignedAgents,
  type Issues,
  createAgents,
  workingAgentStore,
  createConfiguration,
  createAiProviders,
  createFloorSecrets,
  createGitHubConnections,
  createGitHubWebhooks,
  createContextUsage,
  followSandboxSessions,
  createFloors,
  createFloorStops,
  type FloorStops,
  createDirectChats,
  createManagerChat,
  publishingGrillingStore,
  createNotices,
  createOfficeSettings,
  createPaidFeatures,
  createSpendCaps,
  type PaidFeatures,
  type SpendCapService,
  createTokenCaps,
  createFloorSkills,
  createGuidelineApprovals,
  createGuidelineProposals,
  createSkillProposals,
  createOfficeSearch,
  createRequestInbox,
  createCoderTrials,
  createBottleneckReports,
  createModelRecommendations,
  createCompetitionViews,
  createCampaigns,
  createDependencyUpkeep,
  createPipeline,
  memoryIntakeQueue,
  createPackageRegistry,
  createPlaceSearch,
  createReviewerTrials,
  createRunners,
  createDeployments,
  createProductionWatch,
  createServiceTokens,
  createOutcomeChecks,
  createStagedRollouts,
  createSecurityAlerts,
  createGuidelinesAdmin,
  createHookRunner,
  createBackups,
  createRecurringGoals,
  createReleases,
  noBackupDatabase,
  createHooksAdmin,
  createHookWebhooks,
  floorChatSkills,
  createRepositoryMemoryShelf,
  createSharedMemory,
  createRoleLibrary,
  createSkillLibrary,
  createBranches,
  createPreviews,
  previewDomainProblem,
  previewHostId,
  createStatusUpdates,
  createWallBoard,
  gitSkillRepository,
  loadFloorTemplates,
  createFloorTemplateLibrary,
  gitTemplateRepository,
  memoryStores,
  memoryWorkQueueStore,
  ModelCallError,
  type Agents,
  type AiProviders,
  type Backups,
  type Batches,
  type Branches,
  type Capacity,
  type MergeWatch,
  type ContextUsage,
  type FreshStarts,
  type FloorSecrets,
  type GitHubConnections,
  type DirectChats,
  type ChatRepositoryFiles,
  type ChatTasks,
  type ManagerChat,
  type ManagerScreen,
  type StatusUpdates,
  type ModelClient,
  type GuidelineApprovals,
  type GuidelineProposals,
  type SkillProposals,
  type OfficeSearch,
  type CoderTrialsService,
  type BottleneckReportsService,
  type Campaigns,
  type DependencyUpkeep,
  type ReviewerTrialsService,
  type Runners,
  type Deployments,
  type ProductionWatch,
  type ServiceTokens,
  type OutcomeChecks,
  type StagedRollouts,
  type SecurityAlerts,
  type HookRunner,
  type RecurringGoals,
  type Releases,
  type Notices,
  type OfficeStores,
  type OwnerSendBacks,
  type LookBack,
  type Previews,
  type PreviewSuggestions,
  type SharedMemory,
  type RoleLibrary,
  type SkillLibrary,
  type WebhookTargets,
  type WorkingAgentStore,
  type WorkQueueStore,
} from "@ai-office/orchestrator";
import {
  apiErrorCodes,
  defaultOfficeTokenCaps,
  type ApiError,
  type FloorTemplate,
  type HealthResponse,
  type Redactor,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";
import { ownerFetch } from "@ai-office/shared/internal-hosts-guard";
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyRequest,
} from "fastify";

import type { OAuthCallbacks } from "./ai-accounts/oauth-callback.ts";
import { registerAiAccountRoutes } from "./ai-accounts/routes.ts";
import { registerComboRoutes } from "./combos/routes.ts";
import { createOfficeMcp, type OfficeMcp } from "./mcp-servers/mcp-servers.ts";
import { registerMcpServerRoutes } from "./mcp-servers/routes.ts";
import { registerModelMappingRoutes } from "./model-mappings/routes.ts";
import {
  catalogueOf,
  everyModelOf,
  registerAiProviderRoutes,
} from "./ai-providers/routes.ts";
import { registerAccess } from "./auth/access.ts";
import { changedByOfSession, registerChangedBy } from "./auth/changed-by.ts";
import { restoreLimiter } from "./auth/attempts.ts";
import { passkeyAddress } from "./auth/passkeys.ts";
import { registerPasskeyRoutes } from "./auth/passkey-routes.ts";
import { registerOwnerPasswordRoutes } from "./auth/password-routes.ts";
import { notFoundBody } from "./auth/responses.ts";
import { createOwnerProof } from "./auth/owner-proof.ts";
import { believeOnlyTheProxy } from "./auth/proxy.ts";
import type { SetupToken } from "./auth/setup-token.ts";
import {
  createLoginLimiter,
  defaultLoginLimits,
  type LoginLimitOptions,
} from "./auth/login-limiter.ts";
import { createSessions, type SessionOptions } from "./auth/sessions.ts";
import { createSignInChallenges } from "./auth/sign-in-challenges.ts";
import { registerAgentRoutes } from "./agents/routes.ts";
import { registerBatchRoutes } from "./batches/routes.ts";
import {
  registerJointBatchRoutes,
  type JointBatchChoices,
} from "./joint-batches/routes.ts";
import { registerGoogleRoutes } from "./connections/google-routes.ts";
import { registerConnectionRoutes } from "./connections/routes.ts";
import {
  registerPhoneRoutes,
  registerTwilioRoutes,
} from "./connections/phone-routes.ts";
import { registerTelegramRoutes } from "./connections/telegram-routes.ts";
import {
  contextWindowOf,
  observeModelCalls,
  registerContextUsageRoutes,
} from "./context-usage/routes.ts";
import { registerEventHistory } from "./events/history.ts";
import { registerEventStream } from "./events/stream.ts";
import { registerFloorTemplateRoutes } from "./floor-templates/routes.ts";
import { registerEvidenceRoutes } from "./evidence/routes.ts";
import {
  registerQualityRoutes,
  type FindingChoices,
  type QuarantineChoices,
} from "./quality/routes.ts";
import { createPreviewDoor } from "./previews/door.ts";
import { registerPreviewRoutes } from "./previews/routes.ts";
import { registerBranchRoutes } from "./branches/routes.ts";
import { registerFloorRoutes } from "./floors/routes.ts";
import { registerCapacityRoutes } from "./capacity/routes.ts";
import { registerToolSearchRoutes } from "./tool-search/routes.ts";
import { registerWorkingNowRoutes } from "./working-now/routes.ts";
import { fromPreviewBody, gatewayEntry } from "./gateway-entry.ts";
import { keepAgentKeys } from "./gateway-keys/agent-keys.ts";
import { createKeyGuesses } from "./gateway-keys/key-guesses.ts";
import { createLogHub, type LogHub } from "./gateway-requests/log-hub.ts";
import { registerGatewayRequestRoutes } from "./gateway-requests/routes.ts";
import { registerGatewayKeyRoutes } from "./gateway-keys/routes.ts";
import { registerNoticeRoutes } from "./notices/routes.ts";
import { registerSendBackRoutes } from "./send-back/routes.ts";
import { registerConfigurationRoutes } from "./configuration/routes.ts";
import { registerPricingRoutes } from "./pricing/routes.ts";
import { registerPutBackRoute } from "./put-back/routes.ts";
import {
  officeRate,
  usdPerIn,
  type ExchangeRates,
} from "./office/exchange-rates.ts";
import { registerOfficeRoutes } from "./office/routes.ts";
import { registerBackupRoutes } from "./backups/routes.ts";
import { registerStorageRoutes } from "./storage/routes.ts";
import { registerPaidFeatureRoutes } from "./paid-features/routes.ts";
import { registerSpendCapRoutes } from "./spend-caps/routes.ts";
import { registerTokenCapRoutes } from "./token-caps/routes.ts";
import { registerAnalyticsRoutes } from "./analytics/routes.ts";
import { registerDirectChatRoutes } from "./direct-chats/routes.ts";
import { directChatUsageOf } from "./direct-chats/usage.ts";
import { registerGuidelineRoutes } from "./guidelines/routes.ts";
import { registerSkillProposalRoutes } from "./skill-proposals/routes.ts";
import { registerFloorSecretRoutes } from "./floor-secrets/routes.ts";
import { registerHookRoutes } from "./hooks/routes.ts";
import { registerHookWebhookRoutes } from "./hooks/webhook-routes.ts";
import { registerOfficeSearchRoutes } from "./office-search/routes.ts";
import { registerIssueRoutes } from "./issues/routes.ts";
import { registerRequestInboxRoutes } from "./request-inbox/routes.ts";
import { registerCoderTrialRoutes } from "./coder-trials/routes.ts";
import { registerModelRecommendationRoutes } from "./model-recommendations/routes.ts";
import { registerBottleneckReportRoutes } from "./bottleneck-reports/routes.ts";
import { registerCompetingAttemptRoutes } from "./competing-attempts/routes.ts";
import { registerReviewerTrialRoutes } from "./reviewer-trials/routes.ts";
import { createRunnerDoor } from "./runners/door.ts";
import { registerRunnerRoutes } from "./runners/routes.ts";
import { registerSecurityAlertRoutes } from "./security-alerts/routes.ts";
import { registerDependencyUpkeepRoutes } from "./dependency-upkeep/routes.ts";
import { registerCampaignRoutes } from "./campaigns/routes.ts";
import { registerRecurringGoalRoutes } from "./recurring-goals/routes.ts";
import { registerDeploymentRoutes } from "./deployments/routes.ts";
import { registerProductionWatchRoutes } from "./production-watch/routes.ts";
import { registerOutcomeRoutes } from "./outcome-checks/routes.ts";
import { registerStagedRolloutRoutes } from "./staged-rollouts/routes.ts";
import { registerReleaseRoutes } from "./releases/routes.ts";
import { registerManagerScreenRoutes } from "./manager-screen/routes.ts";
import {
  registerNewProductRoutes,
  type ProductSteps,
} from "./new-products/routes.ts";
import { registerManagerChatRoutes } from "./manager-chat/routes.ts";
import { registerMemoryRoutes } from "./memory/routes.ts";
import {
  registerFloorSkillRoutes,
  registerSkillRoutes,
} from "./skills/routes.ts";
import {
  originOf,
  renderIndexHtml,
  robotsTxt,
  sitemapXml,
} from "./web-page.ts";
import { registerRoleRoutes } from "./roles/routes.ts";
import { registerStatusUpdateRoutes } from "./status-updates/routes.ts";
import { registerWallBoardRoutes } from "./wall-board/routes.ts";
import {
  registerVersionRoutes,
  type VersionCheckOptions,
} from "./version/routes.ts";
import {
  createDictation,
  DictationError,
  type Dictation,
} from "./dictation/dictation.ts";
import { registerDictationRoutes } from "./dictation/routes.ts";
import { registerGitHubConnectionRoutes } from "./github-connections/routes.ts";
import { createDeliveryLimiter } from "./webhooks/delivery-limiter.ts";
import { registerWebhookRoutes } from "./webhooks/routes.ts";
import {
  contentSecurityPolicy,
  inlineScriptHashes,
  securityHeaders,
} from "./security-headers.ts";

export interface AppOptions {
  readonly logger: FastifyBaseLogger;
  /** Whether the database answers; `/health` reports it. */
  readonly checkDatabase: () => Promise<boolean>;
  /** The built web app. Missing until it has been built. */
  readonly webDistDir: string;
  /**
   * The address AI Office is reached at (PUBLIC_URL), for the absolute URLs
   * link previews and search engines need. Without one, each request's own.
   */
  readonly publicUrl?: string;
  /** How long `/health` waits for the database. */
  readonly healthTimeoutMs?: number;
  /** The Owner's password and sessions: where they live, and how. */
  readonly auth: SessionOptions & {
    /** Seals the TOTP secret at rest (ENCRYPTION_KEY). */
    readonly encryptor: Encryptor;
    /** Overrides the sign-in rate limits (5 failures, then 1 min, doubling). */
    readonly loginLimits?: Partial<LoginLimitOptions>;
  };
  /**
   * Which proxies to believe about the client's address (`X-Forwarded-For`):
   * a hop count, or a list of addresses and CIDR ranges.
   * Sign-in rate limits are per client address, so behind a reverse proxy
   * this must be set; otherwise every client looks like the proxy. It is
   * believed only for a request that carries `proxySecret` (A1-1).
   */
  readonly trustProxy?: number | readonly string[];
  /**
   * What the proxy in front of AI Office sends in `x-ai-office-proxy`
   * (PROXY_SECRET). Without it, no request's X-Forwarded-* is believed.
   */
  readonly proxySecret?: string;
  /**
   * The one-time setup token the server wrote to a file as it started with
   * no password (A1-2). Without one, only a request from this machine's
   * loopback may set the first password.
   */
  readonly setupToken?: SetupToken;
  /**
   * The AI Gateway, served on the app's own port too, at `/v1` and below
   * (one entry point): `ANTHROPIC_BASE_URL` is the app's address, and an
   * OpenAI client's base URL that with `/v1`. Its requests go straight to
   * it, never through the app's hooks; the Gateway authenticates them by
   * Gateway Key alone. Without one (in tests), `/v1` is the app's.
   */
  readonly gateway?: FastifyInstance;
  /**
   * The event bus the live stream (`GET /api/events/stream`) serves.
   * The server passes one backed by the `events` table; without one (in
   * tests) the log is kept in memory.
   */
  readonly events?: EventBus;
  /** How often the live stream sends a heartbeat; 15 seconds by default. */
  readonly heartbeatMs?: number;
  /** GitHub, through the GitHub Apps and access tokens the Owner added. */
  readonly github?: GitHubApp;
  /**
   * The GitHub Apps and access tokens themselves (ADR 0011), kept to the
   * server's live GitHub. Made from `stores` when not given (in tests),
   * with no GitHub to keep up to date.
   */
  readonly githubConnections?: GitHubConnections;
  /**
   * Each Floor's Floor Secrets (ADR 0023), whose values the server's
   * sandboxes get and its redactor hides. Made from `stores` when not
   * given (in tests).
   */
  readonly floorSecrets?: FloorSecrets;
  /**
   * Pull requests' Previews (Seeing the change PRD, ADR 0025). The server
   * passes its own, run by Docker, and serves them on their own host names;
   * without them (in tests) there is nowhere to run one.
   */
  readonly previews?: Previews;
  /** How merged pull requests would have scored (Risk Score PRD, FR-434). */
  readonly lookBack?: LookBack;
  /**
   * The Owner's choices on flaky tests (Flaky Test Quarantine PRD, FR-563);
   * those kept are only listed without it.
   */
  readonly quarantine?: QuarantineChoices;
  /** What the Owner decides of Exploratory QA's findings; none without GitHub. */
  readonly exploratoryQa?: FindingChoices;
  /** Scores a Floor's waiting pull requests with a new head (FR-425). */
  readonly rescore?: (floorId: string) => Promise<void>;
  /** The Manager's suggestions of Floors' Start commands (FR-257). */
  readonly previewSuggestions?: PreviewSuggestions;
  /**
   * Where office settings, Floors, Agents and Notices live. The server
   * passes their tables; without them (in tests) they are kept in memory.
   */
  readonly stores?: OfficeStores;
  /**
   * Backups (ADR 0026). The server passes the ones it started; made from
   * `stores` when not given (in tests), with no database to back up.
   */
  readonly backups?: Backups;
  /**
   * The Notices, with the action handlers their sources registered. Made
   * from `stores` and `events` when not given.
   */
  readonly notices?: Notices;
  /**
   * Which of each Floor's Guideline versions the Owner approved (ADR
   * 0014): the server's, which intake and each task read too. Made from
   * `stores`, `github` and `notices` when not given (in tests).
   */
  readonly guidelineApprovals?: GuidelineApprovals;
  /**
   * The Guidelines Agents propose, which the Owner opens as a pull request
   * or rejects (Guidelines PRD, FR-110); made here when not given.
   */
  readonly guidelineProposals?: GuidelineProposals;
  /**
   * The Skills the weekly run proposed (Skill Proposals PRD, FR-762). The
   * server passes its own; without it, one is made from `stores`.
   */
  readonly skillProposals?: SkillProposals;
  /** Files issues for Security Alerts; made here, not started, when not given. */
  readonly securityAlerts?: SecurityAlerts;
  /** Reviewer Trials (Reviewer trials PRD); made here when not given. */
  readonly reviewerTrials?: ReviewerTrialsService;
  /** Set-ups tried on finished issues; none can run when absent. */
  readonly coderTrials?: CoderTrialsService;
  /** Each Floor's weekly reports; made from `stores` when not given. */
  readonly bottleneckReports?: BottleneckReportsService;
  /** Dependency Upkeep; made here, not started, when not given. */
  readonly dependencyUpkeep?: DependencyUpkeep;
  /** Migration Campaigns; made here, not started, when not given. */
  readonly campaigns?: Campaigns;
  /** The Owner's Runners (ADR 0039); made here, taking no connection, when not given. */
  readonly runners?: Runners;
  /** Office Search; when absent, one over the stores that is never updated. */
  readonly officeSearch?: OfficeSearch;
  /**
   * Runs each Floor's Hooks (Guidelines PRD, FR-118 to FR-120; ADR 0016).
   * The server passes the one it started; made from `stores`, `models`,
   * `github` and `notices` when not given (in tests), and not started, so
   * only Run now runs a Hook.
   */
  readonly hookRunner?: HookRunner;
  /**
   * Each Floor's Recurring Goals (Scorecards PRD, FR-136 to FR-141; ADR
   * 0018). The server passes the one it started; made from `stores` when
   * not given (in tests), and not started, so its runs carry out nothing.
   */
  readonly recurringGoals?: RecurringGoals;
  /**
   * Each Floor's release proposals (Releases PRD, FR-380 to FR-393). The
   * server passes the one its Manager chat proposes with; made from
   * `stores` and `github` when not given (in tests).
   */
  readonly releases?: Releases;
  /**
   * Each Floor's Deployments (their PRD, FR-435 to FR-448). The server
   * passes the ones it started; made from `stores` and `github` when not
   * given (in tests), and not started, so only what is asked for is done.
   */
  readonly deployments?: Deployments;
  /** The Floors' Sentry and Unleash tokens; made from `stores` otherwise. */
  readonly serviceTokens?: ServiceTokens;
  /**
   * Production Watch (its PRD, FR-449 to FR-462): the one the server
   * started, or one made from `stores` in tests.
   */
  readonly productionWatch?: ProductionWatch;
  /** Staged Rollouts (FR-506); one that starts nothing by itself otherwise. */
  readonly stagedRollouts?: StagedRollouts;
  /** Outcome Checks (FR-519); one that starts nothing by itself otherwise. */
  readonly outcomeChecks?: OutcomeChecks;
  /**
   * Each Floor's AI Office branches, for the Branches page. Made from
   * `stores`, the work queue, `github` and `events` when not given.
   */
  readonly branches?: Branches;
  /**
   * Merge Watch (its PRD): how each Floor's default branch stands, for its
   * wall board and settings. Not known without it.
   */
  readonly mergeWatch?: Pick<MergeWatch, "status">;
  /** Goals worked across several Floors, on their whiteboards. */
  readonly jointBatches?: JointBatchChoices;
  /**
   * The AI Gateway's AI Accounts. The server passes the ones the Gateway
   * serves from, kept in `ai_accounts`; without them (in tests) they are
   * kept in memory, sealed with `auth.encryptor`.
   */
  readonly aiAccounts?: AiAccounts;
  /**
   * Serves subscription sign-ins' local callbacks, such as ChatGPT's
   * `localhost:1455`, while they wait. The server passes its own; without
   * it (in tests) the Owner always pastes the address back.
   */
  readonly oauthCallbacks?: OAuthCallbacks;
  /**
   * The AI Gateway's Gateway Keys. The server passes the ones the Gateway
   * checks, kept in `gateway_keys`; without them (in tests) they are kept
   * in memory, Agents' sealed with `auth.encryptor`. Each new Agent gets
   * one, and every Agent without one gets one when the app is ready.
   */
  readonly gatewayKeys?: GatewayKeys;
  /**
   * MCP Servers (ADR 0027). The server passes the ones its Gateway calls,
   * kept in `mcp_servers`; without them (in tests) they are kept in
   * memory, sealed with `auth.encryptor`, and not checked regularly.
   */
  readonly mcp?: OfficeMcp;
  /**
   * The Gateway's Model prices. The server passes the ones the Gateway
   * estimates costs with; without them (in tests) overrides are kept in
   * memory, over the pricing table.
   */
  readonly pricing?: Pricing;
  /**
   * The Gateway's Combos (FR-40). The server passes the ones its AI
   * Accounts waterfall through, kept in `gateway_combos`; without them (in
   * tests) they are kept in memory, their slots naming `aiAccounts`.
   */
  readonly combos?: Combos;
  /**
   * The Gateway's model mappings and aliases (FR-41). The server passes the
   * ones its AI Accounts apply, kept in `gateway_model_mappings`; without
   * them (in tests) they are kept in memory, and applied by the AI
   * Accounts kept in memory.
   */
  readonly modelMappings?: ModelMappings;
  /**
   * The Gateway's request history. The server passes the one the Gateway
   * records into; without it (in tests) it is kept in memory.
   */
  readonly requestHistory?: RequestHistory;
  /** The Gateway's log lines, for the live log stream. */
  readonly gatewayLogs?: LogHub;
  /**
   * The Gateway's model catalogue. The server passes the one kept in
   * `model_catalogue`; without it (in tests) it is kept in memory, fetched
   * through `aiAccounts`.
   */
  readonly modelCatalogue?: ModelCatalogue;
  /**
   * The day's exchange rates, for showing costs in the office's currency.
   * The server fetches them; without them (in tests) none are known.
   */
  readonly exchangeRates?: ExchangeRates;
  /**
   * The AI Providers' default Models. The server passes its own; without
   * them they are kept in `stores`, chosen from `modelCatalogue`.
   */
  readonly aiProviders?: AiProviders;
  /**
   * The office Skill library. Made from `stores` and `events` when not
   * given, importing from public Git repositories over HTTPS.
   */
  readonly skills?: SkillLibrary;
  /**
   * The office Role library's admin (FR-98). Made from `stores`, `events`
   * and the model catalogue when not given.
   */
  readonly roles?: RoleLibrary;
  /**
   * The Floor Templates a Floor is added from (FR-97). The built-in ones,
   * loaded from `templates/`, when not given.
   */
  readonly templates?: readonly FloorTemplate[];
  /**
   * Makes Agents' model calls outside sandboxes, through the AI Gateway.
   * The server passes its own Gateway's; without it, every call fails.
   */
  readonly models?: ModelClient;
  /** Removes credentials from what the Manager chat keeps and sends. */
  readonly redactor?: Redactor;
  /**
   * Each Floor's Manager chat (FR-24). Made from `stores` and `models` when
   * not given.
   */
  readonly managerChat?: ManagerChat;
  /**
   * Each Floor's Status updates (FR-23a): the server's own, which its
   * hourly ones share, so the latest given is the same for both. Made from
   * `stores` and the Manager chat when not given.
   */
  readonly statusUpdates?: StatusUpdates;
  /**
   * The repository's files the Manager chat's `@` mentions offer (FR-24),
   * through the GitHub App; none without it.
   */
  readonly chatFiles?: Pick<ChatRepositoryFiles, "search">;
  /** The Manager chat's live task list (FR-24); empty without it. */
  readonly chatTasks?: Pick<ChatTasks, "list">;
  /**
   * Makes the Terminal's model calls, with its own key. The server passes
   * its own Gateway's; without it, every call fails.
   */
  readonly terminalModels?: ModelClient;
  /**
   * Direct chats with each Agent and the Terminal. Made from `stores`,
   * `models` and `terminalModels` when not given.
   */
  readonly directChats?: DirectChats;
  /**
   * Edits, sends back and approves Batches' Plans on the whiteboard
   * (FR-25.3, FR-188). Batches need the GitHub App; without it, those
   * routes answer 503.
   */
  readonly plans?: Pick<Batches, "edit" | "requestChanges" | "approve">;
  /**
   * Sends a `needs-human` issue back to its coder with the Owner's note
   * (Steering work in flight PRD, FR-189). It needs the GitHub App;
   * without it, the route answers 503.
   */
  readonly sendBacks?: Pick<OwnerSendBacks, "sendBack">;
  /** The Manager Screen (its PRD); without it, its routes answer 503. */
  readonly managerScreen?: ManagerScreen;
  /**
   * The Issues page's list (its PRD). The server passes its own, whose copy
   * of the issues is kept fresh; without it, one is made from `stores`,
   * read only when asked.
   */
  readonly issues?: Issues;
  /** The Agents the Owner chooses for issues; without them, 503. */
  readonly assignedAgents?: Pick<AssignedAgents, "choices" | "choose" | "undo">;
  /** Products set up from an idea; without it, their routes answer 503. */
  readonly newProducts?: ProductSteps;
  /**
   * The office-wide and Role memory (FR-54, FR-55). Made from `stores` and
   * `redactor` when not given.
   */
  readonly sharedMemory?: SharedMemory;
  /**
   * Where the work queue lives, which Floors' wall boards read, and which
   * says which Agents are in the middle of a task. The server passes the
   * `work_queue` table; without it (in tests) it is in memory.
   */
  readonly workQueue?: WorkQueueStore;
  /**
   * The Floors' Agents and their teams (FR-10). The server passes its own,
   * whose leaving Agents go as the work queue's work ends; without them
   * they are made from `stores`, `workQueue` and the AI Providers.
   */
  readonly agents?: Agents;
  /**
   * The Agents as the flows read them, one on any AI Provider given one
   * for its task or session (FR-11). The server passes its own, which its
   * flows share; without it, one is made from `stores` and `workQueue`.
   */
  readonly workingAgents?: WorkingAgentStore;
  /**
   * Whether an Agent is paused at a Token Cap or a Spend Cap, which wall
   * boards show. The server passes its cap enforcement's; without it none
   * is.
   */
  readonly capPaused?: (agentId: string) => boolean;
  /**
   * Work Hours, the Headroom Check and Forecasts (Capacity and forecasts
   * PRD). The server passes its work queue's; without it nothing is held.
   */
  readonly capacity?: Capacity;
  /**
   * Spend Caps (Capacity and forecasts PRD, FR-244). The server passes its
   * own, which its AI Gateway asks; without them (in tests) they are kept
   * in `stores` and nothing is spent.
   */
  readonly spendCaps?: SpendCapService;
  /**
   * Paid Features (their PRD, FR-696 to FR-704). The server passes its own,
   * which its AI Gateway asks; without them (in tests) they are kept in
   * `stores`.
   */
  readonly paidFeatures?: PaidFeatures;
  /**
   * Dictation (its PRD, FR-739). The server passes its own, which asks its
   * AI Gateway; without it (in tests) no recording is turned into text.
   */
  readonly dictation?: Dictation;
  /**
   * The Floors where the Owner stopped everything. The server passes its
   * own, which interrupt its work queue's work; without them (in tests)
   * they are kept in `stores` and interrupt nothing.
   */
  readonly floorStops?: FloorStops;
  /**
   * What a GitHub webhook delivery starts (FR-8): intake, the Batches'
   * check and the Merge Policy's wait for CI. The server passes its own,
   * once the GitHub App is configured; without them a delivery is checked
   * and starts nothing.
   */
  readonly webhookTargets?: WebhookTargets;
  /**
   * The Communications Agent and its Connections (FR-90, FR-93). The
   * server passes its own, kept in their tables and started; without it
   * (in tests) they are kept in memory, sealed with `auth.encryptor`.
   */
  readonly communications?: Communications;
  /**
   * The Owner's Linked Chat (Telegram PRD, FR-705 to FR-719). The server
   * passes its own; without it (in tests) there is none to link.
   */
  readonly telegram?: Telegram;
  /**
   * Texts and calls (their PRD, FR-720 to FR-738). The server starts it;
   * without one, Twilio's requests are refused.
   */
  readonly phone?: Phone;
  /**
   * Google sign-in for the Google Connections (FR-91). The server passes
   * its own, kept beside the Connections; without it (in tests) one is
   * kept in memory with the Connections made here.
   */
  readonly google?: GoogleAuth;
  /**
   * Each Agent's Context Usage (FR-84). The server passes its own, told of
   * every model call its Gateway records; without it one is made, told of
   * `requestHistory`'s.
   */
  readonly contextUsage?: ContextUsage;
  /**
   * Fresh Starts (FR-86, FR-87), for the "Fresh start" action. The server
   * passes the ones its sandbox runner uses; without them, no session can
   * be ended.
   */
  readonly freshStarts?: Pick<FreshStarts, "request">;
  /**
   * How the version check asks GitHub for the latest version. Tests pass
   * a fake `fetch`; the server, nothing.
   */
  readonly versionCheck?: VersionCheckOptions;
}

/** Model calls when there is no AI Gateway to make them through. */
const noModels: ModelClient = {
  complete: () =>
    Promise.reject(new ModelCallError(0, "There is no AI Gateway to call.")),
  stream: () =>
    Promise.reject(new ModelCallError(0, "There is no AI Gateway to call.")),
};

const isUp = async (
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, timeoutMs, false);
  });
  try {
    return await Promise.race([check().catch(() => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

/** Trusts the nearest `hops` proxies (what Fastify does for a number). */
const trustHops =
  (hops: number) =>
  (_address: string, hop: number): boolean =>
    hop < hops;

/**
 * The protocol the proxy says a request came over, as Fastify reads it for
 * `request.protocol`: the last X-Forwarded-Proto. Only a proven proxy's is
 * still there (A1-1).
 */
const forwardedProto = (request: IncomingMessage): string | undefined => {
  const value = request.headers["x-forwarded-proto"];
  return (Array.isArray(value) ? value.join(",") : value)
    ?.split(",")
    .at(-1)
    ?.trim();
};

/** The HTTP server, without listening. Routes are added here as they arrive. */
export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const believeProxy = believeOnlyTheProxy(options.proxySecret);
  const servedOverHttps = options.publicUrl?.startsWith("https:") === true;
  // Which proxies say who the client is: Fastify's, for `request.ip`, and
  // the same for a `/v1` request, which never reaches Fastify's.
  const trust =
    options.trustProxy === undefined
      ? undefined
      : typeof options.trustProxy === "number"
        ? trustHops(options.trustProxy)
        : proxyAddr.compile([...options.trustProxy]);
  /** A request's client address, as `request.ip` would give it. */
  const clientAddress = (request: IncomingMessage): string =>
    trust === undefined
      ? (request.socket.remoteAddress ?? "")
      : proxyAddr(request, trust);
  const officeUrl = options.publicUrl ?? "http://localhost:3045";
  // Previews answer on host names of their own, before anything below, and
  // their pages may ask AI Office for nothing (FR-262).
  const door =
    options.previews === undefined
      ? undefined
      : createPreviewDoor({
          previews: options.previews,
          officeUrl,
          onError: (error) => {
            options.logger.error({ err: error }, "A Preview was not opened.");
          },
        });
  // Runners connect at a path of their own, and guesses at their keys and
  // codes are limited apart from sign-ins.
  const runnerGuesses = createLoginLimiter({
    ...defaultLoginLimits,
    ...options.auth.loginLimits,
    now: options.auth.now ?? (() => new Date()),
  });
  const runnerDoor =
    options.runners === undefined
      ? undefined
      : createRunnerDoor({
          runners: options.runners,
          guesses: runnerGuesses,
          clientAddress: (request) => {
            believeProxy(request);
            return clientAddress(request);
          },
          onError: (error) => {
            options.logger.warn(
              { err: error },
              "A Runner's connection failed.",
            );
          },
        });
  const app = Fastify({
    loggerInstance: options.logger,
    // Runs on every request before anything reads it, the request's own log
    // line included: a request that is not from the proxy loses its
    // X-Forwarded-* headers here. The URL itself is left as it is.
    rewriteUrl: (request) => {
      believeProxy(request);
      return request.url ?? "/";
    },
    ...(options.gateway === undefined &&
    door === undefined &&
    runnerDoor === undefined
      ? {}
      : {
          // The Gateway's `/v1` requests never reach `rewriteUrl` or the
          // hooks below, so they are given the same things first: the
          // proxy's proof is taken off (A1-1), never reaching the Gateway's
          // request history or an AI Provider; the answer carries the
          // security headers (A1-6); and the Gateway Key a client presents
          // is limited and recorded, as a sign-in is (I2-3).
          serverFactory: gatewayEntry(
            options.gateway,
            (request, response) => {
              believeProxy(request);
              limitKeyCheck(request, () =>
                keyGuesses.check(
                  clientAddress(request),
                  request.headers["user-agent"],
                ),
              );
              const headers = securityHeaders({
                https:
                  servedOverHttps ||
                  (options.trustProxy !== undefined &&
                    forwardedProto(request) === "https"),
              });
              for (const [name, value] of Object.entries(headers)) {
                response.setHeader(name, value);
              }
            },
            door,
            runnerDoor,
          ),
        }),
    ...(trust === undefined ? {} : { trustProxy: trust }),
  });
  // Every answer carries the security headers (A1-6), set first so that
  // refusals, live streams (which write their own head) and errors have
  // them too. A route's own header of the same name replaces one.
  app.addHook("onRequest", (request, reply, done) => {
    const headers = securityHeaders({
      https: servedOverHttps || request.protocol === "https",
    });
    for (const [name, value] of Object.entries(headers)) {
      reply.raw.setHeader(name, value);
    }
    done();
  });
  // AI Office's API takes no request a page of another site sends, a
  // Preview's above all: not even one it could not read the answer to, or
  // that carries no cookie. A local install's Previews are on `localhost`
  // names too, so this is checked here and not left to the browser (ADR
  // 0025). What has no page behind it (GitHub, Caddy, a script) sends
  // neither header.
  app.addHook("onRequest", async (request, reply) => {
    if (!/^\/api(?:[/?#]|$)/.test(request.url)) {
      return;
    }
    const site = request.headers["sec-fetch-site"];
    if (door?.fromPreview(request.raw) === true) {
      return reply.code(403).send(fromPreviewBody);
    }
    if (site === "same-site" || site === "cross-site") {
      const body: ApiError = {
        error: apiErrorCodes.csrf,
        message: "Requests from other sites are refused.",
      };
      return reply.code(403).send(body);
    }
  });
  const now = options.auth.now ?? (() => new Date());
  // The API keys that may use the web app: the Gateway Keys, made below.
  const uiKeys: { keys?: GatewayKeys } = {};
  const sessions = createSessions({
    ...options.auth,
    keyAllowsUi: async (id) => (await uiKeys.keys?.allowsUi(id)) ?? false,
  });
  const events =
    options.events ?? createEventBus({ store: memoryEventStore() });
  // One limit for every check of the Owner's credentials: sign-ins, and
  // the fresh proof a change to how the Owner signs in needs (A1-3, A1-4).
  const loginLimits = { ...defaultLoginLimits, ...options.auth.loginLimits };
  const loginLimiter = createLoginLimiter({ ...loginLimits, now });
  // Gateway Keys presented at /v1: the same limits, apart (I2-3).
  const keyGuesses = createKeyGuesses({
    events,
    logger: app.log,
    now,
    limits: loginLimits,
  });
  // A lockout outlives a restart (A1-7): the limiter starts from the
  // attempts `sign_in_events` kept for as long as it remembers a client.
  // Without the database AI Office still starts (and `/health` says so);
  // no one signs in until it answers, as every password is in it.
  await restoreLimiter(
    loginLimiter,
    options.auth.store,
    new Date(now().getTime() - loginLimits.forgetAfterMs),
  ).catch((error: unknown) => {
    app.log.warn(
      { err: error },
      "The sign-in limiter could not read sign_in_events: lockouts from before this start are forgotten.",
    );
  });
  // Each setting a request changes is recorded as changed by its
  // session's Owner password or API key (FR-179).
  registerChangedBy(app, (session) =>
    changedByOfSession(session, {
      store: options.auth.store,
      ownerProfile: () => officeSettings.ownerProfile(),
      apiKeys: async () => (await uiKeys.keys?.list()) ?? [],
    }),
  );
  const proveOwner = createOwnerProof({
    store: options.auth.store,
    encryptor: options.auth.encryptor,
    loginLimiter,
    events,
    now,
  });
  // Where Passkeys are made and accepted (FR-402): PUBLIC_URL's address,
  // whatever address a request was for.
  const passkeysAt = passkeyAddress(
    options.publicUrl ?? "http://localhost:3045",
  );
  const access = registerAccess(app, {
    store: options.auth.store,
    sessions,
    challenges: createSignInChallenges({
      secureCookie: options.auth.secureCookie,
      now,
    }),
    encryptor: options.auth.encryptor,
    loginLimiter,
    now,
    events,
    uiKeys: {
      uiKey: async (key) => uiKeys.keys?.uiKey(key),
      signInKeys: async () =>
        ((await uiKeys.keys?.list()) ?? [])
          .filter(
            (key) =>
              key.kind === "owner_tool" &&
              key.revokedAt === null &&
              key.access === "proxy_and_ui" &&
              key.enabled !== false,
          )
          .map(({ id, name }) => ({ id, name })),
    },
    publicUrl: options.publicUrl,
    passkeyAddress: passkeysAt,
    setupToken: options.setupToken,
    proveOwner,
  });

  registerEventStream(app, {
    bus: events,
    heartbeatMs: options.heartbeatMs ?? 15_000,
    signedIn: async (request) =>
      (await sessions.authenticate(request)) !== undefined,
  });
  registerEventHistory(app, { bus: events });
  registerPutBackRoute(app, { bus: events });
  const stores = options.stores ?? memoryStores();
  const modelMappings =
    options.modelMappings ??
    createModelMappings({ store: memoryModelMappingStore(), events, now });
  const aiAccounts =
    options.aiAccounts ??
    createAiAccounts({
      store: memoryAiAccountStore(),
      encryptor: options.auth.encryptor,
      events,
      now,
      modelMappings,
    });
  const modelCatalogue =
    options.modelCatalogue ??
    createModelCatalogue({
      store: memoryModelCatalogueStore(),
      sources: () => aiAccounts.catalogueSources(),
      now,
    });
  // The Models an AI Provider's default, or an Agent's own, is chosen from.
  const catalogue = catalogueOf(modelCatalogue);
  const aiProviders =
    options.aiProviders ??
    createAiProviders({
      store: stores.aiProviders,
      events,
      catalogue,
      now,
    });
  const defaultModels = () => aiProviders.defaultModels();
  // The Agents as the flows read them when a task starts: one on any AI
  // Provider (FR-11) is given the first available that has a default Model.
  const work = options.workQueue ?? memoryWorkQueueStore(stores.floors);
  const workingAgents =
    options.workingAgents ??
    workingAgentStore({
      store: stores.agents,
      availability: async () => ({
        defaults: await defaultModels(),
        accounts: await aiAccounts.list(),
      }),
      work,
      floors: stores.floors,
      events,
    });
  // A new Agent starts on its Role's suggested AI Provider only when the
  // Owner has an AI Account for it (FR-98).
  const aiAccountProviders = async () =>
    new Set((await aiAccounts.list()).map(({ aiProvider }) => aiProvider));
  // A broken template stops AI Office starting, naming the file at fault.
  const templates = options.templates ?? (await loadFloorTemplates());
  // The built-in Floor Templates and the Owner's own (FR-101): a Floor is
  // added from any but those waiting for review.
  const floorTemplates = createFloorTemplateLibrary({
    builtIn: templates,
    store: stores.floorTemplates,
    roles: stores.roles,
    skills: stores.skills,
    floors: stores.floors,
    agents: stores.agents,
    events,
    repository: gitTemplateRepository({ scratchDir: tmpdir() }),
    now,
  });
  registerFloorTemplateRoutes(app, {
    templates: floorTemplates,
    roles: () => stores.roles.list(),
  });
  const floorStops =
    options.floorStops ??
    createFloorStops({
      store: stores.floorStops,
      events,
      work,
      queue: () => ({
        interrupt: () => Promise.resolve(false),
        wake: () => undefined,
      }),
    });
  registerFloorRoutes(app, {
    stops: floorStops,
    floors: createFloors({
      store: stores.floors,
      github: options.github,
      events,
      repositories: stores.githubRepositories,
      agents: stores.agents,
      defaultModels,
      roles: stores.roles,
      skills: stores.skills,
      templates: () => floorTemplates.enabled(),
      aiAccountProviders,
      speedMeasured: (floorId) => stores.quality.speedMeasured(floorId),
      now,
    }),
  });
  const officeSettings = createOfficeSettings({
    store: stores.office,
    floors: stores.floors,
    events,
    // The outbound proxy's password is sealed, and redacted once opened.
    encryptor: options.auth.encryptor,
    ...(options.redactor === undefined
      ? {}
      : { onSecret: (secret: string) => options.redactor?.register(secret) }),
    now,
  });
  registerOfficeRoutes(app, {
    settings: officeSettings,
    publicUrl: officeUrl,
    ...(options.exchangeRates === undefined
      ? {}
      : { exchangeRates: options.exchangeRates }),
  });
  // The Owner's passwords, the first's settings being the Owner's profile.
  registerOwnerPasswordRoutes(app, {
    store: options.auth.store,
    settings: officeSettings,
    now,
    proveOwner,
    events,
    sessions,
  });
  registerPasskeyRoutes(app, {
    store: options.auth.store,
    ownerProfile: () => officeSettings.ownerProfile(),
    address: passkeysAt,
    secureCookie: options.auth.secureCookie,
    loginLimiter,
    now,
    proveOwner,
    events,
    sessions,
  });
  registerStorageRoutes(app, { storage: stores.storage, now });
  registerGitHubConnectionRoutes(app, {
    connections:
      options.githubConnections ??
      createGitHubConnections({
        store: stores.githubConnections,
        encryptor: options.auth.encryptor,
        now,
      }),
  });
  // The GitHub App's webhooks (FR-8), their secret sealed at rest.
  await registerWebhookRoutes(app, {
    webhooks: createGitHubWebhooks({
      store: stores.office,
      floors: stores.floors,
      encryptor: options.auth.encryptor,
      events,
      ...(options.webhookTargets === undefined
        ? {}
        : { targets: options.webhookTargets }),
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
    }),
    limiter: createDeliveryLimiter({ now }),
  });
  const notices =
    options.notices ?? createNotices({ store: stores.notices, events, now });
  registerNoticeRoutes(app, { notices, proveOwner });
  // "Send back to the coder" from a Notice or the wall board (FR-189).
  registerSendBackRoutes(app, {
    floors: stores.floors,
    sendBacks: options.sendBacks,
  });
  // The Communications Agent and its Connections (FR-90 to FR-94), and the
  // Google sign-in the Google Connections publish through (FR-91).
  const communicationsStore = memoryCommunicationsStore();
  const google =
    options.google ??
    createGoogleAuth({
      store: communicationsStore,
      events,
      encryptor: options.auth.encryptor,
      publicUrl: options.publicUrl ?? "http://localhost:3046",
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
    });
  registerGoogleRoutes(app, { google });
  registerConnectionRoutes(app, {
    communications:
      options.communications ??
      createCommunications({
        store: communicationsStore,
        events,
        encryptor: options.auth.encryptor,
        transports: defaultTransports({ google }),
        google,
        publicUrl: options.publicUrl ?? "http://localhost:3046",
        floorName: async (floorId) => (await stores.floors.get(floorId))?.name,
        notice: (noticeId) => notices.get(noticeId).catch(() => undefined),
        raiseNotice: (notice) => notices.raise(notice),
        defaultModels: () => aiProviders.defaultModels(),
        ...(options.redactor === undefined
          ? {}
          : { redactor: options.redactor }),
        now,
      }),
  });
  registerTelegramRoutes(app, { telegram: options.telegram });
  registerPhoneRoutes(app, { phone: options.phone });
  await registerTwilioRoutes(app, { phone: options.phone, now });
  const requestHistory =
    options.requestHistory ??
    createRequestHistory({
      store: memoryRequestHistoryStore(),
      encryptor: options.auth.encryptor,
    });
  registerAiAccountRoutes(app, {
    accounts: aiAccounts,
    now,
    accountTokensSince: (since) => requestHistory.accountUsageSince(since),
    ...(options.oauthCallbacks === undefined
      ? {}
      : { callbacks: options.oauthCallbacks }),
  });
  registerComboRoutes(app, {
    combos:
      options.combos ??
      createCombos({
        store: memoryComboStore(),
        accounts: aiAccounts,
        events,
        now,
      }),
  });
  registerModelMappingRoutes(app, { mappings: modelMappings });
  registerAiProviderRoutes(app, {
    aiProviders,
    catalogue: modelCatalogue,
    withAccounts: async () =>
      (await aiAccounts.list()).map(({ aiProvider }) => aiProvider),
  });
  const agents =
    options.agents ??
    createAgents({
      store: stores.agents,
      floors: stores.floors,
      events,
      defaultModels,
      catalogue,
      roles: stores.roles,
      aiAccountProviders,
      work,
      now,
    });
  registerSkillRoutes(app, {
    skills:
      options.skills ??
      createSkillLibrary({
        store: stores.skills,
        events,
        repository: gitSkillRepository({ scratchDir: tmpdir() }),
        now,
      }),
  });
  // The office Role library (FR-98): editing a Role reaches every Agent
  // with it, and one no Agent fills can be deleted.
  registerRoleRoutes(app, {
    roles:
      options.roles ??
      createRoleLibrary({
        store: stores.roles,
        agents: stores.agents,
        skills: stores.skills,
        catalogue,
        events,
        templates,
        now,
      }),
  });
  // Each Floor's Skills, its repository's read through the GitHub App.
  const floorSkills = createFloorSkills({
    floors: stores.floors,
    library: stores.skills,
    toggles: stores.floorSkills,
    reviews: stores.repositorySkillReviews,
    roles: stores.roles,
    events,
    ...(options.github === undefined ? {} : { github: options.github }),
    now,
  });
  registerFloorSkillRoutes(app, { floorSkills });
  // Each Floor's Guidelines (FR-103, FR-111): the Owner approves or
  // dismisses, in the Floor admin, the versions awaiting approval.
  const guidelineApprovals =
    options.guidelineApprovals ??
    (options.github === undefined
      ? undefined
      : createGuidelineApprovals({
          github: options.github,
          store: stores.guidelines,
          floors: stores.floors,
          notices,
          events,
          ownerLogin: async () =>
            (await officeSettings.intakeSettings()).ownerLogin,
          ...(options.redactor === undefined
            ? {}
            : { redactor: options.redactor }),
          now,
        }));
  const noGitHub = () => Promise.reject(new GitHubNotConfiguredError());
  // The Guidelines Agents propose (FR-110), which the Owner opens as a
  // pull request or rejects in the same card.
  const guidelineProposals =
    options.guidelineProposals ??
    createGuidelineProposals({
      floors: stores.floors,
      agents: stores.agents,
      store: stores.guidelineProposals,
      corrections: stores.corrections,
      guidelines: stores.guidelines,
      events,
      github: options.github ?? {
        installations: noGitHub,
        repositories: noGitHub,
        repository: () => {
          throw new GitHubNotConfiguredError();
        },
      },
      gitIdentity: (floorId) => officeSettings.floorGitIdentity(floorId),
      defaultModels,
      scratchDir: tmpdir(),
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
    });
  // The Skills the weekly run proposed, in the Floor's Skills card (FR-762).
  registerSkillProposalRoutes(app, {
    proposals:
      options.skillProposals ??
      createSkillProposals({
        floors: stores.floors,
        agents: stores.agents,
        store: stores.skillProposals,
        events,
        github: options.github ?? {
          installations: noGitHub,
          repositories: noGitHub,
          repository: () => {
            throw new GitHubNotConfiguredError();
          },
        },
        gitIdentity: (floorId) => officeSettings.floorGitIdentity(floorId),
        defaultModels,
        scratchDir: tmpdir(),
        now,
      }),
  });
  registerGuidelineRoutes(app, {
    proposals: guidelineProposals,
    guidelines: createGuidelinesAdmin({
      floors: stores.floors,
      approvals: guidelineApprovals ?? {
        sync: noGitHub,
        approve: noGitHub,
        dismiss: noGitHub,
      },
      store: stores.guidelines,
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
    }),
  });
  // Each Floor's Floor Secrets (ADR 0023): set only by the Owner, in the
  // Floor admin's Secrets card; their values are never sent back.
  registerFloorSecretRoutes(app, {
    secrets:
      options.floorSecrets ??
      createFloorSecrets({
        store: stores.floorSecrets,
        floors: stores.floors,
        encryptor: options.auth.encryptor,
        events,
        now,
      }),
  });
  const timeZone = async () => (await officeSettings.ownerProfile()).timeZone;
  const paidFeatures =
    options.paidFeatures ??
    createPaidFeatures({
      store: stores.paidFeatures,
      notices,
      events,
      timeZone,
      usdPer: usdPerIn(async () =>
        officeRate(
          await officeSettings.currencySettings(),
          options.exchangeRates ?? {
            current: () => Promise.resolve(undefined),
          },
        ),
      ),
      publicUrl: officeUrl,
      now,
    });
  const hookRunner =
    options.hookRunner ??
    createHookRunner({
      floors: stores.floors,
      agents: stores.agents,
      roles: stores.roles,
      store: stores.hooks,
      events,
      ...(options.github === undefined ? {} : { github: options.github }),
      skills: floorSkills,
      models: options.models ?? noModels,
      notices,
      paidFeatures,
      publicUrl: officeUrl,
      defaultModels,
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
    });
  const hookWebhooks = createHookWebhooks({
    store: stores.hooks,
    floors: stores.floors,
    encryptor: options.auth.encryptor,
    runner: hookRunner,
    paidFeatures,
    ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
    publicUrl: officeUrl,
    now,
    onError: (error) => {
      options.logger.warn(
        { err: error },
        "Something of a Hook's webhook failed.",
      );
    },
  });
  const forgetRefusedSenders = await registerHookWebhookRoutes(app, {
    webhooks: hookWebhooks,
    now,
  });
  // What was refused while they were off is let in once they are on.
  paidFeatures.onSwitch((feature) => {
    if (feature === "webhook_hooks") {
      forgetRefusedSenders();
    }
  });
  // Each Floor's Hooks (FR-121, ADR 0016): made and changed only by the
  // Owner, in the Floor admin's Hooks card.
  registerHookRoutes(app, {
    hooks: createHooksAdmin({
      floors: stores.floors,
      agents: stores.agents,
      roles: stores.roles,
      store: stores.hooks,
      skills: floorSkills,
      runner: hookRunner,
      webhooks: hookWebhooks,
      events,
      now,
    }),
    onWebhookSet: forgetRefusedSenders,
  });
  // Each Floor's Recurring Goals (FR-136, ADR 0018): made and changed only
  // by the Owner, in the Floor admin's Recurring Goals card.
  registerOfficeSearchRoutes(app, {
    search:
      options.officeSearch ??
      createOfficeSearch({
        store: stores.search,
        floors: stores.floors,
        agents: stores.agents,
        notices: stores.notices,
        github: options.github ?? createLiveGitHub(),
        ...(options.redactor === undefined
          ? {}
          : { redactor: options.redactor }),
        now,
      }),
  });
  registerRequestInboxRoutes(app, {
    requestInbox: createRequestInbox({
      store: stores.requestInbox,
      floors: stores.floors,
      github: options.github ?? createLiveGitHub(),
      events,
      ownerLogin: async () =>
        (await officeSettings.intakeSettings()).ownerLogin,
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
      onError: (error) => {
        app.log.warn({ err: error }, "An adopted request's comment failed.");
      },
    }),
  });
  registerSecurityAlertRoutes(app, {
    floors: stores.floors,
    securityAlerts:
      options.securityAlerts ??
      createSecurityAlerts({
        store: stores.securityAlerts,
        floors: stores.floors,
        github: options.github ?? createLiveGitHub(),
        events,
        notices,
        now,
      }),
  });
  registerBackupRoutes(app, {
    backups:
      options.backups ??
      createBackups({
        store: stores.backups,
        database: noBackupDatabase,
        encryptor: options.auth.encryptor,
        events,
        notices,
        timeZone,
        appVersion: "0.0.0",
        now,
      }),
    proveOwner,
  });
  registerRecurringGoalRoutes(app, {
    floors: stores.floors,
    timeZone,
    recurringGoals:
      options.recurringGoals ??
      createRecurringGoals({
        store: stores.recurringGoals,
        floors: stores.floors,
        agents: stores.agents,
        batches: stores.batches,
        // Without the server's chat requests, a run carries out nothing.
        requests: {
          workRoles: () => Promise.resolve([]),
          canResearch: false,
          batch: () => Promise.resolve(undefined),
          research: () => Promise.resolve([]),
        },
        release: () => Promise.resolve(),
        models: options.models ?? noModels,
        defaultModels,
        chat: {
          keep: () => Promise.reject(new Error("No Manager chat here.")),
          say: () => Promise.resolve(),
        },
        notices,
        events,
        timeZone,
        officeTokenCap: async () =>
          (await stores.tokenCaps.officeCaps()).daily ??
          defaultOfficeTokenCaps.daily,
        now,
      }),
  });
  registerAgentRoutes(app, {
    agents,
    defaultModels,
    oneOffRoles: (floorId) => stores.roles.oneOffs(floorId),
  });
  // The office-wide memory, each Floor's Role memory (FR-54, FR-55), and
  // its repository memory for the bookshelf (FR-53, FR-58), read through
  // the GitHub App.
  registerMemoryRoutes(app, {
    memory:
      options.sharedMemory ??
      createSharedMemory({
        store: stores.officeMemory,
        floors: stores.floors,
        events,
        ...(options.redactor === undefined
          ? {}
          : { redactor: options.redactor }),
        now,
      }),
    repositoryMemory: createRepositoryMemoryShelf({
      floors: stores.floors,
      store: stores.memory,
      ...(options.github === undefined ? {} : { github: options.github }),
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
    }),
  });
  // Each Agent's Context Usage (FR-84, FR-85), from its model calls.
  let contextUsage = options.contextUsage;
  if (contextUsage === undefined) {
    contextUsage = createContextUsage({
      events,
      agents: workingAgents,
      defaultModels,
      contextWindow: contextWindowOf(modelCatalogue, { accounts: aiAccounts }),
      now,
    });
    const report = (error: unknown) => {
      app.log.warn({ err: error }, "Context Usage could not be measured.");
    };
    observeModelCalls(requestHistory, contextUsage, report);
    followSandboxSessions(events, contextUsage);
  }
  // Each Floor's Manager chat (FR-24): commands in plain code, anything
  // else to the Manager's Model through the AI Gateway.
  const releases =
    options.releases ??
    createReleases({
      store: stores.releases,
      floors: stores.floors,
      github: options.github ?? createLiveGitHub(),
      events,
      say: async (floorId, text, replyTo) => {
        await (replyTo === null
          ? managerChat.postReport(floorId, text)
          : managerChat.postProgress(floorId, text, replyTo));
      },
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
      onError: (error) => {
        app.log.warn({ err: error }, "A release published was not told of.");
      },
    });
  registerReleaseRoutes(app, { releases });
  const deployments =
    options.deployments ??
    createDeployments({
      store: stores.deployments,
      floors: stores.floors,
      github: options.github ?? createLiveGitHub(),
      // Without Merge Watch a branch is not known to be broken.
      mergeWatch: {
        atHead: () => Promise.resolve(undefined),
        status: async (floorId) => options.mergeWatch?.status(floorId),
      },
      notices,
      events,
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
      onError: (error) => {
        app.log.warn({ err: error }, "A Deployment could not be followed.");
      },
    });
  registerDeploymentRoutes(app, { deployments });
  registerOutcomeRoutes(app, {
    outcomes:
      options.outcomeChecks ??
      createOutcomeChecks({
        store: stores.outcomes,
        floors: stores.floors,
        grilling: stores.grilling,
        deployments,
        github: options.github ?? createLiveGitHub(),
        events,
        notices,
        now,
      }),
  });
  const serviceTokens =
    options.serviceTokens ??
    createServiceTokens({
      store: stores.serviceTokens,
      floors: stores.floors,
      encryptor: options.auth.encryptor,
      events,
      now,
    });
  registerProductionWatchRoutes(app, {
    tokens: serviceTokens,
    productionWatch:
      options.productionWatch ??
      createProductionWatch({
        store: stores.productionWatch,
        floors: stores.floors,
        tokens: serviceTokens,
        deployments: stores.deployments,
        github: options.github ?? createLiveGitHub(),
        events,
        notices,
        fetch: ownerFetch(),
        now,
      }),
  });
  registerStagedRolloutRoutes(app, {
    rollouts:
      options.stagedRollouts ??
      createStagedRollouts({
        store: stores.rollouts,
        floors: stores.floors,
        tokens: serviceTokens,
        errors: stores.productionWatch,
        github: options.github ?? createLiveGitHub(),
        events,
        notices,
        fetch: ownerFetch(),
        now,
      }),
  });
  const managerChat: ManagerChat =
    options.managerChat ??
    createManagerChat({
      store: stores.managerChat,
      floors: stores.floors,
      agents: workingAgents,
      // Each change to a session is published, for the Office (FR-83).
      grilling: publishingGrillingStore(stores.grilling, {
        events,
        agents: workingAgents,
        onError: (error) => {
          app.log.warn(
            { err: error },
            "A Grilling Session changed, but its event could not be published.",
          );
        },
      }),
      contextUsage,
      models: options.models ?? noModels,
      defaultModels,
      // "release" proposes one (Releases PRD, FR-380).
      carryOut: (floorId, command, messageId) =>
        command.kind === "release"
          ? releases.propose(floorId, messageId)
          : Promise.resolve(undefined),
      skills: floorChatSkills(floorSkills),
      // The files and images the Owner attaches (FR-24).
      attachments: stores.chatAttachments,
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
      onError: (error) => {
        app.log.error({ err: error }, "The Manager chat failed.");
      },
    });
  // Each Floor's Status update (FR-23a), said in its Manager chat, in the
  // Owner's days.
  registerStatusUpdateRoutes(app, {
    statusUpdates:
      options.statusUpdates ??
      createStatusUpdates({
        floors: stores.floors,
        agents: workingAgents,
        work,
        batches: stores.batches,
        events,
        store: stores.statusUpdates,
        chat: managerChat,
        timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
        now,
      }),
  });
  registerManagerScreenRoutes(app, { screen: options.managerScreen });
  // The Issues page (its PRD): every issue, and choosing an Agent for one.
  registerIssueRoutes(app, {
    issues:
      options.issues ??
      createIssues({
        store: stores.issueCopy,
        copy: createIssueCopy({
          store: stores.issueCopy,
          floors: stores.floors,
          github: options.github ?? createLiveGitHub(),
          events,
          ownerLogin: async () =>
            (await officeSettings.intakeSettings()).ownerLogin,
          adopted: (floorId) => stores.requestInbox.adopted(floorId),
          ...(options.redactor === undefined
            ? {}
            : { redactor: options.redactor }),
          now,
        }),
        floors: stores.floors,
        agents: workingAgents,
        work,
        batches: stores.batches,
        triage: stores.triage,
        stops: stores.floorStops,
        decisions: createOpenDecisions({
          floors: stores.floors,
          notices,
          batches: stores.batches,
          grilling: stores.grilling,
          triage: stores.triage,
          events,
          now,
        }),
        notices,
        events,
        assigned: stores.assignedAgents,
        lookup: createAssignedLookup({
          store: stores.assignedAgents,
          turns: stores.workTurns,
        }),
        ...(options.capacity === undefined
          ? {}
          : { capacity: options.capacity }),
        activityDays: async () =>
          (await officeSettings.retentionSettings()).activityDays,
        now,
      }),
    assignedAgents: options.assignedAgents,
  });
  registerNewProductRoutes(app, { products: options.newProducts });
  registerManagerChatRoutes(app, {
    chat: managerChat,
    heartbeatMs: options.heartbeatMs ?? 15_000,
    signedIn: async (request) =>
      (await sessions.authenticate(request)) !== undefined,
    // Attachments, `@` mentions and the live task list (FR-24).
    attachments: stores.chatAttachments,
    ...(options.chatFiles === undefined ? {} : { files: options.chatFiles }),
    ...(options.chatTasks === undefined ? {} : { tasks: options.chatTasks }),
    now,
  });
  // Each Floor's Batches and the versions of their Plans (FR-25).
  registerBatchRoutes(app, {
    batches: stores.batches,
    floors: stores.floors,
    plans: options.plans,
    triage: stores.triage,
    forecasts: options.capacity?.forecasts,
  });
  // The Goals worked across several Floors, on each one's whiteboard.
  registerJointBatchRoutes(app, {
    floors: stores.floors,
    jointBatches: options.jointBatches,
  });
  const gatewayKeys =
    options.gatewayKeys ??
    createGatewayKeys({
      store: memoryGatewayKeyStore(),
      encryptor: options.auth.encryptor,
      events,
      now,
    });
  uiKeys.keys = gatewayKeys;
  // Direct chats: the Owner talks one to one with any Agent (its own Model
  // and Gateway Key), or with the AI itself in the Terminal.
  const directChats =
    options.directChats ??
    createDirectChats({
      store: stores.directChats,
      floors: stores.floors,
      agents: workingAgents,
      roles: stores.roles,
      models: options.models ?? noModels,
      terminalModels: options.terminalModels ?? noModels,
      defaultModels,
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
      onError: (error) => {
        app.log.error({ err: error }, "A direct chat failed.");
      },
    });
  registerDirectChatRoutes(app, {
    chats: directChats,
    usage: directChatUsageOf({
      history: requestHistory,
      contextWindow: contextWindowOf(modelCatalogue, { accounts: aiAccounts }),
    }),
    heartbeatMs: options.heartbeatMs ?? 15_000,
    signedIn: async (request) =>
      (await sessions.authenticate(request)) !== undefined,
  });
  registerGatewayKeyRoutes(app, {
    keys: gatewayKeys,
    agents,
    usage: () => requestHistory.keyUsage(),
    proveOwner,
  });
  // MCP Servers: what Agents and API keys may use beyond models.
  const mcp =
    options.mcp ??
    createOfficeMcp({
      store: memoryMcpServerStore(),
      encryptor: options.auth.encryptor,
      events,
      notices,
      stores,
      gatewayKeys,
      fetch: ownerFetch(),
      publicUrl: options.publicUrl ?? "http://localhost:3046",
      toolSearch: {
        on: async () => (await officeSettings.toolSearchSettings()).lookUpTools,
        agents: stores.agents,
        defaultModels,
        contextWindow: contextWindowOf(modelCatalogue, {
          accounts: aiAccounts,
        }),
      },
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
    });
  registerMcpServerRoutes(app, {
    servers: mcp.servers,
    proveOwner,
    heartbeatMs: options.heartbeatMs ?? 15_000,
    signedIn: async (request) =>
      (await sessions.authenticate(request)) !== undefined,
    ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
  });
  registerContextUsageRoutes(app, {
    agents,
    contextUsage,
    freshStarts: options.freshStarts,
  });
  registerGatewayRequestRoutes(app, {
    history: requestHistory,
    logs: options.gatewayLogs ?? createLogHub(),
    heartbeatMs: options.heartbeatMs ?? 15_000,
    signedIn: async (request) =>
      (await sessions.authenticate(request)) !== undefined,
  });
  // The Gateway's analytics (FR-43), from the request history.
  registerAnalyticsRoutes(app, {
    history: requestHistory,
    accounts: aiAccounts,
    floors: stores.floors,
    agents: stores.agents,
    scorecards: stores.scorecards,
    roles: stores.roles,
    now,
  });
  // Token accounting and caps (FR-31, FR-32), from the request history.
  registerTokenCapRoutes(app, {
    caps: createTokenCaps({
      store: stores.tokenCaps,
      floors: stores.floors,
      agents: stores.agents,
      events,
      usage: (from, to) => requestHistory.tokenUsage(from, to),
      now,
    }),
  });
  // Spend Caps and what was spent against them (Capacity and forecasts
  // PRD, FR-249).
  registerSpendCapRoutes(app, {
    spendCaps:
      options.spendCaps ??
      createSpendCaps({
        store: stores.spendCaps,
        floors: stores.floors,
        notices,
        events,
        spending: () => Promise.resolve([]),
        hasPrice: (model) => pricing.hasPrice(model),
        timeZone,
        currency: async () =>
          officeRate(
            await officeSettings.currencySettings(),
            options.exchangeRates ?? {
              current: () => Promise.resolve(undefined),
            },
          ),
        now,
      }),
  });
  // The features that can cost money: each one's switch and limit, and what
  // it used this month (Paid Features PRD, FR-703).
  registerPaidFeatureRoutes(app, { paidFeatures });
  // Each Floor's wall board (FR-50, FR-57): its issues in progress and its
  // queues, from the work queue, the Review Loop and the events, and what
  // the Office shows of each Agent (FR-62).
  registerWallBoardRoutes(app, {
    wallBoard: createWallBoard({
      floors: stores.floors,
      agents: stores.agents,
      work,
      reviews: stores.reviews,
      events,
      ...(options.mergeWatch === undefined
        ? {}
        : { mergeWatch: options.mergeWatch }),
      ...(options.capPaused === undefined
        ? {}
        : { capPaused: options.capPaused }),
      ...(options.capacity === undefined ? {} : { capacity: options.capacity }),
    }),
  });
  // Each Floor's AI Office branches, as lanes off its default branch: read
  // from GitHub at most once a minute, or after its repository changes.
  registerBranchRoutes(app, {
    branches:
      options.branches ??
      createBranches({
        floors: stores.floors,
        agents: stores.agents,
        roles: stores.roles,
        work,
        grilling: stores.grilling,
        batches: stores.batches,
        github: options.github,
        events,
        now,
      }),
  });
  // What QA captured of the screens each pull request changes (Seeing the
  // change PRD, FR-255), for the signed-in Owner alone.
  registerEvidenceRoutes(app, {
    evidence: stores.visualEvidence,
    floors: stores.floors,
    github: options.github,
  });
  // What it measured of each (Test Strength, Risk Score, Regression Budgets
  // and Exploratory QA PRDs), and the look back over merged ones.
  registerQualityRoutes(app, {
    floors: stores.floors,
    quality: stores.quality,
    briefOutput: stores.briefOutput,
    explorations: stores.explorations,
    lookBack: options.lookBack,
    rescore: options.rescore,
    flakyTests: stores.flakyTests,
    quarantine: options.quarantine,
    exploratoryQa: options.exploratoryQa,
  });
  registerPreviewRoutes(app, {
    previews:
      options.previews ??
      createPreviews({
        store: stores.previews,
        floors: stores.floors,
        github: options.github ?? {
          installations: noGitHub,
          repositories: noGitHub,
          repository: () => {
            throw new GitHubNotConfiguredError();
          },
        },
        events,
        settings: () => officeSettings.previewSettings(),
        officeUrl,
        workDir: join(tmpdir(), "ai-office-previews"),
        now,
      }),
    suggestions: options.previewSuggestions,
    floors: stores.floors,
    idOfHost: (host) =>
      previewHostId(host, options.previews?.domain() ?? null, officeUrl),
  });
  const pricing =
    options.pricing ??
    createPricing({ store: memoryModelPriceStore(), events, now });
  registerPricingRoutes(app, { pricing });
  // Dictation (its PRD): what the Owner says, turned into text.
  await registerDictationRoutes(app, {
    dictation:
      options.dictation ??
      createDictation({
        settings: officeSettings,
        paidFeatures,
        pricing,
        floors: stores.floors,
        agents: stores.agents,
        transcribe: () =>
          Promise.reject(
            new DictationError(502, "The AI Gateway is not running here."),
          ),
      }),
  });
  registerRunnerRoutes(app, {
    runners:
      options.runners ??
      createRunners({
        store: stores.runners,
        events,
        notices,
        ownCapacity: () => Promise.resolve(Infinity),
        revokeKey: () => Promise.resolve(),
        requeue: () => Promise.resolve(),
        gateway: (stream) => stream.destroy(),
        now,
      }),
    proveOwner,
    guesses: runnerGuesses,
  });
  registerReviewerTrialRoutes(app, {
    reviewerTrials:
      options.reviewerTrials ??
      createReviewerTrials({
        store: stores.reviewerTrials,
        floors: stores.floors,
        agents: stores.agents,
        roles: stores.roles,
        reviews: stores.reviews,
        mergeWatch: stores.mergeWatch,
        github: options.github ?? createLiveGitHub(),
        events,
        models: options.models ?? noModels,
        choices: everyModelOf(modelCatalogue),
        contextWindow: contextWindowOf(modelCatalogue, {
          accounts: aiAccounts,
        }),
        estimate: (model, usage) => pricing.estimate(model, usage),
        ownerLogin: async () =>
          (await officeSettings.intakeSettings()).ownerLogin,
        now,
      }),
  });
  registerCoderTrialRoutes(app, {
    coderTrials:
      options.coderTrials ??
      createCoderTrials({
        store: stores.coderTrials,
        floors: stores.floors,
        agents: stores.agents,
        update: (floorId, agentId, changes) =>
          agents.update(floorId, agentId, changes),
        updateFloor: (floorId, update) =>
          createFloors({
            store: stores.floors,
            github: options.github,
            events,
            agents: stores.agents,
            now,
          }).updateSettings(floorId, update),
        roles: stores.roles,
        github: options.github ?? createLiveGitHub(),
        events,
        choices: everyModelOf(modelCatalogue),
        sizeOf: async (floorId, issue) =>
          (await stores.triage.get(floorId, issue))?.size ?? null,
        ownerLogin: async () =>
          (await officeSettings.intakeSettings()).ownerLogin,
        now,
      }),
  });
  registerModelRecommendationRoutes(app, {
    modelRecommendations: createModelRecommendations({
      floors: stores.floors,
      agents: stores.agents,
      update: (floorId, agentId, changes) =>
        agents.update(floorId, agentId, changes),
      availability: async () => ({
        defaults: await aiProviders.defaultModels(),
        accounts: await aiAccounts.list(),
      }),
      scorecards: stores.scorecards,
      choices: everyModelOf(modelCatalogue),
      estimate: (model, { input, output }) =>
        pricing.estimate(model, {
          inputTokens: input,
          outputTokens: output,
          cacheReadInputTokens: null,
          cacheCreationInputTokens: null,
        }),
      events,
      now,
    }),
  });
  registerBottleneckReportRoutes(app, {
    bottleneckReports:
      options.bottleneckReports ??
      createBottleneckReports({
        store: stores.bottleneckReports,
        floors: stores.floors,
        agents: stores.agents,
        roles: stores.roles,
        scorecards: stores.scorecards,
        events,
        notices,
        // Reports are written by the server's own, which has the requests.
        usage: () => Promise.resolve({ tokens: 0, estimatedCostUsd: 0 }),
        timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
        settings: {
          floors: createFloors({
            store: stores.floors,
            github: options.github,
            events,
            agents: stores.agents,
            now,
          }),
          agents,
        },
        now,
      }),
  });
  registerCompetingAttemptRoutes(app, {
    competingAttempts: createCompetitionViews({
      store: stores.competitions,
      floors: stores.floors,
      choices: everyModelOf(modelCatalogue),
    }),
  });
  registerDependencyUpkeepRoutes(app, {
    dependencyUpkeep:
      options.dependencyUpkeep ??
      createDependencyUpkeep({
        store: stores.dependencyUpkeep,
        floors: stores.floors,
        github: options.github ?? createLiveGitHub(),
        events,
        pipeline: createPipeline({
          github: options.github ?? createLiveGitHub(),
          events,
        }),
        queue: memoryIntakeQueue(),
        alerts: stores.securityAlerts,
        registry: createPackageRegistry(),
        timeZone,
        now,
      }),
  });
  registerCampaignRoutes(app, {
    campaigns:
      options.campaigns ??
      createCampaigns({
        store: stores.campaigns,
        floors: stores.floors,
        agents: stores.agents,
        github: options.github ?? createLiveGitHub(),
        events,
        notices,
        pipeline: createPipeline({
          github: options.github ?? createLiveGitHub(),
          events,
        }),
        queue: memoryIntakeQueue(),
        search: createPlaceSearch({
          github: options.github ?? createLiveGitHub(),
          workDir: join(tmpdir(), "ai-office-campaigns"),
        }),
        ...(options.models === undefined ? {} : { models: options.models }),
        now,
      }),
  });
  registerVersionRoutes(app, options.versionCheck);
  // Configuration export and import (FR-65), without a credential.
  registerConfigurationRoutes(app, {
    proveOwner,
    configuration: createConfiguration({
      previewDomainProblem: (domain) => previewDomainProblem(domain, officeUrl),
      stores,
      events,
      builtInTemplates: templates,
      modelPrices: {
        list: () =>
          Promise.resolve(
            pricing
              .list()
              .filter(({ source }) => source === "override")
              .map(({ model, price }) => ({ model, price })),
          ),
        set: async (model, price) => {
          await pricing.setOverride(model, price);
        },
      },
      mcpServers: mcp.servers,
      ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
      now,
    }),
  });
  const { gateway } = options;
  if (gateway !== undefined) {
    // Its routes must be in place before the first request reaches them.
    app.addHook("onReady", async () => {
      await gateway.ready();
    });
  }
  const agentKeys = keepAgentKeys({ events, keys: gatewayKeys, stores });
  app.addHook("onReady", async () => {
    try {
      await agentKeys.catchUp();
    } catch (error) {
      app.log.error(
        { err: error },
        "Agents without a Gateway Key could not be given one.",
      );
    }
  });
  registerWorkingNowRoutes(app, {
    floors: stores.floors,
    agents: workingAgents,
    work,
    stops: floorStops,
    managerChat,
    events,
    ...(options.capacity === undefined ? {} : { capacity: options.capacity }),
  });
  registerToolSearchRoutes(app, { settings: officeSettings });
  registerCapacityRoutes(app, {
    settings: officeSettings,
    floors: stores.floors,
    batches: stores.batches,
    gate: options.capacity?.gate,
  });
  // A Floor removed (archived) stops all it was doing, not only what it
  // would start: its Agents' work and sandboxes, its Manager's reply or
  // request, and its Agents' direct chats. However it was removed, from
  // the Floors card or a configuration import. Then its Agents are deleted,
  // even if something did not end: none has any more to do.
  const endRemovedFloors = events.subscribe(
    async ({ event }) => {
      if (event.type === "floor.archived") {
        try {
          await Promise.all([
            floorStops.end(event.floorId),
            managerChat.end(event.floorId),
            directChats.end(event.floorId),
            // An archived Floor has no release proposal (Releases PRD, FR-381).
            releases.end(event.floorId),
          ]);
        } finally {
          await agents.deleteTeam(event.floorId);
        }
      }
    },
    { types: ["floor.archived"] },
  );
  // Before the server waits for its connections to end: an upgraded one, a
  // Preview's WebSocket, would keep it waiting.
  app.addHook("preClose", (done) => {
    door?.close();
    runnerDoor?.close();
    done();
  });
  app.addHook("onClose", (_instance, done) => {
    endRemovedFloors();
    agentKeys.stop();
    if (options.guidelineApprovals === undefined) {
      guidelineApprovals?.stop();
    }
    if (options.workingAgents === undefined) {
      workingAgents.stop();
    }
    done();
  });

  // Public: compose health checks call it, before setup and without a session.
  app.get(
    "/health",
    { config: { access: "public" } },
    async (_request, reply) => {
      const databaseUp = await isUp(
        options.checkDatabase,
        options.healthTimeoutMs ?? 2000,
      );
      const body: HealthResponse = databaseUp
        ? { status: "ok", database: "up" }
        : { status: "unavailable", database: "down" };
      return reply.code(databaseUp ? 200 : 503).send(body);
    },
  );

  const originFor = (request: FastifyRequest): string =>
    options.publicUrl === undefined
      ? `${request.protocol}://${request.host}`
      : originOf(options.publicUrl);

  // Public: crawlers read them without a session.
  app.get(
    "/robots.txt",
    { config: { access: "public" } },
    async (request, reply) =>
      reply
        .type("text/plain; charset=utf-8")
        .send(robotsTxt(originFor(request))),
  );
  app.get(
    "/sitemap.xml",
    { config: { access: "public" } },
    async (request, reply) =>
      reply
        .type("application/xml; charset=utf-8")
        .send(sitemapXml(originFor(request))),
  );

  const indexHtml = join(options.webDistDir, "index.html");
  const serveWeb = existsSync(indexHtml);
  if (serveWeb) {
    // The built files are public: the setup and login pages need them, and
    // they hold no data. Pages themselves are served by the not-found
    // handler below, which decides who may see each one.
    await app.register(async (files) => {
      files.addHook("onRoute", (route) => {
        route.config = { ...route.config, access: "public" };
      });
      await files.register(fastifyStatic, {
        root: options.webDistDir,
        wildcard: false,
        index: false,
      });
    });
  } else {
    app.log.warn(
      { webDistDir: options.webDistDir },
      "The web app is not built, so only the API is served.",
    );
  }

  // The web app routes in the browser, so any other page GET gets its
  // index.html, once access allows it. Unknown API paths are answered as a
  // guarded route would be; anything that looks like a file gets a 404.
  app.setNotFoundHandler(async (request, reply) => {
    const path = request.url.split("?", 1)[0] ?? "/";
    if (path === "/api" || path.startsWith("/api/")) {
      return access.apiNotFound(request, reply);
    }
    const isPage =
      (request.method === "GET" || request.method === "HEAD") &&
      !/\.[^/]+$/.test(path);
    if (!isPage) {
      return reply.code(404).send(notFoundBody);
    }
    const decision = await access.page(path, request);
    if ("redirect" in decision) {
      return reply.redirect(decision.redirect);
    }
    if (serveWeb && decision.serve) {
      // Read on each request, so a rebuild is picked up. (The static files
      // plugin's `sendFile` belongs to the scope it was registered in.)
      const html = renderIndexHtml(await readFile(indexHtml, "utf8"), {
        origin: originFor(request),
        path,
      });
      return reply
        .type("text/html; charset=utf-8")
        .header("cache-control", "no-cache")
        .header(
          "content-security-policy",
          contentSecurityPolicy(inlineScriptHashes(html)),
        )
        .send(html);
    }
    return reply.code(404).send(notFoundBody);
  });

  return app;
}
