import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  connectionPath,
  createCommunications,
  createTelegram,
  createTelegramApi,
  createPhone,
  createTwilioApi,
  databasePhoneStore,
  databaseTelegramStore,
  createGoogleAuth,
  databaseCommunicationsStore,
  defaultTransports,
  gatewayDigestWriter,
  gatewayReportWriter,
} from "@ai-office/communications";
import { connect, ping } from "@ai-office/db";
import {
  createEventBus,
  databaseEventStore,
  type EventBus,
} from "@ai-office/events";
import { createLiveGitHub } from "@ai-office/github";
import {
  createAssignedAgents,
  createAssignedLookup,
  createHandOvers,
  createIssueCopy,
  createIssues,
  createOpenDecisions,
  agentName,
  approvedIssues,
  specIssues,
  issueSpec,
  whyThisWorkOf,
  createAiProviders,
  createBatchBranches,
  createBackups,
  createBatches,
  createJointBatches,
  withMergedWork,
  communicationsCapRefusal,
  ownerToolCapRefusal,
  agentToolOf,
  createCapacity,
  createCapEnforcement,
  createFloorStops,
  createFloorSecrets,
  createGitHubConnections,
  createCoderFlow,
  createDecisionModel,
  createDesignFlow,
  createDocsFlow,
  createIntake,
  answerTriage,
  createOwnerComments,
  createOwnerSendBacks,
  routeOwnerComments,
  withApprovedIssues,
  createFloors,
  createManagerChat,
  createManagerScreen,
  createNewProducts,
  loadFloorTemplates,
  createManagerChatSessions,
  dockerSessionTool,
  createChatReports,
  createChatRepositoryFiles,
  createChatRequests,
  createSandboxProofRunner,
  createBudgetMeter,
  createTestStrengthMeter,
  createThrowawayCopies,
  createSweeps,
  createVerificationSkill,
  createChatTasks,
  createContractorDepartures,
  makeWorkDir,
  managerChatIssues,
  managerOpenIssues,
  modelRequestBindingCheck,
  publishingGrillingStore,
  createMemoryCuration,
  createMergeFlow,
  createMergeWatch,
  createNotices,
  createOfficeSettings,
  createPipeline,
  createNoAccountLeftNotices,
  createGuidelineApprovals,
  createHookRunner,
  createScorecardRecorder,
  createRecurringGoals,
  createReleases,
  createCorrections,
  createOfficeSearch,
  createCoderTrials,
  createBottleneckReports,
  attemptOutcomes,
  createCompetingAttempts,
  createCampaigns,
  createDependencyUpkeep,
  createPackageRegistry,
  createPlaceSearch,
  createReviewerTrials,
  createSealedAttempts,
  createTestRunner,
  createSandboxAttemptTester,
  proxyEnvironment,
  createRunners,
  placedSandbox,
  requeueLeasedWork,
  causeComments,
  createDeployments,
  createProductionWatch,
  createServiceTokens,
  createOutcomeChecks,
  createStagedRollouts,
  createSecurityAlerts,
  createCorrectionRuns,
  createSkillProposalRuns,
  createSkillProposals,
  createGuidelineProposals,
  createTaskGuidelines,
  plannedFiles,
  withGuidelines,
  createProgressComments,
  createReauthenticationNotices,
  createQaFlow,
  createRetention,
  createRepositoryMemory,
  createRoleMemoryReview,
  createSharedMemory,
  createCodeMap,
  createCodeMapRefresh,
  createDependentCodeFinder,
  createLookBack,
  createExploratoryQa,
  createQuarantine,
  createRiskScorer,
  createReviewFlow,
  renameRetiredLabels,
  createFloorSkills,
  createSkillLibrary,
  createSkillSourceChecker,
  gitSkillRepository,
  repositoryVerifySkill,
  floorChatSkills,
  createSandboxFactFinder,
  createGrillingDocuments,
  createGrillingIssues,
  createSandboxRunner,
  promptBudgetOf,
  createToolCallScreens,
  createOutsideOffice,
  isFailedDeploymentNotice,
  createStatusReports,
  createStatusUpdates,
  createHourlyStatusUpdates,
  createPaidFeatures,
  createSpendCaps,
  createTokenCaps,
  createDuplicateCheck,
  createTriage,
  relatedIssues,
  createVisualEvidence,
  createPreviews,
  createPreviewSuggestions,
  dockerPreviews,
  createWorkTurns,
  createUsageTally,
  createWatchdog,
  createWorkQueue,
  createAgents,
  workingAgentStore,
  createContextUsage,
  createFreshStarts,
  databaseStores,
  postgresBackupDatabase,
  databaseWorkQueueStore,
  dockerSandbox,
  executeByStage,
  modelOf,
  followSandboxSessions,
  gatewayDecisionModelClient,
  gatewayModelClient,
  agentToolModelClient,
  dockerToolRunner,
  withAgentToolFallback,
  ModelCallError,
  type ModelClient,
  toolCallCheck,
  toolCallRules,
  type GatewayAccess,
  type ExecuteWork,
  type Intake,
  type ManagerChat,
  type Notices,
  type PreviewHost,
  type SandboxRunner,
  sandboxStages,
} from "@ai-office/orchestrator";
import {
  allowInternalHosts,
  createRedactor,
  defaultAutoRefreshSettings,
  defaultComboSettings,
  defaultGatewayRetrySettings,
  defaultLoadBalancingSettings,
  defaultDecisionModelSettings,
  defaultPromptCacheKeepAliveSettings,
  defaultPromptCacheSettings,
  defaultUsageThrottlingSettings,
  defaultWatchdogSettings,
  designerRole,
  leastUsedWindowMs,
  triageActions,
  watchdogLimitsFor,
  type PaidFeature,
  type OutboundProxy,
  type PromptCacheTtl,
} from "@ai-office/shared";
import { pino } from "pino";
import { createEncryptor } from "@ai-office/shared/crypto";
import { ownerFetch } from "@ai-office/shared/internal-hosts-guard";
import {
  buildGateway,
  createAgentWork,
  accountAvailable,
  createAiAccounts,
  createCombos,
  createPromptCacheKeepAlive,
  createUpstreamFetch,
  keepAliveRoundMs,
  createModelMappings,
  createLoadBalancer,
  createUsageTracker,
  createGatewayKeys,
  createModelCatalogue,
  gatewayModels,
  createPricing,
  createRequestHistory,
  databaseAiAccountStore,
  databaseComboStore,
  databaseModelMappingStore,
  databaseGatewayKeyStore,
  databaseMcpServerStore,
  databaseModelCatalogueStore,
  databaseModelPriceStore,
  databaseRequestHistoryStore,
  limitOf,
  publishedPricesFor,
  directoryFixtureRecorder,
  requestTokens,
  countingSpend,
  isUncounted,
  spendingSince,
  createSealedKeys,
  type RequestHistory,
} from "@ai-office/gateway";
import type { FastifyInstance } from "fastify";

import { hashPassword, verifyPassword } from "./auth/password.ts";
import { catalogueOf, everyModelOf } from "./ai-providers/routes.ts";
import { contextWindowOf, observeModelCalls } from "./context-usage/routes.ts";
import { createOAuthCallbacks } from "./ai-accounts/oauth-callback.ts";
import { buildApp } from "./app.ts";
import { createDictation, gatewayTranscribe } from "./dictation/dictation.ts";
import {
  createExchangeRates,
  officeCostFormat,
  officeRate,
  usdPerIn,
  type ExchangeRates,
} from "./office/exchange-rates.ts";
import { writeSetupToken } from "./auth/setup-token.ts";
import { databaseAuthStore } from "./auth/store.ts";
import {
  developmentSecretsInUse,
  loadConfig,
  retiredGitHubVariables,
  secretValues,
} from "./config.ts";
import {
  batchReportOf,
  completedIssueOf,
  issueTitleOf,
} from "./connections/publishing.ts";
import { keysAtWork } from "./gateway-keys/agent-keys.ts";
import { createLogHub } from "./gateway-requests/log-hub.ts";
import { createLogger } from "./logger.ts";
import { createOfficeMcp } from "./mcp-servers/mcp-servers.ts";
import { resealWithCurrentKey } from "./reseal.ts";
import { appVersion } from "./backups/app-version.ts";
import { retentionTargets } from "./retention.ts";
import { gatewayPipe } from "./runners/gateway.ts";
import type { VersionCheckOptions } from "./version/routes.ts";

/** Where this process reaches its own AI Gateway, listening on `host`. */
const ownGatewayUrl = (host: string, port: number): string => {
  const reachable =
    host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
  return `http://${reachable.includes(":") ? `[${reachable}]` : reachable}:${String(port)}`;
};

/** A running AI Office: its HTTP server and what the server runs on. */
export interface RunningOffice {
  /** Closing it stops everything else too. */
  readonly app: FastifyInstance;
  readonly events: EventBus;
  /** Where Notice sources raise Notices and register their actions. */
  readonly notices: Notices;
  /** Issue intake, when the GitHub App is configured. */
  readonly intake?: Intake;
  /** Every request through the AI Gateway (FR-44). */
  readonly requestHistory: RequestHistory;
  /**
   * An Agent's way to the Gateway, as its sandbox or its Manager chat's
   * session is given it: its Gateway Key, and whether it is told of the
   * Gateway's MCP address. For the end-to-end tests, which have no Docker.
   */
  readonly agentGatewayAccess: (
    agentId: string,
  ) => Promise<GatewayAccess | undefined>;
}

/** What a test may put in place of what AI Office starts itself. */
export interface OfficeOptions {
  /**
   * Runs Agents' tasks in place of Docker sandboxes, as the end-to-end
   * tests do. Agents then work issues whenever the GitHub App is
   * configured, without `SANDBOX_GATEWAY_URL`.
   */
  readonly sandboxRunner?: SandboxRunner;
  /** Runs Previews in place of Docker, as the end-to-end tests do. */
  readonly previewHost?: PreviewHost;
  /**
   * How the version check finds the latest version, in place of asking
   * GitHub. The end-to-end tests answer with the version they run, so a
   * release on `main` while they run opens no "newer version" dialog.
   */
  readonly versionCheck?: VersionCheckOptions;
}

/**
 * Loads the configuration from `env`, connects to the database and starts
 * listening: the app on PORT, which also serves the AI Gateway's `/v1`
 * paths, and the AI Gateway alone on GATEWAY_PORT, the sandboxes' way to
 * it. Throws a `ConfigError` before doing anything else when the
 * configuration is invalid. Closing the returned app closes the Gateway too.
 */
export async function startServer(
  env: Readonly<Record<string, string | undefined>>,
): Promise<FastifyInstance> {
  return (await startOffice(env)).app;
}

/** `startServer`, also giving the event bus and the Notices. */
export async function startOffice(
  env: Readonly<Record<string, string | undefined>>,
  options: OfficeOptions = {},
): Promise<RunningOffice> {
  const config = loadConfig(env);
  // Every address the Owner gives (an AI Account's endpoint, the outbound
  // proxy, a Connection's, an imported repository's) may name these
  // internal hosts, and no others (ADR 0007).
  allowInternalHosts(config.allowedInternalHosts);
  const secrets = secretValues(config);
  // One redactor for everything AI Office writes: logs, events, Notices
  // and fixtures. Each AI Account's credential is registered with it once
  // this process holds it in clear.
  const redactor = createRedactor({ secrets });
  // The Gateway's log lines also go to the live log stream (FR-44).
  const gatewayLogs = createLogHub();
  const stdout = pino.destination(1);
  const logger = createLogger({
    level: config.logLevel,
    secrets,
    redactor,
    destination: {
      write(line: string) {
        stdout.write(line);
        gatewayLogs.write(line);
      },
    },
  });
  for (const name of retiredGitHubVariables(env)) {
    logger.warn(
      { variable: name },
      `${name} is no longer read: add GitHub Apps and access tokens in Floor Settings, then remove it.`,
    );
  }
  const database = connect(config.databaseUrl);
  // Every configured key, so a value sealed with a retired one still opens
  // (pen-testing G1-9); new values are sealed with ENCRYPTION_KEY.
  const encryptor = createEncryptor(config.encryptionKeyring);
  if (config.encryptionKeyring.keys.size > 1) {
    await resealWithCurrentKey(database.db, encryptor, logger);
  }
  const eventStore = databaseEventStore(database.db);
  const events = createEventBus({
    store: eventStore,
    redactor,
    onListenerError: (error, stored) => {
      logger.error(
        { err: error, eventId: stored.id, type: stored.event.type },
        "An event subscriber failed.",
      );
    },
  });
  const stores = databaseStores(database.db);
  const officeSettings = createOfficeSettings({
    store: stores.office,
    floors: stores.floors,
    events,
    // The outbound proxy's password is sealed, and redacted once opened.
    encryptor,
    onSecret: (secret) => {
      redactor.register(secret);
    },
  });
  // The outbound proxy (FR-35), read at start and again whenever it
  // changes: every request the AI Gateway makes upstream goes through it.
  let outboundProxy: OutboundProxy | null = null;
  const readOutboundProxy = async () => {
    outboundProxy = await officeSettings.outboundProxy();
  };
  await readOutboundProxy().catch((error: unknown) => {
    logger.warn({ err: error }, "The outbound proxy could not be read.");
  });
  const upstream = createUpstreamFetch({ proxy: () => outboundProxy });
  // The day's exchange rates, for costs in the office's currency, fetched
  // through the outbound proxy like every other upstream request.
  // None at all when EXCHANGE_RATES_URL is off: costs then show in US
  // dollars unless the Owner gives a rate of their own.
  const exchangeRates: ExchangeRates =
    config.exchangeRatesUrl === null
      ? { current: () => Promise.resolve(undefined) }
      : createExchangeRates({
          fetch: upstream.fetch,
          url: config.exchangeRatesUrl,
          logger: logger.child({ component: "exchange-rates" }),
        });
  // Load balancing (FR-37): the Owner's strategy, read at start and again
  // whenever it changes, and the tokens each AI Account used lately.
  let balancing = defaultLoadBalancingSettings;
  const readBalancing = async () => {
    balancing = await officeSettings.loadBalancingSettings();
  };
  await readBalancing().catch((error: unknown) => {
    logger.warn(
      { err: error },
      "The load-balancing settings could not be read.",
    );
  });
  // Retries and the circuit breaker (FR-39), likewise.
  let retries = defaultGatewayRetrySettings;
  const readRetries = async () => {
    retries = await officeSettings.retrySettings();
  };
  await readRetries().catch((error: unknown) => {
    logger.warn({ err: error }, "The retry settings could not be read.");
  });
  // Usage throttling's pacing gates (FR-38), likewise.
  let throttling = defaultUsageThrottlingSettings;
  const readThrottling = async () => {
    throttling = await officeSettings.usageThrottlingSettings();
  };
  await readThrottling().catch((error: unknown) => {
    logger.warn(
      { err: error },
      "The usage throttling settings could not be read.",
    );
  });
  // Auto-refresh (FR-39), likewise: off until the Owner turns it on.
  let autoRefresh = defaultAutoRefreshSettings;
  const readAutoRefresh = async () => {
    autoRefresh = await officeSettings.autoRefreshSettings();
  };
  await readAutoRefresh().catch((error: unknown) => {
    logger.warn({ err: error }, "The auto-refresh setting could not be read.");
  });
  // Combos (FR-40), likewise: off until the Owner turns them on.
  let comboSettings = defaultComboSettings;
  const readComboSettings = async () => {
    comboSettings = await officeSettings.comboSettings();
  };
  await readComboSettings().catch((error: unknown) => {
    logger.warn({ err: error }, "Whether Combos are on could not be read.");
  });
  const aiAccountStore = databaseAiAccountStore(database.db);
  // The Owner's Combos, kept in `gateway_combos`: a request for a family
  // an enabled one is assigned to waterfalls through its slots.
  const combos = createCombos({
    store: databaseComboStore(database.db),
    accounts: aiAccountStore,
    events,
    settings: () => comboSettings,
  });
  // The Owner's model mappings and aliases (FR-41), kept in
  // `gateway_model_mappings`: each AI Account is sent the Model they give.
  const modelMappings = createModelMappings({
    store: databaseModelMappingStore(database.db),
    events,
  });
  const usage = createUsageTracker();
  // The AI Gateway serves each request from the AI Accounts the Owner
  // added in Admin (FR-35, FR-36), read from `ai_accounts` every time.
  const aiAccounts = createAiAccounts({
    store: aiAccountStore,
    encryptor,
    events,
    balancer: createLoadBalancer({ settings: () => balancing, usage }),
    retries: () => retries,
    throttling: () => throttling,
    autoRefresh: () => autoRefresh,
    combos,
    modelMappings,
    onCredential: (credential) => {
      redactor.register(credential);
    },
    fetch: upstream.fetch,
  });
  // The work AI Office gives each Agent (FR-42; pen-testing G1-1): a
  // sandbox's issue, held while it runs, and each of AI Office's own calls'
  // issue, opened for that call. An Agent's calls count against it at the
  // Gateway, whatever they name.
  const agentWork = createAgentWork();
  const openWork = (
    agentId: string,
    work: {
      readonly issue?: number;
      readonly pullRequest?: number;
      readonly paidFeature?: PaidFeature;
    },
  ) => agentWork.open(agentId, work);
  // Every caller presents a Gateway Key (FR-46): each Agent its own, and
  // the Owner's tools theirs. Keys are registered with the redactor too.
  const gatewayKeys = createGatewayKeys({
    store: databaseGatewayKeyStore(database.db),
    encryptor,
    events,
    onKey: (key) => {
      redactor.register(key);
    },
  });
  // Each request's estimated cost (FR-43): the pricing table, AI Providers'
  // published prices and the Owner's overrides.
  const pricing = createPricing({
    store: databaseModelPriceStore(database.db),
    sources: async () =>
      publishedPricesFor(
        (await aiAccounts.list())
          .filter(({ paused }) => !paused)
          .map(({ aiProvider }) => aiProvider),
        { fetch: upstream.fetch },
      ),
    events,
  });
  // Until the stored prices can be read, the pricing table's are used.
  await pricing.load().catch((error: unknown) => {
    logger.warn({ err: error }, "Stored Model prices could not be read.");
  });
  // The live model catalogue (FR-41): each kind of AI Account's Models,
  // fetched with one of its accounts at start, once a day and on demand;
  // and each AI Provider's default Model, chosen from it (FR-15).
  const modelCatalogue = createModelCatalogue({
    store: databaseModelCatalogueStore(database.db),
    sources: () => aiAccounts.catalogueSources(),
    fetch: upstream.fetch,
  });
  // Each Model's effective context window: an AI Account's Context window,
  // or the catalogue's (FR-84; the reviewer's diff limit).
  const contextWindow = contextWindowOf(modelCatalogue, {
    accounts: aiAccounts,
  });
  const aiProviders = createAiProviders({
    store: stores.aiProviders,
    events,
    catalogue: catalogueOf(modelCatalogue),
  });
  // The Agents as the flows read them: one on any AI Provider (FR-11) is
  // given the first available, by the AI Accounts' priority, that has a
  // default Model, and keeps it until its task or session ends.
  const workingAgents = workingAgentStore({
    store: stores.agents,
    availability: async () => ({
      defaults: await aiProviders.defaultModels(),
      accounts: await aiAccounts.list(),
    }),
    // The work queue is made further on.
    work: { active: () => workQueueStore.active() },
    sizeOf: async (floorId, issue) =>
      (await stores.triage.get(floorId, issue))?.size ?? null,
    floors: stores.floors,
    events,
  });
  // Request history (FR-44): every request, and its bodies, sealed, while
  // the Owner has body storage on. The setting is read at start and again
  // whenever it changes, so the Gateway asks it without a query.
  const requestStore = databaseRequestHistoryStore(database.db);
  const requestHistory = createRequestHistory({
    store: requestStore,
    encryptor,
    redactor,
    onListenerError: (error) => {
      logger.error({ err: error }, "A request stream subscriber failed.");
    },
  });
  // The prompt-cache TTL (§6.8), likewise.
  let promptCacheTtl: PromptCacheTtl = defaultPromptCacheSettings.ttl;
  const readPromptCache = async () => {
    promptCacheTtl = (await officeSettings.promptCacheSettings()).ttl;
  };
  await readPromptCache().catch((error: unknown) => {
    logger.warn({ err: error }, "The prompt-cache TTL could not be read.");
  });
  // Prompt-cache keep-alive (FR-39), likewise: off until the Owner turns
  // it on.
  let keepAliveSettings = defaultPromptCacheKeepAliveSettings;
  const readKeepAlive = async () => {
    keepAliveSettings = await officeSettings.keepAliveSettings();
  };
  await readKeepAlive().catch((error: unknown) => {
    logger.warn(
      { err: error },
      "The prompt-cache keep-alive settings could not be read.",
    );
  });
  // The Decision Model (FR-17), likewise: off until the Owner turns it on.
  let decisionModelSettings = defaultDecisionModelSettings;
  const readDecisionModel = async () => {
    decisionModelSettings = await officeSettings.decisionModelSettings();
  };
  await readDecisionModel().catch((error: unknown) => {
    logger.warn(
      { err: error },
      "The Decision Model's settings could not be read.",
    );
  });
  let storeBodies = true;
  const readStoreBodies = async () => {
    storeBodies = (await officeSettings.requestBodiesSettings()).store;
  };
  await readStoreBodies().catch((error: unknown) => {
    logger.warn({ err: error }, "The body storage setting could not be read.");
  });
  events.subscribe(
    async ({ event }) => {
      if (event.type !== "config.changed") {
        return;
      }
      if (event.keys.includes("requestBodies.store")) {
        await readStoreBodies();
      }
      if (event.keys.some((key) => key.startsWith("loadBalancing."))) {
        await readBalancing();
      }
      if (event.keys.some((key) => key.startsWith("retries."))) {
        await readRetries();
      }
      if (event.keys.some((key) => key.startsWith("usageThrottling."))) {
        await readThrottling();
      }
      if (event.keys.includes("promptCache.ttl")) {
        await readPromptCache();
      }
      if (event.keys.includes("autoRefresh.enabled")) {
        await readAutoRefresh();
      }
      if (event.keys.includes("comboSettings.enabled")) {
        await readComboSettings();
      }
      if (event.keys.some((key) => key.startsWith("keepAlive."))) {
        await readKeepAlive();
      }
      if (event.keys.some((key) => key.startsWith("outboundProxy."))) {
        await readOutboundProxy();
      }
      if (event.keys.some((key) => key.startsWith("decisionModel."))) {
        await readDecisionModel();
      }
    },
    { types: ["config.changed"] },
  );
  // Least-used counts each request's tokens as it is recorded, starting
  // from the last five hours' requests.
  requestHistory.subscribe((request) => {
    if (request.accountId !== null) {
      usage.record(
        request.accountId,
        (request.inputTokens ?? 0) + (request.outputTokens ?? 0),
        request.startedAt,
      );
    }
  });
  await requestHistory
    .accountUsageSince(new Date(Date.now() - leastUsedWindowMs))
    .then((rows) => {
      for (const { accountId, tokens, at } of rows) {
        usage.record(accountId, tokens, at);
      }
    })
    .catch((error: unknown) => {
      logger.warn({ err: error }, "Recent AI Account usage could not be read.");
    });
  const notices = createNotices({ store: stores.notices, events, redactor });
  const authStore = databaseAuthStore(database.db);
  const communicationsStore = databaseCommunicationsStore(database.db);
  const mcpServerStore = databaseMcpServerStore(database.db);
  // Retention (PRD §7): every hour, and as soon as a period changes, what
  // is past the period the Owner set is deleted. What Token Caps count is
  // kept a day at a time as requests' records go.
  const retention = createRetention({
    settings: () => officeSettings.retentionSettings(),
    targets: retentionTargets({
      requests: requestStore,
      aiAccounts: aiAccountStore,
      events: eventStore,
      notices: stores.notices,
      auth: authStore,
      communications: communicationsStore,
      chatAttachments: stores.chatAttachments,
      scorecards: stores.scorecards,
      corrections: stores.corrections,
      competitions: stores.competitions,
      visualEvidence: stores.visualEvidence,
      explorations: stores.explorations,
      mcpServers: mcpServerStore,
    }),
    onReport: ({ deleted, failed }) => {
      for (const { rule, error } of failed) {
        logger.warn({ err: error, rule }, "Retention could not delete.");
      }
      const counts = Object.fromEntries(
        deleted.map(({ rule, count }) => [rule, count]),
      );
      if (deleted.some(({ count }) => count > 0)) {
        logger.info({ deleted: counts }, "Retention deleted old records.");
      }
    },
    onError: (error) => {
      logger.warn({ err: error }, "Retention could not run.");
    },
  });
  events.subscribe(
    ({ event }) => {
      if (
        event.type === "config.changed" &&
        event.keys.some((key) => key.startsWith("retention."))
      ) {
        void retention.run().catch((error: unknown) => {
          logger.warn({ err: error }, "Retention could not run.");
        });
      }
    },
    { types: ["config.changed"] },
  );
  // Backups (Backups PRD, FR-267 to FR-276; ADR 0026): the whole database,
  // daily, encrypted, and shown to restore.
  const backups = createBackups({
    store: stores.backups,
    database: postgresBackupDatabase({
      pool: database.pool,
      databaseUrl: config.databaseUrl,
    }),
    encryptor,
    events,
    notices,
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    appVersion: await appVersion(),
    redactor,
    onSecret: (secret) => {
      redactor.register(secret);
    },
    onError: (error, what) => {
      logger.warn({ err: error }, what);
    },
  });
  // Token Caps are enforced as Agents call models (FR-33): the day's and
  // the month's use is kept in memory, from the request history and each
  // request as it is recorded, so the Gateway asks it before every call
  // without adding up a month of records.
  const tally = createUsageTally({
    load: (from, to) => requestHistory.tokenUsage(from, to),
  });
  const tokenCaps = createTokenCaps({
    store: stores.tokenCaps,
    floors: stores.floors,
    agents: workingAgents,
    events,
    usage: (from, to) => tally.usage(from, to),
  });
  const capEnforcement = createCapEnforcement({
    caps: tokenCaps,
    agents: workingAgents,
    pauses: stores.capPauses,
    notices,
    events,
    // A resumed Agent's work starts.
    onResume: () => {
      workQueue.wake();
    },
    onError: (error) => {
      logger.warn({ err: error }, "Token Caps could not be enforced.");
    },
  });
  requestHistory.subscribe((request) => {
    tally.record({ ...request, totals: requestTokens(request) });
    if (request.floorId !== null && request.agentId !== null) {
      void capEnforcement
        .observe({
          floorId: request.floorId,
          agentId: request.agentId,
          issue: request.issue ?? undefined,
        })
        .catch((error: unknown) => {
          logger.warn({ err: error }, "A Token Cap could not be checked.");
        });
    }
  });
  // Spend Caps (Capacity and forecasts PRD, FR-244 to FR-249): what each
  // request billed by use costs is counted as it finishes, before it is
  // stored, so the Gateway checks the next against it.
  const spendCaps = createSpendCaps({
    store: stores.spendCaps,
    floors: stores.floors,
    notices,
    events,
    spending: (since) => spendingSince(database.db, since),
    hasPrice: (model) => pricing.hasPrice(model),
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    currency: async () =>
      officeRate(await officeSettings.currencySettings(), exchangeRates),
    onResume: () => {
      workQueue.wake();
    },
    onError: (error) => {
      logger.warn({ err: error }, "Spend Caps could not be enforced.");
    },
  });
  const requestLog = countingSpend(requestHistory, (request) => {
    if (request.billedByUse === true) {
      spendCaps.record({
        at: request.startedAt,
        floorId: request.floorId,
        usd: request.estimatedCostUsd ?? 0,
        uncounted: isUncounted(request) ? 1 : 0,
      });
    }
  });
  // Paid Features (their PRD, FR-696 to FR-704): each one's switch and
  // monthly limit, asked just before a Model call, a text or a call of its.
  const paidFeatures = createPaidFeatures({
    store: stores.paidFeatures,
    notices,
    events,
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    usdPer: usdPerIn(async () =>
      officeRate(await officeSettings.currencySettings(), exchangeRates),
    ),
    publicUrl: config.publicUrl,
    onError: (error) => {
      logger.warn({ err: error }, "A Paid Feature's Notice failed.");
    },
  });
  // Work waits for an Agent paused at either kind of cap.
  const capPaused = (agentId: string) =>
    capEnforcement.isPaused(agentId) || spendCaps.isPaused(agentId);
  const pausedAgents = () => [
    ...new Set([...capEnforcement.pausedAgents(), ...spendCaps.pausedAgents()]),
  ];
  // Each Agent's Context Usage (FR-84): every model call the Gateway
  // records counts against its Agent's session, which a sandbox's run is.
  const contextUsage = createContextUsage({
    events,
    agents: workingAgents,
    defaultModels: () => aiProviders.defaultModels(),
    contextWindow,
    onError: (error) => {
      logger.warn({ err: error }, "A Context Usage listener failed.");
    },
  });
  observeModelCalls(requestHistory, contextUsage, (error) => {
    logger.warn({ err: error }, "Context Usage could not be measured.");
  });
  followSandboxSessions(events, contextUsage);
  // Agents' prompt caches, kept warm through their pauses (FR-39): each
  // keep-alive is recorded in the request history like any request.
  const keepAlive = createPromptCacheKeepAlive({
    accounts: aiAccounts,
    requestLog,
    settings: () => keepAliveSettings,
    pricing,
    capCheck: (subject) => capEnforcement.check(subject),
    spendGate: (floorId) => spendCaps.gate(floorId),
    fetch: upstream.fetch,
  });
  // MCP Servers (ADR 0027): their credentials stay here, and each call an
  // Agent or an API key makes goes through the Gateway, checked again.
  const mcp = createOfficeMcp({
    store: mcpServerStore,
    encryptor,
    events,
    notices,
    stores,
    gatewayKeys,
    fetch: upstream.fetch,
    publicUrl: config.publicUrl,
    redactor,
    toolSearch: {
      on: async () => (await officeSettings.toolSearchSettings()).lookUpTools,
      agents: workingAgents,
      defaultModels: () => aiProviders.defaultModels(),
      contextWindow,
    },
    // An Agent's call is screened like any of its tool calls (FR-296):
    // by AI Office's rules, and the Decision Model while it is on.
    screen: async ({ agentId, floorId, name, args }) => {
      const call = { name: `MCP Server ${name}`, args };
      const { issue: number } = agentWork.of(agentId, undefined);
      const [floor, team] = await Promise.all([
        stores.floors.get(floorId),
        stores.agents.list(floorId),
      ]);
      const agent = team.find(({ id }) => id === agentId);
      if (number === null || floor === undefined || agent === undefined) {
        // A Manager's chat works no issue.
        return toolCallRules(call);
      }
      const title = await github
        .repository(floor.repository)
        .getIssue(number)
        .then(
          (issue) => issue.title,
          () => "",
        );
      return toolCallCheck(decisionModel)(
        { floor, agent, issue: { number, title } },
        call,
      );
    },
    onError: (error, message) => {
      logger.warn({ err: error }, message);
    },
  });
  /** An Agent's way to the Gateway, with its own Gateway Key. */
  const gatewayAccessOf = async (
    url: string,
    agentId: string,
  ): Promise<GatewayAccess | undefined> => {
    const [key, serves] = await Promise.all([
      gatewayKeys.agentKey(agentId),
      mcp.serves(agentId),
    ]);
    return key === undefined
      ? undefined
      : {
          url,
          key,
          ...(serves === null
            ? {}
            : {
                mcp: serves,
                lookUpTools: serves === "use" && (await mcp.looksUp(agentId)),
              }),
        };
  };
  // AI Office's tool-call screen, which Agents' sandboxes ask through the
  // Gateway before each call runs (FR-17, P1-8): each sandbox session,
  // an Agent's task or a fact found, opens its own here.
  const toolCallScreens = createToolCallScreens();
  // The keys Coder Trials' attempts call Models with (ADR 0033).
  const sealedKeys = createSealedKeys({
    onKey: (key) => {
      redactor.register(key);
    },
  });
  const gateway = await buildGateway({
    logger: logger.child({ component: "gateway" }),
    toolCallScreen: (request) => toolCallScreens.answer(request),
    mcp: { calls: mcp.calls, version: "1" },
    accounts: aiAccounts,
    // `GET /v1/models`: the catalogue's Models of the accounts there are,
    // of the AI Providers the caller's key may use.
    models: async (aiProviders) =>
      gatewayModels(
        await modelCatalogue.list(),
        (await aiAccounts.list()).filter(
          (account) =>
            aiProviders === undefined ||
            aiProviders.includes(account.aiProvider),
        ),
      ),
    // A paused Agent's key, an archived Floor's and a paused
    // Communications Agent's call no model (pen-testing G1-4).
    keys: keysAtWork({
      keys: sealedKeys.over(gatewayKeys),
      // An Agent on any AI Provider calls as the one it is given now.
      stores: { floors: stores.floors, agents: workingAgents },
      communicationsEnabled: async () =>
        (await communicationsStore.agent())?.enabled === true,
    }),
    pricing,
    storeBodies: () => storeBodies,
    promptCacheTtl: () => promptCacheTtl,
    retries: () => retries,
    requestLog,
    capCheck: (subject) => capEnforcement.check(subject),
    // The Communications Agent's Digests count against the office's caps.
    communicationsCapCheck: () => communicationsCapRefusal(tokenCaps),
    // So do the Owner's tools', the Terminal's too, each its own, unless
    // its key sets caps of its own (API Key Management).
    ownerToolCapCheck: (ownerTool, keyCaps) =>
      ownerToolCapRefusal(tokenCaps, ownerTool, keyCaps),
    spendCaps,
    paidFeatures,
    work: agentWork,
    keepAlive,
    fetch: upstream.fetch,
    fixtureRecorder:
      config.gateway.fixturesDir === undefined
        ? undefined
        : directoryFixtureRecorder(config.gateway.fixturesDir, { redactor }),
  });
  // A subscription whose token can no longer be refreshed asks the Owner
  // to sign in again (FR-36, FR-49).
  const reauthentication = createReauthenticationNotices({
    notices,
    events,
    needsReauthentication: async (id) =>
      (await aiAccounts.list()).some(
        (account) => account.id === id && account.reauthenticationNeeded,
      ),
    onError: (error) => {
      logger.warn({ err: error }, "A re-authentication Notice failed.");
    },
  });
  // An AI Provider whose last AI Account is held back (rate-limited,
  // overloaded or failing) tells the Owner nothing is left (FR-49).
  const noAccountLeft = createNoAccountLeftNotices({
    notices,
    events,
    providerAvailable: async (aiProvider) => {
      const at = new Date();
      return (await aiAccounts.list()).some(
        (account) =>
          account.aiProvider === aiProvider &&
          !account.paused &&
          limitOf(account, at) === undefined,
      );
    },
    onError: (error) => {
      logger.warn({ err: error }, "A no-account-left Notice failed.");
    },
  });
  // Every GitHub App and access token the Owner added in Floor Settings,
  // as one GitHub (ADR 0011): each repository is acted on through the
  // first that reaches it, Apps first. It is always there, with no
  // connection yet too, when each call says GitHub is not set up; a
  // connection added, changed or removed is taken up at once, and one
  // added elsewhere (a seed) at the next minute's check.
  const github = createLiveGitHub();
  const githubConnections = createGitHubConnections({
    store: stores.githubConnections,
    encryptor,
    live: github,
    baseUrl: config.githubApiUrl,
    // The key and tokens are redacted once opened.
    onSecret: (secret) => {
      redactor.register(secret);
    },
    onUnreadable: (id, error) => {
      logger.warn(
        { err: error, connectionId: id },
        "A GitHub connection's secrets open with neither ENCRYPTION_KEY nor RETIRED_ENCRYPTION_KEYS: it is not used. Add it again in Floor Settings.",
      );
    },
  });
  const refreshGitHub = () =>
    githubConnections.refresh().catch((error: unknown) => {
      logger.warn({ err: error }, "The GitHub connections were not read.");
    });
  await refreshGitHub();
  const githubRefresh = setInterval(() => void refreshGitHub(), 60_000);
  githubRefresh.unref();
  // Each Floor's Floor Secrets (ADR 0023): set by the Owner in Floor
  // settings, given to the Floor's work and QA sandboxes.
  const floorSecrets = createFloorSecrets({
    store: stores.floorSecrets,
    floors: stores.floors,
    encryptor,
    events,
    // Each value is redacted once this process holds it (FR-194), and
    // stays redacted after it is changed or deleted, until AI Office
    // restarts.
    onSecret: (value) => {
      redactor.register(value);
    },
    onUnreadable: ({ floorId, name }, error) => {
      logger.warn(
        { err: error, floorId, name },
        "A Floor Secret opens with neither ENCRYPTION_KEY nor RETIRED_ENCRYPTION_KEYS: it is not given to sandboxes. Set it again in Floor settings.",
      );
    },
  });
  // Every Floor's, at start, before anything is written that could
  // hold one.
  await floorSecrets.allValues().catch((error: unknown) => {
    logger.warn({ err: error }, "The Floor Secrets could not be read.");
  });
  // The push guard (FR-193): every Floor Secret of a push's Floor.
  const pushSecrets = (floorId: string) => floorSecrets.values(floorId);
  // The sandboxes' work directory, where everything the GitHub App clones,
  // publishes or imports is made: taken only as this user's own directory,
  // never through a link (pen-testing I2-4), or AI Office does not start.
  await makeWorkDir(config.sandboxes.workDir);
  // The repository's memory (PRD FR-53): every Agent reads it from the
  // Floor's repository through the GitHub App, and proposes entries to it.
  const repositoryMemory = createRepositoryMemory({
    github,
    store: stores.memory,
    events,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "The repository's memory could not be read.");
    },
  });
  const memory = { memory: repositoryMemory };
  // How much of the memory and the Skills each Agent's prompt carries:
  // the Owner's prompt budgets, lowered for a small context window.
  const promptBudget = promptBudgetOf(
    () => officeSettings.promptBudgetSettings(),
    contextWindow,
  );
  // Only the Guideline versions the Owner approved reach Agents (ADR
  // 0014): each Floor's are read from its default branch at intake and
  // before each task, with one Notice per Floor while any await approval, and the Owner
  // approves or dismisses them in the Floor admin. A Floor with none is
  // suggested `/guidelines` once (FR-109).
  const guidelineApprovals = createGuidelineApprovals({
    github,
    store: stores.guidelines,
    floors: stores.floors,
    notices,
    events,
    ownerLogin: async () => (await officeSettings.intakeSettings()).ownerLogin,
    redactor,
    onError: (error) => {
      logger.warn(
        { err: error },
        "The Notice suggesting /guidelines could not be raised.",
      );
    },
  });
  // The Guidelines Agents propose in their Handoffs and QA reports (FR-110):
  // kept for the Owner, who opens one as a pull request, which the GitHub
  // App commits and opens, or rejects it. No model accepts one.
  const guidelineProposals = createGuidelineProposals({
    floors: stores.floors,
    agents: stores.agents,
    store: stores.guidelineProposals,
    corrections: stores.corrections,
    guidelines: stores.guidelines,
    events,
    github,
    gitIdentity: (floorId) => officeSettings.floorGitIdentity(floorId),
    defaultModels: () => aiProviders.defaultModels(),
    scratchDir: config.sandboxes.workDir,
    redactor,
  });
  // The Skills the weekly run proposed, for the Owner to open as a pull
  // request or reject (Skill Proposals PRD, FR-763).
  const skillProposals = createSkillProposals({
    floors: stores.floors,
    agents: stores.agents,
    store: stores.skillProposals,
    events,
    github,
    gitIdentity: (floorId) => officeSettings.floorGitIdentity(floorId),
    defaultModels: () => aiProviders.defaultModels(),
    scratchDir: config.sandboxes.workDir,
  });
  // Each task's Guidelines (Guidelines PRD, FR-105 to FR-108): chosen by
  // its Stage, the files it is about and the issue's labels, within its
  // prompt budget; one Notice per Floor while any task's are over it.
  const taskGuidelines = createTaskGuidelines({
    approvals: guidelineApprovals,
    notices,
    events,
    planFiles: plannedFiles(stores.batches),
    onError: (error) => {
      logger.warn(
        { err: error },
        "A task's Guidelines could not be read, or their Notice kept: it goes on without them.",
      );
    },
  });
  // The office-wide and Role memory (PRD FR-54, FR-55), kept in AI Office:
  // mounted read-only into every sandbox and quoted in every reviewer's
  // prompt; Agents propose to their Role's, and the Manager or the Owner
  // decides. The credential check knows the Owner's own secrets.
  const sharedMemory = createSharedMemory({
    store: stores.officeMemory,
    floors: stores.floors,
    events,
    redactor,
  });
  // Reviewers (PRD FR-20) and the Manager chat (FR-24) use no sandbox:
  // they call models through this process's own AI Gateway, each with its
  // own Gateway Key (ADR 0001).
  // When no AI Account can serve such a call directly, as when the Owner's
  // only accounts for its Model's AI Provider are subscriptions, which
  // serve only their agent tool (FR-35), the call is made by that tool,
  // run once in its sandbox image on the sandboxes' Docker network.
  const throughAgentTool = (
    client: ModelClient,
    key: (agentId: string) => Promise<string | undefined>,
  ): ModelClient => {
    const sandboxGateway = config.sandboxes.gatewayUrl;
    // Without a way for sandboxes to reach the Gateway, the call cannot be
    // made by the agent tool either: the Owner is told what to set.
    const unreachable = new ModelCallError(
      503,
      "No AI Account can serve this call directly. A Claude or ChatGPT subscription serves it through Claude Code or Codex in a sandbox, which needs SANDBOX_GATEWAY_URL set (see Running AI Office); or add an API key for this AI Provider.",
    );
    return sandboxGateway === undefined
      ? withAgentToolFallback(client, {
          complete: () => Promise.reject(unreachable),
          stream: () => Promise.reject(unreachable),
        })
      : withAgentToolFallback(
          client,
          agentToolModelClient({
            gateway: async (agentId) => {
              const found = await key(agentId);
              return found === undefined
                ? undefined
                : { url: sandboxGateway, key: found };
            },
            run: dockerToolRunner({ network: config.sandboxes.network }),
            work: openWork,
          }),
        );
  };
  const models = throughAgentTool(
    gatewayModelClient({
      url: ownGatewayUrl(config.gateway.host, config.gateway.port),
      key: (agentId) => gatewayKeys.agentKey(agentId),
      work: openWork,
    }),
    (agentId) => gatewayKeys.agentKey(agentId),
  );
  // The Terminal's calls present its own Owner tool key, made when first
  // needed.
  const terminalModels = throughAgentTool(
    gatewayModelClient({
      url: ownGatewayUrl(config.gateway.host, config.gateway.port),
      key: () => gatewayKeys.terminalKey(),
    }),
    () => gatewayKeys.terminalKey(),
  );
  // Dictation (its PRD): what the Owner says into the microphone, turned
  // into text through the same AI Gateway. It is a Paid Feature, which needs
  // a Model with a known price before it can be turned on.
  const dictation = createDictation({
    settings: officeSettings,
    paidFeatures,
    pricing,
    floors: stores.floors,
    agents: stores.agents,
    transcribe: gatewayTranscribe({
      url: ownGatewayUrl(config.gateway.host, config.gateway.port),
      key: (agentId) => gatewayKeys.agentKey(agentId),
      work: openWork,
    }),
  });
  paidFeatures.register("dictation", { needs: () => dictation.needs() });
  // Fresh Starts (FR-86, FR-87): a sandbox Agent's session ends when its
  // Context Usage crosses its threshold, or when the Owner asks; its own
  // Model writes the summary the next session starts from (FR-89).
  const freshStarts = createFreshStarts({
    contextUsage,
    floors: stores.floors,
    agents: workingAgents,
    models,
    events,
    notices,
    redactor,
  });
  // The Decision Model (FR-17): while the Owner has it on, Jev's typed
  // questions go through the same AI Gateway with the Floor's Manager's
  // Gateway Key, for triage, stalled Review Loops and Agents' tool calls.
  // When it cannot be asked, each judgement is made as it is while it is
  // off.
  const decisionModel = createDecisionModel({
    settings: () => Promise.resolve(decisionModelSettings),
    client: gatewayDecisionModelClient({
      url: ownGatewayUrl(config.gateway.host, config.gateway.port),
      key: (agentId) => gatewayKeys.agentKey(agentId),
      work: openWork,
    }),
    agents: workingAgents,
    redactor,
    onError: (error) => {
      logger.warn(
        { err: error },
        "The Decision Model could not be asked; AI Office judged without it.",
      );
    },
  });
  // Where the work queue lives (PRD FR-22), which wall boards read too.
  const workQueueStore = databaseWorkQueueStore(database.db);
  // The Agent the Owner chose for an issue (Issues page PRD, FR-806), which
  // the queue, the Headroom Check, the watchdog and Batches all keep to; and
  // the way work under way goes from one Agent to another (FR-810).
  const assignedLookup = createAssignedLookup({
    store: stores.assignedAgents,
    turns: { get: (...args) => turns.get(...args) },
  });
  const handOvers = createHandOvers();
  // What holds queued work though an Agent is free (Capacity and forecasts
  // PRD): its Floor's Work Hours, and the Headroom Check, which weighs an
  // issue's estimate against the Token Caps it will count against.
  const capacity = createCapacity({
    assignedAgent: (work) => assignedLookup.of(work),
    store: stores.capacity,
    floors: stores.floors,
    agents: workingAgents,
    work: workQueueStore,
    scorecards: stores.scorecards,
    batches: stores.batches,
    triage: {
      size: (floorId, issue) => triage.size(floorId, issue),
      role: async (floorId, issue) =>
        (await turns.role(floorId, issue)) ?? triage.role(floorId, issue),
    },
    caps: tokenCaps,
    usage: (from, to) => requestHistory.tokenUsage(from, to),
    available: async (agent) =>
      accountAvailable(aiAccounts, {
        agentTool: agentToolOf(agent.aiProvider),
        model: modelOf(agent, await aiProviders.defaultModels()) ?? null,
        // At a Spend Cap, only a subscription can (FR-246).
        spendGate: spendCaps.gate(agent.floorId),
      }),
    headroomCheck: async () =>
      (await officeSettings.headroomSettings()).headroomCheck,
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    sandboxes: async () =>
      (await officeSettings.sandboxSettings()).concurrencyLimit,
    specSizes: (floorId) => specIssues(stores.grilling, floorId),
    pausedAgents,
    notices,
    events,
    wake: () => {
      workQueue.wake();
    },
    onError: (error) => {
      logger.warn({ err: error }, "A Start anyway could not be ended.");
    },
  });
  // "Stop everything" from the Meeting Room: a stopped Floor's work waits
  // in the queue until the Owner continues.
  const floorStops = createFloorStops({
    store: stores.floorStops,
    events,
    work: workQueueStore,
    queue: () => workQueue,
  });
  // Each Floor's Agents and team (FR-10): an Agent removed in the middle
  // of a task leaves once the work queue says its work has ended.
  const agents = createAgents({
    store: stores.agents,
    floors: stores.floors,
    events,
    defaultModels: () => aiProviders.defaultModels(),
    catalogue: catalogueOf(modelCatalogue),
    // A Role's suggested AI Provider needs an AI Account (FR-98).
    roles: stores.roles,
    aiAccountProviders: async () =>
      new Set((await aiAccounts.list()).map(({ aiProvider }) => aiProvider)),
    work: workQueueStore,
  });
  const settle = (floorId?: string) => {
    void agents.settle(floorId).catch((error: unknown) => {
      logger.warn({ err: error }, "Leaving Agents were not removed.");
    });
  };
  // Adrian, each Floor's coder, looks the same everywhere: on Floors from
  // before, he takes that look once, and keeps any the Owner gives him
  // after. It runs again at the next start if it failed.
  try {
    const changed = await agents.giveRoleAvatars();
    if (changed.length > 0) {
      logger.info({ agentIds: changed }, "Gave Adrian his own look.");
    }
  } catch (error) {
    logger.warn({ err: error }, "Adrian was not given his own look.");
  }

  // The office Skill library (FR-72), and the daily look at the source of
  // each Skill imported from Git (FR-319), which changes no Skill.
  const skillLibrary = createSkillLibrary({
    store: stores.skills,
    events,
    repository: gitSkillRepository({ scratchDir: tmpdir() }),
  });
  const skillSources = createSkillSourceChecker({
    library: skillLibrary,
    onChecked: (checks) => {
      logger.info(checks, "Imported Skills' sources were checked.");
    },
    onError: (error) => {
      logger.warn({ err: error }, "Imported Skills' sources were not checked.");
    },
  });

  // Each Floor's Skills (FR-72): the library's and its repository's, read
  // through the GitHub App for the Manager chat and from the run's clone
  // for a sandbox.
  const floorSkills = createFloorSkills({
    floors: stores.floors,
    library: stores.skills,
    toggles: stores.floorSkills,
    // A repository Skill is used only as the Owner reviewed it (P1-10).
    reviews: stores.repositorySkillReviews,
    roles: stores.roles,
    events,
    github,
  });

  // Each Floor's Hooks (Guidelines PRD, FR-118 to FR-120; ADR 0016): on the
  // events the Owner chose, an Agent follows a Skill in one model call
  // through the AI Gateway, as that Agent, and its answer is posted.
  // A Hook a webhook starts needs nothing else before it can be turned on
  // (Webhook Hooks PRD, FR-755).
  paidFeatures.register("webhook_hooks", {});
  const hookRunner = createHookRunner({
    floors: stores.floors,
    agents: stores.agents,
    roles: stores.roles,
    store: stores.hooks,
    events,
    github,
    skills: floorSkills,
    models,
    notices,
    paidFeatures,
    publicUrl: config.publicUrl,
    defaultModels: () => aiProviders.defaultModels(),
    redactor,
    // A Hook's run leaves the Owner's work its Agents (FR-176).
    work: workQueueStore,
    // Outside Work Hours an event waits for the next opening, unless its
    // issue was started anyway (Capacity and forecasts PRD, FR-237).
    heldUntil: (floorId, issue) =>
      issue === undefined
        ? capacity.workHours.opensAt(floorId)
        : capacity.workHours.heldUntil({ floorId, issue, stage: "needs-work" }),
    onError: (error) => {
      logger.warn({ err: error }, "A Hook could not be run.");
    },
  });

  // The Scorecard (Scorecards PRD, FR-126, FR-127): how each piece of work
  // turned out, recorded as it ends, with what its Gateway requests used.
  const scorecard = createScorecardRecorder({
    store: stores.scorecards,
    floors: stores.floors,
    agents: stores.agents,
    roles: stores.roles,
    events,
    reviews: stores.reviews,
    usage: (floorId, issue) => requestStore.issueUsage(floorId, issue),
    sizeOf: async (floorId, issue) =>
      (await stores.triage.get(floorId, issue))?.size ?? null,
    // The newest Batch holding the issue: its Plan Check counts on its
    // first issue alone (FR-172).
    planCheckOf: async (floorId, issue) => {
      const batch = (await stores.batches.list(floorId, 100)).find(
        ({ issues }) => issues.includes(issue),
      );
      if (batch?.planCheck == null) {
        return undefined;
      }
      return { first: batch.issues[0] === issue, check: batch.planCheck };
    },
    // A break of the default branch counts, once (Merge Watch PRD, FR-214).
    defaultBranchBreaks: (floorId, issue) =>
      stores.mergeWatch.blamedFor(floorId, issue),
    // What the coder's own tests noticed (Test Strength PRD, FR-424).
    testStrengths: (floorId, issue) =>
      stores.quality.testStrengths(floorId, issue),
    attemptsAt: attemptOutcomes(stores.competitions),
    // So does each Production Error the Owner says its work caused (FR-459).
    productionErrors: (floorId, issue) =>
      productionWatch.causedBy(floorId, issue),
    github,
    onError: (error) => {
      logger.warn(
        { err: error },
        "A piece of work was not recorded for the Scorecard.",
      );
    },
  });

  // A Grilling Session's facts (FR-79), found in read-only sandboxes that
  // reach models through the AI Gateway with the Agent's own Gateway Key
  // (ADR 0001), when the GitHub App and the sandboxes' Gateway are set.
  const factsGatewayUrl = config.sandboxes.gatewayUrl;
  const factFinder =
    factsGatewayUrl === undefined
      ? undefined
      : createSandboxFactFinder({
          github,
          events,
          sandbox: dockerSandbox({ network: config.sandboxes.network }),
          gateway: async (agent) => {
            const key = await gatewayKeys.agentKey(agent.id);
            if (key === undefined) {
              throw new Error(`The Agent ${agent.name} has no Gateway Key.`);
            }
            return { url: factsGatewayUrl, key };
          },
          isAiAccountCredential: (value) => aiAccounts.holdsCredential(value),
          // Each tool call screened by AI Office's rules, before it runs
          // where the agent tool asks (P1-8).
          toolCallCheck: (call) => Promise.resolve(toolCallRules(call)),
          screens: toolCallScreens,
          workDir: join(config.sandboxes.workDir, "facts"),
        });

  // The Manager chat's continuing, read-only agent sessions (FR-24, ADR
  // 0004): a Manager whose AI Provider has Claude Code or Codex answers in
  // that tool's sandbox image, on a read-only clone of its Floor's
  // repository, reaching models through the AI Gateway with its own Gateway
  // Key whether a subscription or an API key serves them; when the GitHub
  // App and the sandboxes' Gateway are set, like the fact finder.
  const chatSessions =
    factsGatewayUrl === undefined
      ? undefined
      : createManagerChatSessions({
          store: stores.managerChatSessions,
          tool: dockerSessionTool({
            github,
            gateway: (managerId) => gatewayAccessOf(factsGatewayUrl, managerId),
            run: dockerToolRunner({ network: config.sandboxes.network }),
            isAiAccountCredential: (value) => aiAccounts.holdsCredential(value),
            workDir: join(config.sandboxes.workDir, "manager-chat"),
          }),
          holdWork: (managerId, work) => agentWork.hold(managerId, work),
        });

  // A Grilling Session's documents (FR-80), which AI Office, as the GitHub
  // App, commits on the session's own branch as decisions settle and
  // proposes in one pull request when it ends.
  const grillingDocuments = createGrillingDocuments({
    github,
    events,
    notices,
    gitIdentity: (floorId) => officeSettings.floorGitIdentity(floorId),
    scratchDir: config.sandboxes.workDir,
    onError: (error) => {
      logger.warn(
        { err: error },
        "A Grilling Session's pull request was opened, but its Notice could not be raised.",
      );
    },
  });

  // A Grilling Session's issues (FR-81), which the Manager drafts once its
  // documents are proposed and AI Office, as the GitHub App, files in
  // order once the Owner approves them.
  const grillingIssues = createGrillingIssues({ github, events });

  // The Owner's requests become Batches the Manager files and staffs with
  // Contractors (ADR 0004), through the GitHub App's narrow filing path,
  // once Batches can be made.
  const chatRequests = createChatRequests({
    agents,
    agentStore: workingAgents,
    roles: stores.roles,
    issues: managerChatIssues(github),
    batches: {
      create: (floorId, issues, request, batchOptions) =>
        batches.create(floorId, issues, request, batchOptions),
      describe: (floorId, outcome) => batches.describe(floorId, outcome),
    },
    // A request may work the Floor's open issues, read with the Manager's
    // own client (ADR 0012).
    openIssues: managerOpenIssues(github, {
      ownerLogin: async () =>
        (await officeSettings.intakeSettings()).ownerLogin,
      adopted: async (repository) => {
        const floor = (await stores.floors.list()).find(
          (each) => each.repository.toLowerCase() === repository.toLowerCase(),
        );
        return floor === undefined
          ? new Set()
          : stores.requestInbox.adopted(floor.id);
      },
    }),
    // With no sandbox runner (below), no work would ever run: a request
    // files and starts nothing, saying so up front (ADR 0012).
    cannotRun: () =>
      runner === undefined
        ? "no work can run here, as no sandbox runner is set up. Set SANDBOX_GATEWAY_URL so Agents can work in sandboxes, then ask again."
        : undefined,
    work: workQueueStore,
    sandboxLimit: async () =>
      (await officeSettings.sandboxSettings()).concurrencyLimit,
    // What is filed or sent is bound to the Owner's own words, by a
    // call to the Manager's Model that read nothing else (P2-3).
    binding: modelRequestBindingCheck({
      models,
      defaultModels: () => aiProviders.defaultModels(),
    }),
    ...(factFinder === undefined ? {} : { facts: factFinder }),
    defaultModels: () => aiProviders.defaultModels(),
    onFiled: async (filed) => {
      await events.publish({
        type: "manager.issue_filed",
        version: 1,
        floorId: filed.floorId,
        issue: filed.issue,
        agentId: filed.managerId,
        title: filed.title,
        url: filed.url,
        messageId: filed.messageId,
      });
    },
    publicUrl: config.publicUrl,
    // Each research run is on the chat's task list (FR-24).
    onResearch: (floorId: string) => {
      managerChat.tasksChanged(floorId);
    },
  });
  // The Sweeps (FR-145 to FR-148): the Manager audits the repository,
  // changing nothing, and files what it finds labelled `sweep:<name>`, in
  // no Batch; and `/verification-skill` (FR-149), which files one issue
  // and starts its Batch by the chat request's path.
  const sweeps = createSweeps({
    models,
    defaultModels: () => aiProviders.defaultModels(),
    github,
    issues: managerChatIssues(github),
    requests: chatRequests,
    events,
  });
  const verificationSkill = createVerificationSkill({
    requests: chatRequests,
    github,
  });
  // The repository's files the Manager chat's `@` mentions offer and read
  // (FR-24), through the GitHub App, which only reads them.
  const chatFiles = createChatRepositoryFiles({
    floors: stores.floors,
    github,
  });
  // Joint Batches (their PRD; ADR 0028): "/goal across web-shop: …" planned
  // across the Floors it names, each working its part as an ordinary Batch.
  const jointBatches = createJointBatches({
    store: stores.jointBatches,
    floors: stores.floors,
    agents: workingAgents,
    github,
    files: chatFiles,
    models,
    defaultModels: () => aiProviders.defaultModels(),
    pausedAgents,
    issues: managerChatIssues(github),
    // Made below, once the pipeline is.
    batches: {
      create: (...args) => batches.create(...args),
      endJointPart: (...args) => batches.endJointPart(...args),
      trigger: () => batches.trigger(),
    },
    batchStore: stores.batches,
    mergeWatch: { since: (floorId, sha) => mergeWatch.since(floorId, sha) },
    notices,
    events,
    chat: (floorId, text, replyTo) =>
      managerChat.postReport(floorId, text, replyTo ?? undefined),
    redactor,
    onError: (error) => {
      logger.warn(
        { err: error },
        "A Joint Batch could not be planned, filed or followed.",
      );
    },
  });

  // Each Floor's release proposals (Releases PRD): asked for as a command
  // in its Manager chat, which is told of the release once the Owner
  // approves it. No Model is given them.
  const releases = createReleases({
    store: stores.releases,
    floors: stores.floors,
    github,
    events,
    say: async (floorId, text, replyTo) => {
      await (replyTo === null
        ? managerChat.postReport(floorId, text)
        : managerChat.postProgress(floorId, text, replyTo));
    },
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A release published was not told of.");
    },
  });

  // Each Floor's Manager chat (FR-24), whose "status" is answered with the
  // Manager's status report (FR-23), whose "complete issues …" hands the
  // Manager a Batch (FR-25), below, and whose "skip" and "move" change it.
  const managerChat: ManagerChat = createManagerChat({
    store: stores.managerChat,
    // "/grilling" starts a Grilling Session (FR-77), whose Manager finds
    // facts in read-only sandboxes (FR-79) and keeps the Floor's documents
    // on a branch, ending with one pull request (FR-80). Each change to a
    // session is published, for the Office to show it (FR-83).
    grilling: publishingGrillingStore(stores.grilling, {
      events,
      agents: workingAgents,
      onError: (error) => {
        logger.warn(
          { err: error },
          "A Grilling Session changed, but its event could not be published.",
        );
      },
    }),
    ...(factFinder === undefined ? {} : { facts: factFinder }),
    ...(chatSessions === undefined ? {} : { sessions: chatSessions }),
    documents: grillingDocuments,
    // …then drafts its issues, and files them once approved (FR-81). A
    // Spec's, once filed, start their Batch in its tasks' order (FR-115).
    issues: grillingIssues,
    holdsSpecIssues: (floorId) => newProducts.holdsIssues(floorId),
    specBatch: async (floorId, spec, { onePullRequest }) =>
      batches.describe(
        floorId,
        await batches.create(floorId, [], undefined, { onePullRequest, spec }),
      ),
    // Compacts itself at the Manager's Context Usage threshold (FR-87).
    contextUsage,
    floors: stores.floors,
    agents: workingAgents,
    models,
    defaultModels: () => aiProviders.defaultModels(),
    redactor,
    ...memory,
    promptBudget,
    guidelines: taskGuidelines,
    // "/skill-name" runs one of the Floor's Skills, and the Manager may
    // choose one (FR-74).
    skills: floorChatSkills(floorSkills),
    // The files and images the Owner attaches, and the repository files
    // they mention with `@`, go to the Manager with their message (FR-24).
    attachments: stores.chatAttachments,
    files: chatFiles,
    // The Owner's requests become Batches the Manager files and staffs with
    // Contractors (ADR 0004), as above.
    requests: chatRequests,
    sweeps,
    jointBatches,
    verification: verificationSkill,
    report: (floorId, replyTo) => statusReports.write(floorId, { replyTo }),
    carryOut: async (floorId, command, messageId) => {
      if (command.kind === "release") {
        return releases.propose(floorId, messageId);
      }
      // "stop" calls off the Batch the latest chat request started (ADR 0012).
      if (command.kind === "stop") {
        return batches.callOffCommand(floorId);
      }
      if (
        command.kind !== "complete" &&
        command.kind !== "skip" &&
        command.kind !== "move"
      ) {
        return undefined;
      }
      // "skip 4" and "move 5 up" change the open Batch holding the issue (FR-25.4).
      if (command.kind !== "complete") {
        return batches.changeCommand(floorId, command);
      }
      const outcome = await batches.create(floorId, command.issues, undefined, {
        onePullRequest: command.onePullRequest === true,
      });
      return {
        text: await batches.describe(floorId, outcome),
        ...(outcome.batch === undefined
          ? {}
          : { about: { kind: "batch" as const, batchId: outcome.batch.id } }),
      };
    },
    onError: (error) => {
      logger.error({ err: error }, "The Manager chat failed.");
    },
  });
  // Each Floor's Status updates (PRD FR-23a): the Owner's and the day's,
  // given through the app's routes, and every hour while a Floor's Agents
  // work, below. One for both, so the latest given is the same.
  const statusUpdates = createStatusUpdates({
    floors: stores.floors,
    agents: workingAgents,
    work: workQueueStore,
    batches: stores.batches,
    events,
    store: stores.statusUpdates,
    chat: managerChat,
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
  });
  const hourlyStatusUpdates = createHourlyStatusUpdates({
    floors: stores.floors,
    work: workQueueStore,
    statusUpdates,
    onError: (error) => {
      logger.warn({ err: error }, "An hourly Status update was not given.");
    },
  });
  // Google sign-in (PRD FR-91), kept beside the Connections: the Google
  // Connections publish through the Owner's one Google account.
  const google = createGoogleAuth({
    store: communicationsStore,
    events,
    encryptor,
    publicUrl: config.publicUrl,
    redactor,
  });
  // The Communications Agent (PRD FR-90 to FR-94) queues what Connections
  // are sent in Postgres, from the event bus, and sends it as it falls due.
  const communications = createCommunications({
    store: communicationsStore,
    events,
    encryptor,
    transports: defaultTransports({
      google,
      // Whom the Telegram bot talks to, and when: made below.
      telegram: {
        chat: (connectionId) => telegram.outlet.chat(connectionId),
        refusal: () => telegram.outlet.refusal(),
        outgoing: (delivery) => telegram.outlet.outgoing(delivery),
      },
      phone: { text: (...args) => phone.outlet.text(...args) },
    }),
    google,
    publicUrl: config.publicUrl,
    floorName: async (floorId) => (await stores.floors.get(floorId))?.name,
    notice: (noticeId) => notices.get(noticeId).catch(() => undefined),
    raiseNotice: (notice) => notices.raise(notice),
    defaultModels: () => aiProviders.defaultModels(),
    // Reports' and calendar events' costs, in the office's currency.
    costFormat: officeCostFormat(
      () => officeSettings.currencySettings(),
      exchangeRates,
    ),
    agentName: () => agentName(Math.random, []),
    // Digests are written by its Model through this process's own AI
    // Gateway, with its own Gateway Key (FR-90, ADR 0001).
    digestWriter: gatewayDigestWriter({
      url: ownGatewayUrl(config.gateway.host, config.gateway.port),
      key: () => gatewayKeys.communicationsKey(),
    }),
    // So are published Wrap-up reports' summaries (FR-90, FR-92), made
    // from each finished Batch's Wrap-up and the event log.
    reportWriter: gatewayReportWriter({
      url: ownGatewayUrl(config.gateway.host, config.gateway.port),
      key: () => gatewayKeys.communicationsKey(),
    }),
    batchReport: (floorId, batchId) => batchReportOf(stores, floorId, batchId),
    issueTitle: (floorId, issue) => issueTitleOf(events, floorId, issue),
    // A work log's row per completed issue (FR-92), from the event log and
    // the AI Gateway's usage.
    completedIssue: (floorId, issue) =>
      completedIssueOf(
        {
          events,
          agents: workingAgents,
          usage: (from, to) => requestHistory.tokenUsage(from, to),
          now: () => new Date(),
        },
        floorId,
        issue,
      ),
    redactor,
    onError: (error) => {
      logger.warn(
        { err: error },
        "The Communications Agent could not queue or send; it tries again.",
      );
    },
  });
  // What may be reached from outside AI Office, and all that may (ADR
  // 0042): it is given no way to approve or change anything.
  const outsideOffice = createOutsideOffice({
    floors: stores.floors,
    chat: { ask: (...args) => managerChat.ask(...args) },
    reports: { compose: (floorId) => statusReports.compose(floorId) },
    notices: { open: (filter) => notices.open(filter) },
    triageStore: stores.triage,
    triage: { answer: (...args) => triage.answer(...args) },
    grilling: stores.grilling,
    batches: stores.batches,
    github,
    settings: () => officeSettings.intakeSettings(),
    redactor,
  });
  // The Owner's Linked Chat (Telegram PRD, FR-705 to FR-719): AI Office
  // asks Telegram for its bot's messages, so nothing here is reached from
  // outside, and hands them no more than the above.
  const telegram = createTelegram({
    store: databaseTelegramStore(database.db),
    connections: communicationsStore,
    api: createTelegramApi(),
    office: outsideOffice,
    encryptor,
    events,
    raiseNotice: (notice) => notices.raise(notice),
    feature: {
      isOn: () => paidFeatures.isOn("telegram"),
      refusal: async () => (await paidFeatures.refusal("telegram"))?.message,
    },
    publicUrl: config.publicUrl,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A Telegram message could not be handled.");
    },
  });
  paidFeatures.register("telegram", {
    needs: () => telegram.needs(),
    connectionPath: async () => {
      const connectionId = await telegram.connectionId();
      return connectionId === undefined
        ? undefined
        : connectionPath(connectionId);
    },
  });
  // Texts and calls (their PRD, FR-720 to FR-738; ADR 0043): AI Office
  // rings the Owner's one number, and takes only Twilio's signed requests
  // about a call that is going. They too get no more than the above.
  const phone = createPhone({
    store: databasePhoneStore(database.db),
    connections: communicationsStore,
    api: createTwilioApi(),
    office: outsideOffice,
    notices: {
      open: () => notices.open(),
      raise: (notice) => notices.raise(notice),
    },
    isFailedDeployment: (notice) =>
      isFailedDeploymentNotice(stores.deployments, notice),
    floorName: async (floorId) => (await stores.floors.get(floorId))?.name,
    paid: paidFeatures,
    pins: { hash: hashPassword, verify: verifyPassword },
    encryptor,
    events,
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    usdPer: usdPerIn(async () =>
      officeRate(await officeSettings.currencySettings(), exchangeRates),
    ),
    publicUrl: config.publicUrl,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A text or a call could not be handled.");
    },
  });
  for (const feature of ["texts", "calls"] as const) {
    paidFeatures.register(feature, {
      needs: () => phone.needs(feature),
      connectionPath: async () => {
        const connectionId = await phone.connectionId();
        return connectionId === undefined
          ? undefined
          : connectionPath(connectionId);
      },
    });
  }
  paidFeatures.onSwitch((feature) => {
    if (feature === "telegram") {
      telegram.wake();
    }
  });
  // ChatGPT's sign-in ends on localhost:1455: served here while one
  // waits, so a browser on this machine finishes it without pasting.
  const oauthCallbacks = createOAuthCallbacks({
    host: config.oauthCallbackHost,
    complete: (url) => aiAccounts.completeCallback(url),
    awaiting: (redirectUri) => aiAccounts.awaitingCallback(redirectUri),
    logger,
  });
  // Until the Owner sets the password, only this machine, or someone who
  // can read this one-time token's file on it, may set it (A1-2). When the
  // database cannot say yet, the token is written anyway: once a password
  // exists, setup is a 404 whatever it holds.
  const passwordSet = await authStore.passwordHash().then(
    (hash) => hash !== undefined,
    () => false,
  );
  const setupToken = passwordSet ? undefined : await writeSetupToken();
  // What a scheduled run's Agents used, as the AI Gateway counted it, from
  // the run's start.
  const tokensUsedBy = async (
    agentIds: readonly string[],
    since: Date,
  ): Promise<number> =>
    (await requestHistory.tokenUsage(since, new Date()))
      .filter(({ agentId }) => agentId !== null && agentIds.includes(agentId))
      .reduce((sum, { totals }) => sum + totals.tokens, 0);
  // Each Floor's Recurring Goals (Scorecards PRD, FR-136 to FR-141; ADR
  // 0018): on their schedules, the Manager works each one's words by the
  // chat request's path, and its Plan waits for the Owner.
  const recurringGoals = createRecurringGoals({
    store: stores.recurringGoals,
    floors: stores.floors,
    agents: stores.agents,
    batches: stores.batches,
    requests: chatRequests,
    // A Recurring Goal may run a Sweep instead (FR-148).
    sweeps,
    release: (floorId, agentId) => agents.release(floorId, agentId),
    models,
    defaultModels: () => aiProviders.defaultModels(),
    github,
    chat: {
      // The Goal's words, kept as the Owner's `/goal`, which they are.
      keep: (floorId, text) =>
        stores.managerChat.append({
          floorId,
          kind: "owner",
          text,
          command: null,
          replyTo: null,
          agentId: null,
          model: null,
          createdAt: new Date(),
        }),
      say: async (floorId, _kind, text, replyTo) => {
        await managerChat.postProgress(floorId, text, replyTo);
      },
    },
    notices,
    events,
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    opensAt: (floorId, at) => capacity.workHours.opensAt(floorId, at),
    officeTokenCap: async () => (await tokenCaps.officeCaps()).daily,
    tokensUsed: tokensUsedBy,
    onError: (error) => {
      logger.warn({ err: error }, "A Recurring Goal's run went wrong.");
    },
  });
  // Its second part (Skill Proposals PRD): at most one Skill a week, from
  // the steps Agents repeat on merged issues, while the Paid Feature and the
  // Floor's own switch are both on.
  paidFeatures.register("skill_proposals", {});
  const skillProposalRuns = createSkillProposalRuns({
    store: stores.skillProposals,
    paidFeatures,
    agents: stores.agents,
    reviews: stores.reviews,
    mergeWatch: stores.mergeWatch,
    skills: floorSkills,
    github,
    models,
    defaultModels: () => aiProviders.defaultModels(),
    notices,
    events,
    publicUrl: config.publicUrl,
    officeTokenCap: async () => (await tokenCaps.officeCaps()).daily,
    tokensUsed: tokensUsedBy,
    capPaused: (agentId) => pausedAgents().includes(agentId),
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A Skill Proposal's Notice failed.");
    },
  });
  // Each Floor's weekly look for Corrections that repeat (Learning from
  // corrections PRD, FR-223 to FR-229): what its Manager proposes waits for
  // the Owner, as any proposed Guideline does.
  const correctionRuns = createCorrectionRuns({
    store: stores.corrections,
    floors: stores.floors,
    agents: stores.agents,
    proposals: guidelineProposals,
    guidelines: guidelineApprovals,
    models,
    defaultModels: () => aiProviders.defaultModels(),
    notices,
    events,
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    officeTokenCap: async () => (await tokenCaps.officeCaps()).daily,
    tokensUsed: tokensUsedBy,
    capPaused: (agentId) => pausedAgents().includes(agentId),
    opensAt: (floorId) => capacity.workHours.opensAt(floorId),
    ownerWorkQueued: async (floorId) =>
      (await workQueueStore.active()).some(
        (item) =>
          item.floorId === floorId &&
          item.status === "queued" &&
          item.scheduled !== true,
      ),
    skillProposals: skillProposalRuns,
    onError: (error) => {
      logger.warn({ err: error }, "A weekly run over Corrections went wrong.");
    },
  });
  // GitHub's Security Alerts on each Floor's repository, as issues that wait
  // for the Owner (Security alerts PRD, FR-342).
  const securityAlerts = createSecurityAlerts({
    store: stores.securityAlerts,
    floors: stores.floors,
    github,
    events,
    notices,
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's Security Alerts were not all dealt with; trying again in an hour.",
      );
    },
  });
  // Office Search's index of every Floor, kept up to date in the background
  // (Office search PRD, FR-367).
  const officeSearch = createOfficeSearch({
    store: stores.search,
    floors: stores.floors,
    agents: stores.agents,
    notices: stores.notices,
    github,
    guidelines: (floor) => guidelineApprovals.approved(floor),
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "Office Search's index was not brought up to date; trying again soon.",
      );
    },
  });
  // Models tried against each other on past pull requests (Reviewer trials
  // PRD, FR-372): only the reviewers' Model client and reading GitHub.
  const reviewerTrials = createReviewerTrials({
    store: stores.reviewerTrials,
    floors: stores.floors,
    agents: stores.agents,
    roles: stores.roles,
    reviews: stores.reviews,
    mergeWatch: stores.mergeWatch,
    github,
    events,
    models,
    choices: everyModelOf(modelCatalogue),
    contextWindow,
    estimate: (model, usage) => pricing.estimate(model, usage),
    ownerLogin: async () => (await officeSettings.intakeSettings()).ownerLogin,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A Reviewer Trial went wrong.");
    },
  });
  // Set-ups of a coder tried on finished issues (Coder Trials PRD), in
  // sandboxes that reach the Gateway and package registries alone.
  const {
    gatewayUrl: trialGatewayUrl,
    network: trialNetwork,
    workDir: trialWorkDir,
  } = config.sandboxes;
  const sealedSandbox = dockerSandbox({ network: trialNetwork, sealed: true });
  const trialFloors = createFloors({
    store: stores.floors,
    github,
    events,
    agents: stores.agents,
  });
  const coderTrials = createCoderTrials({
    store: stores.coderTrials,
    floors: stores.floors,
    agents: stores.agents,
    update: (floorId, agentId, changes) =>
      agents.update(floorId, agentId, changes),
    updateFloor: (floorId, update) =>
      trialFloors.updateSettings(floorId, update),
    working: workingAgents,
    roles: stores.roles,
    github,
    events,
    choices: everyModelOf(modelCatalogue),
    defaultModels: () => aiProviders.defaultModels(),
    skills: async (floorId) =>
      (await floorSkills.list(floorId)).skills.flatMap(({ name, roles }) =>
        roles.coder ? [name] : [],
      ),
    sizeOf: async (floorId, issue) =>
      (await stores.triage.get(floorId, issue))?.size ?? null,
    // Work for a sandbox that is waiting, or as many running as may.
    liveWaiting: async () => {
      const [active, { concurrencyLimit }] = await Promise.all([
        workQueueStore.active(),
        officeSettings.sandboxSettings(),
      ]);
      const live = active.filter(({ stage }) => sandboxStages.includes(stage));
      return (
        live.filter(({ status }) => status === "running").length >=
          concurrencyLimit ||
        live.some(
          ({ status, agentId }) =>
            status === "queued" && (agentId === null || !capPaused(agentId)),
        )
      );
    },
    capPaused,
    ownerLogin: async () => (await officeSettings.intakeSettings()).ownerLogin,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A Coder Trial went wrong.");
    },
    // As for live work, there are no sandboxes without the Gateway's URL.
    ...(trialGatewayUrl === undefined
      ? {}
      : {
          sandboxes: {
            directory: join(trialWorkDir, "kept"),
            tests: createTestRunner({
              sandbox: () => sealedSandbox({}, "Claude Code", []),
            }),
            attempts: createSealedAttempts({
              sandbox: sealedSandbox,
              // The same as live work's, so its path says nothing.
              workDir: join(trialWorkDir, "runs"),
              gatewayUrl: trialGatewayUrl,
              keys: sealedKeys,
              keyIdOf: async (agentId) =>
                (await gatewayKeys.agentKeyInfo(agentId))?.id,
              isAiAccountCredential: (value) =>
                aiAccounts.holdsCredential(value),
              toolCallCheck: toolCallCheck(decisionModel),
              screens: toolCallScreens,
              skills: async (task, clone) =>
                (
                  await floorSkills.forSandbox(
                    task.floor.id,
                    task.agent.role,
                    clone,
                  )
                ).skills,
              gitIdentity: (floorId) =>
                officeSettings.floorGitIdentity(floorId),
              promptBudget,
              redact: (text) => redactor.redactText(text),
            }),
          },
        }),
  });
  // Where each Floor's issues waited, once a week (Bottleneck Report PRD,
  // FR-616): from the event log and the request history alone.
  const bottleneckReports = createBottleneckReports({
    store: stores.bottleneckReports,
    floors: stores.floors,
    agents: stores.agents,
    roles: stores.roles,
    scorecards: stores.scorecards,
    events,
    notices,
    usage: (floorId, issue, from, to) =>
      requestStore.issueUsageBetween(floorId, issue, from, to),
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    settings: {
      floors: createFloors({
        store: stores.floors,
        github,
        events,
        agents: stores.agents,
      }),
      agents,
    },
    onError: (error) => {
      logger.warn({ err: error }, "A Bottleneck Report went wrong.");
    },
  });
  // A pull request of tested upgrades a week for each Floor that turns it
  // on (Dependency Upkeep PRD, FR-649), which only the Owner merges.
  const dependencyUpkeep = createDependencyUpkeep({
    store: stores.dependencyUpkeep,
    floors: stores.floors,
    github,
    events,
    pipeline: createPipeline({ github, events }),
    queue: { enqueue: (work) => workQueue.enqueue(work) },
    alerts: stores.securityAlerts,
    registry: createPackageRegistry(),
    timeZone: async () => (await officeSettings.ownerProfile()).timeZone,
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's Dependency Upkeep was not carried on; trying again soon.",
      );
    },
  });
  // Large changes made as many small pull requests (Migration Campaigns
  // PRD, FR-661), one after another, following a sample the Owner merges.
  const campaigns = createCampaigns({
    store: stores.campaigns,
    floors: stores.floors,
    agents: stores.agents,
    github,
    events,
    notices,
    pipeline: createPipeline({ github, events }),
    queue: { enqueue: (work) => workQueue.enqueue(work) },
    search: createPlaceSearch({
      github,
      workDir: join(config.sandboxes.workDir, "campaigns"),
    }),
    models,
    defaultModels: () => aiProviders.defaultModels(),
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's Campaign was not carried on; trying again soon.",
      );
    },
  });
  // Pull requests' Previews (Seeing the change PRD, ADR 0025): their own
  // containers, beside the Agents' sandboxes and not counted with them.
  const previewHost =
    options.previewHost ??
    (config.sandboxes.gatewayUrl === undefined
      ? undefined
      : dockerPreviews(config.previews));
  const previews = createPreviews({
    store: stores.previews,
    floors: stores.floors,
    github,
    events,
    settings: () => officeSettings.previewSettings(),
    officeUrl: config.publicUrl,
    // Under compose the port is PUBLIC_URL's; outside it, the server's own.
    localPort: config.publishedAddress === undefined ? config.port : undefined,
    host: previewHost,
    floorSecrets: (floorId) => floorSecrets.values(floorId),
    isAiAccountCredential: (value) => aiAccounts.holdsCredential(value),
    workDir: join(config.sandboxes.workDir, "previews"),
    redactor,
    onError: (error, what) => {
      logger.warn({ err: error }, what);
    },
  });
  // Exploratory QA (its PRD; ADR 0041): once QA passes, its Agent uses the
  // head's app in a container of its own. Nothing waits for it.
  const exploratoryQa = createExploratoryQa({
    store: stores.explorations,
    floors: stores.floors,
    agents: workingAgents,
    reviews: stores.reviews,
    github,
    events,
    notices,
    models,
    defaultModels: () => aiProviders.defaultModels(),
    host: previewHost,
    floorSecrets: (floorId) => floorSecrets.values(floorId),
    isAiAccountCredential: (value) => aiAccounts.holdsCredential(value),
    capped: (agentId) => capEnforcement.isPaused(agentId),
    stopped: (floorId) => floorStops.stoppedAt(floorId) !== undefined,
    officeUrl: config.publicUrl,
    workDir: join(config.sandboxes.workDir, "explorations"),
    redactor,
    onError: (error, floorId) => {
      logger.warn({ err: error, floorId }, "Exploratory QA went wrong.");
    },
  });
  // The Owner's other machines (Remote sandbox runners PRD, ADR 0039),
  // which run sandboxes too, each over the one connection it opened. Work
  // on one that is lost, removed or stopped is stopped as the watchdog
  // stops it, and goes back in the queue.
  const runners = createRunners({
    store: stores.runners,
    events,
    notices,
    ownCapacity: async () =>
      (await officeSettings.sandboxSettings()).concurrencyLimit,
    revokeKey: async ({ agentId, floorId }) => {
      const agent = (await stores.agents.list(floorId)).find(
        ({ id }) => id === agentId,
      );
      if (agent !== undefined) {
        await gatewayKeys.issueAgentKey(agent);
      }
    },
    requeue: requeueLeasedWork({
      store: workQueueStore,
      queue: () => workQueue,
      onError: (error) => {
        logger.warn({ err: error }, "A Runner's work was not queued again.");
      },
    }),
    // A sandbox's calls, on the Gateway's own port as every sandbox's are.
    gateway: gatewayPipe(
      ownGatewayUrl(config.gateway.host, config.gateway.port),
    ),
    onError: (error) => {
      logger.warn({ err: error }, "A Runner went wrong.");
    },
  });
  // Deployments (their PRD; ADR 0031): staging after a merge that Merge
  // Watch sees green, production and rollbacks as the Owner approves them.
  const deployments = createDeployments({
    store: stores.deployments,
    floors: stores.floors,
    github,
    mergeWatch: {
      atHead: (floorId, settled) => mergeWatch.atHead(floorId, settled),
      status: (floorId) => mergeWatch.status(floorId),
    },
    notices,
    events,
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's Deployments could not be followed; trying again.",
      );
    },
  });
  // The Floors' Sentry and Unleash tokens, sealed; each is redacted from
  // the moment this process holds it.
  const serviceTokens = createServiceTokens({
    store: stores.serviceTokens,
    floors: stores.floors,
    encryptor,
    events,
    onSecret: (value) => {
      redactor.register(value);
    },
    onUnreadable: ({ floorId, service }, error) => {
      logger.warn(
        { err: error, floorId, service },
        "A Floor's token opens with neither ENCRYPTION_KEY nor RETIRED_ENCRYPTION_KEYS: it is not used. Give it again in Floor settings.",
      );
    },
  });
  // Production Watch (its PRD; ADR 0032): the errors in each Floor's Sentry
  // project, read every five minutes and filed as issues that wait.
  const productionWatch = createProductionWatch({
    store: stores.productionWatch,
    floors: stores.floors,
    tokens: serviceTokens,
    deployments: stores.deployments,
    github,
    events,
    notices,
    fetch: ownerFetch(),
    onConfirmed: (floorId, issue, errors) =>
      stores.scorecards.setProductionErrors(floorId, issue, errors),
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's production errors could not all be followed; trying again.",
      );
    },
  });
  // Staged Rollouts (their PRD; ADR 0035): suggests what to do with each
  // flag, and changes one only when the Owner chooses it.
  const stagedRollouts = createStagedRollouts({
    store: stores.rollouts,
    floors: stores.floors,
    tokens: serviceTokens,
    errors: stores.productionWatch,
    github,
    events,
    notices,
    fetch: ownerFetch(),
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's Staged Rollouts could not all be followed; trying again.",
      );
    },
  });
  // Outcome Checks (their PRD): whether each Spec changed what it was to.
  const outcomeChecks = createOutcomeChecks({
    store: stores.outcomes,
    floors: stores.floors,
    grilling: stores.grilling,
    deployments,
    github,
    events,
    notices,
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's Outcome Checks could not all be followed; trying again.",
      );
    },
  });
  const app = await buildApp({
    exploratoryQa,
    securityAlerts,
    deployments,
    serviceTokens,
    productionWatch,
    stagedRollouts,
    outcomeChecks,
    reviewerTrials,
    coderTrials,
    bottleneckReports,
    dependencyUpkeep,
    campaigns,
    runners,
    officeSearch,
    previews,
    previewSuggestions: createPreviewSuggestions({
      floors: stores.floors,
      agents: stores.agents,
      github,
      models,
      defaultModels: () => aiProviders.defaultModels(),
    }),
    floorStops,
    logger,
    ...(options.versionCheck === undefined
      ? {}
      : { versionCheck: options.versionCheck }),
    ...(setupToken === undefined ? {} : { setupToken }),
    // One entry point: the app's port serves the Gateway's `/v1` paths too.
    gateway,
    oauthCallbacks,
    communications,
    telegram,
    phone,
    google,
    publicUrl: config.publicUrl,
    checkDatabase: () => ping(database.pool),
    events,
    stores,
    backups,
    notices,
    guidelineApprovals,
    skillProposals,
    guidelineProposals,
    hookRunner,
    recurringGoals,
    releases,
    aiAccounts,
    dictation,
    combos,
    modelMappings,
    gatewayKeys,
    mcp,
    pricing,
    requestHistory,
    gatewayLogs,
    modelCatalogue,
    exchangeRates,
    contextUsage,
    freshStarts,
    aiProviders,
    models,
    terminalModels,
    redactor,
    managerChat,
    statusUpdates,
    // `@` mentions and the chat's task list (FR-24); the task list is made
    // below, once the Batches are.
    chatFiles,
    chatTasks: { list: (floorId) => chatTasks.list(floorId) },
    // Made below, once the pipeline is: Plans are edited and approved there.
    // Made below, once the pipeline is: "Send back to the coder" (FR-189).
    sendBacks: { sendBack: (input) => sendBacks.sendBack(input) },
    // Made below too: it starts Batches and answers triage.
    managerScreen: {
      get decisions() {
        return managerScreen.decisions;
      },
      state: (...args) => managerScreen.state(...args),
      startable: (...args) => managerScreen.startable(...args),
      summary: (...args) => managerScreen.summary(...args),
      start: (...args) => managerScreen.start(...args),
      chooseNextStep: (...args) => managerScreen.chooseNextStep(...args),
      progress: (...args) => managerScreen.progress(...args),
      openDecisions: () => managerScreen.openDecisions(),
      openDecision: (...args) => managerScreen.openDecision(...args),
      answerIssue: (...args) => managerScreen.answerIssue(...args),
      stop: () => {
        managerScreen.stop();
      },
    },
    // Made below, with what they read.
    issues: {
      list: (...args) => issues.list(...args),
      detail: (...args) => issues.detail(...args),
      refresh: (...args) => issues.refresh(...args),
      unchanged: (...args) => issues.unchanged(...args),
      row: (...args) => issues.row(...args),
    },
    assignedAgents: {
      choices: (...args) => assignedAgents.choices(...args),
      choose: (...args) => assignedAgents.choose(...args),
      undo: (...args) => assignedAgents.undo(...args),
    },
    newProducts: {
      start: (...args) => newProducts.start(...args),
      check: (...args) => newProducts.check(...args),
      remove: (...args) => newProducts.remove(...args),
    },
    plans: {
      edit: (...args) => batches.edit(...args),
      requestChanges: (...args) => batches.requestChanges(...args),
      approve: (...args) => batches.approve(...args),
    },
    sharedMemory,
    workQueue: workQueueStore,
    agents,
    workingAgents,
    capPaused,
    capacity,
    paidFeatures,
    spendCaps,
    githubConnections,
    floorSecrets,
    github,
    skills: skillLibrary,
    // Made below; a delivery arrives only once the server listens.
    webhookTargets: {
      intake: {
        trigger: () => intake.trigger(),
        recheckLabels: (floorId: string) => {
          intake.recheckLabels(floorId);
        },
      },
      batches: {
        // What a pull request closed is read first: another Floor's issue
        // may wait for it.
        trigger: async () => {
          await jointBatches.trigger();
          await batches.trigger();
        },
      },
      merge: {
        ciChanged: (floorId: string) => {
          mergeFlow.ciChanged(floorId);
          quarantine.changed(floorId);
        },
      },
      mergeWatch: {
        changed: (floorId: string) => {
          mergeWatch.changed(floorId);
          codeMapRefresh.changed();
        },
      },
      deployments: {
        changed: (floorId: string) => {
          deployments.changed(floorId);
        },
      },
      issues: {
        trigger: (...args) => {
          issueCopy.trigger(...args);
        },
      },
      ownerComments: {
        received: (floor, comment) => ownerComments.received(floor, comment),
      },
    },
    mergeWatch: { status: (floorId) => mergeWatch.status(floorId) },
    // The look back beside the Merge Policy (Risk Score PRD, FR-434): the
    // flow it asks is made below.
    lookBack: createLookBack({
      github,
      events,
      reviews: stores.reviews,
      quality: stores.quality,
      scorecards: stores.scorecards,
      issueSize: async (floorId, issue) =>
        (await stores.triage.get(floorId, issue))?.size ?? null,
      mergeWatch: stores.mergeWatch,
      batchBranches: createBatchBranches(stores.batches),
      holdsOf: (...args) => mergeFlow.holdsOf(...args),
    }),
    rescore: (floorId) => mergeFlow.rescore(floorId),
    quarantine: {
      tests: (floorId) => quarantine.tests(floorId),
      quarantine: (floorId, id) => quarantine.quarantine(floorId, id),
      keepBlocking: (floorId, id) => quarantine.keepBlocking(floorId, id),
      end: (floorId, id) => quarantine.end(floorId, id),
    },
    jointBatches,
    webDistDir: config.webDistDir,
    ...(config.trustProxy === undefined
      ? {}
      : { trustProxy: config.trustProxy }),
    ...(config.proxySecret === undefined
      ? {}
      : { proxySecret: config.proxySecret }),
    auth: {
      store: authStore,
      secret: config.sessionSecret,
      secureCookie: new URL(config.publicUrl).protocol === "https:",
      encryptor,
    },
  });
  const pipeline = createPipeline({ github, events });
  // Progress on each issue, as one comment edited at most once a minute.
  const progress = createProgressComments({
    github,
    events,
    publicUrl: config.publicUrl,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A progress comment was not written.");
    },
  });
  // The coder flow (PRD FR-19, FR-21) needs the GitHub App, and sandboxes
  // that reach models through the AI Gateway (ADR 0001).
  const { gatewayUrl, network, workDir } = config.sandboxes;
  const runner =
    options.sandboxRunner ??
    (gatewayUrl === undefined
      ? undefined
      : createSandboxRunner({
          github,
          events,
          // On the Docker network the Gateway is reachable on, if set; here
          // or on a Runner.
          sandbox: placedSandbox({
            own: dockerSandbox({ network }),
            runners,
            onError: (error) => {
              logger.warn({ err: error }, "A Runner's sandbox went wrong.");
            },
          }),
          // The Gateway's URL and the Agent's own Gateway Key; never an
          // AI Account's credential (ADR 0001), which is checked for.
          gateway: async (agent) => {
            const access = await gatewayAccessOf(gatewayUrl, agent.id);
            if (access === undefined) {
              throw new Error(`The Agent ${agent.id} has no Gateway Key.`);
            }
            return access;
          },
          // Its Agent's calls count against the issue while it runs.
          holdWork: ({ agentId, ...work }) => agentWork.hold(agentId, work),
          isAiAccountCredential: (value) => aiAccounts.holdsCredential(value),
          // Each tool call, and the setup command, screened by AI Office's
          // rules and the Decision Model while it is on: before it runs,
          // where the agent tool asks through the Gateway (P1-8).
          toolCallCheck: toolCallCheck(decisionModel),
          screens: toolCallScreens,
          // The Floor's Skills on for the Agent's Role, mounted read-only
          // (FR-75); the repository's read from the run's clone.
          skills: async (task, clone) => {
            const { skills, ignored } = await floorSkills.forSandbox(
              task.floor.id,
              task.agent.role,
              clone,
            );
            if (ignored.length > 0) {
              logger.info(
                {
                  floorId: task.floor.id,
                  folders: ignored.map(({ folder }) => folder),
                },
                "Some of the repository's Skill folders hold no usable Skill.",
              );
            }
            // An Agent may have only some of its Role's (FR-463).
            const own = (await workingAgents.list(task.floor.id)).find(
              ({ id }) => id === task.agent.id,
            )?.skills;
            return own == null
              ? skills
              : skills.filter(({ name }) => own.includes(name));
          },
          // The Floor Secrets ticked for the task's Stage (ADR 0023).
          floorSecrets: (floorId) => floorSecrets.values(floorId),
          workDir: join(workDir, "runs"),
          // The Owner's sandbox time limit for the task's AI Provider, or
          // the office's, read as each run starts; an hour until set.
          timeoutMs: async (task) => {
            const settings = await officeSettings
              .watchdogSettings()
              .catch((error: unknown) => {
                logger.warn(
                  { err: error },
                  "The sandbox time limit could not be read.",
                );
                return defaultWatchdogSettings;
              });
            return (
              watchdogLimitsFor(settings, task.agent.aiProvider)
                .sandboxTimeLimitMinutes * 60_000
            );
          },
          freshStarts,
          onBriefUses: (floorId, uses) =>
            stores.briefOutput.add(floorId, uses, new Date()),
        }));
  // The screens QA and designers capture of what a pull request changes
  // (Seeing the change PRD), kept here and linked to from its comments.
  const visualEvidence = createVisualEvidence({
    store: stores.visualEvidence,
    events,
    officeUrl: config.publicUrl,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "Visual Evidence was not kept.");
    },
  });
  // The Batches handed over "in one PR" (ADR 0010): every Stage works
  // their issues on the Batch's one branch, into its one pull request.
  const batchBranches = createBatchBranches(stores.batches);
  // Flaky tests (Flaky Test Quarantine PRD; ADR 0040): found in the reports
  // GitHub Actions' runs upload. The Merge Policy and Merge Watch ignore the
  // failure of those the Owner put in Quarantine.
  const quarantine = createQuarantine({
    store: stores.flakyTests,
    floors: stores.floors,
    github,
    notices,
    events,
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's test reports could not be read; trying again.",
      );
    },
  });
  // Merge Watch (its PRD; ADR 0024) reads the checks on each Floor's
  // default branch after every change to it. While one is broken it tells
  // the Owner, prepares a revert and holds automatic merges.
  const mergeWatch = createMergeWatch({
    store: stores.mergeWatch,
    floors: stores.floors,
    github,
    notices,
    events,
    pipeline,
    queue: { enqueue: (work) => workQueue.enqueue(work) },
    gitIdentity: (floorId) => officeSettings.floorGitIdentity(floorId),
    scratchDir: config.sandboxes.workDir,
    onBlamed: (floorId, issue, breaks) =>
      stores.scorecards.setDefaultBranchBreaks(floorId, issue, breaks),
    quarantine,
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "Merge Watch could not read a Floor's default branch; trying again.",
      );
    },
  });
  // The Code Map (its PRD; ADR 0037): what uses what in each Floor's
  // repository, mapped again after each merge to its default branch.
  const codeMap = createCodeMap({ store: stores.codeMap });
  const codeMapRefresh = createCodeMapRefresh({
    codeMap,
    floors: stores.floors,
    github,
    events,
    workDir: join(config.sandboxes.workDir, "code-map"),
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's Code Map was not brought up to date; reviews still work.",
      );
    },
  });
  const issueSize = async (floorId: string, issue: number) =>
    (await stores.triage.get(floorId, issue))?.size ?? null;
  // Dependent Code (FR-196 to FR-201): searched for once a round of review,
  // and once a head for its Risk Score, over a temporary clone.
  const dependentCode = createDependentCodeFinder({
    github,
    workDir: join(config.sandboxes.workDir, "dependent-code"),
    codeMap,
    redactor,
    onFallback: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "The Code Map could not be used for a review: its Dependent Code was matched by text.",
      );
    },
  });
  // Each pull request's Risk Score (its PRD, FR-425): fixed rules, on every
  // Floor. Only the third Merge Policy asks it.
  const riskScorer = createRiskScorer({
    github,
    events,
    reviews: stores.reviews,
    quality: stores.quality,
    scorecards: stores.scorecards,
    agents: stores.agents,
    issueSize,
    usage: (floorId, issue) => requestStore.issueUsage(floorId, issue),
    dependentCode,
  });
  // The Merge Policy (PRD FR-29) at ready-to-merge, and the "Approve and
  // merge" action of the Notices it raises: the GitHub App merges.
  const mergeFlow = createMergeFlow({
    floors: stores.floors,
    agents: workingAgents,
    github,
    notices,
    events,
    reviews: stores.reviews,
    batches: stores.batches,
    batchBranches,
    mergeWatch,
    quarantine,
    // What only the Owner merges, ahead of every Merge Policy and label.
    ownerOnly: [dependencyUpkeep.ownerOnly, campaigns.ownerOnly],
    pipeline,
    // Commits pushed after the reviewers approved go back to them.
    queue: { enqueue: (work) => workQueue.enqueue(work) },
    ownerLogin: async () => (await officeSettings.intakeSettings()).ownerLogin,
    // A diff too large for a reviewer's context window goes to the Owner.
    defaultModels: () => aiProviders.defaultModels(),
    contextWindow,
    // The reviewers that take the issue's Size (Scorecards PRD, FR-133).
    issueSize,
    risk: riskScorer,
    onError: (error) => {
      logger.warn({ err: error }, "A Risk Score could not be worked out.");
    },
  });
  // What the Owner and reviewers have put right (Learning from corrections
  // PRD, FR-221): kept for each Floor's weekly run.
  const corrections = createCorrections({
    store: stores.corrections,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A Correction could not be kept.");
    },
  });
  // The turns of the work Roles a Plan gives an issue (PRD FR-25 (1)): the
  // coder flow hands it from one to the next, the Review Loop sends a fix
  // to the Role it concerns, and the work queue dispatches by them.
  const turns = createWorkTurns({ store: stores.workTurns });
  // The Owner sends work in flight back to the coder (ADR 0022), once the
  // step running on it ends: the work queue's steps run `around` it.
  const sendBacks = createOwnerSendBacks({
    corrections,
    floors: stores.floors,
    github,
    pipeline,
    notices,
    events,
    reviews: stores.reviews,
    queue: { enqueue: (work) => workQueue.enqueue(work) },
    turns,
    batchBranches,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A send-back was not applied in full.");
    },
  });
  // Every Stage works the issue's text as the Owner approved it, never an
  // edit by someone else since (PRD FR-8; pen-test finding P1-5).
  const stageGitHub = withApprovedIssues(
    github,
    async () => (await officeSettings.intakeSettings()).ownerLogin,
  );
  // Why each issue worked in a Batch exists (Steering work in flight PRD,
  // FR-173): its Goal, the Batch's other issues and the Plan's notes on
  // it, told to every Stage's Agent.
  // It is also told what the merged work it builds on changed, when it is
  // part of a Joint Batch (its PRD, FR-331).
  const whyOf = withMergedWork(
    whyThisWorkOf(stores.batches, redactor, sendBacks.sentBackSince),
    jointBatches,
  );
  // Throwaway copies of a pull request's commits, for plain code to run the
  // Floor's tests in (Test Strength PRD, FR-417): the coder's image, with
  // no GitHub token, Git remote or Floor Secret, deleted afterwards.
  const copies =
    gatewayUrl === undefined
      ? undefined
      : createThrowawayCopies({
          github,
          sandbox: (environment) =>
            dockerSandbox({ network })(environment, "Claude Code"),
          workDir: join(workDir, "copies"),
        });
  // Several Models' attempts at a hard issue (Competing attempts PRD, ADR
  // 0038), of which one becomes its pull request. Each is tested in a
  // sandbox without a Gateway Key or a GitHub token.
  const competing =
    gatewayUrl === undefined
      ? undefined
      : createCompetingAttempts({
          store: stores.competitions,
          agents: workingAgents,
          github,
          events,
          notices,
          tester: createSandboxAttemptTester({
            sandbox: dockerSandbox({ network }),
            workDir: join(workDir, "attempts"),
            proxy: proxyEnvironment(gatewayUrl),
            floorSecrets: (floorId) => floorSecrets.values(floorId),
          }),
          models,
          defaultModels: () => aiProviders.defaultModels(),
          contextWindow,
          issueSize: async (floorId, issue) =>
            (await stores.triage.get(floorId, issue))?.size ?? null,
          ownerLogin: async () =>
            (await officeSettings.intakeSettings()).ownerLogin,
          tokenCaps,
          spendCaps,
          scorecards: stores.scorecards,
          estimate: (model, usage) => pricing.estimate(model, usage),
          capPaused,
          redactor,
          onError: (error) => {
            logger.warn({ err: error }, "Competing Attempts went wrong.");
          },
        });
  // Any the last stop cut short are thrown away: the issue is still queued.
  await competing?.recover().catch((error: unknown) => {
    logger.warn({ err: error }, "Competing Attempts were not ended.");
  });
  const execute: ExecuteWork | undefined =
    runner === undefined
      ? undefined
      : withGuidelines(
          executeByStage(
            {
              "needs-work": createCoderFlow({
                handOvers,
                // Removes credentials and Floor Secrets from what it posts.
                redactor,
                floors: stores.floors,
                agents: workingAgents,
                github: stageGitHub,
                pipeline,
                notices,
                events,
                runner,
                gitIdentity: (floorId) =>
                  officeSettings.floorGitIdentity(floorId),
                defaultModels: () => aiProviders.defaultModels(),
                scratchDir: workDir,
                floorSecrets: pushSecrets,
                publicUrl: config.publicUrl,
                // Its review round, once the pull request is ready.
                queue: { enqueue: (work) => workQueue.enqueue(work) },
                reviews: stores.reviews,
                progress,
                capPaused,
                ...memory,
                sharedMemory,
                promptBudget,
                guidelines: taskGuidelines,
                guidelineProposals,
                // The Spec an issue was filed from, as the Owner approved
                // it in its session (FR-116).
                specs: (floorId, issue) =>
                  issueSpec(stores.grilling, floorId, issue),
                whyOf,
                // The flag a Staged Rollout puts it behind (FR-508).
                flagFor: (floorId, issue) =>
                  stagedRollouts.flagFor(floorId, issue),
                roles: stores.roles,
                turns,
                batchBranches,
                ...(competing === undefined ? {} : { competing }),
                // What became of each upgrade, on its pull request.
                delivered: (work) => dependencyUpkeep.delivered(work),
                onError: (error) => {
                  logger.warn(
                    { err: error },
                    "The coder flow could not tidy up.",
                  );
                },
              }),
              "needs-review": createReviewFlow({
                corrections,
                // Proofs (FR-155): each on a throwaway copy of the pull
                // request's head, in a sandbox of the coder's image with
                // no GitHub token, deleted afterwards, never pushed.
                ...(gatewayUrl === undefined
                  ? {}
                  : {
                      proofs: createSandboxProofRunner({
                        github,
                        sandbox: (environment) =>
                          dockerSandbox({ network })(
                            environment,
                            "Claude Code",
                          ),
                        workDir: join(workDir, "proofs"),
                      }),
                    }),
                dependentCode,
                floors: stores.floors,
                agents: workingAgents,
                issueSize: async (floorId, issue) =>
                  (await stores.triage.get(floorId, issue))?.size ?? null,
                github: stageGitHub,
                pipeline,
                notices,
                events,
                models,
                defaultModels: () => aiProviders.defaultModels(),
                // How much of a diff each reviewer's Model is shown.
                contextWindow,
                capPaused,
                // Stalls judged by the Decision Model, while it is on.
                decisionModel,
                // The Review Loop: back to the coder, until the Round Cap.
                reviews: stores.reviews,
                queue: { enqueue: (work) => workQueue.enqueue(work) },
                redactor,
                ...memory,
                sharedMemory,
                promptBudget,
                guidelines: taskGuidelines,
                // The criteria of the Spec an issue was filed from, as
                // the Owner approved them (FR-116).
                specs: (floorId, issue) =>
                  issueSpec(stores.grilling, floorId, issue),
                whyOf,
                roles: stores.roles,
                turns,
                batchBranches,
                onError: (error) => {
                  logger.warn(
                    { err: error },
                    "The reviewer flow could not tidy up.",
                  );
                },
              }),
              // QA (PRD FR-28) checks what the reviewers approved, in a sandbox.
              "needs-qa": createQaFlow({
                handOvers,
                // Test Strength (its PRD, FR-417), where a Floor turned it
                // on: on a throwaway copy, as a Proof runs.
                ...(copies === undefined
                  ? {}
                  : {
                      testStrength: {
                        meter: createTestStrengthMeter({ github, copies }),
                        store: stores.quality,
                      },
                      regressionBudgets: createBudgetMeter({
                        github,
                        copies,
                        store: stores.quality,
                      }),
                    }),
                // QA follows the repository's own verify Skill (FR-151):
                // one the Owner reviewed, never an office Skill of its name.
                verifySkill: repositoryVerifySkill(floorSkills),
                floors: stores.floors,
                agents: workingAgents,
                github: stageGitHub,
                pipeline,
                notices,
                events,
                runner,
                models,
                gitIdentity: (floorId) =>
                  officeSettings.floorGitIdentity(floorId),
                defaultModels: () => aiProviders.defaultModels(),
                scratchDir: workDir,
                floorSecrets: pushSecrets,
                reviews: stores.reviews,
                // The screens QA captures (Seeing the change PRD, FR-250).
                evidence: visualEvidence,
                queue: { enqueue: (work) => workQueue.enqueue(work) },
                progress,
                capPaused,
                redactor,
                ...memory,
                sharedMemory,
                promptBudget,
                guidelines: taskGuidelines,
                guidelineProposals,
                // The criteria of the Spec an issue was filed from, as
                // the Owner approved them, each tested (FR-116).
                specs: (floorId, issue) =>
                  issueSpec(stores.grilling, floorId, issue),
                whyOf,
                roles: stores.roles,
                batchBranches,
                onError: (error) => {
                  logger.warn({ err: error }, "The QA flow could not tidy up.");
                },
              }),
              // The docs Agent (PRD FR-18) documents what passed QA.
              "needs-docs": createDocsFlow({
                handOvers,
                floors: stores.floors,
                agents: workingAgents,
                github: stageGitHub,
                pipeline,
                notices,
                events,
                runner,
                gitIdentity: (floorId) =>
                  officeSettings.floorGitIdentity(floorId),
                defaultModels: () => aiProviders.defaultModels(),
                scratchDir: workDir,
                floorSecrets: pushSecrets,
                reviews: stores.reviews,
                // The Merge Policy's work, once it is ready to merge.
                queue: { enqueue: (work) => workQueue.enqueue(work) },
                progress,
                capPaused,
                ...memory,
                sharedMemory,
                promptBudget,
                guidelines: taskGuidelines,
                guidelineProposals,
                whyOf,
                roles: stores.roles,
                batchBranches,
                onError: (error) => {
                  logger.warn(
                    { err: error },
                    "The docs flow could not tidy up.",
                  );
                },
              }),
              "ready-to-merge": mergeFlow.execute,
            },
            {
              // A designer (PRD FR-10), on a Floor with one, reviews the UI of
              // what QA passed, at needs-qa, in a sandbox.
              [designerRole]: createDesignFlow({
                floors: stores.floors,
                agents: workingAgents,
                github: stageGitHub,
                pipeline,
                notices,
                events,
                runner,
                models,
                gitIdentity: (floorId) =>
                  officeSettings.floorGitIdentity(floorId),
                defaultModels: () => aiProviders.defaultModels(),
                scratchDir: workDir,
                floorSecrets: pushSecrets,
                reviews: stores.reviews,
                evidence: visualEvidence,
                // Docs', or the Merge Policy's work, or the coder's changes.
                queue: { enqueue: (work) => workQueue.enqueue(work) },
                progress,
                capPaused,
                redactor,
                ...memory,
                sharedMemory,
                promptBudget,
                guidelines: taskGuidelines,
                whyOf,
                batchBranches,
                onError: (error) => {
                  logger.warn(
                    { err: error },
                    "The designer flow could not tidy up.",
                  );
                },
              }),
            },
          ),
          {
            floors: stores.floors,
            guidelines: guidelineApprovals,
            onError: (error) => {
              logger.warn(
                { err: error },
                "A Floor's Guidelines could not be read before a task: it goes on with those approved before.",
              );
            },
          },
        );
  // The Manager's triage (PRD FR-23): before work starts, each picked-up
  // issue is checked for clarity, through the Manager's own Model (or the
  // Decision Model, while it is on), and given the priority the work queue
  // dispatches by, and on a Floor with several work Roles, the Role to work
  // it (ADR 0003).
  const triage = createTriage({
    floors: stores.floors,
    agents: workingAgents,
    github,
    models,
    // Jev, while the Decision Model is on (FR-17).
    decisionModel,
    defaultModels: () => aiProviders.defaultModels(),
    notices,
    events,
    store: stores.triage,
    roles: stores.roles,
    // An issue filed from a Spec is clear by construction: no model is
    // asked of it (Guidelines, Specs and Hooks PRD, FR-115).
    specIssues: (floorId) => specIssues(stores.grilling, floorId),
    // What is asked for, or done, already waits for the Owner (Duplicate
    // check PRD).
    duplicates: createDuplicateCheck({
      github,
      models,
      defaultModels: () => aiProviders.defaultModels(),
      triage: stores.triage,
      dismissed: stores.dismissedMatches,
      related: (floorId, issue) =>
        relatedIssues(
          { ...stores, groups: (on) => jointBatches.groups(on) },
          floorId,
          issue,
        ),
      redactor,
      onError: (error) => {
        logger.warn(
          { err: error },
          "An issue was not checked for duplicates: triage carries on.",
        );
      },
    }),
    redactor,
    ...memory,
    guidelines: taskGuidelines,
    onError: (error) => {
      logger.warn(
        { err: error },
        "Triage could not write a comment or close a Notice.",
      );
    },
  });
  // The work queue (PRD FR-22) keeps picked-up issues in the database, and
  // starts them once Agents can work them.
  const workQueue = createWorkQueue({
    store: workQueueStore,
    agents: workingAgents,
    events,
    // This machine's, and as many as the Runners connected now add.
    limit: async () =>
      (await officeSettings.sandboxSettings()).concurrencyLimit +
      runners.extraCapacity(),
    ...(execute === undefined ? {} : { execute: sendBacks.around(execute) }),
    pausedAgents,
    assignedAgent: (work) => assignedLookup.of(work),
    stoppedFloors: () => floorStops.stopped(),
    gate: () => capacity.gate.pass(),
    issuePriority: (floorId: string, issue: number) =>
      triage.priority(floorId, issue),
    // A Recurring Goal's Batch queues behind the Owner's work (FR-175).
    scheduledIssue: (floorId: string, issue: number) =>
      stores.batches.scheduledIssue(floorId, issue),
    // The fix for a broken default branch goes first (FR-213).
    frontIssue: (floorId: string, issue: number) =>
      mergeWatch.isFix(floorId, issue),
    // The Role whose turn it is, of those a Plan gave the issue; otherwise
    // the one its triage chose.
    issueRole: async (floorId: string, issue: number) =>
      (await turns.role(floorId, issue)) ?? triage.role(floorId, issue),
    // Its Size from its triage (Scorecards PRD, FR-133).
    issueSize: (floorId: string, issue: number) => triage.size(floorId, issue),
    onError: (error) => {
      logger.error({ err: error }, "The work queue failed.");
    },
    onEnded: (work) => {
      settle(work.floorId);
    },
  });
  // A change to a limit, a Floor's settings or a team may let waiting work
  // start, or move it to another Agent (FR-22, FR-23): the queue looks at
  // once, rather than at its next poll.
  events.subscribe(
    ({ event }) => {
      if (
        event.type !== "config.changed" ||
        event.scope === "floor" ||
        event.scope === "agent" ||
        event.keys.some(
          (key) =>
            key === "sandboxes.concurrencyLimit" ||
            // More room, or none asked for; an account that may serve now;
            // a time zone its Work Hours are in.
            key === "headroomCheck" ||
            key === "ownerProfile.timeZone" ||
            key.startsWith("tokenCaps.") ||
            key.startsWith("spendCaps.") ||
            key.startsWith("aiAccounts."),
        )
      ) {
        workQueue.wake();
      }
    },
    {
      types: [
        "config.changed",
        "agent.created",
        "agent.removed",
        // An AI Account that may serve again, for an issue that waits for one.
        "ai_account.limit_changed",
        "ai_account.token_health",
        "ai_account.window_refreshed",
        // More room for sandboxes.
        "runner.connected",
      ],
    },
  );
  // The Manager's watchdog (PRD FR-23) looks over the work every minute:
  // stalled or failing work, and Review Loops near their Round Cap. It
  // retries, reassigns, relabels, pauses or escalates, and is refused
  // anything more.
  const watchdog =
    execute === undefined
      ? undefined
      : createWatchdog({
          assignedAgent: (work) => assignedLookup.of(work),
          floors: stores.floors,
          agents: workingAgents,
          github,
          queue: workQueue,
          work: workQueueStore,
          reviews: stores.reviews,
          notices,
          events,
          decisions: stores.decisions,
          pausedAgents,
          issueSize: (floorId, issue) => triage.size(floorId, issue),
          // The Owner's stall timeouts, read at each check.
          timeLimits: () => officeSettings.watchdogSettings(),
          redactor,
          onError: (error) => {
            logger.warn(
              { err: error },
              "The Manager's watchdog could not take a decision.",
            );
          },
        });
  // The Manager's status reports (PRD FR-23): on request in the chat, and
  // each Floor's once a day, in its chat and as an info Notice.
  const statusReports = createStatusReports({
    floors: stores.floors,
    agents: workingAgents,
    work: workQueueStore,
    github,
    notices,
    chat: managerChat,
    chatStore: stores.managerChat,
    usage: (from, to) => tally.usage(from, to),
    pausedAgents,
    publicUrl: config.publicUrl,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A status report could not be written.");
    },
  });
  // Batches (PRD FR-25): the Manager drafts each one's Plan, holds the
  // Kickoff, and starts its issues as the Plan says once it is approved (or
  // at once, with plan approval off), checking every minute for issues whose
  // dependencies are done and for Batches finished, whose Wrap-up it
  // presents. Starting work needs the GitHub App.
  const batches = createBatches({
    // The coder the Owner chose for an issue, whatever the Plan's rules say.
    assigned: {
      forPlan: (...args) => assignedLookup.forPlan(...args),
      keep: (...args) => assignedAgents.keepForStart(...args),
    },
    corrections,
    floors: stores.floors,
    agents: workingAgents,
    github,
    models,
    defaultModels: () => aiProviders.defaultModels(),
    store: stores.batches,
    work: workQueueStore,
    pipeline,
    queue: workQueue,
    // "stop" cancels the work on a chat request's Batch (ADR 0012).
    cancelWork: (workId) => floorStops.cancel(workId),
    events,
    notices,
    triage,
    turns,
    settings: () => officeSettings.intakeSettings(),
    // Issues the App filed as the Owner approved them (FR-81).
    // And those the Owner adopted in their own words (ADR 0029).
    approved: async (floorId) =>
      new Set([
        ...(await approvedIssues(stores.grilling, floorId)),
        ...(await stores.requestInbox.adopted(floorId)),
      ]),
    // A replan against the Owner's request for changes files the issues
    // it splits one into, held until approval (FR-188).
    issues: managerChatIssues(github),
    pausedAgents,
    publicUrl: config.publicUrl,
    redactor,
    ...memory,
    guidelines: taskGuidelines,
    // When an issue of a Joint Batch may start, and its Batch finish.
    joint: jointBatches,
    // The Spec an issue was filed from, whose design.md the Wrap-up
    // compares the merged work with (FR-117).
    issueSpec: (floorId, issue) => issueSpec(stores.grilling, floorId, issue),
    // Each issue's tokens and estimated cost, for its Wrap-up (FR-25.6).
    usage: (from, to) => requestHistory.tokenUsage(from, to),
    // What it may take, kept as it starts for its Wrap-up (FR-242).
    forecasts: capacity.forecasts,
    onError: (error) => {
      logger.warn(
        { err: error },
        "A Batch's Kickoff, issue or Wrap-up could not be handled.",
      );
    },
  });
  // The Manager reports back on each chat request's Batch in its chat
  // (ADR 0004), and its Contractors leave once no running Batch needs them.
  const chatReports = createChatReports({
    events,
    batches: stores.batches,
    chat: managerChat,
    notice: (noticeId) => notices.get(noticeId).catch(() => undefined),
    publicUrl: config.publicUrl,
    onError: (error) => {
      logger.warn({ err: error }, "A chat request's progress was not posted.");
    },
  });
  // New Products (their PRD, FR-534 to FR-545): a repository the Owner made,
  // its Floor, its first Spec and its Scaffold, looked at every minute.
  const newProducts = createNewProducts({
    store: stores.newProducts,
    floors: createFloors({
      store: stores.floors,
      github,
      events,
      repositories: stores.githubRepositories,
      agents: stores.agents,
      defaultModels: () => aiProviders.defaultModels(),
      roles: stores.roles,
      skills: stores.skills,
      templates: () => loadFloorTemplates(),
      aiAccountProviders: async () =>
        new Set((await aiAccounts.list()).map(({ aiProvider }) => aiProvider)),
    }),
    floorStore: stores.floors,
    agents: workingAgents,
    chat: managerChat,
    grilling: stores.grilling,
    events,
    github,
    gitIdentity: (floorId) => officeSettings.floorGitIdentity(floorId),
    defaultModels: () => aiProviders.defaultModels(),
    scratchDir: workDir,
    redactor,
    onError: (error) => {
      logger.warn({ err: error }, "A new product's step could not be done.");
    },
  });
  // The Agents the Owner chooses for issues (Issues page PRD, FR-803 to
  // FR-813).
  const ownerLogin = async () =>
    (await officeSettings.intakeSettings()).ownerLogin;
  const adoptedIssues = (floorId: string) =>
    stores.requestInbox.adopted(floorId);
  const assignedAgents = createAssignedAgents({
    store: stores.assignedAgents,
    lookup: assignedLookup,
    floors: stores.floors,
    agents: workingAgents,
    github,
    work: workQueueStore,
    wake: () => {
      workQueue.wake();
    },
    batches: stores.batches,
    plans: batches,
    triage: stores.triage,
    turns,
    handOvers,
    roles: stores.roles,
    notices,
    events,
    ownerLogin,
    adopted: adoptedIssues,
    pausedAgents,
    onError: (error) => {
      logger.warn({ err: error }, "An Assigned Agent could not be looked at.");
    },
  });
  // AI Office's own copy of every Floor's issues, and the Issues page over
  // it (its PRD, FR-791 to FR-800).
  const issueCopy = createIssueCopy({
    store: stores.issueCopy,
    floors: stores.floors,
    github,
    events,
    ownerLogin,
    adopted: adoptedIssues,
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "A Floor's issues were not read from GitHub; trying again soon.",
      );
    },
  });
  const issueDecisions = createOpenDecisions({
    floors: stores.floors,
    notices,
    batches: stores.batches,
    grilling: stores.grilling,
    triage: stores.triage,
    events,
  });
  const issues = createIssues({
    store: stores.issueCopy,
    copy: issueCopy,
    floors: stores.floors,
    agents: workingAgents,
    work: workQueueStore,
    batches: stores.batches,
    triage: stores.triage,
    stops: stores.floorStops,
    decisions: issueDecisions,
    notices,
    events,
    assigned: stores.assignedAgents,
    lookup: assignedLookup,
    capacity,
    pausedAgents,
    previewRunning: (floorId, pullRequest) =>
      previews.isRunning(floorId, pullRequest),
    activityDays: async () =>
      (await officeSettings.retentionSettings()).activityDays,
  });
  // The Manager Screen (its PRD, FR-477 to FR-505): what waits for the Owner,
  // and the choices that start work, over the services above.
  const managerScreen = createManagerScreen({
    assignedAgents,
    floors: stores.floors,
    agents: workingAgents,
    store: stores.managerScreen,
    chat: managerChat,
    messages: stores.managerChat,
    batches,
    batchStore: stores.batches,
    forecasts: capacity.forecasts,
    grilling: stores.grilling,
    notices,
    triage,
    triageStore: stores.triage,
    sendBacks,
    reports: statusReports,
    work: workQueueStore,
    github,
    settings: () => officeSettings.intakeSettings(),
    events,
    defaultModels: () => aiProviders.defaultModels(),
    cannotRun: () =>
      runner === undefined ? "No sandbox runner is set up." : undefined,
    products: () => newProducts.unfinished(),
    holdsSpecIssues: (floorId) => newProducts.holdsIssues(floorId),
    onError: (error) => {
      logger.warn(
        { err: error },
        "The Manager Screen could not read everything it shows.",
      );
    },
  });
  // The chat's live task list (FR-24): each chat request's issues,
  // Contractors and research, told to the chat's clients as they change.
  const chatTasks = createChatTasks({
    floors: stores.floors,
    batches: stores.batches,
    agents: workingAgents,
    work: workQueueStore,
    events,
    research: chatRequests,
    changed: (floorId) => {
      managerChat.tasksChanged(floorId);
    },
    onError: (error) => {
      logger.warn({ err: error }, "The chat's task list was not refreshed.");
    },
  });
  const contractorDepartures = createContractorDepartures({
    agents,
    floors: stores.floors,
    batches: stores.batches,
    events,
    onError: (error) => {
      logger.warn({ err: error }, "A Contractor could not be let go.");
    },
  });
  // The Manager curates each Floor's repository memory (PRD FR-53) into
  // one pull request: at the end of each Batch and weekly, checked every
  // hour. AI Office, as the GitHub App, pushes and opens it.
  const memoryCuration = createMemoryCuration({
    floors: stores.floors,
    agents: workingAgents,
    github,
    models,
    defaultModels: () => aiProviders.defaultModels(),
    store: stores.memory,
    batches: stores.batches,
    events,
    notices,
    gitIdentity: (floorId) => officeSettings.floorGitIdentity(floorId),
    scratchDir: workDir,
    redactor,
    onError: (error) => {
      logger.warn(
        { err: error },
        "The repository's memory could not be curated.",
      );
    },
  });
  // Each Floor's Manager decides on its Agents' Role memory proposals
  // (PRD FR-55), checked every hour; what it cannot decide waits for the
  // Owner.
  const roleMemoryReview = createRoleMemoryReview({
    floors: stores.floors,
    agents: workingAgents,
    memory: sharedMemory,
    store: stores.officeMemory,
    models,
    defaultModels: () => aiProviders.defaultModels(),
    onError: (error) => {
      logger.warn(
        { err: error },
        "The Manager could not decide on Role memory proposals.",
      );
    },
  });
  // Owner Comments (ADR 0022): read from webhook deliveries and intake's
  // poll alike, acted on once and given 👀. At triage, each answers its
  // questions; in flight, each sends the work back to the coder; ready to
  // merge, merged or closed, the App replies there is nothing to send back.
  const ownerComments = createOwnerComments({
    github,
    events,
    store: stores.ownerComments,
    settings: () => officeSettings.intakeSettings(),
    triage: stores.triage,
    handler: routeOwnerComments({
      // The Owner's answer to triage's questions (FR-183).
      atTriage: answerTriage({
        github,
        triage,
        settings: () => officeSettings.intakeSettings(),
      }),
      inFlight: sendBacks.inFlight,
      settled: sendBacks.settled,
    }),
    productionErrors: causeComments(productionWatch),
    // A one-pull-request Batch's pull request is for the issue being
    // worked on its branch: the last to start.
    batchIssue: async (floorId: string, batchId: number) => {
      const batch = await stores.batches.get(batchId);
      return batch?.floorId === floorId
        ? (await stores.batches.started(batchId)).at(-1)?.issue
        : undefined;
    },
    redactor,
    onError: (error, floorId) => {
      logger.warn(
        { err: error, floorId },
        "An Owner Comment could not be acted on.",
      );
    },
  });
  // Issue intake (PRD FR-8) needs the GitHub App.
  const intake = createIntake({
    floors: stores.floors,
    github,
    pipeline,
    queue: workQueue,
    events,
    settings: () => officeSettings.intakeSettings(),
    triage,
    // The issues a Batch holds are the Batch's to start.
    held: (floorId: string) => batches.held(floorId),
    adopted: (floorId) => stores.requestInbox.adopted(floorId),
    // Each round reads each Floor's Guidelines (ADR 0014).
    guidelines: guidelineApprovals,
    // And the comments written since, for Owner Comments (ADR 0022).
    ownerComments,
    onReport: (report) => {
      const log = logger.child({ component: "intake" });
      for (const { floorId, issue } of report.pickedUp) {
        log.info({ floorId, issue }, "Picked up an issue.");
      }
      for (const { floorId, issue, error } of report.failed) {
        log.warn(
          { floorId, issue, err: error },
          "Intake could not take in a Floor's issues.",
        );
      }
    },
  });
  // The Owner's choice of a waiting issue's work Role (FR-23), answer to
  // triage's questions (FR-183), or word that it is no duplicate or not
  // fixed yet (FR-313), lets it into the pipeline: intake
  // looks at once, rather than at its next poll.
  events.subscribe(
    ({ event }) => {
      if (
        (event.type === "issue.routed" && event.routedBy === "owner") ||
        (event.type === "owner.comment" &&
          event.action === "answered_triage") ||
        event.type === "request.adopted" ||
        (event.type === "notice.acted_on" &&
          (event.action === triageActions.notADuplicate ||
            event.action === triageActions.notFixedYet))
      ) {
        intake.wake();
      }
    },
    {
      types: [
        "issue.routed",
        "owner.comment",
        "request.adopted",
        "notice.acted_on",
      ],
    },
  );
  // Published prices are refreshed at start and once a day.
  const refreshPrices = () => {
    // Read again first, in case the database was down at start.
    void pricing
      .load()
      .then(() => pricing.refresh())
      .then(
        (report) => {
          for (const { source, error } of report.failed) {
            logger.warn(
              { err: error, source },
              "Published prices could not be refreshed.",
            );
          }
        },
        (error: unknown) => {
          logger.warn(
            { err: error },
            "Published prices could not be refreshed.",
          );
        },
      );
  };
  // The model catalogue too. Then an AI Provider the Owner has an AI
  // Account for, but no default Model, gets the first its catalogue lists,
  // so its Agents can use it at once (FR-15); the Owner may choose another.
  const refreshCatalogue = () => {
    void modelCatalogue
      .refresh()
      .then(async (report) => {
        for (const failed of report.failed) {
          logger.warn(failed, "A model list could not be refreshed.");
        }
        const chosen = await aiProviders.chooseMissingDefaults(
          (await aiAccounts.list()).map(({ aiProvider }) => aiProvider),
        );
        if (chosen.length > 0) {
          logger.info(
            { aiProviders: chosen },
            "AI Providers with a new AI Account were given a default Model.",
          );
        }
      })
      .catch((error: unknown) => {
        logger.warn({ err: error }, "The model catalogue was not refreshed.");
      });
  };
  // A new AI Account (or one signed in again) may list Models the
  // catalogue does not have yet: it is read again at once, not tomorrow.
  events.subscribe(
    ({ event }) => {
      if (
        event.type === "config.changed" &&
        event.keys.some(
          (key) =>
            key === "aiAccounts.added" ||
            key === "aiAccounts.imported" ||
            key === "aiAccounts.reauthenticated",
        )
      ) {
        refreshCatalogue();
      }
    },
    { types: ["config.changed"] },
  );
  const priceRefresh = setInterval(
    () => {
      refreshPrices();
      refreshCatalogue();
    },
    24 * 60 * 60 * 1000,
  );
  priceRefresh.unref();
  // Subscriptions' tokens are refreshed ahead of expiry, and their health
  // told as it changes, every minute (FR-36).
  const refreshTokens = () => {
    void aiAccounts.refreshTokens().then(
      (report) => {
        for (const id of report.refused) {
          logger.warn(
            { aiAccountId: id },
            "An AI Account's token refresh was refused: sign in to it again.",
          );
        }
        for (const { id, error } of report.failed) {
          logger.warn(
            { err: error, aiAccountId: id },
            "An AI Account's token could not be refreshed; trying again.",
          );
        }
      },
      (error: unknown) => {
        logger.warn({ err: error }, "AI Accounts' tokens were not refreshed.");
      },
    );
  };
  // Limits whose reset has passed are lifted, and told, every minute too.
  const checkLimits = () => {
    void aiAccounts.checkLimits().catch((error: unknown) => {
      logger.warn({ err: error }, "AI Accounts' limits were not checked.");
    });
  };
  // With auto-refresh on, each usage window that reset gets its one
  // minimal request, starting the next at once (FR-39), every minute too.
  const refreshWindows = () => {
    void aiAccounts.refreshWindows().then(
      (report) => {
        for (const id of report.refreshed) {
          logger.info(
            { aiAccountId: id },
            "Auto-refresh started an AI Account's new usage window.",
          );
        }
        for (const { id, error } of report.failed) {
          logger.warn(
            { err: error, aiAccountId: id },
            "Auto-refresh could not start an AI Account's new usage window.",
          );
        }
      },
      (error: unknown) => {
        logger.warn(
          { err: error },
          "AI Accounts' usage windows were not refreshed.",
        );
      },
    );
  };
  const tokenRefresh = setInterval(() => {
    refreshTokens();
    checkLimits();
    refreshWindows();
  }, 60 * 1000);
  tokenRefresh.unref();
  // Claude subscriptions' usage windows are read from Anthropic every five
  // minutes too, so they show (and pace the account) even while no request
  // goes through it (FR-36); and so is the prepaid credit of the API keys
  // whose AI Provider documents a balance (OpenRouter, DeepSeek, Kimi).
  const refreshUsage = () => {
    void aiAccounts.refreshUsage().then(
      (report) => {
        for (const { id, error } of report.failed) {
          logger.warn(
            { err: error, aiAccountId: id },
            "An AI Account's usage could not be read; trying again.",
          );
        }
      },
      (error: unknown) => {
        logger.warn({ err: error }, "AI Accounts' usage was not read.");
      },
    );
  };
  const usageRefresh = setInterval(refreshUsage, 5 * 60 * 1000);
  usageRefresh.unref();
  // Each Agent session whose prompt cache is about to expire gets its
  // keep-alive, every 15 seconds, while keep-alive is on (FR-39).
  const keepCachesWarm = setInterval(() => {
    void keepAlive.run().then(
      (report) => {
        for (const { agentId, error } of report.failed) {
          logger.warn(
            { err: error, agentId },
            "An Agent's prompt cache could not be kept warm.",
          );
        }
      },
      (error: unknown) => {
        logger.warn({ err: error }, "Prompt caches were not kept warm.");
      },
    );
  }, keepAliveRoundMs);
  keepCachesWarm.unref();
  /** Stops the Hooks once they have started. */
  let stopHooks = (): void => undefined;
  app.addHook("onClose", async () => {
    // A restart writes a new setup token; this one's file goes.
    await setupToken?.spend();
    await oauthCallbacks.close();
    clearInterval(priceRefresh);
    clearInterval(githubRefresh);
    clearInterval(tokenRefresh);
    clearInterval(usageRefresh);
    await retention.stop();
    await backups.stop();
    clearInterval(keepCachesWarm);
    reauthentication.stop();
    noAccountLeft.stop();
    guidelineApprovals.stop();
    taskGuidelines.stop();
    stopHooks();
    await exploratoryQa.stop();
    await previews.end();
    await scorecard.stop();
    await recurringGoals.stop();
    await correctionRuns.stop();
    await securityAlerts.stop();
    await officeSearch.stop();
    await assignedAgents.stop();
    await issueCopy.stop();
    issueDecisions.stop();
    await reviewerTrials.stop();
    await coderTrials.stop();
    await bottleneckReports.stop();
    await dependencyUpkeep.stop();
    await campaigns.stop();
    await skillSources.stop();
    capEnforcement.stop();
    spendCaps.stop();
    workingAgents.stop();
    await intake.stop();
    await jointBatches.stop();
    await batches.stop();
    chatReports.stop();
    managerScreen.stop();
    await newProducts.stop();
    chatTasks.stop();
    contractorDepartures.stop();
    await memoryCuration.stop();
    await roleMemoryReview.stop();
    triage.stop();
    capacity.gate.stop();
    mergeFlow.stop();
    await outcomeChecks.stop();
    await stagedRollouts.stop();
    await productionWatch.stop();
    await deployments.stop();
    await mergeWatch.stop();
    await quarantine.stop();
    await codeMapRefresh.stop();
    await watchdog?.stop();
    await statusReports.stop();
    await hourlyStatusUpdates.stop();
    await telegram.stop();
    await phone.stop();
    await communications.stop();
    // Its leases end as AI Office stops; their work is queued again as it
    // starts, as all that was running is.
    await runners.stop();
    await workQueue.stop();
    await progress.stop();
    await gateway.close();
    await upstream.close();
    await database.close();
  });

  // Before it listens, so no Preview is asked for before what an AI Office
  // before this one left is cleared away.
  await previews.begin().catch((error: unknown) => {
    logger.warn({ err: error }, "Earlier Previews were not cleared away.");
  });
  // Before the first call can come: any left waiting are from before.
  const stopMcp = await mcp.start();
  app.addHook("onClose", (_instance, done) => {
    stopMcp();
    done();
  });

  try {
    // The leases of an earlier life end before a Runner can connect.
    await runners.start().catch((error: unknown) => {
      logger.warn({ err: error }, "The Runners could not be read.");
    });
    // Before the Gateway serves anything. Until they are read, it serves
    // nothing billed by use.
    await spendCaps.start().catch((error: unknown) => {
      logger.warn({ err: error }, "Spend Caps could not be read.");
    });
    await gateway.listen({
      port: config.gateway.port,
      host: config.gateway.host,
    });
    await app.listen({ port: config.port, host: config.host });
  } catch (error) {
    await app.close();
    throw error;
  }
  // Before the queue starts, so a stopped Floor's work waits.
  await floorStops.start().catch((error: unknown) => {
    logger.warn({ err: error }, "The stopped Floors could not be read.");
  });
  await capEnforcement.start().catch((error: unknown) => {
    logger.warn({ err: error }, "Agents paused at Token Caps were not read.");
  });
  // The pipeline's renamed labels (ADR 0003: `needs-code` is now
  // `needs-work`) are renamed on each Floor's repository before its work
  // resumes, so its issues keep their place. Intake tries again for a
  // Floor whose repository could not be reached.
  const floorsAtStart = await stores.floors.list().catch((error: unknown) => {
    logger.warn(
      { err: error },
      "The Floors could not be read: the pipeline's retired labels were not renamed.",
    );
    return [];
  });
  for (const floor of floorsAtStart) {
    try {
      const renamed = await renameRetiredLabels(
        github.repository(floor.repository),
      );
      if (renamed.length > 0) {
        logger.info(
          { floorId: floor.id, renamed },
          "Renamed the pipeline's retired labels.",
        );
      }
    } catch (error) {
      logger.warn(
        { err: error, floorId: floor.id },
        "The pipeline's retired labels were not renamed.",
      );
    }
  }
  if (execute !== undefined) {
    await workQueue.start();
  }
  // Agents left leaving by a server that stopped: their work is queued
  // again (for another Agent of their Role), so they go now.
  settle();
  watchdog?.start();
  mergeWatch.start();
  quarantine.start();
  await exploratoryQa.start().catch((error: unknown) => {
    logger.warn({ err: error }, "Exploratory QA did not start.");
  });
  codeMapRefresh.start();
  deployments.start();
  productionWatch.start();
  stagedRollouts.start();
  outcomeChecks.start();
  statusReports.start();
  telegram.start();
  phone.start();
  hourlyStatusUpdates.start();
  batches.start();
  await jointBatches.start().catch((error: unknown) => {
    logger.warn({ err: error }, "The Joint Batches could not be read.");
  });
  chatReports.start();
  newProducts.watch();
  chatTasks.start();
  contractorDepartures.start();
  memoryCuration.start();
  roleMemoryReview.start();
  retention.start();
  backups.start();
  scorecard.start();
  recurringGoals.start();
  correctionRuns.start();
  securityAlerts.start();
  officeSearch.start();
  assignedAgents.start();
  issueCopy.start();
  bottleneckReports.start();
  // One the last stop cut short reports what it finished.
  await reviewerTrials.recover().catch((error: unknown) => {
    logger.warn({ err: error }, "A Reviewer Trial cut short was not ended.");
  });
  await coderTrials.recover().catch((error: unknown) => {
    logger.warn({ err: error }, "A Coder Trial cut short was not ended.");
  });
  dependencyUpkeep.start();
  campaigns.start();
  skillSources.start();
  await communications
    .start()
    .then(async () =>
      gatewayKeys.ensureCommunicationsKey((await communications.agent()).name),
    )
    .catch((error: unknown) => {
      logger.warn({ err: error }, "The Communications Agent did not start.");
    });
  intake.start();
  stopHooks = await hookRunner.start().catch((error: unknown) => {
    logger.warn({ err: error }, "Hooks did not start.");
    return () => undefined;
  });
  refreshPrices();
  refreshCatalogue();
  refreshTokens();
  refreshUsage();
  if (setupToken !== undefined) {
    // The file's path, never the token. A restart writes a new one.
    app.log.warn(
      { file: setupToken.where },
      "Until the Owner's password is set at /setup, setting it from another machine takes the one-time setup token in this file (under docker compose: docker compose exec app cat <file>).",
    );
  }
  if (config.sandboxes.givenGatewayUrl !== undefined) {
    app.log.warn(
      {
        given: config.sandboxes.givenGatewayUrl,
        used: config.sandboxes.gatewayUrl,
      },
      "SANDBOX_GATEWAY_URL names a host sandboxes cannot reach: they reach only the sandbox relay, so its address is used instead. Set SANDBOX_GATEWAY_URL=http://sandbox-relay:3047 in .env, as .env.example has it.",
    );
  }
  const sampleSecrets = developmentSecretsInUse(config);
  if (sampleSecrets.length > 0) {
    app.log.warn(
      { keys: sampleSecrets },
      "Using the sample secrets from .env.example, which are public. Fine for development on this machine, and refused once AI Office is served beyond it; generate new ones for anything else (see .env.example).",
    );
  }
  if (config.gateway.fixturesDir !== undefined) {
    app.log.warn(
      { fixturesDir: config.gateway.fixturesDir },
      "The AI Gateway is in recorder mode: every request and response is written to disk, with credentials redacted.",
    );
  }
  app.log.info(
    {
      publicUrl: config.publicUrl,
      github:
        github.size === 0
          ? "not set up: add a GitHub App or an access token in Floor Settings"
          : { connections: github.size },
      agents:
        execute === undefined
          ? "not working issues (needs SANDBOX_GATEWAY_URL)"
          : "working issues",
      gateway: {
        // On the app's port at /v1, and here for the sandboxes.
        address: `${config.gateway.host}:${String(config.gateway.port)}`,
      },
    },
    "AI Office is listening.",
  );
  return {
    app,
    events,
    notices,
    requestHistory,
    agentGatewayAccess: (agentId) => gatewayAccessOf(config.publicUrl, agentId),
    intake,
  };
}
