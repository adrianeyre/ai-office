import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  byManager,
  configChanged,
  createEventBus,
  hiddenChange,
  knowsSetting,
  memoryEventStore,
  putBackPlace,
  settingChange,
  type EventBus,
  type EventOfType,
  type PutBackPage,
} from "@ai-office/events";
import type { CatalogueEntry, ModelCatalogue } from "@ai-office/gateway";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  aiAccountUpdateSchema,
  comboUpdateSchema,
  currencySettingsSchema,
  decisionModelSettingsSchema,
  dictationSettingsSchema,
  dependencyUpkeepSettingsSchema,
  floorSettingsSchema,
  gatewayRetrySettingsSchema,
  intakeSettingsSchema,
  loadBalancingSettingsSchema,
  ownerProfileSchema,
  previewSettingsSchema,
  promptBudgetSettingsSchema,
  promptCacheKeepAliveSettingsSchema,
  putBackConflictSchema,
  putBackPath,
  retentionSettingsSchema,
  sandboxSettingsSchema,
  updateAgentRequestSchema,
  updateCommunicationsAgentRequestSchema,
  usageThrottlingSettingsSchema,
  watchdogSettingsSchema,
  type Agent,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, type SignedIn } from "../test-support.ts";
import { sameSetting } from "./pages.ts";

// Put back (Undo a settings change PRD, FR-215 to FR-220). Every settings
// route and every field of its body is either changed and put back here, or
// listed as one Put back leaves alone: a new one that is neither fails.

const catalogue: ModelCatalogue = {
  list: () =>
    Promise.resolve(
      (
        [
          ["Claude", "claude-opus-5-5"],
          ["Claude", "claude-sonnet-5-5"],
          ["Grok", "grok-4"],
        ] as const
      ).map(([aiProvider, model]): CatalogueEntry => ({
        aiProvider,
        accountType: "api_key",
        model,
        displayName: null,
        contextWindow: null,
        fetchedAt: new Date("2026-10-09T08:00:00.000Z"),
      })),
    ),
  refresh: () => Promise.resolve({ refreshed: [], failed: [] }),
};

interface Setup {
  readonly server: FastifyInstance;
  readonly owner: SignedIn;
  readonly bus: EventBus;
  readonly agents: readonly Agent[];
}

async function setUp(): Promise<Setup> {
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  // What Dependency Upkeep is turned on for.
  github.pushCommit("adrianeyre/web-shop", "main", {
    files: { "package.json": "{}" },
  });
  const bus = createEventBus({ store: memoryEventStore() });
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events: bus,
    github,
    modelCatalogue: catalogue,
  });
  const owner = await signIn(server);
  const setup = { server, owner, bus, agents: [] };
  await ok(setup, "POST", "/api/floors", {
    repository: "adrianeyre/web-shop",
  });
  const { agents } = await ok<{ agents: Agent[] }>(
    setup,
    "GET",
    "/api/floors/web-shop/agents",
  );
  return { ...setup, agents };
}

type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";

const ask = (
  { server, owner }: Pick<Setup, "server" | "owner">,
  method: Method,
  url: string,
  payload?: object,
) =>
  server.inject({
    method,
    url,
    headers: owner.headers,
    ...(payload === undefined ? {} : { payload }),
  });

async function ok<Body = unknown>(
  setup: Pick<Setup, "server" | "owner">,
  method: Method,
  url: string,
  payload?: object,
): Promise<Body> {
  const response = await ask(setup, method, url, payload);
  expect(
    response.statusCode,
    `${method} ${url}: ${response.body}`,
  ).toBeLessThan(300);
  return (response.body === "" ? undefined : response.json()) as Body;
}

interface StoredChange {
  readonly id: number;
  readonly event: EventOfType<"config.changed">;
}

/** The latest settings changes, newest first. */
const changesOf = async ({ bus }: Pick<Setup, "bus">) =>
  (await bus.history({
    filter: { types: ["config.changed"] },
  })) as unknown as StoredChange[];

const latest = async (setup: Pick<Setup, "bus">): Promise<StoredChange> => {
  const [stored] = await changesOf(setup);
  if (stored === undefined) {
    throw new Error("No settings change was recorded.");
  }
  return stored;
};

/** An edit on a page: its request, and where the page reads it back. */
interface Edit {
  readonly method: "PUT" | "PATCH";
  /** The route, as it is registered. */
  readonly route: string;
  readonly url?: string;
  readonly read: string;
  readonly body: object;
}

const agentOf = ({ agents }: Setup, stage: string): Agent => {
  const found = agents.find((agent) => agent.stage === stage);
  if (found === undefined) {
    throw new Error(`No ${stage} Agent.`);
  }
  return found;
};

const addAccount = async (setup: Setup) =>
  ok<{ id: string }>(setup, "POST", "/api/ai-accounts", {
    name: "Claude key",
    aiProvider: "Claude",
    accountType: "api_key",
    credential: "sk-ant-api03-put-back-routes-0123456789",
  });

/** A PUT of `changes` over what the page has. */
const put =
  (route: string, changes: object, keys?: readonly string[]) =>
  async (setup: Setup): Promise<Edit> => {
    const now = await ok<Record<string, unknown>>(setup, "GET", route);
    return {
      method: "PUT",
      route,
      read: route,
      body: {
        ...(keys === undefined
          ? now
          : Object.fromEntries(
              Object.entries(now).filter(([key]) => keys.includes(key)),
            )),
        ...changes,
      },
    };
  };

/** For each page, an edit of every setting it has. */
const edits: Readonly<
  Record<PutBackPage, (setup: Setup) => Promise<Edit> | Edit>
> = {
  gitIdentity: async (setup) => {
    // Set once before, so there is an earlier value of its own.
    await ok(setup, "PUT", "/api/office/git-identity", {
      name: "Adrian <the first".replace(" <", " "),
      email: "first@example.com",
    });
    return {
      method: "PUT",
      route: "/api/office/git-identity",
      read: "/api/office/git-identity",
      body: { name: "Second Name", email: "second@example.com" },
    };
  },
  intake: put("/api/office/intake", {
    ownerLogin: "someone-else",
    intervalSeconds: 90,
  }),
  previews: () => ({
    method: "PUT",
    route: "/api/office/previews",
    read: "/api/office/previews",
    body: { domain: "previews.example.net", limit: 5 },
  }),
  sandboxes: put("/api/office/sandboxes", { concurrencyLimit: 7 }),
  officeTokenCaps: () => ({
    method: "PUT",
    route: "/api/office/token-caps",
    read: "/api/office/token-caps",
    body: { daily: 2_000_000, monthly: 30_000_000 },
  }),
  headroomCheck: put("/api/office/headroom-check", { headroomCheck: false }),
  toolSearch: put("/api/office/tool-search", { lookUpTools: false }),
  officeSpendCaps: async (setup) => {
    await ok(setup, "PUT", "/api/office/spend-caps", {
      daily: { amount: 10, currency: "USD" },
      monthly: null,
      unpricedModels: false,
    });
    return {
      method: "PUT",
      route: "/api/office/spend-caps",
      read: "/api/office/spend-caps",
      body: {
        daily: { amount: 25, currency: "USD" },
        monthly: { amount: 300, currency: "USD" },
        unpricedModels: true,
      },
    };
  },
  floorSpendCaps: async (setup) => {
    await ok(setup, "PUT", "/api/floors/web-shop/spend-caps", {
      daily: null,
      monthly: { amount: 40, currency: "USD" },
    });
    return {
      method: "PUT",
      route: "/api/floors/:floorId/spend-caps",
      url: "/api/floors/web-shop/spend-caps",
      read: "/api/office/spend-caps",
      body: { daily: { amount: 5, currency: "USD" }, monthly: null },
    };
  },
  retention: async (setup) => {
    const now = await ok<Record<string, number>>(
      setup,
      "GET",
      "/api/office/retention",
    );
    return put(
      "/api/office/retention",
      Object.fromEntries(
        Object.entries(now).map(([key, days]) => [key, days + 1]),
      ),
    )(setup);
  },
  promptBudget: put("/api/office/prompt-budget", {
    repositoryMemory: 8_000,
    officeMemory: 7_000,
    roleMemory: 6_000,
    skills: 20_000,
  }),
  decisionModel: put("/api/office/decision-model", {
    enabled: true,
    model: "typesafe/jev-1.13",
    summaries: true,
  }),
  dictation: put("/api/office/dictation", { model: "whisper-1" }, ["model"]),
  ownerProfile: put("/api/office/profile", {
    forename: "Ada",
    surname: "Lovelace",
    nickname: "Ada",
    timeZone: "America/New_York",
  }),
  seasonalEvents: async (setup) => {
    const now = await ok<{ events: Record<string, object> }>(
      setup,
      "GET",
      "/api/office/seasonal-events",
    );
    return {
      method: "PUT",
      route: "/api/office/seasonal-events",
      read: "/api/office/seasonal-events",
      body: {
        ...now,
        events: Object.fromEntries(
          Object.entries(now.events).map(([key, each]) => [
            key,
            { ...each, enabled: !(each as { enabled: boolean }).enabled },
          ]),
        ),
      },
    };
  },
  watchdog: put("/api/office/watchdog", {
    stallTimeoutMinutes: 25,
    sandboxTimeLimitMinutes: 75,
    providers: { Claude: { stallTimeoutMinutes: 30 } },
  }),
  currency: put("/api/office/currency", { currency: "EUR", manualRate: 0.9 }, [
    "currency",
    "manualRate",
  ]),
  lobbyCast: async (setup) => {
    const cast = await ok<Record<string, { avatar: object }>>(
      setup,
      "GET",
      "/api/office/lobby-cast",
    );
    return {
      method: "PUT",
      route: "/api/office/lobby-cast/:role",
      url: "/api/office/lobby-cast/visitor",
      read: "/api/office/lobby-cast",
      body: { ...cast["visitor"], name: "Someone New" },
    };
  },
  aiProvider: async (setup) => {
    await ok(setup, "PUT", "/api/ai-providers/Claude", {
      defaultModel: "claude-opus-5-5",
    });
    return {
      method: "PUT",
      route: "/api/ai-providers/:aiProvider",
      url: "/api/ai-providers/Claude",
      read: "/api/ai-providers",
      body: { defaultModel: "claude-sonnet-5-5" },
    };
  },
  webhooks: async (setup) => {
    await ok(setup, "PUT", "/api/office/webhooks", {
      enabled: true,
      secret: "a-webhook-secret-of-enough-length",
    });
    return {
      method: "PUT",
      route: "/api/office/webhooks",
      read: "/api/office/webhooks",
      body: { enabled: false },
    };
  },
  requestBodies: put("/api/office/request-bodies", { store: false }),
  loadBalancing: put("/api/office/load-balancing", {
    strategy: "least_used",
    sessionWindowMinutes: 45,
  }),
  retries: async (setup) => {
    const now = await ok<Record<string, number>>(
      setup,
      "GET",
      "/api/office/retries",
    );
    return put(
      "/api/office/retries",
      Object.fromEntries(
        Object.entries(now).map(([key, value]) => [key, value + 1]),
      ),
    )(setup);
  },
  usageThrottling: async (setup) => {
    const now = await ok<Record<string, boolean>>(
      setup,
      "GET",
      "/api/office/usage-throttling",
    );
    return put(
      "/api/office/usage-throttling",
      Object.fromEntries(
        Object.entries(now).map(([key, value]) => [key, !value]),
      ),
    )(setup);
  },
  promptCache: put("/api/office/prompt-cache", { ttl: "1h" }),
  autoRefresh: async (setup) => {
    const { enabled } = await ok<{ enabled: boolean }>(
      setup,
      "GET",
      "/api/office/auto-refresh",
    );
    return put("/api/office/auto-refresh", { enabled: !enabled })(setup);
  },
  comboSettings: put("/api/office/combos", { enabled: true }),
  keepAlive: put("/api/office/prompt-cache-keep-alive", {
    enabled: true,
    idleMinutes: 21,
    maxPerAccountPerHour: 5,
  }),
  outboundProxy: async (setup) => {
    await ok(setup, "PUT", "/api/office/outbound-proxy", {
      url: "http://proxy.example.com:3128",
      username: "office",
      noProxy: ["example.org"],
    });
    return {
      method: "PUT",
      route: "/api/office/outbound-proxy",
      read: "/api/office/outbound-proxy",
      body: {
        url: "http://proxy.example.com:8080",
        username: "other",
        noProxy: [],
      },
    };
  },
  modelPrice: () => ({
    method: "PUT",
    route: "/api/gateway/prices/:model",
    url: "/api/gateway/prices/claude-opus-5-5",
    read: "/api/gateway/prices",
    body: { input: 1, output: 2, cacheWrite: 3, cacheRead: 4 },
  }),
  combo: async (setup) => {
    const account = await addAccount(setup);
    const combo = await ok<{ id: string }>(
      setup,
      "POST",
      "/api/gateway/combos",
      {
        name: "Opus first",
        modelFamilies: ["opus"],
        slots: [{ aiAccountId: account.id, model: "claude-opus-5-5" }],
        enabled: true,
      },
    );
    return {
      method: "PATCH",
      route: "/api/gateway/combos/:comboId",
      url: `/api/gateway/combos/${combo.id}`,
      read: "/api/gateway/combos",
      body: {
        name: "Sonnet first",
        modelFamilies: ["sonnet"],
        slots: [{ aiAccountId: account.id, model: "claude-sonnet-5-5" }],
        enabled: false,
      },
    };
  },
  modelMapping: async (setup) => {
    const mapping = await ok<{ id: string }>(
      setup,
      "POST",
      "/api/gateway/model-mappings",
      { from: "fast", to: "grok-4", aiProvider: null, accountType: null },
    );
    return {
      method: "PUT",
      route: "/api/gateway/model-mappings/:mappingId",
      url: `/api/gateway/model-mappings/${mapping.id}`,
      read: "/api/gateway/model-mappings",
      body: {
        from: "opus",
        to: "claude-opus-5-5",
        aiProvider: "Claude",
        accountType: "api_key",
      },
    };
  },
  aiAccount: async (setup) => {
    const account = await addAccount(setup);
    return {
      method: "PATCH",
      route: "/api/ai-accounts/:accountId",
      url: `/api/ai-accounts/${account.id}`,
      read: "/api/ai-accounts",
      body: {
        name: "Renamed key",
        priority: 9,
        paused: true,
        fiveHourPauseThreshold: 41,
        weeklyPauseThreshold: 42,
        forcedModel: "claude-sonnet-5-5",
        contextWindow: 150_000,
      },
    };
  },
  floor: async (setup) => {
    const second = await ok<Agent>(
      setup,
      "POST",
      "/api/floors/web-shop/agents",
      { role: "reviewer" },
    );
    return {
      method: "PATCH",
      route: "/api/floors/:floorId",
      url: "/api/floors/web-shop",
      read: "/api/floors/web-shop",
      body: {
        name: "The Shop",
        setupCommand: "pnpm install",
        testCommand: "pnpm test",
        mergePolicy: "auto_merge",
        roundCap: 12,
        stallDetection: false,
        previewCommand: "pnpm dev",
        previewPort: 5173,
        proofsRequired: true,
        ownerOnlyPaths: ["infra/**"],
        changedLinesLimit: 400,
        mergeUpTo: "medium",
        sensitivePaths: ["src/till/**"],
        testStrength: "report",
        testStrengthMinutes: 25,
        regressionBudgets: true,
        budgetBuildCommand: "pnpm build",
        budgetBuildOutput: "dist",
        budgetPages: ["/", "/basket"],
        budgetBundlePercent: 8,
        budgetBundleKb: 20,
        // Page speed can only block after 20 measured pull requests.
        budgetSpeedBlocks: false,
        flakyChecks: ["test"],
        briefOutput: true,
        exploratoryQa: true,
        exploratoryMinutes: 20,
        exploratoryTokens: 300_000,
        mergeWatch: false,
        tokenCaps: { daily: 1_000_000, monthly: 9_000_000 },
        concurrencyLimit: 2,
        priority: 4,
        requiredReviewerAgentIds: [second.id],
        planApproval: false,
        mostAgents: 30,
        spinOffFromChat: false,
        hourlyStatusUpdates: false,
        workHours: [{ day: 1, from: "19:00", to: "07:00" }],
        learnFromCorrections: false,
        correctionsDay: 5,
        correctionsTime: "17:30",
        correctionsTokenCap: 50_000,
        skillProposals: true,
        skillProposalsTokenCap: 40_000,
        alertSeverities: ["critical", "medium"],
        competingAttempts: {
          mode: "large",
          attempts: 2,
          models: [
            { aiProvider: "Claude", model: "claude-opus-5-6" },
            { aiProvider: "ChatGPT", model: "gpt-5.5" },
          ],
        },
        freshStartThreshold: 55,
        deployments: {
          workflow: "deploy.yml",
          production: "live",
          staging: null,
        },
        productionWatch: {
          address: "https://sentry.io",
          organization: "acme",
          project: "web-shop",
          environment: "production",
          dailyLimit: 7,
        },
        stagedRollouts: {
          address: "https://unleash.example.com",
          project: "default",
          environment: "production",
        },
        gitIdentity: { name: "Shop Bot", email: "shop@example.com" },
      },
    };
  },
  dependencyUpkeep: () => ({
    method: "PUT",
    route: "/api/floors/:floorId/dependency-upkeep/settings",
    url: "/api/floors/web-shop/dependency-upkeep/settings",
    read: "/api/floors/web-shop/dependency-upkeep",
    body: { enabled: true, day: 3, time: "17:30" },
  }),
  activities: () => ({
    method: "PUT",
    route: "/api/floors/:floorId/activities",
    url: "/api/floors/web-shop/activities",
    read: "/api/office/activities",
    body: { disabled: ["coffee"] },
  }),
  issueTokenCaps: () => ({
    method: "PUT",
    route: "/api/floors/:floorId/issues/:issue/token-caps",
    url: "/api/floors/web-shop/issues/12/token-caps",
    read: "/api/floors/web-shop/token-usage",
    body: { daily: 500_000, monthly: 900_000 },
  }),
  floorSkill: async (setup) => {
    await ok(setup, "POST", "/api/skills", {
      source: "editor",
      files: [
        {
          path: "SKILL.md",
          content:
            "---\nname: tidy-code\ndescription: Tidies code.\n---\nTidy it.",
        },
      ],
    });
    return {
      method: "PUT",
      route: "/api/floors/:floorId/skills/:skillName/roles/:role",
      url: "/api/floors/web-shop/skills/tidy-code/roles/coder",
      read: "/api/floors/web-shop/skills",
      body: { enabled: false },
    };
  },
  floorSecret: async (setup) => {
    await ok(setup, "POST", "/api/floors/web-shop/secrets", {
      name: "TEST_DATABASE",
      value: "postgres://test",
      stages: ["work"],
    });
    return {
      method: "PATCH",
      route: "/api/floors/:floorId/secrets/:name",
      url: "/api/floors/web-shop/secrets/TEST_DATABASE",
      read: "/api/floors/web-shop/secrets",
      body: { stages: ["work", "qa"] },
    };
  },
  agent: async (setup) => {
    const coder = agentOf(setup, "work");
    await ok(setup, "PUT", "/api/ai-providers/Grok", {
      defaultModel: "grok-4",
    });
    return {
      method: "PATCH",
      route: "/api/floors/:floorId/agents/:agentId",
      url: `/api/floors/web-shop/agents/${coder.id}`,
      read: "/api/floors/web-shop/agents",
      body: {
        name: "Renamed",
        aiProvider: "Grok",
        modelOverride: "grok-4",
        effort: null,
        extraInstructions: "Use British spelling.",
        enabled: false,
        tokenCaps: { daily: 1_000, monthly: 2_000 },
        freshStartThreshold: 44,
        sizes: ["small"],
        setups: {
          small: { aiProvider: "Claude", model: "claude-sonnet-5-5" },
        },
        skills: ["tidy-code"],
        avatar: agentOf(setup, "review").avatar,
      },
    };
  },
  communicationsAgent: async (setup) => {
    const { avatar } = await ok<{ avatar: { presentation: string } }>(
      setup,
      "GET",
      "/api/communications-agent",
    );
    return {
      method: "PATCH",
      route: "/api/communications-agent",
      read: "/api/communications-agent",
      body: {
        name: "Postie",
        aiProvider: "Grok",
        modelOverride: "grok-4",
        enabled: false,
        avatar: {
          ...avatar,
          presentation: avatar.presentation === "male" ? "female" : "male",
        },
      },
    };
  },
};

/**
 * What the pages' own schemas say their settings are, so that a setting
 * added to one, and not to its edit above, fails. Those of one field, or
 * read and written whole, need no list.
 */
const fieldsOf: Partial<Record<PutBackPage, readonly string[]>> = {
  intake: Object.keys(intakeSettingsSchema.shape),
  previews: Object.keys(previewSettingsSchema.shape),
  sandboxes: Object.keys(sandboxSettingsSchema.shape),
  retention: Object.keys(retentionSettingsSchema.shape),
  promptBudget: Object.keys(promptBudgetSettingsSchema.shape),
  decisionModel: Object.keys(decisionModelSettingsSchema.shape),
  dictation: Object.keys(dictationSettingsSchema.shape),
  ownerProfile: Object.keys(ownerProfileSchema.shape),
  watchdog: Object.keys(watchdogSettingsSchema.shape),
  currency: Object.keys(currencySettingsSchema.shape),
  loadBalancing: Object.keys(loadBalancingSettingsSchema.shape),
  retries: Object.keys(gatewayRetrySettingsSchema.shape),
  usageThrottling: Object.keys(usageThrottlingSettingsSchema.shape),
  keepAlive: Object.keys(promptCacheKeepAliveSettingsSchema.shape),
  combo: Object.keys(comboUpdateSchema.shape),
  // Extra usage is a field like the rest, but only a subscription has it.
  aiAccount: Object.keys(aiAccountUpdateSchema.shape).filter(
    (field) => field !== "extraUsage",
  ),
  // The default branch needs another on GitHub: tested on its own.
  floor: Object.keys(floorSettingsSchema.shape).filter(
    (field) => field !== "defaultBranch",
  ),
  dependencyUpkeep: Object.keys(dependencyUpkeepSettingsSchema.shape),
  agent: Object.keys(updateAgentRequestSchema.shape),
  communicationsAgent: Object.keys(
    updateCommunicationsAgentRequestSchema.shape,
  ),
};

/**
 * Pages whose usual values are over the length recorded in full, so what
 * the test changes is recorded by its length alone (FR-215).
 */
const recordedByLength = new Set(["seasonalEvents", "lobbyCast", "avatar"]);

/**
 * The routes that change something and record no setting of
 * `config.changed` with an earlier value: each publishes an event of its
 * own, or is listed as unsupported in `packages/events/src/put-back.ts`.
 */
const notPutBack: readonly string[] = [
  // Things with events of their own, which Put back leaves alone.
  "PATCH /api/connections/:connectionId",
  "PATCH /api/floor-templates/:templateId",
  "PATCH /api/floors/:floorId/recurring-goals/:id",
  "PATCH /api/floors/:floorId/campaigns/:id",
  "PATCH /api/github/connections/:connectionId",
  "PATCH /api/roles/:roleId",
  "PATCH /api/runners/:id",
  "PATCH /api/skills/:skillId",
  "PUT /api/floors/:floorId/hooks/:id",
  "PUT /api/floors/:floorId/hooks/:id/webhook",
  // Undone on the Issues page: Let the Manager choose.
  "PUT /api/floors/:floorId/issues/:issue/agent",
  "PUT /api/floors/:floorId/team/:role",
  "PUT /api/memory/office",
  "PUT /api/floors/:floorId/grilling-sessions/:sessionId/issues",
  "PUT /api/floors/:floorId/production-watch/errors/:id/cause",
  // Unsupported: the Owner's credentials and ways to sign in.
  "PATCH /api/gateway-keys/:keyId",
  "PUT /api/owner-passwords/:passwordId",
  "PUT /api/passkeys/:passkeyId",
  "PUT /api/gateway-keys/:keyId/profile",
  "PUT /api/google/client",
  "PUT /api/office/backups/settings",
  // Unsupported: turning on what costs money is the Owner's to do again.
  "PUT /api/office/paid-features/:feature",
  // Unsupported: the same, and whom AI Office rings, and with what PIN.
  "PATCH /api/connections/:connectionId/phone",
  "PUT /api/connections/:connectionId/phone/number",
  "PUT /api/connections/:connectionId/phone/pin",
  "PUT /api/floors/:floorId/service-tokens/:service",
  // Unsupported: what the Owner's accounts elsewhere are opened to.
  "PATCH /api/mcp-servers/:serverId",
  "PUT /api/mcp-servers/:serverId/tools",
  "PUT /api/mcp-servers/access",
];

/** What a page reads, without what changes by itself. */
const readBack = async (setup: Setup, url: string): Promise<string> =>
  JSON.stringify(await ok(setup, "GET", url), (key, value: unknown) =>
    key === "updatedAt" || key === "setAt" ? undefined : value,
  );

describe("Put back", () => {
  it.each(Object.entries(edits))(
    "returns %s to what it was",
    async (page, edit) => {
      const setup = await setUp();
      const { method, url, route, read, body } = await edit(setup);
      for (const field of fieldsOf[page as PutBackPage] ?? []) {
        expect(body, `an edit of ${page}'s ${field}`).toHaveProperty(field);
      }
      const before = await readBack(setup, read);
      const newest = (await changesOf(setup))[0]?.id ?? 0;
      await ok(setup, method, url ?? route, body);
      expect(await readBack(setup, read)).not.toBe(before);
      const made = (await changesOf(setup)).filter(({ id }) => id > newest);
      expect(made).toHaveLength(1);
      const { id, event } = await latest(setup);

      const kept = (event.changes ?? []).filter((change) => {
        const place = putBackPlace(event, change);
        if (typeof place !== "string") {
          expect(place.page).toBe(page);
          return true;
        }
        // Only what is too long to have been recorded is left.
        expect(place, change.key).toBe("long");
        expect(recordedByLength).toContain(
          change.key.split(".")[0] ?? change.key,
        );
        return false;
      });
      if (kept.length === 0) {
        const refused = await ask(setup, "POST", putBackPath(id), {});
        expect(refused.statusCode).toBe(422);
        expect(refused.json()).toMatchObject({
          message: expect.stringContaining("text not kept") as string,
        });
        return;
      }
      const answer = await ok<{ putBack: string[] }>(
        setup,
        "POST",
        putBackPath(id),
        {},
      );
      expect(answer.putBack.toSorted()).toEqual(
        kept.map(({ key }) => key).toSorted(),
      );
      if (kept.length === event.changes?.length) {
        expect(await readBack(setup, read)).toBe(before);
      }

      // Recorded as a change of its own, with both values, who did it and
      // the event it put back (FR-220).
      const again = await latest(setup);
      expect(again.id).toBeGreaterThan(id);
      expect(again.event).toMatchObject({
        scope: event.scope,
        putsBack: id,
        by: { kind: "password", name: "Owner" },
      });
      for (const change of kept) {
        const undone = again.event.changes?.find(
          ({ key }) => key === change.key,
        );
        expect(undone).toBeDefined();
        if (undone !== undefined && "before" in undone && "before" in change) {
          expect(sameSetting(undone.before, change.after)).toBe(true);
          expect(sameSetting(undone.after, change.before)).toBe(true);
        }
      }

      // Which can itself be put back.
      await ok(setup, "POST", putBackPath(again.id), {});
      const third = await latest(setup);
      expect(third.event.putsBack).toBe(again.id);
      expect(third.event.changes?.map(({ key }) => key).toSorted()).toEqual(
        kept.map(({ key }) => key).toSorted(),
      );
    },
  );

  it("has an edit above for every route that changes a setting, or lists it as left alone", async () => {
    const setup = await setUp();
    const tested = await Promise.all(
      Object.values(edits).map(async (edit) => {
        const { method, route } = await edit(await setUp());
        return `${method} ${route}`;
      }),
    );
    const routes = setup.server
      .routeAccess()
      .filter(({ method }) => method === "PUT" || method === "PATCH")
      .map(({ method, url }) => `${method} ${url}`);
    expect(routes.toSorted()).toEqual([...tested, ...notPutBack].toSorted());
  });

  it("knows every setting's key named where one is recorded", () => {
    // `settingChange("combos.added", …)` and its like, wherever they are.
    const root = join(import.meta.dirname, "../../../..");
    const files = ["apps/server/src", "packages"].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter(
          (file) =>
            file.endsWith(".ts") &&
            !file.includes("node_modules") &&
            !file.includes(".test.") &&
            !file.includes("events/src"),
        )
        .map((file) => join(root, dir, file)),
    );
    const scopes = [
      "office",
      "floor",
      "agent",
      "gateway",
      "security",
      "communications",
      "google",
      "mcp",
    ] as const;
    const keys = files.flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(
          /(?:settingChange|hiddenChange)\(\s*(?:"([^"]+)"|`([^`]+)`)/g,
        ),
      ].map((found) =>
        (found[1] ?? found[2] ?? "").replaceAll(/\$\{[^}]+\}/g, "daily"),
      ),
    );
    expect(keys.length).toBeGreaterThan(20);
    // A credential's own key is hidden, and needs no rule.
    const unknown = keys.filter(
      (key) =>
        key !== "webhooks.secret" &&
        // A Skill's file: a `skill.changed` event's.
        !key.startsWith("files.") &&
        !scopes.some((scope) => knowsSetting(scope, key)),
    );
    expect(unknown).toEqual([]);
  });
});

/** Raises web-shop's daily Token Cap from 2,000,000 to 5,000,000. */
const capRaised = async (setup: Setup): Promise<number> => {
  for (const daily of [2_000_000, 5_000_000]) {
    await ok(setup, "PATCH", "/api/floors/web-shop", {
      tokenCaps: { daily, monthly: null },
    });
  }
  return (await latest(setup)).id;
};

const floorNow = (setup: Setup) =>
  ok<{ tokenCaps: { daily: number | null }; roundCap: number; name: string }>(
    setup,
    "GET",
    "/api/floors/web-shop",
  );

describe("Putting back a settings change", () => {
  it("returns a Token Cap raised overnight (scenario 1)", async () => {
    const setup = await setUp();
    const id = await capRaised(setup);
    await ok(setup, "POST", putBackPath(id), { keys: ["tokenCaps.daily"] });
    expect((await floorNow(setup)).tokenCaps.daily).toBe(2_000_000);
    expect((await latest(setup)).event).toMatchObject({
      changes: [
        { key: "tokenCaps.daily", before: 5_000_000, after: 2_000_000 },
      ],
      putsBack: id,
    });
  });

  it("asks for a yes to a setting that changed since, and again if it changes again (scenario 2)", async () => {
    const setup = await setUp();
    for (const roundCap of [5, 20]) {
      await ok(setup, "PATCH", "/api/floors/web-shop", { roundCap });
    }
    const id = (await changesOf(setup))[1]?.id ?? 0;
    const refused = await ask(setup, "POST", putBackPath(id), {});
    expect(refused.statusCode).toBe(409);
    const { settings } = putBackConflictSchema.parse(refused.json());
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ key: "roundCap", current: 20 });
    expect((await floorNow(setup)).roundCap).toBe(20);

    // Changed once more while the Owner was reading: asked again.
    await ok(setup, "PATCH", "/api/floors/web-shop", { roundCap: 21 });
    const confirmed = [{ key: "roundCap", current: 20 }];
    expect(
      (await ask(setup, "POST", putBackPath(id), { confirmed })).statusCode,
    ).toBe(409);
    await ok(setup, "POST", putBackPath(id), {
      confirmed: [{ key: "roundCap", current: 21 }],
    });
    expect((await floorNow(setup)).roundCap).toBe(settings[0]?.earlier);
  });

  it("refuses a value no longer allowed with its settings page's message (scenario 3)", async () => {
    const setup = await setUp();
    const first = agentOf(setup, "review");
    const second = await ok<Agent>(
      setup,
      "POST",
      "/api/floors/web-shop/agents",
      { role: "reviewer" },
    );
    await ok(setup, "PATCH", "/api/floors/web-shop", {
      requiredReviewerAgentIds: [second.id],
    });
    const { id } = await latest(setup);
    await ok(setup, "DELETE", `/api/floors/web-shop/agents/${first.id}`);
    const page = await ask(setup, "PATCH", "/api/floors/web-shop", {
      requiredReviewerAgentIds: [first.id],
    });
    const refused = await ask(setup, "POST", putBackPath(id), {});
    expect(page.statusCode).toBe(422);
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toEqual(page.json());
  });

  it("puts back all of several settings or none", async () => {
    const setup = await setUp();
    const first = agentOf(setup, "review");
    const second = await ok<Agent>(
      setup,
      "POST",
      "/api/floors/web-shop/agents",
      { role: "reviewer" },
    );
    await ok(setup, "PATCH", "/api/floors/web-shop", {
      roundCap: 33,
      requiredReviewerAgentIds: [second.id],
    });
    const { id } = await latest(setup);
    await ok(setup, "DELETE", `/api/floors/web-shop/agents/${first.id}`);
    const { id: newest } = await latest(setup);
    expect((await ask(setup, "POST", putBackPath(id), {})).statusCode).toBe(
      422,
    );
    expect((await floorNow(setup)).roundCap).toBe(33);
    expect((await latest(setup)).id).toBe(newest);
    // The one that may still go back does on its own.
    await ok(setup, "POST", putBackPath(id), { keys: ["roundCap"] });
    expect((await floorNow(setup)).roundCap).not.toBe(33);
  });

  it("returns the default branch, checked on GitHub as its page does", async () => {
    const setup = await setUp();
    await setup.bus.publish(
      configChanged({ scope: "floor", floorId: "web-shop" }, [
        settingChange("defaultBranch", "gone-branch", "main"),
      ]),
    );
    const { id } = await latest(setup);
    const refused = await ask(setup, "POST", putBackPath(id), {});
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({
      message: 'adrianeyre/web-shop has no branch "gone-branch".',
    });
  });

  it("returns a Model's price to the pricing table's by removing the Owner's", async () => {
    const setup = await setUp();
    const url = "/api/gateway/prices/claude-opus-5-5";
    await ok(setup, "PUT", url, {
      input: 1,
      output: 2,
      cacheWrite: 3,
      cacheRead: 4,
    });
    await ok(setup, "POST", putBackPath((await latest(setup)).id), {});
    const { prices } = await ok<{
      prices: { model: string; source: string }[];
    }>(setup, "GET", "/api/gateway/prices");
    expect(
      prices.find(({ model }) => model === "claude-opus-5-5")?.source,
    ).not.toBe("override");
  });

  it("does nothing, and records nothing, when it is back already", async () => {
    const setup = await setUp();
    const id = await capRaised(setup);
    await ok(setup, "POST", putBackPath(id), {});
    const { id: newest } = await latest(setup);
    expect(await ok(setup, "POST", putBackPath(id), {})).toEqual({
      putBack: [],
    });
    expect((await latest(setup)).id).toBe(newest);
  });

  it.each([
    [
      "a credential",
      hiddenChange("webhooks.secret"),
      "webhooks.secret: value hidden",
    ],
    [
      "a value the redactor hid part of",
      settingChange("setupCommand", "deploy --key [REDACTED]", ""),
      "setupCommand: value hidden",
    ],
    [
      "a long text",
      settingChange("setupCommand", "x".repeat(501), ""),
      "setupCommand: text not kept",
    ],
    [
      "a new setting it does not know",
      settingChange("somethingNew", 1, 2),
      "somethingNew: cannot be put back here",
    ],
  ])("refuses %s with its reason", async (_name, change, reason) => {
    const setup = await setUp();
    await setup.bus.publish(
      configChanged({ scope: "floor", floorId: "web-shop" }, [change]),
    );
    const { id } = await latest(setup);
    for (const body of [{}, { keys: [change.key] }]) {
      const refused = await ask(setup, "POST", putBackPath(id), body);
      expect(refused.statusCode).toBe(422);
      expect(refused.json()).toEqual({
        error: "put_back_not_possible",
        message: `This cannot be put back. ${reason}.`,
      });
    }
  });

  it("refuses a deletion, and a change to something deleted since", async () => {
    const setup = await setUp();
    const account = await addAccount(setup);
    await ok(setup, "PATCH", `/api/ai-accounts/${account.id}`, {
      priority: 8,
    });
    const { id } = await latest(setup);
    await ok(setup, "DELETE", `/api/ai-accounts/${account.id}`);
    const deletion = await latest(setup);
    expect(
      (await ask(setup, "POST", putBackPath(deletion.id), {})).json(),
    ).toMatchObject({
      message: "This cannot be put back. aiAccounts.deleted: no longer exists.",
    });
    const gone = await ask(setup, "POST", putBackPath(id), {});
    expect(gone.statusCode).toBe(410);
    expect(gone.json()).toMatchObject({ error: "put_back_gone" });
  });

  it("refuses an event that is none, or holds no values", async () => {
    const setup = await setUp();
    for (const id of ["999999", "0", "one", "1e3"]) {
      expect((await ask(setup, "POST", putBackPath(id), {})).statusCode).toBe(
        404,
      );
    }
    await setup.bus.publish({
      type: "config.changed",
      version: 1,
      scope: "office",
      keys: ["intake.ownerLogin"],
    });
    const { id } = await latest(setup);
    expect((await ask(setup, "POST", putBackPath(id), {})).statusCode).toBe(
      422,
    );
    expect(
      (
        await ask(setup, "POST", putBackPath(id), {
          keys: ["intake.ownerLogin"],
        })
      ).statusCode,
    ).toBe(400);
  });

  it("names each of two changes put back at once by its own event", async () => {
    const setup = await setUp();
    await ok(setup, "PATCH", "/api/floors/web-shop", { roundCap: 6 });
    const cap = (await latest(setup)).id;
    await ok(setup, "PUT", "/api/office/sandboxes", { concurrencyLimit: 9 });
    const limit = (await latest(setup)).id;
    await Promise.all([
      ok(setup, "POST", putBackPath(cap), {}),
      ok(setup, "POST", putBackPath(limit), {}),
    ]);
    const [last, first] = await changesOf(setup);
    expect(first?.event).toMatchObject({ keys: ["roundCap"], putsBack: cap });
    expect(last?.event).toMatchObject({
      keys: ["sandboxes.concurrencyLimit"],
      putsBack: limit,
    });
    // And an ordinary change afterwards names none.
    await ok(setup, "PATCH", "/api/floors/web-shop", { roundCap: 7 });
    expect((await latest(setup)).event.putsBack).toBeUndefined();
  });

  it("is the Owner's alone: a Gateway Key, a Manager and an Agent are refused", async () => {
    const setup = await setUp();
    const id = await capRaised(setup);
    const { key } = await ok<{ key: string }>(
      setup,
      "POST",
      "/api/gateway-keys",
      { name: "ci-tools" },
    );
    // Managers and Agents have no way in but a Gateway Key of their own.
    const headers: Record<string, string>[] = [
      {},
      { authorization: `Bearer ${key}` },
      { "x-api-key": key },
    ];
    for (const each of headers) {
      const refused = await setup.server.inject({
        method: "POST",
        url: putBackPath(id),
        headers: each,
        payload: {},
      });
      expect(refused.statusCode).toBe(401);
    }
    // Nor does a session without its CSRF token.
    const forged = await setup.server.inject({
      method: "POST",
      url: putBackPath(id),
      headers: { cookie: setup.owner.cookie },
      payload: {},
    });
    expect(forged.statusCode).toBe(403);
    expect((await floorNow(setup)).tokenCaps.daily).toBe(5_000_000);
  });

  it("puts back what the Manager changed, as the Owner's change", async () => {
    const setup = await setUp();
    const coder = agentOf(setup, "work");
    await ok(setup, "PATCH", `/api/floors/web-shop/agents/${coder.id}`, {
      enabled: false,
    });
    await setup.bus.publish(
      configChanged(
        {
          scope: "agent",
          floorId: "web-shop",
          agentId: coder.id,
          by: byManager,
        },
        [settingChange("enabled", true, false)],
      ),
    );
    await ok(setup, "POST", putBackPath((await latest(setup)).id), {});
    expect((await latest(setup)).event).toMatchObject({
      by: { kind: "password" },
      changes: [{ key: "enabled", before: false, after: true }],
    });
  });
});
