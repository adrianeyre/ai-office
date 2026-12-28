import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

// Facts about the database itself, as key/value pairs. The schema (src/schema-extras.sql)
// writes `application = ai-office`, so a connection can tell an AI Office
// database from any other. Domain tables arrive with the issues that need them.
export const schemaMeta = pgTable("schema_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// The Owner's AI Accounts (PRD FR-35, FR-36), which the AI Gateway serves
// model calls from. The credential (an API key, an OAuth token, or a cloud
// platform's credentials as JSON: AWS Bedrock's IAM keys or profile, a
// Google service account's key) is only ever stored sealed with ENCRYPTION_KEY (`aio1:…`), with the context
// `ai_account.credential:<id>`, so it cannot be moved to another row. It is
// never sent back to the Owner. The Gateway uses the unpaused account with
// the lowest priority, the oldest first on a tie.
export const aiAccounts = pgTable(
  "ai_accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().unique(),
    /** `api_key`, `oauth`, `bedrock` or `vertex`. */
    accountType: text("account_type").notNull(),
    /** Which AI Provider's Models it serves, such as `Claude`. */
    aiProvider: text("ai_provider").notNull(),
    /** Sealed; never in clear. An OAuth account's access token. */
    credential: text("credential").notNull(),
    /** In place of the AI Provider's own API; null for that. */
    endpointUrl: text("endpoint_url"),
    // A cloud platform's account (FR-35): its region (an AWS region, or a
    // Vertex AI location), and a Vertex AI account's Google Cloud project.
    // Null for every other account.
    region: text("region"),
    projectId: text("project_id"),
    /** 1 is used first. */
    priority: integer("priority").notNull(),
    paused: boolean("paused").notNull().default(false),
    // An OAuth account's login (FR-36): its refresh token, sealed with
    // ENCRYPTION_KEY (context `ai_account.refresh_token:<id>`), when its
    // access token expires, and whether a refresh was refused, so the
    // Owner must sign in again. Null and false for a key-based account.
    refreshToken: text("refresh_token"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    reauthenticationNeeded: boolean("reauthentication_needed")
      .notNull()
      .default(false),
    // Why the AI Gateway holds the account back (FR-38, FR-39), and until
    // when: `rate_limited` or `overloaded` until the AI Provider's reset,
    // `circuit_open` after failing too often in a row, or `extra_usage`
    // when it was served past its plan's limit with extra usage off
    // (FR-41). Both null while it is not held back.
    limitReason: text("limit_reason"),
    limitedUntil: timestamp("limited_until", { withTimezone: true }),
    // Its usage windows as its AI Provider last reported them (FR-36): the
    // share used of the five-hour and the weekly window, in percent, and
    // when each resets; null for windows it does not report. And the share
    // of each the Owner pauses it at, null for none.
    fiveHourUtilization: doublePrecision("five_hour_utilization"),
    fiveHourResetsAt: timestamp("five_hour_resets_at", {
      withTimezone: true,
    }),
    weeklyUtilization: doublePrecision("weekly_utilization"),
    weeklyResetsAt: timestamp("weekly_resets_at", { withTimezone: true }),
    fiveHourPauseThreshold: integer("five_hour_pause_threshold"),
    weeklyPauseThreshold: integer("weekly_pause_threshold"),
    // The Model it is always sent, whatever was asked for (FR-41); null
    // for the Model asked for. And whether it goes on past its plan's
    // limits on extra usage, which only a Claude subscription offers.
    forcedModel: text("forced_model"),
    extraUsage: boolean("extra_usage").notNull().default(false),
    // The context window, in tokens, of the Models it serves, as the Owner
    // set it; null for the model catalogue's. It overrides the catalogue,
    // for endpoints (such as Ollama) that report none.
    contextWindow: integer("context_window"),
    // An API key's per-minute rate limits as its latest answer reported
    // them in its headers (requests, tokens, input and output tokens:
    // each `{ limit, remaining, resetsAt }`, and `observedAt`); null for
    // an account whose AI Provider reports none. And a prepaid account's
    // credit as its AI Provider's balance endpoint last gave it
    // (`{ currency, remaining, used, limit, observedAt }`); null where
    // none can be read. Both shown, never acted on.
    rateLimits: jsonb("rate_limits"),
    balance: jsonb("balance"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("ai_accounts_order_idx").on(table.priority, table.createdAt),
    check(
      "ai_accounts_limit_reason",
      sql`${table.limitReason} IS NULL OR ${table.limitReason} IN ('rate_limited', 'overloaded', 'circuit_open', 'extra_usage')`,
    ),
    check(
      "ai_accounts_limit",
      sql`(${table.limitReason} IS NULL) = (${table.limitedUntil} IS NULL)`,
    ),
    check(
      "ai_accounts_usage_windows",
      sql`(${table.fiveHourUtilization} IS NULL) = (${table.fiveHourResetsAt} IS NULL) AND (${table.weeklyUtilization} IS NULL) = (${table.weeklyResetsAt} IS NULL)`,
    ),
    check(
      "ai_accounts_pause_thresholds",
      sql`(${table.fiveHourPauseThreshold} IS NULL OR ${table.fiveHourPauseThreshold} BETWEEN 1 AND 100) AND (${table.weeklyPauseThreshold} IS NULL OR ${table.weeklyPauseThreshold} BETWEEN 1 AND 100)`,
    ),
    check(
      "ai_accounts_account_type",
      sql`${table.accountType} IN ('api_key', 'oauth', 'bedrock', 'vertex', 'endpoint')`,
    ),
    check(
      "ai_accounts_cloud",
      sql`(${table.accountType} IN ('bedrock', 'vertex')) = (${table.region} IS NOT NULL) AND (${table.accountType} = 'vertex') = (${table.projectId} IS NOT NULL)`,
    ),
    check(
      "ai_accounts_credential_sealed",
      sql`${table.credential} LIKE 'aio1:%'`,
    ),
    check("ai_accounts_priority", sql`${table.priority} BETWEEN 1 AND 100`),
    check(
      "ai_accounts_refresh_token_sealed",
      sql`${table.refreshToken} IS NULL OR ${table.refreshToken} LIKE 'aio1:%'`,
    ),
    check(
      "ai_accounts_context_window",
      sql`${table.contextWindow} IS NULL OR ${table.contextWindow} > 0`,
    ),
    check(
      "ai_accounts_extra_usage",
      sql`NOT ${table.extraUsage} OR (${table.aiProvider} = 'Claude' AND ${table.accountType} = 'oauth')`,
    ),
    check(
      "ai_accounts_oauth_login",
      sql`(${table.accountType} = 'oauth') = (${table.refreshToken} IS NOT NULL AND ${table.tokenExpiresAt} IS NOT NULL)`,
    ),
  ],
);

// AI Accounts' usage history (PRD FR-36, FR-43): each change of a usage
// window an AI Provider reports (the five-hour or the weekly one), with
// the share used, in percent, and when it resets. A reading is kept when
// it differs from the last by a whole percent or a new reset time.
export const aiAccountUsage = pgTable(
  "ai_account_usage",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    aiAccountId: text("ai_account_id")
      .notNull()
      .references(() => aiAccounts.id, { onDelete: "cascade" }),
    /** `five_hour` or `weekly`. */
    window: text("window").notNull(),
    utilization: doublePrecision("utilization").notNull(),
    resetsAt: timestamp("resets_at", { withTimezone: true }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("ai_account_usage_account_idx").on(
      table.aiAccountId,
      table.observedAt,
    ),
    check(
      "ai_account_usage_window",
      sql`${table.window} IN ('five_hour', 'weekly')`,
    ),
    check("ai_account_usage_utilization", sql`${table.utilization} >= 0`),
  ],
);

// Gateway Keys (PRD FR-46, ADR 0001): what the AI Gateway's callers present
// to say who they are, so each request is attributed (FR-42). Each Agent
// has one key in use, made with it; the Owner makes named keys for their
// own tools. Only a key's SHA-256 is kept for checking it. An Agent's key
// is also kept sealed with ENCRYPTION_KEY (context `gateway_key:<id>`),
// because its sandboxes are given it; an Owner tool's never is, so it is
// shown once only. A revoked key stays, for the requests it made.
export const gatewayKeys = pgTable(
  "gateway_keys",
  {
    id: text("id").primaryKey(),
    /** `agent`, `communications` (the Communications Agent's) or `owner_tool`. */
    kind: text("kind").notNull(),
    /** The Owner tool's name, or the Agent's when the key was made. */
    name: text("name").notNull(),
    /**
     * The Agent it belongs to; null for an Owner tool's. No reference: a key
     * is never deleted, so it outlasts an Agent that is.
     */
    agentId: text("agent_id"),
    /** That Agent's Floor. */
    floorId: text("floor_id").references(() => floors.id),
    /** The SHA-256 of the key, hex-encoded. */
    keyHash: text("key_hash").notNull().unique(),
    /** The key's first characters, to tell keys apart. */
    hint: text("hint").notNull(),
    /** An Agent's key (the Communications Agent's too), sealed; null for an Owner tool's. */
    sealedKey: text("sealed_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /**
     * Who uses the key: forename, surname, nickname and time zone, as
     * `ownerProfileSchema` (packages/shared) checks it; null until set.
     */
    profile: jsonb("profile"),
    /**
     * What the key may do: `proxy`, call models through the AI Gateway
     * only; or `proxy_and_ui`, sign in to the web app too (an Owner
     * tool's key only).
     */
    access: text("access").notNull().default("proxy"),
    /** False while the Owner has it disabled: refused, but kept. */
    enabled: boolean("enabled").notNull().default(true),
    /**
     * An Owner tool's key's own daily and monthly Token Caps, as
     * `keyTokenCapsSchema` (packages/shared) checks them: tokens,
     * `"unlimited"`, or null for the office's. Null until set.
     */
    tokenCaps: jsonb("token_caps"),
    /**
     * The AI Providers an Owner tool's key may be served by, as
     * `keyAiProvidersSchema` (packages/shared) checks them: a list, or
     * null for every one. Null until set.
     */
    aiProviders: jsonb("ai_providers"),
    /**
     * Whether an Owner tool's key may be used from a web page in a browser
     * (ADR 0013), as `keyBrowserAccessSchema` (packages/shared) checks it:
     * `{"mode":"origins","origins":[…]}` or `{"mode":"any"}`; null for
     * off, as every key is until it is set.
     */
    browserAccess: jsonb("browser_access"),
    /**
     * Whether an Owner tool's key looks its MCP tools up when there are
     * many (Tool search PRD, FR-774): off until the Owner turns it on.
     */
    lookUpTools: boolean("look_up_tools").notNull().default(false),
    /**
     * Whether an Owner tool's key may use the transcription endpoint
     * (Dictation PRD, FR-742); no key may until the Owner allows it.
     */
    transcription: boolean("transcription").notNull().default(false),
  },
  (table) => [
    check(
      "gateway_keys_browser_access",
      sql`${table.browserAccess} IS NULL OR ${table.kind} = 'owner_tool'`,
    ),
    check(
      "gateway_keys_look_up_tools",
      sql`NOT ${table.lookUpTools} OR ${table.kind} = 'owner_tool'`,
    ),
    check(
      "gateway_keys_transcription",
      sql`NOT ${table.transcription} OR ${table.kind} = 'owner_tool'`,
    ),
    check(
      "gateway_keys_access",
      sql`${table.access} IN ('proxy', 'proxy_and_ui') AND (${table.access} = 'proxy' OR ${table.kind} = 'owner_tool')`,
    ),
    check(
      "gateway_keys_enabled",
      sql`${table.enabled} OR ${table.kind} = 'owner_tool'`,
    ),
    uniqueIndex("gateway_keys_one_per_agent")
      .on(table.agentId)
      .where(sql`${table.revokedAt} IS NULL`),
    uniqueIndex("gateway_keys_owner_tool_name")
      .on(table.name)
      .where(sql`${table.kind} = 'owner_tool' AND ${table.revokedAt} IS NULL`),
    // The Communications Agent has one key in use at a time.
    uniqueIndex("gateway_keys_one_communications")
      .on(table.kind)
      .where(
        sql`${table.kind} = 'communications' AND ${table.revokedAt} IS NULL`,
      ),
    // So has the Terminal.
    uniqueIndex("gateway_keys_one_terminal")
      .on(table.kind)
      .where(sql`${table.kind} = 'terminal' AND ${table.revokedAt} IS NULL`),
    check(
      "gateway_keys_kind",
      sql`${table.kind} IN ('agent', 'communications', 'owner_tool', 'terminal')`,
    ),
    check(
      "gateway_keys_owner",
      sql`(${table.kind} = 'agent') = (${table.agentId} IS NOT NULL AND ${table.floorId} IS NOT NULL AND ${table.sealedKey} IS NOT NULL)`,
    ),
    check(
      "gateway_keys_owner_tool",
      sql`${table.kind} = 'agent' OR (${table.agentId} IS NULL AND ${table.floorId} IS NULL AND (${table.sealedKey} IS NULL) = (${table.kind} = 'owner_tool'))`,
    ),
    check(
      "gateway_keys_sealed",
      sql`${table.sealedKey} IS NULL OR ${table.sealedKey} LIKE 'aio1:%'`,
    ),
  ],
);

// Model prices the AI Gateway estimates costs from (PRD FR-43), in US
// dollars per million tokens, beside the pricing table in the repository
// (`packages/gateway/pricing.json`). A `published` row is a price an AI
// Provider publishes, refreshed automatically; an `override` row is the
// Owner's, set in the admin, and wins over both.
export const modelPrices = pgTable(
  "model_prices",
  {
    model: text("model").notNull(),
    /** `published` or `override`. */
    source: text("source").notNull(),
    input: doublePrecision("input").notNull(),
    output: doublePrecision("output").notNull(),
    cacheWrite: doublePrecision("cache_write").notNull(),
    cacheRead: doublePrecision("cache_read").notNull(),
    /**
     * US dollars a minute of audio, for a transcription Model billed by the
     * minute (Dictation PRD, FR-743); null for one billed by tokens.
     */
    audioMinute: doublePrecision("audio_minute"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.model, table.source] }),
    check(
      "model_prices_source",
      sql`${table.source} IN ('published', 'override')`,
    ),
    check(
      "model_prices_not_negative",
      sql`${table.input} >= 0 AND ${table.output} >= 0 AND ${table.cacheWrite} >= 0 AND ${table.cacheRead} >= 0 AND (${table.audioMinute} IS NULL OR ${table.audioMinute} >= 0)`,
    ),
  ],
);

// The AI Gateway's Combos (PRD FR-40): named, ordered fallback chains of
// (AI Account, Model) slots, each assigned to model families (as
// `modelFamilyOf` names them). `slots` is a JSON array of
// `{aiAccountId, model}`, in the order they are tried. A slot whose AI
// Account was deleted stays, and is skipped. No two enabled Combos share a
// model family; the AI Gateway checks that before it stores one.
export const gatewayCombos = pgTable(
  "gateway_combos",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().unique(),
    modelFamilies: text("model_families").array().notNull(),
    slots: jsonb("slots").notNull(),
    enabled: boolean("enabled").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "gateway_combos_families",
      sql`cardinality(${table.modelFamilies}) > 0`,
    ),
    check(
      "gateway_combos_slots",
      sql`jsonb_typeof(${table.slots}) = 'array' AND jsonb_array_length(${table.slots}) > 0`,
    ),
  ],
);

// The AI Gateway's model mappings and aliases (PRD FR-41): a name callers
// ask for (`from`), sent as another Model (`to`). With no AI Provider and
// account type it is an alias, for every request; with both, it applies
// when an AI Account of that kind serves. A name is mapped once per kind,
// and once as an alias.
export const gatewayModelMappings = pgTable(
  "gateway_model_mappings",
  {
    id: text("id").primaryKey(),
    from: text("from_model").notNull(),
    to: text("to_model").notNull(),
    aiProvider: text("ai_provider"),
    accountType: text("account_type"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("gateway_model_mappings_from_idx").on(
      sql`coalesce(${table.aiProvider}, '')`,
      sql`coalesce(${table.accountType}, '')`,
      table.from,
    ),
    check(
      "gateway_model_mappings_kind",
      sql`(${table.aiProvider} IS NULL) = (${table.accountType} IS NULL)`,
    ),
    check(
      "gateway_model_mappings_account_type",
      sql`${table.accountType} IS NULL OR ${table.accountType} IN ('api_key', 'oauth', 'bedrock', 'vertex', 'endpoint')`,
    ),
    check("gateway_model_mappings_to", sql`${table.from} <> ${table.to}`),
  ],
);

// The AI Gateway's live model catalogue (PRD FR-41): the Models each kind
// of AI Account (an AI Provider and an account type) lists, as its AI
// Provider's models endpoint last answered. A kind's rows are replaced each
// time its list is fetched; one that could not be fetched keeps its last.
export const modelCatalogue = pgTable(
  "model_catalogue",
  {
    aiProvider: text("ai_provider").notNull(),
    accountType: text("account_type").notNull(),
    model: text("model").notNull(),
    /** How the AI Provider names it, when it says. */
    displayName: text("display_name"),
    /** Its context window in tokens, when the AI Provider says (FR-84). */
    contextWindow: integer("context_window"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.aiProvider, table.accountType, table.model],
    }),
    check(
      "model_catalogue_account_type",
      sql`${table.accountType} IN ('api_key', 'oauth', 'bedrock', 'vertex', 'endpoint')`,
    ),
    check(
      "model_catalogue_context_window",
      sql`${table.contextWindow} IS NULL OR ${table.contextWindow} > 0`,
    ),
  ],
);

// The AI Providers' settings in the office admin (PRD FR-15): each one's
// default Model, chosen by the Owner from the model catalogue. An AI
// Provider without a row has no default yet (Claude's starts as
// `claude-opus-5-5`), and no Agent can use it until it has one.
export const aiProviderSettings = pgTable(
  "ai_provider_settings",
  {
    aiProvider: text("ai_provider").primaryKey(),
    defaultModel: text("default_model").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "ai_provider_settings_default_model",
      sql`length(${table.defaultModel}) BETWEEN 1 AND 200`,
    ),
  ],
);

// One row per request through the AI Gateway (PRD FR-44), written once the
// response has finished. Token counts are null when the response carried no
// usage (an error, or `count_tokens`, which uses none).
export const gatewayRequests = pgTable(
  "gateway_requests",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    /**
     * The name of the AI Account that served it, when it did; null when
     * none was available. Kept when the account is renamed or deleted.
     */
    account: text("account"),
    /** That AI Account, while it exists. */
    aiAccountId: text("ai_account_id").references(() => aiAccounts.id, {
      onDelete: "set null",
    }),
    /** `messages` or `count_tokens`. */
    endpoint: text("endpoint").notNull(),
    /** The Model the caller asked for. */
    model: text("model"),
    /** Whether the response was a server-sent event stream. */
    streamed: boolean("streamed").notNull(),
    status: integer("status").notNull(),
    /** From the request arriving to the response's last byte. */
    latencyMs: integer("latency_ms").notNull(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadInputTokens: integer("cache_read_input_tokens"),
    cacheCreationInputTokens: integer("cache_creation_input_tokens"),
    /** The AI Provider's own ID for the request, when it sent one. */
    upstreamRequestId: text("upstream_request_id"),
    // Who made it (FR-42), by the Gateway Key it presented.
    gatewayKeyId: text("gateway_key_id").references(() => gatewayKeys.id),
    /** The Agent that made it, and its Floor; null for an Owner tool. */
    agentId: text("agent_id"),
    floorId: text("floor_id"),
    /** The Owner tool's name, for a request one of them made. */
    ownerTool: text("owner_tool"),
    /**
     * The issue and pull request it was for, on its Floor's repository,
     * when its caller said (a sandbox's agent tool always does).
     */
    issue: integer("issue"),
    pullRequest: integer("pull_request"),
    /**
     * The Agent session it belongs to, when its caller named one (a
     * sandbox's run): Context Usage is measured per session (FR-84).
     */
    session: text("session"),
    /**
     * Its estimated cost in US dollars (FR-43), from its Model's price
     * when it was made; null when the Model has no price or nothing was
     * used.
     */
    estimatedCostUsd: doublePrecision("estimated_cost_usd"),
    /** From the request arriving to the AI Provider's answer starting. */
    timeToFirstByteMs: integer("time_to_first_byte_ms"),
    /**
     * The caller's headers and those of the answer it got, redacted: no
     * Gateway Key, AI Account key or cookie.
     */
    requestHeaders: jsonb("request_headers"),
    responseHeaders: jsonb("response_headers"),
    /**
     * Whether the AI Gateway sent it itself, to keep the prompt cache of
     * the Agent it is attributed to warm (FR-39).
     */
    keepAlive: boolean("keep_alive").notNull().default(false),
    /**
     * Whether an AI Account billed by use served it (Capacity and
     * forecasts PRD, FR-245): its cost counts against Spend Caps.
     */
    billedByUse: boolean("billed_by_use").notNull().default(false),
    /** The Paid Feature it was for (Paid Features PRD, FR-698), if any. */
    paidFeature: text("paid_feature"),
    /** How long its audio was, for a transcription (FR-743). */
    audioSeconds: doublePrecision("audio_seconds"),
  },
  (table) => [
    index("gateway_requests_started_at_idx").on(table.startedAt),
    index("gateway_requests_agent_id_idx").on(table.agentId, table.id),
    index("gateway_requests_floor_id_idx").on(table.floorId, table.id),
    index("gateway_requests_floor_issue_idx").on(
      table.floorId,
      table.issue,
      table.id,
    ),
  ],
);

// Request and response bodies of Gateway requests (PRD FR-44, §7), kept
// only while the Owner has body storage on. Each is sealed with
// ENCRYPTION_KEY (context `gateway_request.body:<id>:request` or
// `…:response`), so it opens only for its own request. A body longer than
// the Gateway keeps is cut, and `truncated` says so.
export const gatewayRequestBodies = pgTable(
  "gateway_request_bodies",
  {
    requestId: bigint("request_id", { mode: "number" })
      .primaryKey()
      .references(() => gatewayRequests.id, { onDelete: "cascade" }),
    requestBody: text("request_body").notNull(),
    responseBody: text("response_body").notNull(),
    truncated: boolean("truncated").notNull().default(false),
  },
  (table) => [
    check(
      "gateway_request_bodies_sealed",
      sql`${table.requestBody} LIKE 'aio1:%' AND ${table.responseBody} LIKE 'aio1:%'`,
    ),
  ],
);

// What Gateway requests used, a day at a time (PRD §7, FR-31, FR-43): when
// retention or the storage clean-up deletes requests' records, what they
// used is added here first, per UTC day, AI Account, Model and caller, so
// Token Caps and Analytics still count it. A day's requests may be partly
// here and partly still in `gateway_requests`; both add the two.
export const gatewayUsageDays = pgTable(
  "gateway_usage_days",
  {
    /** The UTC day, as its first instant. */
    day: timestamp("day", { withTimezone: true }).notNull(),
    // What served them and who made them, as `gateway_requests` names them
    // (FR-42).
    account: text("account"),
    model: text("model"),
    floorId: text("floor_id"),
    agentId: text("agent_id"),
    issue: integer("issue"),
    ownerTool: text("owner_tool"),
    requests: bigint("requests", { mode: "number" }).notNull(),
    /** Answered with a status of 400 or more. */
    errors: bigint("errors", { mode: "number" }).notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" }).notNull(),
    cacheWriteTokens: bigint("cache_write_tokens", {
      mode: "number",
    }).notNull(),
    estimatedCostUsd: doublePrecision("estimated_cost_usd").notNull(),
    /** Their latencies, added up. */
    latencyMs: bigint("latency_ms", { mode: "number" }).notNull(),
    /** Those that were prompt-cache keep-alives (FR-39), and their cost. */
    keepAliveRequests: bigint("keep_alive_requests", { mode: "number" })
      .notNull()
      .default(0),
    keepAliveCostUsd: doublePrecision("keep_alive_cost_usd")
      .notNull()
      .default(0),
  },
  (table) => [
    unique("gateway_usage_days_caller")
      .on(
        table.day,
        table.account,
        table.model,
        table.floorId,
        table.agentId,
        table.issue,
        table.ownerTool,
      )
      .nullsNotDistinct(),
    check(
      "gateway_usage_days_day",
      sql`${table.day} = date_trunc('day', ${table.day}, 'UTC')`,
    ),
  ],
);

// The Owner (PRD §6.1): there is exactly one, so this table holds at most
// one row, with `id` 1. The row is written once, by the first-run setup
// screen; until it exists, AI Office has no password and asks for one.
//
// The optional TOTP second factor (PRD FR-3) lives here too. Its secret is
// only ever stored sealed with ENCRYPTION_KEY (`aio1:…`), never in clear.
export const owner = pgTable(
  "owner",
  {
    id: integer("id").primaryKey().default(1),
    /** An Argon2id hash in PHC string form; never the password itself. */
    passwordHash: text("password_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The TOTP secret, sealed; null while TOTP is off. */
    totpSecret: text("totp_secret"),
    /** A sealed secret shown to the Owner but not yet confirmed with a code. */
    totpPendingSecret: text("totp_pending_secret"),
    /** The last TOTP time step used, so a code is accepted only once. */
    totpLastTimeStep: bigint("totp_last_time_step", { mode: "number" }),
    totpEnabledAt: timestamp("totp_enabled_at", { withTimezone: true }),
  },
  (table) => [
    check("owner_single_row", sql`${table.id} = 1`),
    check(
      "owner_password_hash_argon2id",
      sql`${table.passwordHash} LIKE '$argon2id$%'`,
    ),
    check(
      "owner_totp_secret_sealed",
      sql`${table.totpSecret} IS NULL OR ${table.totpSecret} LIKE 'aio1:%'`,
    ),
    check(
      "owner_totp_pending_secret_sealed",
      sql`${table.totpPendingSecret} IS NULL OR ${table.totpPendingSecret} LIKE 'aio1:%'`,
    ),
    check(
      "owner_totp_enabled",
      sql`(${table.totpSecret} IS NULL) = (${table.totpEnabledAt} IS NULL)`,
    ),
  ],
);

// The Owner's TOTP recovery codes (PRD FR-3): ten are made when TOTP is
// turned on and shown once. Only each code's SHA-256 is stored. A code
// works once: using it sets `used_at`. Turning TOTP off deletes them all.
export const recoveryCodes = pgTable("recovery_codes", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  /** The SHA-256 of the normalised code, hex-encoded. */
  codeHash: text("code_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

// The Owner's passwords beyond the first (in `owner`): one each for the
// people who share the Owner's access to the web app. Each has a name, the
// nickname and time zone the lobby's receptionist greets them by, and an
// Argon2id hash, never the password. Removing one ends its sessions.
export const ownerPasswords = pgTable(
  "owner_passwords",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    nickname: text("nickname").notNull().default(""),
    timeZone: text("time_zone").notNull().default("Europe/London"),
    passwordHash: text("password_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** When it last signed in; null if never. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "owner_passwords_password_hash_argon2id",
      sql`${table.passwordHash} LIKE '$argon2id$%'`,
    ),
  ],
);

// The Owner's Passkeys (FR-394 to FR-404): a public key each, which signs
// in on its own at the one host it was made for. The private key never
// leaves the authenticator, so nothing here can sign in. Removing one ends
// its sessions.
export const passkeys = pgTable(
  "passkeys",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** The credential's id, base64url, as the authenticator chose it. */
    credentialId: text("credential_id").notNull().unique(),
    /** The credential's COSE public key, base64url. */
    publicKey: text("public_key").notNull(),
    /**
     * The authenticator's signature counter when it last signed in, which
     * must grow (FR-400); 0 for one that keeps none.
     */
    signCount: bigint("sign_count", { mode: "number" }).notNull(),
    /** How a browser reaches it: `internal`, `usb`, `hybrid` and so on. */
    transports: text("transports").array().notNull(),
    /** The host it was made for (FR-402, FR-403): PUBLIC_URL's, then. */
    rpId: text("rp_id").notNull(),
    /**
     * The further Owner password that confirmed it, whose person it signs
     * in as and with which it is removed; null for the first.
     */
    passwordId: text("password_id").references(() => ownerPasswords.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** When it last signed in; null if never. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (table) => [check("passkeys_sign_count", sql`${table.signCount} >= 0`)],
);

// The Owner's signed-in sessions (PRD FR-2), one row per browser sign-in.
// The cookie holds a random token; only its SHA-256 is stored here, so the
// table alone cannot be used to sign in. A session ends at `expires_at`
// (7 days after sign-in), at sign-out, or when every session is signed out.
export const sessions = pgTable(
  "sessions",
  {
    /** The SHA-256 of the session token, hex-encoded. */
    id: text("id").primaryKey(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * The API key that signed in, when one with UI access did rather than
     * the Owner's password; null for a password sign-in.
     */
    gatewayKeyId: text("gateway_key_id").references(() => gatewayKeys.id),
    /**
     * Which of the Owner's further passwords signed in; null for the first
     * (in `owner`) or an API key.
     */
    passwordId: text("password_id").references(() => ownerPasswords.id, {
      onDelete: "cascade",
    }),
    /**
     * When it was last used, to the minute; null if not since sign-in. One
     * unused for a day is refused (PRD FR-2, A1-8).
     */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    /**
     * The Passkey that signed in, if one did (FR-401); `password_id` is
     * then whose it is.
     */
    passkeyId: text("passkey_id").references(() => passkeys.id, {
      onDelete: "cascade",
    }),
  },
  (table) => [index("sessions_expires_at_idx").on(table.expiresAt)],
);

// Every sign-in attempt that was checked (PRD FR-4): a wrong password or a
// successful sign-in, never the password itself. Attempts refused by the
// rate limit before the password was checked are not recorded. The Activity
// Feed will show these.
export const signInEvents = pgTable(
  "sign_in_events",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    /** `succeeded` or `failed`. */
    outcome: text("outcome").notNull(),
    /** The client's address, as the server saw it (see TRUST_PROXY). */
    ip: text("ip").notNull(),
    /** The client's User-Agent header, cut to 512 characters. */
    userAgent: text("user_agent"),
    /**
     * The second factor checked: `totp` or `recovery_code`; null for a
     * password check.
     */
    secondFactor: text("second_factor"),
  },
  (table) => [
    index("sign_in_events_occurred_at_idx").on(table.occurredAt),
    check(
      "sign_in_events_outcome",
      sql`${table.outcome} IN ('succeeded', 'failed')`,
    ),
    check(
      "sign_in_events_second_factor",
      sql`${table.secondFactor} IN ('totp', 'recovery_code')`,
    ),
  ],
);

// The event log (PRD §8, FR-52): every event AI Office emits, in the order
// it was published, as `@ai-office/events` defines them. It is append-only:
// a trigger (src/schema-extras.sql) refuses UPDATE and DELETE, except deleting
// events before a cutoff, as retention and the storage clean-up do.
// `id` only grows, and the event bus publishes one event at a time, so ids
// commit in order and a reader can resume after the last id it saw.
// Payloads are redacted before they are stored.
export const events = pgTable(
  "events",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    /** The event's type, such as `agent.state_changed`. */
    type: text("type").notNull(),
    /** The version of that type's schema the payload follows. */
    version: integer("version").notNull(),
    /** The Floor the event belongs to, if any (for filtering). */
    floorId: text("floor_id"),
    /** Every Agent the event concerns (a Handoff has two). */
    agentIds: text("agent_ids")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** The GitHub issue number the event concerns, if any. */
    issue: integer("issue"),
    /** The whole event, redacted. */
    payload: jsonb("payload").notNull(),
  },
  (table) => [
    index("events_type_idx").on(table.type, table.id),
    // Retention deletes the oldest (PRD §7).
    index("events_occurred_at_idx").on(table.occurredAt),
    index("events_floor_id_idx").on(table.floorId, table.id),
    index("events_issue_idx").on(table.floorId, table.issue, table.id),
    index("events_agent_ids_idx").using("gin", table.agentIds),
    check("events_version_positive", sql`${table.version} >= 1`),
  ],
);

// The Floors (PRD §6.2): each is exactly one GitHub repository the App is
// installed on, and each repository is at most one Floor, archived or not
// (FR-6). A Floor is matched to its repository by GitHub's id, which
// survives a rename; `repository` is its `owner/name` when it was added.
// Archiving (FR-9) stops intake and hides the Floor, keeping its row and
// its history.
export const floors = pgTable(
  "floors",
  {
    /** A slug from the repository's name, such as `web-shop`. */
    id: text("id").primaryKey(),
    githubRepositoryId: bigint("github_repository_id", { mode: "number" })
      .notNull()
      .unique(),
    /** `owner/name` on GitHub. */
    repository: text("repository").notNull(),
    // The Floor's settings (FR-7).
    name: text("name").notNull(),
    defaultBranch: text("default_branch").notNull(),
    /** Run in the sandbox before work starts; empty for none. */
    setupCommand: text("setup_command").notNull().default(""),
    /** Run in the sandbox to test the work; empty for none. */
    testCommand: text("test_command").notNull().default(""),
    /**
     * Starts the app for a Preview (Seeing the change PRD, FR-257); empty
     * for none.
     */
    previewCommand: text("preview_command").notNull().default(""),
    /** The port the Start command serves on; null until it is set. */
    previewPort: integer("preview_port"),
    /**
     * `send_to_me` (the default), `auto_merge` (FR-29) or, up to
     * `merge_up_to`, `auto_merge_up_to` (Risk Score PRD, FR-431).
     */
    mergePolicy: text("merge_policy").notNull().default("send_to_me"),
    /** The most rounds of its Review Loops (FR-28), from 1 to 100. */
    roundCap: integer("round_cap").notNull().default(10),
    /**
     * Whether a stalled Review Loop goes to the Owner before the Round Cap
     * (FR-28); off, every round below it goes back to the coder.
     */
    stallDetection: boolean("stall_detection").notNull().default(true),
    /**
     * Whether each blocking review comment needs a Proof that holds to
     * send the pull request back (Proofs, Plan Checks and Sweeps PRD,
     * FR-152; ADR 0021); off, every blocking comment blocks.
     */
    proofsRequired: boolean("proofs_required").notNull().default(false),
    /**
     * Whether its default branch's checks are watched after each merge and
     * push (Merge Watch PRD, FR-206), holding automatic merges while they
     * are broken.
     */
    mergeWatch: boolean("merge_watch").notNull().default(true),
    /**
     * Globs whose changes are never merged automatically (Scorecards PRD,
     * FR-122): the pull request goes to the Owner.
     */
    ownerOnlyPaths: text("owner_only_paths")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /**
     * The most lines a pull request may change and be merged
     * automatically (FR-122); null for no limit.
     */
    changedLinesLimit: integer("changed_lines_limit"),
    /** The highest Risk Score merged under `auto_merge_up_to` (FR-431). */
    mergeUpTo: text("merge_up_to").notNull().default("low"),
    /** Globs that make a pull request's Risk Score High (FR-429). */
    sensitivePaths: text("sensitive_paths")
      .array()
      .notNull()
      .default(
        // `defaultSensitivePaths` in `@ai-office/shared`; a test compares them.
        sql`'{**/auth/**,**/auth.*,**/*login*,**/*signin*,**/*sign-in*,**/*session*,**/*password*,**/*permission*,**/billing/**,**/payment*/**,**/*payment*,**/*checkout*,**/.env*,**/*secret*,**/*credential*,**/crypto/**,**/migrations/**,**/schema.sql,**/deploy*/**,**/*deploy*,**/terraform/**,**/k8s/**,**/helm/**,**/dockerfile*,**/docker-compose*}'`,
      ),
    /** `off`, `report` or `required` (Test Strength PRD, FR-423). */
    testStrength: text("test_strength").notNull().default("off"),
    /** How long measuring it may take (FR-419). */
    testStrengthMinutes: integer("test_strength_minutes").notNull().default(15),
    /**
     * Regression Budgets (their PRD, FR-546 to FR-553): whether they are
     * measured, how the bundle is built and where to, the pages, and the
     * limits. A slower page only warns until the Owner lets it block.
     */
    regressionBudgets: boolean("regression_budgets").notNull().default(false),
    budgetBuildCommand: text("budget_build_command").notNull().default(""),
    budgetBuildOutput: text("budget_build_output").notNull().default(""),
    budgetPages: text("budget_pages")
      .array()
      .notNull()
      .default(sql`'{/}'`),
    budgetBundlePercent: doublePrecision("budget_bundle_percent")
      .notNull()
      .default(5),
    budgetBundleKb: integer("budget_bundle_kb").notNull().default(10),
    budgetSpeedBlocks: boolean("budget_speed_blocks").notNull().default(false),
    /**
     * The CI checks that run its tests (Flaky Test Quarantine PRD,
     * FR-558); none looks for no flaky test.
     */
    flakyChecks: text("flaky_checks")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Whether Agents run its commands through `brief` (FR-786). */
    briefOutput: boolean("brief_output").notNull().default(false),
    /** Exploratory QA (its PRD, FR-570), and its limits. */
    exploratoryQa: boolean("exploratory_qa").notNull().default(false),
    exploratoryMinutes: integer("exploratory_minutes").notNull().default(15),
    exploratoryTokens: integer("exploratory_tokens").notNull().default(200_000),
    /** Token Cap overrides (FR-32); null uses the office's. */
    dailyTokenCap: bigint("daily_token_cap", { mode: "number" }),
    monthlyTokenCap: bigint("monthly_token_cap", { mode: "number" }),
    /** A lower limit on running sandboxes than the office's (FR-22). */
    concurrencyLimit: integer("concurrency_limit"),
    /** Higher first in the work queue (FR-22), from 0 to 10. */
    priority: integer("priority").notNull().default(0),
    /** The reviewer Agents every Review Loop round needs (FR-27). */
    requiredReviewerAgentIds: text("required_reviewer_agent_ids")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Whether work waits for the Owner to approve the Plan (FR-25). */
    planApproval: boolean("plan_approval").notNull().default(true),
    /**
     * The most Agents it may have besides its Manager, the Owner's and
     * Contractors alike (FR-10); null for no limit.
     */
    mostAgents: integer("most_agents").default(8),
    /**
     * Whether the Manager turns the Owner's chat requests into Batches,
     * filing their issues and adding Contractors (FR-24, ADR 0004).
     */
    spinOffFromChat: boolean("spin_off_from_chat").notNull().default(true),
    /**
     * The hours in which its Agents may start work (Capacity and forecasts
     * PRD, FR-236), as `@ai-office/shared`'s `workHoursSchema` has them;
     * null for any time.
     */
    workHours:
      jsonb("work_hours").$type<{ day: number; from: string; to: string }[]>(),
    /**
     * Whether it gives a Status update every hour while its Agents work
     * (FR-23a).
     */
    hourlyStatusUpdates: boolean("hourly_status_updates")
      .notNull()
      .default(true),
    /**
     * The Context Usage, in percent, at which a sandbox Agent makes a
     * Fresh Start (FR-86); an Agent's own overrides it.
     */
    freshStartThreshold: integer("fresh_start_threshold").notNull().default(85),
    /**
     * Whether the Manager proposes Guidelines from Corrections that repeat
     * (Learning from corrections PRD, FR-223, FR-229), once a week on this
     * day (0 for Sunday) at this time (HH:MM), using at most this many
     * tokens; null for the office's daily Token Cap.
     */
    learnFromCorrections: boolean("learn_from_corrections")
      .notNull()
      .default(true),
    correctionsDay: integer("corrections_day").notNull().default(1),
    correctionsTime: text("corrections_time").notNull().default("09:00"),
    correctionsTokenCap: bigint("corrections_token_cap", { mode: "number" }),
    /**
     * Whether the weekly run also proposes Skills from what repeats on merged
     * issues (Skill Proposals PRD, FR-764), and the Token Cap of that part of
     * a run; null for the office's daily one.
     */
    skillProposals: boolean("skill_proposals").notNull().default(false),
    skillProposalsTokenCap: bigint("skill_proposals_token_cap", {
      mode: "number",
    }),
    /**
     * The severities of Security Alert issues are filed for (Security
     * alerts PRD, FR-344); empty files none.
     */
    alertSeverities: text("alert_severities")
      .array()
      .notNull()
      .default(sql`'{critical,high}'`),
    /**
     * Which issues several Models each try first (Competing attempts PRD,
     * FR-637), as `@ai-office/shared`'s `competingAttemptsSettingsSchema`
     * has it.
     */
    competingAttempts: jsonb("competing_attempts")
      .$type<{
        mode: "off" | "large" | "picked";
        attempts: number;
        models: { aiProvider: string; model: string }[];
      }>()
      .notNull()
      .default(sql`'{"mode": "off", "attempts": 2, "models": []}'`),
    /**
     * The workflow and Environments it deploys with (Deployments PRD,
     * FR-435), as `@ai-office/shared` has them; null deploys nothing.
     */
    deployments: jsonb("deployments").$type<{
      workflow: string;
      production: string;
      staging: string | null;
    }>(),
    /** The Sentry project it watches (Production Watch PRD, FR-449). */
    productionWatch: jsonb("production_watch").$type<{
      address: string;
      organization: string;
      project: string;
      environment: string;
      dailyLimit: number;
    }>(),
    /** The Unleash it rolls changes out with (Staged Rollouts PRD, FR-506). */
    stagedRollouts: jsonb("staged_rollouts").$type<{
      address: string;
      project: string;
      environment: string;
    }>(),
    /** Who the Floor's commits are by (FR-68); null uses the office's. */
    gitName: text("git_name"),
    gitEmail: text("git_email"),
    /**
     * The Floor Template it started from, as it was then (FR-97): shown,
     * never read again. Floors from before Floor Templates are Development.
     */
    templateId: text("template_id").notNull().default("development"),
    templateName: text("template_name").notNull().default("Development"),
    /**
     * The 3D theme it is dressed in (FR-57): its template's when it was
     * added, so it is never read from the template again. Decoration only.
     */
    theme: text("theme").notNull().default("office"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => [
    check("floors_id_slug", sql`${table.id} ~ '^[a-z0-9][a-z0-9-]*$'`),
    check(
      "floors_merge_policy",
      sql`${table.mergePolicy} IN ('send_to_me', 'auto_merge', 'auto_merge_up_to')`,
    ),
    check("floors_merge_up_to", sql`${table.mergeUpTo} IN ('low', 'medium')`),
    check(
      "floors_test_strength",
      sql`${table.testStrength} IN ('off', 'report', 'required') AND ${table.testStrengthMinutes} BETWEEN 5 AND 60`,
    ),
    check(
      "floors_regression_budgets",
      sql`cardinality(${table.budgetPages}) BETWEEN 1 AND 10 AND ${table.budgetBundlePercent} BETWEEN 0 AND 100 AND ${table.budgetBundleKb} >= 0`,
    ),
    check(
      "floors_exploratory_qa",
      sql`${table.exploratoryMinutes} BETWEEN 5 AND 60 AND ${table.exploratoryTokens} BETWEEN 10000 AND 5000000`,
    ),
    check(
      "floors_round_cap",
      sql`${table.roundCap} >= 1 AND ${table.roundCap} <= 100`,
    ),
    check(
      "floors_preview_port",
      sql`${table.previewPort} IS NULL OR ${table.previewPort} BETWEEN 1024 AND 65535`,
    ),
    check(
      "floors_changed_lines_limit",
      sql`${table.changedLinesLimit} IS NULL OR ${table.changedLinesLimit} >= 1`,
    ),
    check(
      "floors_token_caps",
      sql`(${table.dailyTokenCap} IS NULL OR ${table.dailyTokenCap} > 0) AND (${table.monthlyTokenCap} IS NULL OR ${table.monthlyTokenCap} > 0)`,
    ),
    check(
      "floors_concurrency_limit",
      sql`${table.concurrencyLimit} IS NULL OR ${table.concurrencyLimit} >= 1`,
    ),
    check(
      "floors_most_agents",
      sql`${table.mostAgents} IS NULL OR ${table.mostAgents} >= 1`,
    ),
    check("floors_priority", sql`${table.priority} BETWEEN 0 AND 10`),
    check(
      "floors_corrections",
      sql`${table.correctionsDay} BETWEEN 0 AND 6 AND ${table.correctionsTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND (${table.correctionsTokenCap} IS NULL OR ${table.correctionsTokenCap} > 0)`,
    ),
    check(
      "floors_skill_proposals",
      sql`${table.skillProposalsTokenCap} IS NULL OR ${table.skillProposalsTokenCap} > 0`,
    ),
    check(
      "floors_alert_severities",
      sql`${table.alertSeverities} <@ ARRAY['critical', 'high', 'medium', 'low']`,
    ),
    check(
      "floors_theme",
      sql`${table.theme} IN ('office', 'stockroom', 'studio', 'editorial', 'library', 'atelier', 'observatory', 'data-centre', 'device-lab')`,
    ),
    check(
      "floors_fresh_start_threshold",
      sql`${table.freshStartThreshold} BETWEEN 10 AND 100`,
    ),
    check(
      "floors_git_identity",
      sql`(${table.gitName} IS NULL) = (${table.gitEmail} IS NULL)`,
    ),
  ],
);

// Security Alerts (Security alerts PRD, FR-342 to FR-351): the issues AI
// Office files for GitHub's alerts, each for one package or one
// code-scanning rule in one file (`key`), and which alert each is for.
// `issue` is null from before it is filed until GitHub has answered, so one
// interrupted is found again by its `id`, which its text carries, and never
// filed twice. `settled_at` is when AI Office closed it, or said on it that
// none of its alerts is open any more.
export const securityAlertIssues = pgTable(
  "security_alert_issues",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    severity: text("severity").notNull(),
    /** The package, or the rule and file: untrusted, redacted. */
    subject: text("subject").notNull(),
    issue: integer("issue"),
    url: text("url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    index("security_alert_issues_floor_idx").on(table.floorId, table.key),
    check(
      "security_alert_issues_severity",
      sql`${table.severity} IN ('critical', 'high', 'medium', 'low')`,
    ),
    check(
      "security_alert_issues_filed",
      sql`(${table.issue} IS NULL) = (${table.url} IS NULL)`,
    ),
  ],
);

// The alerts AI Office has filed an issue for, by their number on GitHub:
// each has one row, so one issue (FR-345).
export const securityAlerts = pgTable(
  "security_alerts",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    /** `dependency` or `code_scanning`: each numbers its own. */
    kind: text("kind").notNull(),
    number: integer("number").notNull(),
    issueId: text("issue_id")
      .notNull()
      .references(() => securityAlertIssues.id, { onDelete: "cascade" }),
    /** Whether GitHub had it open when last read. */
    open: boolean("open").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.kind, table.number] }),
    index("security_alerts_issue_idx").on(table.issueId),
    check(
      "security_alerts_kind",
      sql`${table.kind} IN ('dependency', 'code_scanning')`,
    ),
  ],
);

// How reading each kind of alert last went on each Floor (FR-343).
export const securityAlertReads = pgTable(
  "security_alert_reads",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    reason: text("reason").notNull().default(""),
    readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.kind] }),
    check(
      "security_alert_reads_status",
      sql`${table.status} IN ('working', 'not_permitted', 'turned_off', 'failed')`,
    ),
  ],
);

// The issues other people opened that the Owner has dealt with in the
// Request Inbox (Request inbox PRD, FR-358; ADR 0029): adopted, as the
// issue `adopted_as` in the Owner's own words, or dismissed (null). Only
// numbers are kept, never the issue's text.
export const handledRequests = pgTable(
  "handled_requests",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    issue: integer("issue").notNull(),
    adoptedAs: integer("adopted_as"),
    handledAt: timestamp("handled_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.issue] }),
    check(
      "handled_requests_issues",
      sql`${table.issue} > 0 AND (${table.adoptedAs} IS NULL OR ${table.adoptedAs} > 0)`,
    ),
  ],
);

// The pull requests with Known Bugs (Reviewer trials PRD, FR-370), as they
// stood when they were reviewed: the commits, and the issue as the Owner had
// approved it by then. A Reviewer Trial shows Models these, so a pull
// request changed since is reviewed as it was. Kept while it has a Known Bug.
export const reviewedPullRequests = pgTable(
  "reviewed_pull_requests",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    pullRequest: integer("pull_request").notNull(),
    title: text("title").notNull(),
    branch: text("branch").notNull(),
    baseSha: text("base_sha").notNull(),
    headSha: text("head_sha").notNull(),
    /** The issue it was for; null when none is known. */
    issue: integer("issue"),
    issueTitle: text("issue_title").notNull(),
    issueBody: text("issue_body").notNull(),
    /** When AI Office reviewed it; null when it did not. */
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.pullRequest] }),
    check(
      "reviewed_pull_requests_numbers",
      sql`${table.pullRequest} > 0 AND (${table.issue} IS NULL OR ${table.issue} > 0)`,
    ),
  ],
);

// Known Bugs (Reviewer trials PRD, FR-370): bugs the Owner knows a past pull
// request had. The description is redacted, and no Model is given it.
export const knownBugs = pgTable(
  "known_bugs",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id").notNull(),
    pullRequest: integer("pull_request").notNull(),
    path: text("path").notNull(),
    /** In the file as the pull request left it. */
    line: integer("line").notNull(),
    description: text("description").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "known_bugs_reviewed_pull_request",
      columns: [table.floorId, table.pullRequest],
      foreignColumns: [
        reviewedPullRequests.floorId,
        reviewedPullRequests.pullRequest,
      ],
    }).onDelete("cascade"),
    index("known_bugs_pull_request").on(table.floorId, table.pullRequest),
    check("known_bugs_line", sql`${table.line} > 0`),
  ],
);

// Reviewer Trials (Reviewer trials PRD, FR-372 to FR-378), until the Owner
// deletes them. One runs at a time on a Floor.
export const reviewerTrials = pgTable(
  "reviewer_trials",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    models: text("models").array().notNull(),
    tokenLimit: integer("token_limit").notNull(),
    /** Known Bugs, and the pull requests they are on, when it started. */
    knownBugs: integer("known_bugs").notNull(),
    pullRequests: integer("pull_requests").notNull(),
    status: text("status").notNull(),
    /** Why it failed; empty otherwise. */
    reason: text("reason").notNull().default(""),
    /** Every token it used, those of an unfinished pull request included. */
    tokensUsed: bigint("tokens_used", { mode: "number" }).notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    index("reviewer_trials_floor").on(table.floorId, table.id),
    uniqueIndex("reviewer_trials_one_running")
      .on(table.floorId)
      .where(sql`${table.status} = 'running'`),
    check(
      "reviewer_trials_status",
      sql`${table.status} IN ('running', 'finished', 'out_of_tokens', 'stopped', 'interrupted', 'failed') AND (${table.status} = 'running') = (${table.endedAt} IS NULL)`,
    ),
    check(
      "reviewer_trials_counts",
      sql`cardinality(${table.models}) BETWEEN 2 AND 4 AND ${table.tokenLimit} > 0 AND ${table.tokensUsed} >= 0 AND ${table.knownBugs} > 0 AND ${table.pullRequests} > 0`,
    ),
  ],
);

// What each Model made of each pull request of a Reviewer Trial (FR-375,
// FR-378). A pull request's rows are written together once every Model has
// reviewed it, so the Models are only ever compared on the same ones.
export const reviewerTrialReviews = pgTable(
  "reviewer_trial_reviews",
  {
    trialId: bigint("trial_id", { mode: "number" })
      .notNull()
      .references(() => reviewerTrials.id, { onDelete: "cascade" }),
    pullRequest: integer("pull_request").notNull(),
    model: text("model").notNull(),
    /** False when its answers were not verdicts, twice. */
    readable: boolean("readable").notNull(),
    /** The Known Bugs the pull request had, and those it caught. */
    bugs: integer("bugs").notNull(),
    caught: integer("caught").notNull(),
    /** Blocking comments that caught none, as `{ path, line, body }`. */
    wrongBlocks: jsonb("wrong_blocks").notNull(),
    tokens: bigint("tokens", { mode: "number" }).notNull(),
    /** Estimated, in US dollars; null when the Model has no price. */
    cost: doublePrecision("cost"),
  },
  (table) => [
    primaryKey({ columns: [table.trialId, table.pullRequest, table.model] }),
    check(
      "reviewer_trial_reviews_counts",
      sql`${table.bugs} > 0 AND ${table.caught} BETWEEN 0 AND ${table.bugs} AND ${table.tokens} >= 0`,
    ),
  ],
);

// Coder Trials (Coder Trials PRD, FR-463 to FR-476). A check of whether a
// finished issue qualifies is kept for its two commits and the Floor's
// commands, so that it is not run again for the same ones (FR-464).
export const coderTrialChecks = pgTable(
  "coder_trial_checks",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    issue: integer("issue").notNull(),
    /** What it was a check of: both commits and the commands, hashed. */
    key: text("key").notNull(),
    /** Empty until they are known: an issue may not qualify without them. */
    startSha: text("start_sha").notNull(),
    headSha: text("head_sha").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    size: text("size"),
    pullRequest: integer("pull_request"),
    mergedAt: timestamp("merged_at", { withTimezone: true }).notNull(),
    qualifies: boolean("qualifies").notNull(),
    reason: text("reason").notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.issue] }),
    check(
      "coder_trial_checks_qualifies",
      sql`${table.qualifies} = (${table.reason} = '') AND (NOT ${table.qualifies} OR (${table.startSha} <> '' AND ${table.headSha} <> '' AND ${table.pullRequest} IS NOT NULL))`,
    ),
  ],
);

// The trials, until the Owner deletes them. One runs at a time on a Floor.
export const coderTrials = pgTable(
  "coder_trials",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    /** The live coder; it may be removed since, so not a reference. */
    agentId: text("agent_id").notNull(),
    agentName: text("agent_name").notNull(),
    /** As `Setup`s, the live Agent's first. */
    setups: jsonb("setups").notNull(),
    issues: integer("issues").array().notNull(),
    /** Those left out for every Set-up, as `{ issue, reason }`. */
    leftOut: jsonb("left_out")
      .notNull()
      .default(sql`'[]'::jsonb`),
    tokenLimit: bigint("token_limit", { mode: "number" }).notNull(),
    tokensUsed: bigint("tokens_used", { mode: "number" }).notNull().default(0),
    status: text("status").notNull(),
    reason: text("reason").notNull().default(""),
    /** What the live Agent was given, and had before, to Put back. */
    use: jsonb("use"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    index("coder_trials_floor").on(table.floorId, table.id),
    uniqueIndex("coder_trials_one_running")
      .on(table.floorId)
      .where(sql`${table.status} = 'running'`),
    check(
      "coder_trials_status",
      sql`${table.status} IN ('running', 'finished', 'out_of_tokens', 'capped', 'stopped', 'interrupted', 'failed') AND (${table.status} = 'running') = (${table.endedAt} IS NULL)`,
    ),
    check(
      "coder_trials_counts",
      sql`cardinality(${table.issues}) BETWEEN 5 AND 20 AND jsonb_array_length(${table.setups}) BETWEEN 2 AND 3 AND ${table.tokenLimit} > 0 AND ${table.tokensUsed} >= 0`,
    ),
  ],
);

// What each Set-up made of each issue. An issue's rows are written together
// once every Set-up has finished it. Diffs and output are redacted.
export const coderTrialAttempts = pgTable(
  "coder_trial_attempts",
  {
    trialId: bigint("trial_id", { mode: "number" })
      .notNull()
      .references(() => coderTrials.id, { onDelete: "cascade" }),
    issue: integer("issue").notNull(),
    setup: integer("setup").notNull(),
    title: text("title").notNull(),
    size: text("size"),
    passed: boolean("passed").notNull(),
    /** The Owner's mark on a failure (FR-472). */
    unfair: boolean("unfair").notNull().default(false),
    tokens: bigint("tokens", { mode: "number" }).notNull(),
    /** Estimated, in US dollars; null when the Model has no price. */
    cost: doublePrecision("cost"),
    milliseconds: bigint("milliseconds", { mode: "number" }).notNull(),
    diff: text("diff").notNull(),
    output: text("output").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.trialId, table.issue, table.setup] }),
    check(
      "coder_trial_attempts_unfair",
      sql`NOT (${table.passed} AND ${table.unfair}) AND ${table.setup} BETWEEN 0 AND 2`,
    ),
  ],
);

/** Words Postgres searches, as `tsvector`. */
const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

// What Office Search finds (Office search PRD, FR-360 to FR-368): one row
// for each issue, chat message, Batch's latest Plan, Notice and Guideline
// in force, its text redacted before it is written here. It refers to what
// it came from, so whatever deletes that, such as retention, deletes this
// in the same transaction. Settings are not kept here: their names are in
// the code.
export const searchEntries = pgTable(
  "search_entries",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    /** What it came from, such as `issue:web-shop:12` or `notice:<id>`. */
    ref: text("ref").notNull(),
    /** `issue`, `chat`, `plan`, `notice` or `guideline`. */
    kind: text("kind").notNull(),
    /** Null for the Terminal's messages and the whole Office's Notices. */
    floorId: text("floor_id").references(() => floors.id, {
      onDelete: "cascade",
    }),
    managerMessageId: bigint("manager_message_id", {
      mode: "number",
    }).references(() => managerChatMessages.id, { onDelete: "cascade" }),
    directMessageId: bigint("direct_message_id", {
      mode: "number",
    }).references(() => directChatMessages.id, { onDelete: "cascade" }),
    noticeId: text("notice_id").references(() => notices.id, {
      onDelete: "cascade",
    }),
    batchId: bigint("batch_id", { mode: "number" }).references(
      () => batches.id,
      { onDelete: "cascade" },
    ),
    /** The version of the Plan, for `plan`. */
    planVersion: integer("plan_version"),
    /** Its number, for `issue`. */
    issue: integer("issue"),
    /** Its address on GitHub, for `issue`. */
    url: text("url"),
    /** The Agent of a direct chat. */
    agentId: text("agent_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    words: tsvector("words").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("search_entries_ref_unique").on(table.ref),
    index("search_entries_words_idx").using("gin", table.words),
    index("search_entries_floor_idx").on(table.floorId, table.kind),
    index("search_entries_issue_idx").on(table.issue),
    index("search_entries_manager_message_idx").on(table.managerMessageId),
    index("search_entries_direct_message_idx").on(table.directMessageId),
    index("search_entries_notice_idx").on(table.noticeId),
    index("search_entries_batch_idx").on(table.batchId),
    // The newest first, chats apart from the rest, and exact titles.
    index("search_entries_newest_chats_idx")
      .on(table.at)
      .where(sql`${table.kind} = 'chat'`),
    index("search_entries_newest_rest_idx")
      .on(table.at)
      .where(sql`${table.kind} <> 'chat'`),
    index("search_entries_title_idx").using("hash", sql`lower(${table.title})`),
    check(
      "search_entries_source",
      sql`(${table.kind} = 'chat') = (num_nonnulls(${table.managerMessageId}, ${table.directMessageId}) = 1) AND (${table.kind} = 'notice') = (${table.noticeId} IS NOT NULL) AND (${table.kind} = 'plan') = (${table.batchId} IS NOT NULL AND ${table.planVersion} IS NOT NULL) AND (${table.kind} = 'issue') = (${table.issue} IS NOT NULL AND ${table.url} IS NOT NULL) AND ${table.kind} IN ('issue', 'chat', 'plan', 'notice', 'guideline')`,
    ),
  ],
);

// How far each Floor's issues have been read from GitHub for Office Search
// (FR-367): those changed since `read_at` are read next, and all of them
// once a day, so one deleted on GitHub goes.
export const searchIssueReads = pgTable("search_issue_reads", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id, { onDelete: "cascade" }),
  readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  allReadAt: timestamp("all_read_at", { withTimezone: true }).notNull(),
});

// Each Floor's issues as GitHub last had them (Issues page PRD, FR-791,
// FR-795, FR-797, FR-798): AI Office's own copy, so that the list opens,
// searches and filters without GitHub. Its texts are redacted before they
// are kept, and no Agent is ever given them. `words` holds the number, the
// title and the description, as Office Search matches words.
export const floorIssues = pgTable(
  "floor_issues",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    issue: integer("issue").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    url: text("url").notNull(),
    /** `open` or `closed`. */
    state: text("state").notNull(),
    labels: text("labels").array().notNull(),
    /** The login of whoever opened it. */
    author: text("author").notNull(),
    /**
     * Another person's: AI Office did not file it, and the Owner neither
     * opened it nor labelled it `ai-office` themselves.
     */
    outside: boolean("outside").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** When GitHub last saw it change. */
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
    words: tsvector("words").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.issue] }),
    index("floor_issues_words_idx").using("gin", table.words),
    check("floor_issues_issue", sql`${table.issue} > 0`),
    check("floor_issues_state", sql`${table.state} IN ('open', 'closed')`),
  ],
);

// How far each Floor's issues have been read from GitHub for that copy
// (FR-797): those changed since `read_at` are read next, and all of them
// once a day, so one deleted on GitHub goes.
export const floorIssueReads = pgTable("floor_issue_reads", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id, { onDelete: "cascade" }),
  readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  allReadAt: timestamp("all_read_at", { withTimezone: true }).notNull(),
});

// The Agent the Owner chose for an issue at a Stage (Issues page PRD,
// FR-804, FR-806): its Assigned Agent, which keeps the work even when
// another is free. No row means the Manager chooses. The Agent's id
// outlasts the Agent, so that the Owner is asked who takes the work over.
export const assignedAgents = pgTable(
  "assigned_agents",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    issue: integer("issue").notNull(),
    /** The Stage it is for: `work`, `qa` or `docs`. */
    stage: text("stage").notNull(),
    /**
     * The work Role whose turn it stands in for, on an issue several work
     * Roles take turns on; empty for every other.
     */
    turnRole: text("turn_role").notNull().default(""),
    agentId: text("agent_id").notNull(),
    chosenAt: timestamp("chosen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.floorId, table.issue, table.stage, table.turnRole],
    }),
    index("assigned_agents_agent_idx").on(table.agentId),
    check("assigned_agents_issue", sql`${table.issue} > 0`),
    check(
      "assigned_agents_stage",
      sql`${table.stage} IN ('work', 'qa', 'docs')`,
    ),
  ],
);

// The office Role library (PRD FR-98, ADR 0003): Roles are data, each on
// one of the four fixed Stages. An Agent fills a Role from here; editing a
// Role changes every Agent with it. The schema (src/schema-extras.sql) seeds the
// built-in Roles (coder, reviewer, QA, docs and designer), whose ids are
// the Roles' ids from before Roles were data. The Manager and the
// Communications Agent are built in, not library Roles.
export const roles = pgTable(
  "roles",
  {
    /** Lowercase words joined by hyphens, such as `coder`; never `manager`. */
    id: text("id").primaryKey(),
    /** As people read it, such as `QA`; unique in the library. */
    name: text("name").notNull(),
    /** `work`, `review`, `qa` or `docs`. */
    stage: text("stage").notNull(),
    /** One line the Manager routes work between work Roles by. */
    description: text("description").notNull(),
    /** What its Agents are told about their work, in their Stage's prompt. */
    instructions: text("instructions").notNull(),
    /** The names of the Skills its Agents are given. */
    skills: jsonb("skills").notNull().default([]),
    /** What sits on its desks in the Office: decoration only. */
    deskDressing: text("desk_dressing").notNull(),
    /** The AI Provider a new Agent in it starts with; null for the office default. */
    aiProvider: text("ai_provider"),
    /** The Model that Agent overrides its AI Provider's default with; null for none. */
    model: text("model"),
    /**
     * A one-off Role's Floor (ADR 0004): the Manager wrote it for a
     * Contractor there, and it is in no library. Null for the library's.
     */
    floorId: text("floor_id").references(() => floors.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    // A one-off Role's name may be a library Role's: it is in no library.
    uniqueIndex("roles_name_unique")
      .on(table.name)
      .where(sql`${table.floorId} IS NULL`),
    // A one-off Role is always in the work Stage.
    check(
      "roles_one_off_stage",
      sql`${table.floorId} IS NULL OR ${table.stage} = 'work'`,
    ),
    check(
      "roles_id",
      sql`${table.id} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(${table.id}) <= 40 AND ${table.id} <> 'manager'`,
    ),
    check(
      "roles_stage",
      sql`${table.stage} IN ('work', 'review', 'qa', 'docs')`,
    ),
    check(
      "roles_desk_dressing",
      sql`${table.deskDressing} IN ('monitor', 'dual-monitors', 'printouts', 'test-devices', 'books', 'notebooks', 'product-samples')`,
    ),
    check(
      "roles_model",
      sql`${table.model} IS NULL OR ${table.aiProvider} IS NOT NULL`,
    ),
  ],
);

// The Agents (PRD §6.3): each works on one Floor in one Role (FR-11). A
// Floor has exactly one Manager: a new Floor is created with its Manager,
// and this table refuses a second one (`agents_one_manager_per_floor`).
// Every other Agent that is not removed fills a Role in the Role library
// (`role_id`), so a Role is deleted only once no such Agent fills it.
// Names are unique on a Floor.
export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    /** `manager`, or the id of its Role in the library, such as `coder`. */
    role: text("role").notNull(),
    /**
     * Its library Role: `role`, but null for the Manager, which is built
     * in, and once it is removed, so its Role can be deleted.
     */
    roleId: text("role_id")
      .generatedAlwaysAs(
        sql`CASE WHEN removed_at IS NULL THEN NULLIF(role, 'manager') END`,
      )
      .references(() => roles.id),
    /** Such as `Claude`; more come as the AI Gateway supports them. */
    aiProvider: text("ai_provider").notNull(),
    /** Its own Model; null uses its AI Provider's default. */
    modelOverride: text("model_override"),
    /** Its effort or reasoning level; null uses its AI Provider's default. */
    effort: text("effort"),
    extraInstructions: text("extra_instructions").notNull().default(""),
    /** False while the Agent is paused. */
    enabled: boolean("enabled").notNull().default(true),
    /** How it looks (FR-13), as `@ai-office/shared` defines an Avatar. */
    avatar: jsonb("avatar").notNull(),
    /** Token Cap overrides (FR-32); null uses the Floor's. */
    dailyTokenCap: bigint("daily_token_cap", { mode: "number" }),
    monthlyTokenCap: bigint("monthly_token_cap", { mode: "number" }),
    /**
     * The Context Usage, in percent, at which it makes a Fresh Start
     * (FR-86); null uses its Floor's.
     */
    freshStartThreshold: integer("fresh_start_threshold"),
    /**
     * The Sizes of issues it takes, at every Stage (Scorecards PRD,
     * FR-133): all three by default.
     */
    sizes: text("sizes")
      .array()
      .notNull()
      .default(sql`'{small,medium,large}'`),
    /** Its Set-ups by Size (Coder Trials PRD, FR-474), as `AgentSetups`. */
    setups: jsonb("setups")
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** The Skills it has, of its Role's; null for every one. */
    skills: text("skills").array(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /**
     * When the Owner removed it while it was in the middle of a task
     * (FR-10): it takes no new work, finishes that task, then is removed.
     */
    leavingAt: timestamp("leaving_at", { withTimezone: true }),
    /**
     * When it was removed from its Floor. Its row is kept, unused, until
     * the Owner deletes it in Agent Settings or its Floor is removed; what
     * names it (work, Gateway Keys, requests) outlasts it.
     */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    /**
     * What a Contractor does (ADR 0004): `work` or `research`; null for an
     * ordinary Agent, as a Contractor the Owner kept on the team becomes.
     */
    contractorKind: text("contractor_kind"),
    /** The Batch a `work` Contractor was added for. */
    contractorBatchId: bigint("contractor_batch_id", {
      mode: "number",
    }).references((): AnyPgColumn => batches.id),
  },
  (table) => [
    check(
      "agents_sizes",
      sql`cardinality(${table.sizes}) >= 1 AND ${table.sizes} <@ ARRAY['small', 'medium', 'large']::text[]`,
    ),
    check(
      "agents_contractor_kind",
      sql`${table.contractorKind} IS NULL OR ${table.contractorKind} IN ('work', 'research')`,
    ),
    check(
      "agents_contractor_batch",
      sql`${table.contractorBatchId} IS NULL OR ${table.contractorKind} = 'work'`,
    ),
    // A removed Agent's name is free again.
    uniqueIndex("agents_floor_name_unique")
      .on(table.floorId, table.name)
      .where(sql`${table.removedAt} IS NULL`),
    uniqueIndex("agents_one_manager_per_floor")
      .on(table.floorId)
      .where(sql`${table.role} = 'manager'`),
    check(
      "agents_token_caps",
      sql`(${table.dailyTokenCap} IS NULL OR ${table.dailyTokenCap} > 0) AND (${table.monthlyTokenCap} IS NULL OR ${table.monthlyTokenCap} > 0)`,
    ),
    check(
      "agents_fresh_start_threshold",
      sql`${table.freshStartThreshold} IS NULL OR ${table.freshStartThreshold} BETWEEN 10 AND 100`,
    ),
  ],
);

// Office-wide settings (PRD FR-65): one row, with `id` 1, holding what the
// office admin has set. Each setting is null until it is set, and its
// default applies; settings arrive with the issues that need them.
export const officeSettings = pgTable(
  "office_settings",
  {
    id: integer("id").primaryKey().default(1),
    /** Who agent commits are by (FR-68); null for the default, the Owner. */
    gitName: text("git_name"),
    gitEmail: text("git_email"),
    /**
     * The Owner's GitHub login (FR-8): only their issues, or issues they
     * labelled themselves, are taken in. Null for the default, `adrianeyre`.
     */
    ownerLogin: text("owner_login"),
    /** How often intake checks each Floor's issues; null for 60 seconds. */
    intakeIntervalSeconds: integer("intake_interval_seconds"),
    /** How many sandboxes may run at once (FR-22); null for 3. */
    sandboxConcurrencyLimit: integer("sandbox_concurrency_limit"),
    /**
     * The domain Previews are served under (ADR 0025); null until the Owner
     * sets one.
     */
    previewDomain: text("preview_domain"),
    /** How many Previews may run at once (FR-260); null for 1. */
    previewLimit: integer("preview_limit"),
    /** The Model Dictation uses (FR-742); null until the Owner picks one. */
    dictationModel: text("dictation_model"),
    /**
     * Whether the AI Gateway keeps request and response bodies, encrypted
     * (FR-44, §7); null for the default, on.
     */
    gatewayStoreBodies: boolean("gateway_store_bodies"),
    /**
     * How the AI Gateway chooses each request's AI Account (FR-37):
     * `session`, `session_affinity`, `drain_soonest`,
     * `drain_soonest_strict` or `least_used`; null for the default, `session`.
     */
    gatewayStrategy: text("gateway_strategy"),
    /** How long a session stays on its account; null for 300 minutes. */
    gatewaySessionWindowMinutes: integer("gateway_session_window_minutes"),
    // Retries and the circuit breaker (FR-39); each null for its default:
    // 3 attempts, 500 ms doubling, opening after 5 failures for 60 s.
    gatewayRetryAttempts: integer("gateway_retry_attempts"),
    gatewayRetryDelayMs: integer("gateway_retry_delay_ms"),
    gatewayRetryMultiplier: doublePrecision("gateway_retry_multiplier"),
    gatewayCircuitBreakerThreshold: integer(
      "gateway_circuit_breaker_threshold",
    ),
    gatewayCircuitBreakerCooldownSeconds: integer(
      "gateway_circuit_breaker_cooldown_seconds",
    ),
    // Usage throttling (FR-38): the five-hour and weekly pacing gates;
    // each null for its default, off.
    gatewayFiveHourPacing: boolean("gateway_five_hour_pacing"),
    gatewayWeeklyPacing: boolean("gateway_weekly_pacing"),
    // Auto-refresh (FR-39): whether each usage window is started anew once
    // it resets; null for its default, off.
    gatewayAutoRefresh: boolean("gateway_auto_refresh"),
    /**
     * Whether an issue waits until its Token Caps can probably finish it
     * (Capacity and forecasts PRD, FR-235); null for the default, on.
     */
    headroomCheck: boolean("headroom_check"),
    /**
     * Whether Agents look their MCP tools up when there are many (Tool
     * search PRD, FR-774); null for the default, on.
     */
    lookUpTools: boolean("look_up_tools"),
    /**
     * Whether Models with no known price may be used while a Spend Cap
     * applies (FR-247); null for the default, no.
     */
    spendUnpricedModels: boolean("spend_unpriced_models"),
    // Combos (FR-40): whether requests waterfall through the Combos the
    // Owner enabled; null for its default, off.
    gatewayCombos: boolean("gateway_combos"),
    /**
     * The TTL the AI Gateway gives every prompt-cache breakpoint of a
     * request to Anthropic's API: `5m` or `1h`; null for the default, the
     * caller's own.
     */
    gatewayPromptCacheTtl: text("gateway_prompt_cache_ttl"),
    // Prompt-cache keep-alive (FR-39): whether Agents' prompt caches are
    // kept warm, for how long after their last request, and how many
    // keep-alives each AI Account may be sent an hour; each null for its
    // default: off, 30 minutes, 60.
    gatewayKeepAlive: boolean("gateway_keep_alive"),
    gatewayKeepAliveIdleMinutes: integer("gateway_keep_alive_idle_minutes"),
    gatewayKeepAliveMaxPerAccountPerHour: integer(
      "gateway_keep_alive_max_per_account_per_hour",
    ),
    // The outbound HTTP proxy (FR-35) every upstream request goes through:
    // its URL (null for none), its username, its password sealed with
    // ENCRYPTION_KEY, and the hosts reached without it.
    gatewayOutboundProxyUrl: text("gateway_outbound_proxy_url"),
    gatewayOutboundProxyUsername: text("gateway_outbound_proxy_username"),
    gatewayOutboundProxyPassword: text("gateway_outbound_proxy_password"),
    gatewayOutboundProxyNoProxy: jsonb("gateway_outbound_proxy_no_proxy").$type<
      string[]
    >(),
    // The Decision Model (FR-17, FR-89): whether the Managers and safety
    // checks ask Jev, which of Jev's Models, and whether it writes
    // summaries; each null for its default: off, `typesafe/jev-1.13`, off.
    decisionModelEnabled: boolean("decision_model_enabled"),
    decisionModel: text("decision_model"),
    decisionModelSummaries: boolean("decision_model_summaries"),
    /**
     * The office's default Token Caps (FR-32): the tokens each Agent may
     * use a day and a month unless its Floor, it or its issue has its own.
     * Null for the defaults.
     */
    dailyTokenCap: bigint("daily_token_cap", { mode: "number" }),
    monthlyTokenCap: bigint("monthly_token_cap", { mode: "number" }),
    /**
     * Retention (PRD §7), in days; each null for its default: request and
     * response bodies 7, requests' records and usage readings 90, the
     * Activity Feed, closed Notices and sign-ins 365, Connections'
     * delivery logs 90, the Scorecard's records 365, and Visual Evidence
     * 30.
     */
    retentionRequestBodiesDays: integer("retention_request_bodies_days"),
    retentionRequestMetadataDays: integer("retention_request_metadata_days"),
    retentionActivityDays: integer("retention_activity_days"),
    retentionConnectionDeliveriesDays: integer(
      "retention_connection_deliveries_days",
    ),
    /** The Scorecard's records (Scorecards PRD, FR-127): 365. */
    retentionScorecardDays: integer("retention_scorecard_days"),
    /** Visual Evidence (Seeing the change PRD, FR-256): 30. */
    retentionVisualEvidenceDays: integer("retention_visual_evidence_days"),
    /**
     * Days Exploratory QA's findings and recordings are kept once decided
     * (its PRD, FR-577).
     */
    retentionExplorationsDays: integer("retention_explorations_days"),
    /**
     * Whether the GitHub App's webhooks are taken (FR-8); null for the
     * default, off. Intake's polling carries on either way.
     */
    githubWebhooksEnabled: boolean("github_webhooks_enabled"),
    /**
     * The secret GitHub signs each webhook delivery with, sealed with
     * ENCRYPTION_KEY (`aio1:…`), never in clear; null until one is set.
     */
    githubWebhookSecret: text("github_webhook_secret"),
    /**
     * The Owner's profile: forename, surname, nickname and time zone, as
     * `ownerProfileSchema` (packages/shared) checks it; null until set.
     */
    ownerProfile: jsonb("owner_profile"),
    /**
     * The lobby's receptionist and visitor, each a name and an Avatar, by
     * role; a role not in it is the default's.
     */
    lobbyCast: jsonb("lobby_cast"),
    /**
     * The idle activities turned off on each Floor, by Floor id: the names
     * the web app's activities go by. A Floor not in it has them all.
     */
    floorActivities: jsonb("floor_activities"),
    /**
     * The seasonal events (Christmas, Halloween, Easter, New Year), as
     * `seasonalEventsSchema` (packages/shared) checks them; null until set.
     */
    seasonalEvents: jsonb("seasonal_events"),
    /**
     * The watchdog's stall timeout and the sandbox time limit, in minutes,
     * and each AI Provider's own, as `watchdogSettingsSchema`
     * (packages/shared) checks them; null until set.
     */
    watchdog: jsonb("watchdog"),
    // Prompt budgets: the most characters of the repository's memory, the
    // office-wide memory, the Role's memory and the Floor's Skills listing
    // an Agent's prompt carries; each null for its default (12,000 for
    // each memory, 40,000 for the Skills).
    promptBudgetRepositoryMemory: integer("prompt_budget_repository_memory"),
    promptBudgetOfficeMemory: integer("prompt_budget_office_memory"),
    promptBudgetRoleMemory: integer("prompt_budget_role_memory"),
    promptBudgetSkills: integer("prompt_budget_skills"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("office_settings_single_row", sql`${table.id} = 1`),
    check(
      "office_settings_outbound_proxy",
      sql`(${table.gatewayOutboundProxyUrl} IS NOT NULL OR ${table.gatewayOutboundProxyUsername} IS NULL) AND (${table.gatewayOutboundProxyUsername} IS NOT NULL OR ${table.gatewayOutboundProxyPassword} IS NULL) AND (${table.gatewayOutboundProxyPassword} IS NULL OR ${table.gatewayOutboundProxyPassword} LIKE 'aio1:%')`,
    ),
    check(
      "office_settings_preview_limit",
      sql`${table.previewLimit} IS NULL OR ${table.previewLimit} BETWEEN 1 AND 10`,
    ),
    check(
      "office_settings_sandbox_concurrency_limit",
      sql`${table.sandboxConcurrencyLimit} IS NULL OR ${table.sandboxConcurrencyLimit} >= 1`,
    ),
    check(
      "office_settings_intake_interval",
      sql`${table.intakeIntervalSeconds} IS NULL OR ${table.intakeIntervalSeconds} >= 10`,
    ),
    check(
      "office_settings_git_identity",
      sql`(${table.gitName} IS NULL) = (${table.gitEmail} IS NULL)`,
    ),
    check(
      "office_settings_gateway_strategy",
      sql`${table.gatewayStrategy} IS NULL OR ${table.gatewayStrategy} IN ('session', 'session_affinity', 'drain_soonest', 'drain_soonest_strict', 'least_used')`,
    ),
    check(
      "office_settings_gateway_session_window",
      sql`${table.gatewaySessionWindowMinutes} IS NULL OR ${table.gatewaySessionWindowMinutes} BETWEEN 1 AND 10080`,
    ),
    check(
      "office_settings_gateway_retries",
      sql`(${table.gatewayRetryAttempts} IS NULL OR ${table.gatewayRetryAttempts} BETWEEN 1 AND 10) AND (${table.gatewayRetryDelayMs} IS NULL OR ${table.gatewayRetryDelayMs} BETWEEN 0 AND 60000) AND (${table.gatewayRetryMultiplier} IS NULL OR ${table.gatewayRetryMultiplier} BETWEEN 1 AND 10)`,
    ),
    check(
      "office_settings_prompt_budgets",
      sql`(${table.promptBudgetRepositoryMemory} IS NULL OR ${table.promptBudgetRepositoryMemory} BETWEEN 0 AND 1000000) AND (${table.promptBudgetOfficeMemory} IS NULL OR ${table.promptBudgetOfficeMemory} BETWEEN 0 AND 1000000) AND (${table.promptBudgetRoleMemory} IS NULL OR ${table.promptBudgetRoleMemory} BETWEEN 0 AND 1000000) AND (${table.promptBudgetSkills} IS NULL OR ${table.promptBudgetSkills} BETWEEN 0 AND 1000000)`,
    ),
    check(
      "office_settings_gateway_prompt_cache_ttl",
      sql`${table.gatewayPromptCacheTtl} IS NULL OR ${table.gatewayPromptCacheTtl} IN ('5m', '1h')`,
    ),
    check(
      "office_settings_gateway_keep_alive",
      sql`(${table.gatewayKeepAliveIdleMinutes} IS NULL OR ${table.gatewayKeepAliveIdleMinutes} BETWEEN 5 AND 480) AND (${table.gatewayKeepAliveMaxPerAccountPerHour} IS NULL OR ${table.gatewayKeepAliveMaxPerAccountPerHour} BETWEEN 1 AND 600)`,
    ),
    check(
      "office_settings_token_caps",
      sql`(${table.dailyTokenCap} IS NULL OR ${table.dailyTokenCap} > 0) AND (${table.monthlyTokenCap} IS NULL OR ${table.monthlyTokenCap} > 0)`,
    ),
    check(
      "office_settings_retention",
      sql`(${table.retentionRequestBodiesDays} IS NULL OR ${table.retentionRequestBodiesDays} BETWEEN 0 AND 3650) AND (${table.retentionRequestMetadataDays} IS NULL OR ${table.retentionRequestMetadataDays} BETWEEN 32 AND 3650) AND (${table.retentionActivityDays} IS NULL OR ${table.retentionActivityDays} BETWEEN 30 AND 3650) AND (${table.retentionConnectionDeliveriesDays} IS NULL OR ${table.retentionConnectionDeliveriesDays} BETWEEN 1 AND 3650) AND (${table.retentionScorecardDays} IS NULL OR ${table.retentionScorecardDays} BETWEEN 90 AND 3650) AND (${table.retentionVisualEvidenceDays} IS NULL OR ${table.retentionVisualEvidenceDays} BETWEEN 1 AND 3650) AND (${table.retentionExplorationsDays} IS NULL OR ${table.retentionExplorationsDays} BETWEEN 1 AND 3650)`,
    ),
    check(
      "office_settings_github_webhook_secret_sealed",
      sql`${table.githubWebhookSecret} IS NULL OR ${table.githubWebhookSecret} LIKE 'aio1:%'`,
    ),
    check(
      "office_settings_github_webhooks_secret",
      sql`${table.githubWebhooksEnabled} IS NOT TRUE OR ${table.githubWebhookSecret} IS NOT NULL`,
    ),
    check(
      "office_settings_gateway_circuit_breaker",
      sql`(${table.gatewayCircuitBreakerThreshold} IS NULL OR ${table.gatewayCircuitBreakerThreshold} BETWEEN 1 AND 100) AND (${table.gatewayCircuitBreakerCooldownSeconds} IS NULL OR ${table.gatewayCircuitBreakerCooldownSeconds} BETWEEN 1 AND 3600)`,
    ),
  ],
);

// The work queue (PRD FR-22): each row is one piece of work for an Agent,
// an issue at a stage, which runs in a sandbox. Work waits (`queued`)
// while as many sandboxes as the office allows are running, then runs by
// its Floor's priority, oldest first. An issue is queued at most once per
// stage at a time. Rows are kept when the work ends, with its outcome.
export const workQueue = pgTable(
  "work_queue",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    /** The pipeline stage it is for, such as `needs-work`. */
    stage: text("stage").notNull(),
    /**
     * The Agent it waits for; null until one is chosen. No reference: the
     * work's history outlasts an Agent that is deleted.
     */
    agentId: text("agent_id"),
    /**
     * The Role whose Agent does it, when it is not its stage's first: a
     * designer's review at `needs-qa`, after the QA Agent's. Null for the
     * stage's own Role.
     */
    role: text("role"),
    /** `queued`, `running`, `finished`, `failed` or `cancelled`. */
    status: text("status").notNull().default("queued"),
    /**
     * The issue's priority from the Manager's triage (FR-23): `high`,
     * `normal` or `low`. Within a Floor's priority, higher starts first.
     */
    priority: text("priority").notNull().default("normal"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /**
     * Scheduled work (Steering work in flight PRD, FR-175): its issue is in
     * a Batch a Recurring Goal's run proposed. The Owner's work starts
     * before it (FR-176).
     */
    scheduled: boolean("scheduled").notNull().default(false),
    /**
     * When it first started, kept when it goes back in the queue (Capacity
     * and forecasts PRD, FR-231): its issue is under way from then.
     */
    firstStartedAt: timestamp("first_started_at", { withTimezone: true }),
    /**
     * How long it ran before it last went back in the queue, in
     * milliseconds: its working time is this and its last run (FR-230).
     */
    workedMs: bigint("worked_ms", { mode: "number" }).notNull().default(0),
    /**
     * Work at the front of its Floor's queue (Merge Watch PRD, FR-213): an
     * issue the Owner asked for, to fix the broken default branch.
     */
    front: boolean("front").notNull().default(false),
  },
  (table) => [
    index("work_queue_status_idx").on(table.status, table.createdAt),
    // A Floor's latest work, which the Manager's watchdog reads.
    index("work_queue_floor_idx").on(table.floorId, table.id),
    check(
      "work_queue_priority",
      sql`${table.priority} IN ('high', 'normal', 'low')`,
    ),
    // An issue's work, whose first start and working time are added up.
    index("work_queue_issue_idx").on(table.floorId, table.issue),
    check("work_queue_worked_ms", sql`${table.workedMs} >= 0`),
    uniqueIndex("work_queue_one_active_per_stage")
      .on(table.floorId, table.issue, table.stage)
      .where(sql`${table.status} IN ('queued', 'running')`),
    check(
      "work_queue_status",
      sql`${table.status} IN ('queued', 'running', 'finished', 'failed', 'cancelled')`,
    ),
    check("work_queue_role", sql`${table.role} IN ('designer')`),
    check(
      "work_queue_stage",
      sql`${table.stage} IN ('needs-work', 'needs-review', 'needs-qa', 'needs-docs', 'ready-to-merge', 'needs-human')`,
    ),
  ],
);

// Notices (PRD §6.9, FR-48): what the Owner should see or act on. An
// action Notice offers one-click actions; an info Notice's may be left. Each
// stays on the Notice Board until the Owner dismisses it or takes one of
// its actions; the row is kept either way, until retention deletes it a
// year after it closed (PRD §7). Titles, links and positions are redacted
// before they are stored.
export const notices = pgTable(
  "notices",
  {
    id: text("id").primaryKey(),
    /** `action` or `info`. */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    /** The Floor it is about; null for the whole Office. */
    floorId: text("floor_id").references(() => floors.id),
    /** The Agent it is about, whose desk it links to. */
    agentId: text("agent_id"),
    // Its links (FR-48): the issue, the pull request and the CI run.
    issue: integer("issue"),
    issueUrl: text("issue_url"),
    pullRequest: integer("pull_request"),
    pullRequestUrl: text("pull_request_url"),
    ciRunUrl: text("ci_run_url"),
    /** More links, as `{ label, url }`, in order: each round of a Review Loop. */
    links: jsonb("links")
      .notNull()
      .default(sql`'[]'`),
    /**
     * The sides of a conflict between Roles, as `{ label, text, url? }`, in
     * the order they arose (FR-30).
     */
    positions: jsonb("positions")
      .notNull()
      .default(sql`'[]'`),
    /**
     * What it is about word for word, as plain text: the exact inputs an
     * MCP Server's tool would be called with (MCP Servers PRD, FR-295).
     */
    details: text("details"),
    /** The actions it offers, as `{ id, label, href?, … }`, in order. */
    actions: jsonb("actions")
      .notNull()
      .default(sql`'[]'`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    actedAt: timestamp("acted_at", { withTimezone: true }),
    /** The id of the action taken. */
    actedOn: text("acted_on"),
  },
  (table) => [
    index("notices_open_idx")
      .on(table.createdAt)
      .where(sql`${table.dismissedAt} IS NULL AND ${table.actedAt} IS NULL`),
    index("notices_floor_id_idx").on(table.floorId, table.createdAt),
    check("notices_kind", sql`${table.kind} IN ('action', 'info')`),
    check(
      "notices_closed_once",
      sql`${table.dismissedAt} IS NULL OR ${table.actedAt} IS NULL`,
    ),
    check(
      "notices_acted_on",
      sql`(${table.actedAt} IS NULL) = (${table.actedOn} IS NULL)`,
    ),
    check(
      "notices_issue_link",
      sql`(${table.issue} IS NULL) = (${table.issueUrl} IS NULL)`,
    ),
    check(
      "notices_pull_request_link",
      sql`(${table.pullRequest} IS NULL) = (${table.pullRequestUrl} IS NULL)`,
    ),
  ],
);

// Token Caps per issue (PRD FR-32): the most specific level. An issue's cap
// limits the tokens used on it, by every Agent, in the period; a period
// without one (null) falls back to the Agent's cap. An issue with neither
// has no row.
export const issueTokenCaps = pgTable(
  "issue_token_caps",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The issue's number on its Floor's repository. */
    issue: integer("issue").notNull(),
    dailyTokenCap: bigint("daily_token_cap", { mode: "number" }),
    monthlyTokenCap: bigint("monthly_token_cap", { mode: "number" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.issue] }),
    check("issue_token_caps_issue", sql`${table.issue} > 0`),
    check(
      "issue_token_caps_caps",
      sql`(${table.dailyTokenCap} IS NULL OR ${table.dailyTokenCap} > 0) AND (${table.monthlyTokenCap} IS NULL OR ${table.monthlyTokenCap} > 0) AND (${table.dailyTokenCap} IS NOT NULL OR ${table.monthlyTokenCap} IS NOT NULL)`,
    ),
  ],
);

// Issues held by the Headroom Check (Capacity and forecasts PRD, FR-233,
// FR-234): each waits in the work queue until its Token Caps can probably
// finish it, with one Notice telling the Owner. A row goes as its issue
// starts.
export const headroomWaits = pgTable(
  "headroom_waits",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    since: timestamp("since", { withTimezone: true }).notNull(),
    /** What it lacks, as `@ai-office/shared`'s `headroomWaitSchema` has it. */
    wait: jsonb("wait").notNull(),
    /** The Notice that tells the Owner; null until it is raised. */
    noticeId: text("notice_id"),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.issue] }),
    check("headroom_waits_issue", sql`${table.issue} > 0`),
  ],
);

// The Owner's "Start anyway" (Capacity and forecasts PRD, FR-234, FR-238):
// past the Headroom Check once, for an issue; past Work Hours, for an issue
// or a Batch, until it ends.
export const startAnyway = pgTable(
  "start_anyway",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** `headroom` or `work_hours`. */
    past: text("past").notNull(),
    /** The issue it is for, or else the Batch. */
    issue: integer("issue"),
    batchId: bigint("batch_id", { mode: "number" }).references(
      (): AnyPgColumn => batches.id,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "start_anyway_past",
      sql`${table.past} IN ('headroom', 'work_hours')`,
    ),
    check(
      "start_anyway_subject",
      sql`(${table.issue} IS NULL) <> (${table.batchId} IS NULL) AND (${table.issue} IS NULL OR ${table.issue} > 0) AND (${table.past} = 'work_hours' OR ${table.issue} IS NOT NULL)`,
    ),
    unique("start_anyway_once")
      .on(table.floorId, table.past, table.issue, table.batchId)
      .nullsNotDistinct(),
  ],
);

// Spend Caps (Capacity and forecasts PRD, FR-244 to FR-248): limits in
// money on AI Accounts billed by use, for the Office (`floor_id` null) and
// per Floor, by day and by month in the Office's time zone. Kept in US
// dollars at the rate of the day it was set, so a later rate does not move
// it; the amount and currency the Owner gave are kept to be shown.
export const spendCaps = pgTable(
  "spend_caps",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    /** The Floor it is for; null for the Office. */
    floorId: text("floor_id").references(() => floors.id),
    /** `daily` or `monthly`. */
    period: text("period").notNull(),
    limitUsd: doublePrecision("limit_usd").notNull(),
    /** As the Owner gave it, and in which currency. */
    amount: doublePrecision("amount").notNull(),
    currency: text("currency").notNull(),
    setAt: timestamp("set_at", { withTimezone: true }).notNull(),
    /** The period, by its start, the Owner was last warned at 80% in. */
    warnedPeriod: timestamp("warned_period", { withTimezone: true }),
    /** The period, by its start, it was last reached in, and its Notice. */
    reachedPeriod: timestamp("reached_period", { withTimezone: true }),
    noticeId: text("notice_id"),
  },
  (table) => [
    unique("spend_caps_one").on(table.floorId, table.period).nullsNotDistinct(),
    check("spend_caps_period", sql`${table.period} IN ('daily', 'monthly')`),
    check(
      "spend_caps_amounts",
      sql`${table.limitUsd} > 0 AND ${table.amount} > 0`,
    ),
  ],
);

// Agents paused at a Spend Cap (FR-246): the AI Gateway refused a call no
// subscription could serve. No work starts for one until its cap is raised
// or, once the Owner chose to resume then, its period is over.
export const spendCapPauses = pgTable(
  "spend_cap_pauses",
  {
    agentId: text("agent_id")
      .primaryKey()
      .references(() => agents.id, { onDelete: "cascade" }),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The Floor whose cap it is; null for the Office's. */
    capFloorId: text("cap_floor_id").references(() => floors.id),
    period: text("period").notNull(),
    issue: integer("issue"),
    pausedAt: timestamp("paused_at", { withTimezone: true }).notNull(),
    /** When it resumes by itself; null until the Owner chooses. */
    resumeAt: timestamp("resume_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "spend_cap_pauses_period",
      sql`${table.period} IN ('daily', 'monthly')`,
    ),
  ],
);

// Floors where the Owner stopped everything from the Meeting Room: no
// work starts there, and what was running went back in the queue, until
// the Owner continues. One row per stopped Floor, so a stop outlasts a
// restart.
export const floorStops = pgTable("floor_stops", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id, { onDelete: "cascade" }),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }).notNull(),
});

// Agents paused at a Token Cap (PRD FR-33, §5 scenario 5): the AI Gateway
// refuses a paused Agent's calls and no new work starts for it, until the
// Owner raises the cap or the pause's resume time comes ("resume
// tomorrow"). One row per paused Agent, naming the cap it reached.
export const agentCapPauses = pgTable(
  "agent_cap_pauses",
  {
    agentId: text("agent_id")
      .primaryKey()
      .references(() => agents.id, { onDelete: "cascade" }),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The issue it was working, when its calls named one. */
    issue: integer("issue"),
    /** `daily` or `monthly`. */
    period: text("period").notNull(),
    /** Where the cap is set: `office`, `floor`, `agent` or `issue`. */
    level: text("level").notNull(),
    cap: bigint("cap", { mode: "number" }).notNull(),
    /** Tokens counted against it when it was reached. */
    used: bigint("used", { mode: "number" }).notNull(),
    /** The action Notice offering to raise the cap or resume. */
    noticeId: text("notice_id"),
    pausedAt: timestamp("paused_at", { withTimezone: true }).notNull(),
    /** When it resumes by itself; null until the Owner chooses. */
    resumeAt: timestamp("resume_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "agent_cap_pauses_period",
      sql`${table.period} IN ('daily', 'monthly')`,
    ),
    check(
      "agent_cap_pauses_level",
      sql`${table.level} IN ('office', 'floor', 'agent', 'issue')`,
    ),
    check(
      "agent_cap_pauses_issue",
      sql`${table.issue} IS NULL OR ${table.issue} > 0`,
    ),
  ],
);

// The Review Loop (PRD FR-27, FR-28): each required reviewer's verdict in
// each round of an issue's pull request, as it was posted. The loop counts
// rounds from them, gives the coder the blocking comments, and links each
// round when the Round Cap is reached. They outlast a removed Agent.
export const reviewVerdicts = pgTable(
  "review_verdicts",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    pullRequest: integer("pull_request").notNull(),
    /** The round of the Review Loop, from 1. */
    round: integer("round").notNull(),
    /** The reviewer Agent. */
    agentId: text("agent_id").notNull(),
    /** The pull request's head commit it reviewed. */
    headSha: text("head_sha").notNull(),
    /** `approve` or `changes_requested`. */
    verdict: text("verdict").notNull(),
    summary: text("summary").notNull(),
    /** Its comments, as `{ severity, path, line, body }`. */
    comments: jsonb("comments")
      .notNull()
      .default(sql`'[]'`),
    /** The review on GitHub. */
    reviewUrl: text("review_url").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("review_verdicts_one_per_round").on(
      table.floorId,
      table.issue,
      table.round,
      table.agentId,
    ),
    check(
      "review_verdicts_verdict",
      sql`${table.verdict} IN ('approve', 'changes_requested')`,
    ),
    check(
      "review_verdicts_numbers",
      sql`${table.issue} > 0 AND ${table.pullRequest} > 0 AND ${table.round} > 0`,
    ),
  ],
);

/**
 * Each round of QA on an issue's pull request (PRD FR-28): the QA Agent's
 * result, one per round, kept so QA's Round Cap and the overall cap per
 * pull request count across restarts.
 */
export const qaReports = pgTable(
  "qa_reports",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    pullRequest: integer("pull_request").notNull(),
    /** The round of QA, from 1. */
    round: integer("round").notNull(),
    /** The QA Agent. */
    agentId: text("agent_id").notNull(),
    /** The pull request's head commit it checked, with any tests it added. */
    headSha: text("head_sha").notNull(),
    /** `pass` or `fail`. */
    result: text("result").notNull(),
    summary: text("summary").notNull(),
    /** The steps that reproduce a failure; empty for a pass. */
    steps: text("steps").notNull(),
    /** Its comment on the pull request. */
    commentUrl: text("comment_url").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("qa_reports_one_per_round").on(
      table.floorId,
      table.issue,
      table.round,
    ),
    check("qa_reports_result", sql`${table.result} IN ('pass', 'fail')`),
    check(
      "qa_reports_numbers",
      sql`${table.issue} > 0 AND ${table.pullRequest} > 0 AND ${table.round} > 0`,
    ),
  ],
);

/** Raw bytes, as Postgres `bytea`. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

// Visual Evidence (Seeing the change PRD, FR-250 to FR-256): how QA's
// latest round captured the screens an issue's pull request changes. The
// next round replaces it. Its images are in `visual_evidence_images`.
// Kept for its own retention period (`retention_visual_evidence_days`).
export const visualEvidence = pgTable(
  "visual_evidence",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    pullRequest: integer("pull_request").notNull(),
    /** `captured`, `no_screens` or `failed`. */
    outcome: text("outcome").notNull(),
    /** Why there are no screenshots; empty when there are. */
    reason: text("reason").notNull(),
    /** The pull request's head when they were taken. */
    headSha: text("head_sha").notNull(),
    /** The screens that could not be captured, as `{ screen, reason }`. */
    problems: jsonb("problems").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("visual_evidence_one_per_issue").on(table.floorId, table.issue),
    index("visual_evidence_pull_request_idx").on(
      table.floorId,
      table.pullRequest,
    ),
    index("visual_evidence_created_at_idx").on(table.createdAt),
    check(
      "visual_evidence_outcome",
      sql`${table.outcome} IN ('captured', 'no_screens', 'failed')`,
    ),
    check(
      "visual_evidence_numbers",
      sql`${table.issue} > 0 AND ${table.pullRequest} > 0`,
    ),
  ],
);

/** Each screenshot, checked by content before it is kept (FR-254). */
export const visualEvidenceImages = pgTable(
  "visual_evidence_images",
  {
    id: text("id").primaryKey(),
    evidenceId: bigint("evidence_id", { mode: "number" })
      .notNull()
      .references(() => visualEvidence.id, { onDelete: "cascade" }),
    /** Its place in the round's order. */
    position: integer("position").notNull(),
    screen: text("screen").notNull(),
    /** `before` or `after`. */
    side: text("side").notNull(),
    /** 1280 or 390, in CSS pixels. */
    width: integer("width").notNull(),
    /** The commit it shows. */
    sha: text("sha").notNull(),
    /** The pull request's head when it was taken. */
    headSha: text("head_sha").notNull(),
    /** `qa` or `designer`. */
    takenBy: text("taken_by").notNull(),
    mediaType: text("media_type").notNull(),
    content: bytea("content").notNull(),
  },
  (table) => [
    uniqueIndex("visual_evidence_images_one_each").on(
      table.evidenceId,
      table.screen,
      table.side,
      table.width,
    ),
    check(
      "visual_evidence_images_side",
      sql`${table.side} IN ('before', 'after')`,
    ),
    check("visual_evidence_images_width", sql`${table.width} IN (1280, 390)`),
    check(
      "visual_evidence_images_taken_by",
      sql`${table.takenBy} IN ('qa', 'designer')`,
    ),
    check(
      "visual_evidence_images_media_type",
      sql`${table.mediaType} IN ('image/png', 'image/jpeg', 'image/webp')`,
    ),
    check(
      "visual_evidence_images_size",
      sql`octet_length(${table.content}) BETWEEN 1 AND 4194304`,
    ),
  ],
);

// Previews (Seeing the change PRD, FR-257 to FR-266; ADR 0025): each pull
// request's latest one. Its container goes when it stops; this says what
// happened to it, and which commit the Owner last opened.
export const previews = pgTable(
  "previews",
  {
    /** Its host name under the preview domain, and its container's. */
    id: text("id").notNull().unique(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    pullRequest: integer("pull_request").notNull(),
    /** `starting`, `running`, `failed` or `stopped`. */
    state: text("state").notNull(),
    /** The commit it runs. */
    headSha: text("head_sha").notNull(),
    /** Why it failed or stopped; empty while it is live. */
    reason: text("reason").notNull().default(""),
    /** Its recent output, redacted. */
    output: text("output").notNull().default(""),
    /** The commit the Owner last opened, in this Preview or one before. */
    openedSha: text("opened_sha"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.pullRequest] }),
    check(
      "previews_state",
      sql`${table.state} IN ('starting', 'running', 'failed', 'stopped')`,
    ),
    check("previews_pull_request", sql`${table.pullRequest} > 0`),
  ],
);

/**
 * Each round of a designer's review of an issue's pull request (PRD FR-10,
 * FR-18): what it found in the screenshots it took, one per round, kept so
 * the designer's Round Cap counts across restarts and the coder can take
 * its findings.
 */
export const designReviews = pgTable(
  "design_reviews",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    pullRequest: integer("pull_request").notNull(),
    /** The round of design review, from 1. */
    round: integer("round").notNull(),
    /** The designer Agent. */
    agentId: text("agent_id").notNull(),
    /** The pull request's head commit it reviewed, with any changes it made. */
    headSha: text("head_sha").notNull(),
    /** `pass` or `changes`. */
    result: text("result").notNull(),
    summary: text("summary").notNull(),
    /** What it asks the coder to change; empty for a pass. */
    findings: text("findings").notNull(),
    /** Its comment on the pull request. */
    commentUrl: text("comment_url").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("design_reviews_one_per_round").on(
      table.floorId,
      table.issue,
      table.round,
    ),
    check("design_reviews_result", sql`${table.result} IN ('pass', 'changes')`),
    check(
      "design_reviews_numbers",
      sql`${table.issue} > 0 AND ${table.pullRequest} > 0 AND ${table.round} > 0`,
    ),
  ],
);

// Handoffs (PRD FR-26): the short structured summary an issue carries to
// its next stage (what changed, what to check, known risks), never a
// transcript. The Agents at that stage read the latest one.
export const handoffs = pgTable(
  "handoffs",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    /** The stage it hands the issue to, such as `needs-review`. */
    stage: text("stage").notNull(),
    /** The Agent handing it on. */
    fromAgentId: text("from_agent_id").notNull(),
    changed: text("changed").notNull(),
    toCheck: text("to_check").notNull(),
    risks: text("risks").notNull(),
    /**
     * The reviewers' Handoff back to the coder makes its next round a
     * Premise Round (Proofs, Plan Checks and Sweeps PRD, FR-160).
     */
    premiseRound: boolean("premise_round").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("handoffs_issue_idx").on(
      table.floorId,
      table.issue,
      table.stage,
      table.createdAt,
    ),
    check(
      "handoffs_stage",
      sql`${table.stage} IN ('needs-work', 'needs-review', 'needs-qa', 'needs-docs', 'ready-to-merge', 'needs-human')`,
    ),
    check("handoffs_issue", sql`${table.issue} > 0`),
  ],
);

// The office Skill library (PRD §6.14, FR-71, FR-72, FR-76): Skills in the
// Agent Skills format, added by upload, by import from a Git repository or
// in the editor, or brought by a built-in Floor Template (FR-99) as a
// Floor was added from it. `files` holds the whole folder as `{ path, content }`, text
// only, with `SKILL.md` among them; `name` and `description` are read from
// its frontmatter. Skills are instructions that reach models, so an
// imported one starts disabled, and can be enabled only once the Owner has
// reviewed its full contents: `reviewed_at` is set by that review (or when
// the Owner writes a Skill in the editor). `digest` is the SHA-256 of
// `files`, which a review names, so a review covers exactly what was read.
export const skills = pgTable(
  "skills",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().unique(),
    description: text("description").notNull(),
    /** `upload`, `git`, `editor` or `template`. */
    source: text("source").notNull(),
    // For a Skill imported from Git: the repository, the branch or tag
    // asked for (null for the default), the commit read and the folder.
    gitUrl: text("git_url"),
    gitRef: text("git_ref"),
    gitCommit: text("git_commit"),
    gitPath: text("git_path"),
    files: jsonb("files").notNull(),
    digest: text("digest").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    /** The number of the version it holds now, from 1 (FR-316). */
    version: integer("version").notNull().default(1),
    /** How that version was made, as `skill_versions.change`. */
    versionChange: text("version_change").notNull().default("added"),
    versionAt: timestamp("version_at", { withTimezone: true }).notNull(),
    /** Who made it, as `config.changed` names them; null when not known. */
    versionBy: jsonb("version_by"),
    /**
     * For a Skill imported from Git, the SHA-256 of the files as last read
     * from there: `digest` differs once the Owner edits it. Null when it is
     * not known.
     */
    importedDigest: text("imported_digest"),
  },
  (table) => [
    check(
      "skills_version_change",
      sql`${table.versionChange} IN ('added', 'edited', 'updated', 'restored', 'configured')`,
    ),
    check(
      "skills_source",
      sql`${table.source} IN ('upload', 'git', 'editor', 'template')`,
    ),
    // Only a reviewed Skill can be enabled (FR-76).
    check(
      "skills_enabled_reviewed",
      sql`NOT ${table.enabled} OR ${table.reviewedAt} IS NOT NULL`,
    ),
    check(
      "skills_git_origin",
      sql`(${table.source} = 'git') = (${table.gitUrl} IS NOT NULL AND ${table.gitCommit} IS NOT NULL AND ${table.gitPath} IS NOT NULL)`,
    ),
    check("skills_digest", sql`${table.digest} ~ '^[0-9a-f]{64}$'`),
  ],
);

// Each library Skill's past versions (Skill history PRD, FR-316): the files
// and details it had before an edit, an update from its source, going back
// to an earlier version, or a configuration import. The 20 newest of each
// Skill are kept, and go with it. The version it holds now is in `skills`.
export const skillVersions = pgTable(
  "skill_versions",
  {
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    source: text("source").notNull(),
    gitUrl: text("git_url"),
    gitRef: text("git_ref"),
    gitCommit: text("git_commit"),
    gitPath: text("git_path"),
    files: jsonb("files").notNull(),
    digest: text("digest").notNull(),
    importedDigest: text("imported_digest"),
    /** When the Owner reviewed it; null if they never did. */
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    /** `added`, `edited`, `updated`, `restored` or `configured`. */
    versionChange: text("version_change").notNull(),
    versionAt: timestamp("version_at", { withTimezone: true }).notNull(),
    versionBy: jsonb("version_by"),
  },
  (table) => [
    primaryKey({ columns: [table.skillId, table.version] }),
    check(
      "skill_versions_change",
      sql`${table.versionChange} IN ('added', 'edited', 'updated', 'restored', 'configured')`,
    ),
  ],
);

// What the source of each Skill imported from Git held when it was last
// read (FR-319), which is compared with the Skill to say whether there is
// an update. These files reach no Agent. `error` is why the last check
// failed (FR-322), leaving what was read before; null when it did not.
export const skillSourceChecks = pgTable("skill_source_checks", {
  skillId: text("skill_id")
    .primaryKey()
    .references(() => skills.id, { onDelete: "cascade" }),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
  error: text("error"),
  // Null until the source has been read once.
  gitCommit: text("git_commit"),
  digest: text("digest"),
  files: jsonb("files"),
});

// The Owner's own Floor Templates (PRD FR-101): duplicated from another
// template, saved from a Floor's set-up, or imported from a file or a Git
// repository. The built-in templates are files under `templates/`, never
// rows. `files` holds the template's whole folder as `{ path, content }`
// (`template.yaml`, `roles/<role>.md`, `skills/<skill>/…`), the template
// holding its own copy of its Roles and Skills; `name` is read from its
// manifest, unique whatever its case. Role instructions and Skills reach
// models, so an imported template waits for the Owner's review before a
// Floor can be added from it: `reviewed_at` is set by that review, or when
// the Owner makes the template. `digest` is the SHA-256 of `files`, which
// a review names.
export const floorTemplates = pgTable(
  "floor_templates",
  {
    /** A slug from its name, such as `garden-centre`; never a built-in's. */
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** `duplicate`, `floor`, `file` or `git`. */
    source: text("source").notNull(),
    // For a template imported from Git: the repository, the branch or tag
    // asked for (null for the default), the commit read and the folder.
    gitUrl: text("git_url"),
    gitRef: text("git_ref"),
    gitCommit: text("git_commit"),
    gitPath: text("git_path"),
    files: jsonb("files").notNull(),
    digest: text("digest").notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("floor_templates_name_unique").on(sql`lower(${table.name})`),
    check(
      "floor_templates_id",
      sql`${table.id} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(${table.id}) <= 40`,
    ),
    check(
      "floor_templates_source",
      sql`${table.source} IN ('duplicate', 'floor', 'file', 'git')`,
    ),
    check(
      "floor_templates_git_origin",
      sql`(${table.source} = 'git') = (${table.gitUrl} IS NOT NULL AND ${table.gitCommit} IS NOT NULL AND ${table.gitPath} IS NOT NULL)`,
    ),
    check("floor_templates_digest", sql`${table.digest} ~ '^[0-9a-f]{64}$'`),
  ],
);

// The Manager chat (PRD FR-24): each Floor's conversation between the Owner
// and its Manager, oldest first by `id`. `kind` says who wrote a message
// and how: the Owner (`owner`); the Manager in plain code, saying what a
// command was understood as (`command`, with the command) or why one was
// refused (`hint`); or the Manager's Model (`reply`), or why it did not
// answer (`error`). Each of the Manager's messages answers one of the
// Owner's (`reply_to`), and names the Manager and, from its Model, the
// Model.
export const managerChatMessages = pgTable(
  "manager_chat_messages",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** `owner`, `command`, `hint`, `reply`, `error` or `report`. */
    kind: text("kind").notNull(),
    text: text("text").notNull(),
    /** What a `command` message understood, as `ManagerCommand`. */
    command: jsonb("command"),
    /** The Owner's message the Manager answers; none for a daily report. */
    replyTo: bigint("reply_to", { mode: "number" }).references(
      (): AnyPgColumn => managerChatMessages.id,
    ),
    /** The Manager who answered. */
    agentId: text("agent_id"),
    /** The Model that answered (or was asked). */
    model: text("model"),
    /**
     * The Skill it ran, as `ManagerChatSkill` (FR-74): on the Owner's
     * `/name` message, or on a reply whose Skill the Manager chose.
     */
    skill: jsonb("skill"),
    /** That Skill's instructions as they were loaded, redacted. */
    skillInstructions: text("skill_instructions"),
    /** The Grilling Session it belongs to (FR-77), if any. */
    grillingSessionId: bigint("grilling_session_id", {
      mode: "number",
    }).references((): AnyPgColumn => grillingSessions.id),
    /** The round of that session whose questions it asks, if any. */
    grillingRound: integer("grilling_round"),
    /**
     * What a `summary` replaced, as `ManagerChatCompaction` (FR-87): who
     * compacted the conversation, and up to which message.
     */
    compaction: jsonb("compaction"),
    /**
     * The tools the Manager's session used for a `reply`, as
     * `ManagerChatToolUse`s (FR-24): files read, searches, fetches.
     */
    tools: jsonb("tools").notNull().default([]),
    /**
     * What it is about, as `MessageAbout`, as the plain code that wrote it
     * says, for its Next Steps (Manager Screen PRD, FR-492).
     */
    about: jsonb("about"),
    /**
     * Where the Owner sent it from, when not from AI Office (ADR 0042):
     * `telegram` or `phone`.
     */
    via: text("via"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "manager_chat_messages_via",
      sql`${table.via} IS NULL OR (${table.via} IN ('telegram', 'phone') AND ${table.kind} = 'owner')`,
    ),
    index("manager_chat_messages_floor_idx").on(table.floorId, table.id),
    index("manager_chat_messages_grilling_idx").on(
      table.grillingSessionId,
      table.id,
    ),
    check(
      "manager_chat_messages_kind",
      sql`${table.kind} IN ('owner', 'command', 'hint', 'reply', 'error', 'report', 'grilling', 'clear', 'summary', 'plan', 'progress')`,
    ),
    // Only a message of a session asks one of its rounds.
    check(
      "manager_chat_messages_grilling_round",
      sql`${table.grillingRound} IS NULL OR (${table.grillingSessionId} IS NOT NULL AND ${table.grillingRound} > 0)`,
    ),
    // The Owner's messages answer nothing; every one of the Manager's
    // answers one, but for a status report or a summary it writes of its
    // own accord (the daily report; compacting at the Context Usage
    // threshold), and only a command message has a command.
    check(
      "manager_chat_messages_reply_to",
      sql`${table.kind} IN ('report', 'summary') OR (${table.kind} = 'owner') = (${table.replyTo} IS NULL)`,
    ),
    check(
      "manager_chat_messages_compaction",
      sql`(${table.kind} = 'summary') = (${table.compaction} IS NOT NULL)`,
    ),
    check(
      "manager_chat_messages_agent",
      sql`(${table.kind} = 'owner') = (${table.agentId} IS NULL)`,
    ),
    check(
      "manager_chat_messages_command",
      sql`(${table.kind} = 'command') = (${table.command} IS NOT NULL)`,
    ),
    // A Skill is run by the Owner's message or chosen in a reply, and is
    // kept with the instructions it loaded.
    check(
      "manager_chat_messages_skill",
      sql`${table.skill} IS NULL OR ${table.kind} IN ('owner', 'reply')`,
    ),
    check(
      "manager_chat_messages_skill_instructions",
      sql`(${table.skill} IS NULL) = (${table.skillInstructions} IS NULL)`,
    ),
  ],
);

// The files and images the Owner attaches to Manager chat messages (PRD
// FR-24): a screenshot, a log. Each is uploaded first, unsent
// (`message_id` null), and kept with the message that sends it; one never
// sent is deleted within a day. Images are at most 5 MiB, text files 1 MiB.
export const managerChatAttachments = pgTable(
  "manager_chat_attachments",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The Owner's message that sent it; null until one does. */
    messageId: bigint("message_id", { mode: "number" }).references(
      (): AnyPgColumn => managerChatMessages.id,
      { onDelete: "cascade" },
    ),
    name: text("name").notNull(),
    /** One of `chatAttachmentMediaTypes`. */
    mediaType: text("media_type").notNull(),
    size: integer("size").notNull(),
    content: bytea("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("manager_chat_attachments_message_idx").on(table.messageId),
    index("manager_chat_attachments_unsent_idx")
      .on(table.createdAt)
      .where(sql`${table.messageId} IS NULL`),
    check(
      "manager_chat_attachments_size",
      sql`${table.size} >= 0 AND ${table.size} <= 5242880`,
    ),
  ],
);

// Each Manager chat conversation's agent session (PRD FR-24, ADR 0004):
// the Manager answers in a continuing, read-only session of its agent tool
// (Claude Code or Codex), resumed turn to turn, and after a restart, by the
// tool's own session id. A conversation is the chat since its latest
// clear or compaction (`conversation`, as the chat names its calls).
export const managerChatSessions = pgTable(
  "manager_chat_sessions",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The conversation, such as `manager-chat:web-shop:41`. */
    conversation: text("conversation").notNull(),
    /** `Claude Code` or `Codex`. */
    tool: text("tool").notNull(),
    /** The agent tool's own session id, which it resumes. */
    toolSessionId: text("tool_session_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.floorId, table.conversation] })],
);

// Direct chats: the Owner's one-to-one conversations with each of a Floor's
// Agents (`chat` is `agent:<id>`, with its Floor and Agent), and with the
// AI itself in the Terminal (`chat` is `terminal`, with neither), oldest
// first by `id`. `kind` says who wrote a message: the Owner (`owner`), a
// Model (`reply`, naming it), why one did not answer (`error`), or where
// the Owner cleared the conversation (`clear`). Each reply or error
// answers one of the Owner's messages (`reply_to`). An Agent's chat goes
// with its Floor.
export const directChatMessages = pgTable(
  "direct_chat_messages",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    chat: text("chat").notNull(),
    floorId: text("floor_id").references(() => floors.id, {
      onDelete: "cascade",
    }),
    agentId: text("agent_id"),
    kind: text("kind").notNull(),
    text: text("text").notNull(),
    replyTo: bigint("reply_to", { mode: "number" }).references(
      (): AnyPgColumn => directChatMessages.id,
      { onDelete: "cascade" },
    ),
    /** The Model that answered (or was asked). */
    model: text("model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("direct_chat_messages_chat_idx").on(table.chat, table.id),
    index("direct_chat_messages_floor_idx").on(table.floorId),
    check(
      "direct_chat_messages_kind",
      sql`${table.kind} IN ('owner', 'reply', 'error', 'clear')`,
    ),
    check(
      "direct_chat_messages_reply_to",
      sql`(${table.kind} IN ('owner', 'clear')) = (${table.replyTo} IS NULL)`,
    ),
    check(
      "direct_chat_messages_agent",
      sql`(${table.chat} = 'terminal' AND ${table.floorId} IS NULL AND ${table.agentId} IS NULL) OR (${table.chat} = 'agent:' || ${table.agentId} AND ${table.floorId} IS NOT NULL)`,
    ),
  ],
);

// Each Floor's Grilling Sessions (PRD FR-77, FR-78, FR-79, FR-80, FR-82):
// the Manager interviews the Owner in rounds of numbered questions until
// no open questions remain and the Owner confirms, finding facts itself in
// a read-only sandbox, and keeping the Floor's documents current on a
// branch. `questions`, `decisions`, `terms`, `facts`, `outline`, `adrs`
// and `processes` hold the session's structured data, as
// `@ai-office/shared`'s `grillingQuestionSchema` and the rest have it, so
// a compacted chat can be given them back word for word (FR-88);
// `documents` is where they stand on GitHub (`grillingDocumentsSchema`),
// null until first written; `issues` the issues drafted from them and the
// issues filed (FR-81, `grillingIssuesSchema`), null until drafted.
// `skill` is the built-in Skill that started it (`/grilling`,
// `/grill-with-docs`, `/wayfinder`, `/to-tickets` or `/to-spec`, FR-83b; or
// `/guidelines`, Guidelines, Specs and Hooks PRD FR-109), `sources` the
// documents `/to-tickets` read into it (`grillingSourceSchema`), and
// `guidelines` the Guidelines `/guidelines` settled
// (`grillingGuidelineSchema`). `spec` is a `/spec` session's phase, its
// drafts and the documents the Owner approved (FR-113, `grillingSpecSchema`),
// null for every other session. A Floor runs at most one session at a time;
// the rest are paused or ended, and every one is kept.
export const grillingSessions = pgTable(
  "grilling_sessions",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** What `/grilling` was given; empty for nothing. */
    topic: text("topic").notNull(),
    /** The built-in Skill that started it, such as `grilling` or `wayfinder`. */
    skill: text("skill").notNull().default("grilling"),
    /** `active`, `paused` or `ended`. */
    status: text("status").notNull(),
    /** The latest round asked; 0 before the first. */
    round: integer("round").notNull(),
    /** No open questions remain, and the Owner is asked to confirm. */
    awaitingConfirmation: boolean("awaiting_confirmation").notNull(),
    questions: jsonb("questions").notNull(),
    decisions: jsonb("decisions").notNull(),
    terms: jsonb("terms").notNull(),
    facts: jsonb("facts").notNull().default([]),
    outline: jsonb("outline").notNull().default([]),
    adrs: jsonb("adrs").notNull().default([]),
    processes: jsonb("processes").notNull().default([]),
    documents: jsonb("documents"),
    issues: jsonb("issues"),
    sources: jsonb("sources").notNull().default([]),
    guidelines: jsonb("guidelines").notNull().default([]),
    spec: jsonb("spec"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    index("grilling_sessions_floor_idx").on(table.floorId, table.id),
    uniqueIndex("grilling_sessions_one_active")
      .on(table.floorId)
      .where(sql`${table.status} = 'active'`),
    check(
      "grilling_sessions_status",
      sql`${table.status} IN ('active', 'paused', 'ended')`,
    ),
    check("grilling_sessions_round", sql`${table.round} >= 0`),
    check(
      "grilling_sessions_skill",
      sql`${table.skill} IN ('grilling', 'grill-with-docs', 'wayfinder', 'to-tickets', 'to-spec', 'guidelines', 'spec')`,
    ),
    check(
      "grilling_sessions_paused",
      sql`(${table.status} = 'paused') = (${table.pausedAt} IS NOT NULL)`,
    ),
    check(
      "grilling_sessions_ended",
      sql`(${table.status} = 'ended') = (${table.endedAt} IS NOT NULL)`,
    ),
  ],
);

// The Manager's triage of each issue (PRD FR-23): before work starts on a
// picked-up issue, whether it is clear enough to work, and its priority.
// An unclear issue waits for the Owner, with an action Notice, until its
// text changes (`fingerprint`) or the Owner has it worked as it is. One row
// per issue, its latest triage.
export const issueTriage = pgTable(
  "issue_triage",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The issue's number on its Floor's repository. */
    issue: integer("issue").notNull(),
    /**
     * `clear` (it may be worked), `waiting` (for the Owner's answer),
     * `routing` (clear, waiting for the Owner to choose its work Role) or
     * `flagged` (it looks like a duplicate, or already fixed, and waits for
     * the Owner: Duplicate check PRD, FR-312).
     */
    status: text("status").notNull(),
    /** `high`, `normal` or `low`. */
    priority: text("priority").notNull(),
    /**
     * Who judged: `model` (the Manager's), `decision_model` (Jev), `rules`
     * or `owner`.
     */
    judgedBy: text("judged_by").notNull(),
    /** The Manager whose triage it was. */
    agentId: text("agent_id"),
    /** A SHA-256 of the issue's title and body as they were judged. */
    fingerprint: text("fingerprint").notNull(),
    /** The action Notice asking the Owner, while it waits. */
    noticeId: text("notice_id"),
    /**
     * The work Role chosen to work it (ADR 0003), a library Role's id; null
     * until one is, and on a Floor with no work Agents.
     */
    role: text("role"),
    /** The work Roles the Owner is asked to choose from, while `routing`. */
    candidates: jsonb("candidates").notNull().default([]),
    /**
     * Its Size (Scorecards PRD, FR-132): `small`, `medium` or `large`; null
     * for a triage from before Sizes.
     */
    size: text("size"),
    triagedAt: timestamp("triaged_at", { withTimezone: true }).notNull(),
    /**
     * The Owner's answers to triage's questions, each an Owner Comment
     * (Steering work in flight PRD, FR-183), oldest first: `{ commentId,
     * text, createdAt }`, the text after `@ai-office`, redacted. Triage
     * reads them with the issue.
     */
    answers: jsonb("answers").notNull().default([]),
    /**
     * What it repeats, or what fixed it, while `flagged` (Duplicate check
     * PRD, FR-312): `{ kind, ref, title, url, reason }`.
     */
    match: jsonb("match"),
    /**
     * What it asks the Owner while `waiting`, redacted, so they can answer
     * in AI Office (Manager Screen PRD, FR-482); null otherwise.
     */
    questions: jsonb("questions"),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.issue] }),
    check("issue_triage_issue", sql`${table.issue} > 0`),
    check(
      "issue_triage_size",
      sql`${table.size} IS NULL OR ${table.size} IN ('small', 'medium', 'large')`,
    ),
    check(
      "issue_triage_status",
      sql`${table.status} IN ('clear', 'waiting', 'routing', 'flagged')`,
    ),
    check(
      "issue_triage_priority",
      sql`${table.priority} IN ('high', 'normal', 'low')`,
    ),
    check(
      "issue_triage_judged_by",
      sql`${table.judgedBy} IN ('model', 'decision_model', 'rules', 'owner')`,
    ),
  ],
);

// The matches the Owner turned down (Duplicate check PRD, FR-313): "Not a
// duplicate" of another issue, kept under the lower number so it holds from
// both sides, or "Not fixed yet" by a pull request or commit. Such a pair is
// never flagged again.
export const dismissedMatches = pgTable(
  "dismissed_matches",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The issue's number; of two issues, the lower. */
    issue: integer("issue").notNull(),
    /** `issue`, `pull_request` or `commit`. */
    kind: text("kind").notNull(),
    /** The higher issue's number, the pull request's, or the commit's SHA. */
    ref: text("ref").notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.floorId, table.issue, table.kind, table.ref],
    }),
    check("dismissed_matches_issue", sql`${table.issue} > 0`),
    check(
      "dismissed_matches_kind",
      sql`${table.kind} IN ('issue', 'pull_request', 'commit')`,
    ),
  ],
);

// Owner Comments (Steering work in flight PRD, FR-182; ADR 0022): each one
// AI Office acted on, so it is acted on once, by its kind and id, whether a
// webhook delivery, intake's poll or both saw it. GitHub numbers comments,
// reviews and inline review comments apart, so the kind is part of the key.
export const ownerComments = pgTable(
  "owner_comments",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** `comment`, `review` or `review-comment`. */
    kind: text("kind").notNull(),
    /** GitHub's id for it: larger than an integer holds. */
    commentId: bigint("comment_id", { mode: "number" }).notNull(),
    /** The issue it steers. */
    issue: integer("issue").notNull(),
    handledAt: timestamp("handled_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.kind, table.commentId] }),
    check(
      "owner_comments_kind",
      sql`${table.kind} IN ('comment', 'review', 'review-comment')`,
    ),
    check("owner_comments_issue", sql`${table.issue} > 0`),
  ],
);

// Send-backs (Steering work in flight PRD, FR-184, FR-185, FR-189; ADR
// 0022): each time the Owner sent an issue in flight back to its coder,
// by an Owner Comment or from AI Office, with what they asked. It is
// `pending` while work running on the issue finishes its step, `applied`
// once the issue is at `needs-work` waiting for the coder, `taken` once
// the coder delivered a round with it, or `dropped` when the issue had
// left the pipeline, or become ready to merge, before it could be sent
// back. `round` is the Review Loop round that reviewed the coder's work
// on it: the Owner's round, which counts toward no Round Cap.
export const ownerSendBacks = pgTable(
  "owner_send_backs",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    /** `comment` (an Owner Comment) or `ai-office`. */
    source: text("source").notNull(),
    /** What the Owner asked, redacted. */
    text: text("text").notNull(),
    /** An inline review comment's file and line. */
    path: text("path"),
    line: integer("line"),
    /** The comment on GitHub it came from, if any. */
    url: text("url"),
    status: text("status").notNull(),
    /** Where the issue was when it was sent back. */
    fromStage: text("from_stage"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    /** The work Agent that delivered a round with it. */
    takenBy: text("taken_by"),
    takenAt: timestamp("taken_at", { withTimezone: true }),
    round: integer("round"),
  },
  (table) => [
    index("owner_send_backs_issue_idx").on(table.floorId, table.issue),
    check(
      "owner_send_backs_source",
      sql`${table.source} IN ('comment', 'ai-office')`,
    ),
    check(
      "owner_send_backs_status",
      sql`${table.status} IN ('pending', 'applied', 'taken', 'dropped')`,
    ),
    check(
      "owner_send_backs_counts",
      sql`${table.issue} > 0 AND (${table.line} IS NULL OR ${table.line} > 0) AND (${table.round} IS NULL OR ${table.round} > 0)`,
    ),
  ],
);

// When intake's poll last read each Floor's comments (FR-182): the next
// asks GitHub only for what was written since.
export const ownerCommentPolls = pgTable("owner_comment_polls", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id),
  polledAt: timestamp("polled_at", { withTimezone: true }).notNull(),
});

// The work Roles an issue's Batch's Plan gives it (PRD FR-25 (1), ADR
// 0003), such as a merchandiser then a copywriter, which take turns on its
// one branch before review: whose turn it is, and the files each Role's
// commits changed, so the Review Loop sends a fix to the Role whose
// changes its blocking comments concern. One record per issue.
export const issueWorkTurns = pgTable(
  "issue_work_turns",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The issue's number on its Floor's repository. */
    issue: integer("issue").notNull(),
    /** The Batch whose Plan gave the Roles. */
    batchId: bigint("batch_id", { mode: "number" }).references(
      () => batches.id,
    ),
    /** The work Roles (library Roles' ids), in the order they take turns. */
    roles: jsonb("roles").notNull(),
    /** The index in `roles` of the Role whose turn it is. */
    turn: integer("turn").notNull(),
    /** Whether the last Role has handed it to review: then turns are fixes. */
    reviewing: boolean("reviewing").notNull(),
    /** The files each Role's commits changed, by Role id. */
    files: jsonb("files").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.issue] }),
    check("issue_work_turns_issue", sql`${table.issue} > 0`),
    check(
      "issue_work_turns_turn",
      sql`${table.turn} >= 0 AND ${table.turn} < jsonb_array_length(${table.roles})`,
    ),
  ],
);

// The Manager's decision log (PRD FR-23): each decision its watchdog took
// about an issue's work (retry, reassign, relabel, pause or escalate),
// with what led to it. Each is also a comment on the issue and a
// `manager.decision` event. `key` names the condition it answered, such as
// one stalled run of a piece of work, so each is decided once, across
// restarts too.
export const managerDecisions = pgTable(
  "manager_decisions",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The issue's number on its Floor's repository. */
    issue: integer("issue").notNull(),
    /** The Manager that decided. */
    agentId: text("agent_id").notNull(),
    /** `retry`, `reassign`, `relabel`, `pause` or `escalate`. */
    action: text("action").notNull(),
    /** `stalled`, `failing` or `near_cap`. */
    trigger: text("trigger").notNull(),
    /** The stage of the work it concerns, such as `needs-work`. */
    stage: text("stage").notNull(),
    /** The Agent whose work it took away, or that it paused. */
    fromAgentId: text("from_agent_id"),
    /** The Agent it gave the work to. */
    toAgentId: text("to_agent_id"),
    /** The stage it moved the issue to, such as `needs-human`. */
    toStage: text("to_stage"),
    /** The condition it answered: decided once. */
    key: text("key").notNull(),
    /** Why, as the comment on the issue says it. */
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("manager_decisions_once").on(table.floorId, table.key),
    index("manager_decisions_issue_idx").on(table.floorId, table.issue),
    check("manager_decisions_issue", sql`${table.issue} > 0`),
    check(
      "manager_decisions_action",
      sql`${table.action} IN ('retry', 'reassign', 'relabel', 'pause', 'escalate')`,
    ),
    check(
      "manager_decisions_trigger",
      sql`${table.trigger} IN ('stalled', 'failing', 'near_cap')`,
    ),
  ],
);

// Which Skills each Floor's Roles are given (PRD FR-75): the Floor admin
// turns a Skill (by name, from the office library or the Floor's
// repository) on or off for one Role. A Skill is on for every Role until a
// row turns it off; a row is kept either way, so a Skill that leaves and
// comes back keeps its setting.
export const floorSkillToggles = pgTable(
  "floor_skill_toggles",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    skillName: text("skill_name").notNull(),
    /** A Role whose Agents work in sandboxes: `coder`, `qa`, `docs` or `designer`. */
    role: text("role").notNull(),
    enabled: boolean("enabled").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.skillName, table.role] }),
    check(
      "floor_skill_toggles_role",
      sql`${table.role} IN ('coder', 'qa', 'docs', 'designer')`,
    ),
    check(
      "floor_skill_toggles_skill_name",
      sql`${table.skillName} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(${table.skillName}) <= 64`,
    ),
  ],
);

// Each Floor's Status updates (PRD FR-23a): one row per Floor and day, the
// Owner's day (`YYYY-MM-DD`, in their profile's time zone). The first time
// the Owner opens a Floor on a day, AI Office gives the day's Status update
// unless the row is there; the key makes it once a day however many
// browsers ask at once. `message_id` is its message in the Manager chat.
// The hourly ones, given while a Floor's Agents work, are not kept here.
export const statusUpdates = pgTable(
  "status_updates",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    day: text("day").notNull(),
    /** `owner` (the Status update button) or `daily` (opening the Floor). */
    trigger: text("trigger").notNull(),
    givenAt: timestamp("given_at", { withTimezone: true }).notNull(),
    messageId: bigint("message_id", { mode: "number" }),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.day] }),
    check("status_updates_day", sql`${table.day} ~ '^\\d{4}-\\d{2}-\\d{2}$'`),
    check(
      "status_updates_trigger",
      sql`${table.trigger} IN ('owner', 'daily')`,
    ),
  ],
);

// The repository Skills the Owner has reviewed on each Floor (PRD FR-76,
// pen-test finding P1-10): a Skill in the Floor's repository
// (`.agents/skills/`, `.claude/skills/`) reaches an Agent or the Manager's
// chat only while its folder's files are exactly those the Owner read,
// by `digest` (the SHA-256 of its files, as an office Skill's). One row
// per folder: a later review replaces it.
export const repositorySkillReviews = pgTable(
  "repository_skill_reviews",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** Its folder from the repository's top, such as `.claude/skills/pdf`. */
    folder: text("folder").notNull(),
    digest: text("digest").notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.folder] }),
    check(
      "repository_skill_reviews_folder",
      sql`${table.folder} ~ '^\\.(agents|claude)/skills/[^/]+$' AND length(${table.folder}) <= 200`,
    ),
    check(
      "repository_skill_reviews_digest",
      sql`${table.digest} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

// The versions of a Floor's Guidelines the Owner approved (Guidelines,
// Specs and Hooks PRD, FR-103; ADR 0014): each Guideline (`name`, its file
// in `.agents/guidelines/` without `.md`) in each version (`content`, the
// whole file, by the SHA-256 of it, `content_hash`), and how the Owner
// approved it (`approval`): the last commit that changed it reached the
// default branch through a pull request the Owner merged (`owner_merge`),
// or the Owner pushed it (`owner_push`), or the Owner approved it in the
// Floor admin (`owner_admin`). A later read of an approved hash needs no
// new approval; Agents keep the newest approved version of a file whose
// version on the default branch is not approved. Rows are kept, so a file
// put back as it was approved is approved again.
export const approvedGuidelines = pgTable(
  "approved_guidelines",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    contentHash: text("content_hash").notNull(),
    content: text("content").notNull(),
    approval: text("approval").notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.floorId, table.name, table.contentHash],
    }),
    check(
      "approved_guidelines_name",
      sql`${table.name} ~ '^[a-z0-9-]+$' AND length(${table.name}) <= 255`,
    ),
    check(
      "approved_guidelines_content_hash",
      sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "approved_guidelines_content",
      sql`length(${table.content}) <= 12000`,
    ),
    check(
      "approved_guidelines_approval",
      sql`${table.approval} IN ('owner_merge', 'owner_push', 'owner_admin')`,
    ),
  ],
);

// The versions of a Floor's Guidelines that reached its default branch
// without the Owner's approval (FR-103; ADR 0014): `awaiting` the Owner's
// approval, which Agents do not get meanwhile, or `dismissed` by the Owner.
// `commit_sha` is the last commit that changed the file to it, as it was
// last checked: the same commit is not asked about again. Each is raised
// once, as an event and in the Floor's Notice.
export const guidelineChanges = pgTable(
  "guideline_changes",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    contentHash: text("content_hash").notNull(),
    content: text("content").notNull(),
    commitSha: text("commit_sha"),
    status: text("status").notNull().default("awaiting"),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [table.floorId, table.name, table.contentHash],
    }),
    check(
      "guideline_changes_name",
      sql`${table.name} ~ '^[a-z0-9-]+$' AND length(${table.name}) <= 255`,
    ),
    check(
      "guideline_changes_content_hash",
      sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check("guideline_changes_content", sql`length(${table.content}) <= 12000`),
    check(
      "guideline_changes_commit_sha",
      sql`${table.commitSha} IS NULL OR ${table.commitSha} ~ '^[0-9a-f]{40,64}$'`,
    ),
    check(
      "guideline_changes_status",
      sql`${table.status} IN ('awaiting', 'dismissed') AND (${table.status} = 'dismissed') = (${table.dismissedAt} IS NOT NULL)`,
    ),
  ],
);

// The Floors that were suggested `/guidelines` (Guidelines, Specs and Hooks
// PRD, FR-109): a Floor whose default branch had no Guidelines when they
// were read got one info Notice suggesting it, once, ever; the row is kept
// so it is never raised again.
export const guidelineSuggestions = pgTable("guideline_suggestions", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id),
  suggestedAt: timestamp("suggested_at", { withTimezone: true }).notNull(),
});

// The new or changed Guidelines Agents proposed (Guidelines, Specs and
// Hooks PRD, FR-110, FR-111): the coder, the docs Agent or QA (`agent_id`)
// ended its Handoff or QA report on an issue (`issue`) with one
// `<guideline name="…">` block, kept here redacted as the whole file
// (`content`, by its SHA-256, `content_hash`). It waits for the Owner
// (`proposed`), who opens it as a pull request (`opened`, with its number
// and address) or rejects it (`rejected`). No model decides one, and no
// Agent gets one: only the Owner's merge of its pull request approves it
// (ADR 0014). The same version of a Guideline waits once per Floor.
export const guidelineProposals = pgTable(
  "guideline_proposals",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    contentHash: text("content_hash").notNull(),
    content: text("content").notNull(),
    agentId: text("agent_id").notNull(),
    issue: integer("issue").notNull(),
    status: text("status").notNull().default("proposed"),
    /**
     * Whether the weekly run proposed it from Corrections (Learning from
     * corrections PRD, FR-226); `guideline_proposal_corrections` has them.
     */
    fromCorrections: boolean("from_corrections").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    pullRequest: integer("pull_request"),
    url: text("url"),
  },
  (table) => [
    index("guideline_proposals_floor").on(table.floorId, table.status),
    uniqueIndex("guideline_proposals_waiting")
      .on(table.floorId, table.name, table.contentHash)
      .where(sql`${table.status} = 'proposed'`),
    check(
      "guideline_proposals_name",
      sql`${table.name} ~ '^[a-z0-9-]+$' AND length(${table.name}) <= 255`,
    ),
    check(
      "guideline_proposals_content_hash",
      sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "guideline_proposals_content",
      sql`length(${table.content}) BETWEEN 1 AND 12000`,
    ),
    check("guideline_proposals_issue", sql`${table.issue} > 0`),
    check(
      "guideline_proposals_status",
      sql`${table.status} IN ('proposed', 'opened', 'rejected') AND (${table.status} = 'proposed') = (${table.decidedAt} IS NULL) AND (${table.status} = 'opened') = (${table.pullRequest} IS NOT NULL AND ${table.url} IS NOT NULL)`,
    ),
  ],
);

// Corrections (Learning from corrections PRD, FR-221, FR-222): what the
// Owner or a reviewer had to put right on an issue. `source` says which of
// the four it was, and `source_key` names it, so that one that arrives twice
// (a comment by webhook and by polling) is kept once. The text is redacted
// before it is kept, and one that looks like a credential never is. Each
// goes after 90 days, whatever the retention settings.
export const corrections = pgTable(
  "corrections",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    source: text("source").notNull(),
    author: text("author").notNull(),
    sourceKey: text("source_key").notNull(),
    /** The file it was on; null for none. */
    path: text("path"),
    text: text("text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("corrections_source_unique").on(table.floorId, table.sourceKey),
    index("corrections_floor").on(table.floorId, table.id),
    index("corrections_created").on(table.createdAt),
    check("corrections_issue", sql`${table.issue} > 0`),
    check(
      "corrections_source",
      sql`${table.source} IN ('send_back', 'owner_comment', 'plan_changes', 'review_comment') AND ${table.author} = CASE WHEN ${table.source} = 'review_comment' THEN 'reviewer' ELSE 'owner' END`,
    ),
    check("corrections_text", sql`length(${table.text}) BETWEEN 1 AND 4000`),
  ],
);

// The Corrections each Guideline the weekly run proposed cites (FR-228): a
// Correction cited by a proposal, whatever became of it, counts towards no
// later one (FR-229). They go as their Corrections do.
export const guidelineProposalCorrections = pgTable(
  "guideline_proposal_corrections",
  {
    proposalId: bigint("proposal_id", { mode: "number" })
      .notNull()
      .references(() => guidelineProposals.id, { onDelete: "cascade" }),
    correctionId: bigint("correction_id", { mode: "number" })
      .notNull()
      .references(() => corrections.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.proposalId, table.correctionId] }),
    index("guideline_proposal_corrections_correction").on(table.correctionId),
  ],
);

// Each weekly run over a Floor's Corrections (FR-223, FR-229): `running`
// until it ends, then `finished`, `skipped` or `failed`, with why
// (`reason`); how many Guidelines it proposed; the newest Correction it
// read, so that a later run knows whether anything is new; and the tokens
// it used.
export const correctionRuns = pgTable(
  "correction_runs",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: text("outcome").notNull(),
    reason: text("reason").notNull().default(""),
    proposals: integer("proposals").notNull().default(0),
    lastCorrectionId: bigint("last_correction_id", { mode: "number" }),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    index("correction_runs_floor").on(table.floorId, table.id),
    check(
      "correction_runs_outcome",
      sql`${table.outcome} IN ('running', 'finished', 'skipped', 'failed') AND (${table.outcome} = 'running') = (${table.finishedAt} IS NULL)`,
    ),
    check(
      "correction_runs_counts",
      sql`${table.proposals} BETWEEN 0 AND 3 AND ${table.tokens} >= 0`,
    ),
  ],
);

// When each Floor's weekly run next comes round (FR-223); none while its
// switch is off.
export const correctionSchedules = pgTable("correction_schedules", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id),
  nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
});

// Hooks (Guidelines, Specs and Hooks PRD, FR-118 to FR-121; ADR 0016): the
// Owner's own rules on a Floor, kept here and made and changed only by the
// Owner. When `trigger` happens (narrowed by `labels` and `file_patterns`),
// the Agent `agent_id`, or any Agent in `role`, runs `skill_name`, at most
// `runs_per_hour` times an hour. `failures` counts its failed runs in a
// row; at three it is turned off (`enabled`). Its name is unique on its
// Floor, whatever its case.
export const hooks = pgTable(
  "hooks",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    trigger: text("trigger").notNull(),
    /** The Stage label watched, for a `stage` Hook. */
    stage: text("stage"),
    labels: text("labels").array().notNull(),
    filePatterns: text("file_patterns").array().notNull(),
    agentId: text("agent_id"),
    role: text("role"),
    skillName: text("skill_name").notNull(),
    runsPerHour: integer("runs_per_hour").notNull(),
    enabled: boolean("enabled").notNull(),
    failures: integer("failures").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("hooks_name_unique").on(
      table.floorId,
      sql`lower(${table.name})`,
    ),
    check(
      "hooks_name",
      sql`length(${table.name}) BETWEEN 1 AND 60 AND ${table.name} = btrim(${table.name})`,
    ),
    check(
      "hooks_trigger",
      sql`${table.trigger} IN ('stage', 'pull_request_opened', 'push', 'wrap_up', 'spec_filed', 'run_now', 'webhook') AND (${table.trigger} = 'stage') = (${table.stage} IS NOT NULL)`,
    ),
    check(
      "hooks_stage",
      sql`${table.stage} IS NULL OR ${table.stage} IN ('needs-work', 'needs-review', 'needs-qa', 'needs-docs')`,
    ),
    check(
      "hooks_filters",
      sql`cardinality(${table.labels}) <= 20 AND cardinality(${table.filePatterns}) <= 20`,
    ),
    check(
      "hooks_action",
      sql`(${table.agentId} IS NULL) <> (${table.role} IS NULL) AND ${table.role} IS DISTINCT FROM 'manager'`,
    ),
    check(
      "hooks_skill_name",
      sql`${table.skillName} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(${table.skillName}) <= 64`,
    ),
    check("hooks_runs_per_hour", sql`${table.runsPerHour} BETWEEN 1 AND 60`),
    check("hooks_failures", sql`${table.failures} >= 0`),
  ],
);

// Each run of a Hook (FR-119, FR-120): the Agent that ran it, what the
// event was about, and how it ended, with the Agent's answer (redacted,
// cut short) and the comment the GitHub App posted it as. A run is
// `running` until it ends. Deleting a Hook deletes its runs.
export const hookRuns = pgTable(
  "hook_runs",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    hookId: bigint("hook_id", { mode: "number" })
      .notNull()
      .references(() => hooks.id, { onDelete: "cascade" }),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    agentId: text("agent_id"),
    trigger: text("trigger").notNull(),
    issue: integer("issue"),
    pullRequest: integer("pull_request"),
    status: text("status").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    error: text("error"),
    result: text("result"),
    commentUrl: text("comment_url"),
  },
  (table) => [
    index("hook_runs_hook").on(table.hookId, table.startedAt),
    check(
      "hook_runs_status",
      sql`${table.status} IN ('running', 'succeeded', 'failed') AND (${table.status} = 'running') = (${table.finishedAt} IS NULL)`,
    ),
    check(
      "hook_runs_subject",
      sql`(${table.issue} IS NULL OR ${table.issue} > 0) AND (${table.pullRequest} IS NULL OR ${table.pullRequest} > 0)`,
    ),
    check(
      "hook_runs_result",
      sql`${table.result} IS NULL OR length(${table.result}) <= 8000`,
    ),
  ],
);

// Where a Hook started by a webhook is posted to (Webhook Hooks PRD, FR-747
// to FR-756; ADR 0044): its own random `address`, the secret its sender
// signs with, sealed, and the header the signature comes in. It keeps when
// the last delivery came and why the last refused one was, never a body.
export const hookWebhooks = pgTable(
  "hook_webhooks",
  {
    hookId: bigint("hook_id", { mode: "number" })
      .primaryKey()
      .references(() => hooks.id, { onDelete: "cascade" }),
    address: text("address").notNull().unique(),
    /** Sealed with ENCRYPTION_KEY. */
    secret: text("secret").notNull(),
    header: text("header").notNull(),
    lastDeliveryAt: timestamp("last_delivery_at", { withTimezone: true }),
    lastRefusedAt: timestamp("last_refused_at", { withTimezone: true }),
    lastRefusedReason: text("last_refused_reason"),
    /** When its last info Notice was raised, and the runs since (FR-754). */
    lastNoticeAt: timestamp("last_notice_at", { withTimezone: true }),
    runsSinceNotice: integer("runs_since_notice").notNull().default(0),
  },
  (table) => [
    check(
      "hook_webhooks_address",
      sql`${table.address} ~ '^[A-Za-z0-9_-]{32,64}$'`,
    ),
    check("hook_webhooks_secret", sql`${table.secret} LIKE 'aio1:%'`),
    check("hook_webhooks_header", sql`${table.header} ~ '^[a-z0-9-]{1,100}$'`),
    check(
      "hook_webhooks_refused",
      sql`(${table.lastRefusedAt} IS NULL) = (${table.lastRefusedReason} IS NULL)`,
    ),
    check("hook_webhooks_runs", sql`${table.runsSinceNotice} >= 0`),
  ],
);

// The signatures each webhook Hook took in the last 24 hours (FR-751): one
// seen again starts nothing. Kept as a SHA-256 of the signature.
export const hookWebhookSignatures = pgTable(
  "hook_webhook_signatures",
  {
    hookId: bigint("hook_id", { mode: "number" })
      .notNull()
      .references(() => hooks.id, { onDelete: "cascade" }),
    signature: text("signature").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.hookId, table.signature] }),
    index("hook_webhook_signatures_seen").on(table.seenAt),
    check(
      "hook_webhook_signatures_signature",
      sql`${table.signature} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

// The default branch's head each Floor's push Hooks last saw (FR-118): a
// push is the files changed from there to its head now.
export const hookPushHeads = pgTable(
  "hook_push_heads",
  {
    floorId: text("floor_id")
      .primaryKey()
      .references(() => floors.id),
    sha: text("sha").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("hook_push_heads_sha", sql`${table.sha} ~ '^[0-9a-f]{40,64}$'`),
  ],
);

// The events a Floor's Hooks watch that came outside its Work Hours
// (Capacity and forecasts PRD, FR-237): each fires its Hooks at the next
// opening, and its row goes then.
export const heldHookEvents = pgTable("held_hook_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  floorId: text("floor_id")
    .notNull()
    .references(() => floors.id),
  /** The event, as the orchestrator's `HookOccurrence` has it. */
  occurrence: jsonb("occurrence").notNull(),
  /** The Hooks whose runs led to it (FR-119), which it never fires. */
  causes: bigint("causes", { mode: "number" }).array().notNull(),
  heldAt: timestamp("held_at", { withTimezone: true }).notNull(),
});

// Batches (PRD FR-25, §5 scenario 1): the issues the Owner handed a
// Floor's Manager in one command, such as "complete issues 1 to 5", in the
// order named (1 to 50 of them), or those the Manager filed for one of the
// Owner's chat requests (`chat_message_id`; FR-24, ADR 0004). A Batch's Plan waits for the Owner's
// approval (`awaiting_approval`), or its work has started (`in_progress`),
// or every issue is closed or blocked and it has finished (`finished`),
// keeping its Wrap-up's results (`wrap_up`, as `@ai-office/shared`'s
// `wrapUpSchema` has it). A Batch handed over "in one PR" works its issues
// one after another on one branch, in one pull request
// (`one_pull_request`; ADR 0010).
export const batches = pgTable(
  "batches",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issues: integer("issues").array().notNull(),
    /** `awaiting_approval`, `in_progress` or `finished`. */
    status: text("status").notNull(),
    /** The Floor's Manager, whose Batch it is. */
    agentId: text("agent_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** When its work started. */
    startedAt: timestamp("started_at", { withTimezone: true }),
    /** When it finished. */
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** Its Wrap-up's results, once it finished. */
    wrapUp: jsonb("wrap_up"),
    /**
     * The Owner's chat message it was filed for (FR-24, ADR 0004); null for
     * a Batch handed over by command, such as "complete issues 1 to 5".
     */
    chatMessageId: bigint("chat_message_id", { mode: "number" }).references(
      (): AnyPgColumn => managerChatMessages.id,
    ),
    /** Its issues go in one pull request, from one branch (ADR 0010). */
    onePullRequest: boolean("one_pull_request").notNull().default(false),
    /**
     * Its Plan Check (Proofs, Plan Checks and Sweeps PRD, FR-164 to
     * FR-169): the reviewers asked, their findings and the Manager's
     * decision on each; null when its Plan had none.
     */
    planCheck: jsonb("plan_check"),
    /**
     * Its first Forecast, as its work started (Capacity and forecasts PRD,
     * FR-242), which its Wrap-up compares with what happened; null when
     * there was too little history, or it started before Forecasts.
     */
    firstForecast: jsonb("first_forecast"),
    /**
     * What it was made for (Steering work in flight PRD, FR-173), as
     * `@ai-office/shared`'s `batchGoalSchema` has it: the Owner's words, the
     * command or the Spec's title, redacted; null for a Batch made before
     * it was kept.
     */
    goal: jsonb("goal"),
    /**
     * A Recurring Goal's run proposed it (Steering work in flight PRD,
     * FR-175): its work is scheduled work, even once the Owner approves its
     * Plan.
     */
    scheduled: boolean("scheduled").notNull().default(false),
    /**
     * The start on the Manager Screen that made it (ADR 0034), as
     * `@ai-office/shared`'s `batchStartSchema` has it: the issues the Owner
     * ticked, the pull requests promised, the summary and its message.
     */
    start: jsonb("start"),
  },
  (table) => [
    index("batches_floor_idx").on(table.floorId, table.id),
    index("batches_finished_idx").on(table.finishedAt),
    check(
      "batches_status",
      sql`${table.status} IN ('awaiting_approval', 'in_progress', 'finished')`,
    ),
    check("batches_issues", sql`cardinality(${table.issues}) BETWEEN 1 AND 50`),
    check(
      "batches_started",
      sql`(${table.status} = 'awaiting_approval') = (${table.startedAt} IS NULL)`,
    ),
    check(
      "batches_finished",
      sql`(${table.status} = 'finished') = (${table.finishedAt} IS NOT NULL AND ${table.wrapUp} IS NOT NULL)`,
    ),
  ],
);

// Each assigned Agent's acknowledgement of a Batch's Plan at its Kickoff
// (PRD FR-25.2): "OK" (`ok`) or one concern (`concern`, with its text),
// from the Agent's Model (`model`) or AI Office's rules (`rules`). Once per
// Agent per Batch.
export const batchAcknowledgements = pgTable(
  "batch_acknowledgements",
  {
    batchId: bigint("batch_id", { mode: "number" })
      .notNull()
      .references(() => batches.id),
    agentId: text("agent_id").notNull(),
    planVersion: integer("plan_version").notNull(),
    response: text("response").notNull(),
    concern: text("concern"),
    acknowledgedBy: text("acknowledged_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.batchId, table.agentId] }),
    check(
      "batch_acknowledgements_response",
      sql`(${table.response} = 'ok' AND ${table.concern} IS NULL) OR (${table.response} = 'concern' AND length(${table.concern}) BETWEEN 1 AND 300)`,
    ),
    check(
      "batch_acknowledgements_by",
      sql`${table.acknowledgedBy} IN ('model', 'rules')`,
    ),
  ],
);

// Each version of a Batch's Plan (PRD FR-25): version 1 is the Manager's
// first draft, and each change is a new version, the earlier ones kept.
// `items` holds the Batch's issues in the order to work them (each with
// its title, the issues it depends on, its likely files, its coder and a
// note), `overlaps` the issues likely to change the same files, `parallel`
// which issues run at once, and `left_out` the issues named that the Batch
// leaves out, with why: each as `@ai-office/shared`'s `planSchema` has it.
// A version the Manager replanned after the Owner edited the Plan on the
// whiteboard names the version edited (`edited_from`), an earlier one; one
// replanned after the Owner sent that version back with a note keeps the
// note (`changes_requested`, redacted; Steering work in flight PRD, FR-188).
export const plans = pgTable(
  "plans",
  {
    batchId: bigint("batch_id", { mode: "number" })
      .notNull()
      .references(() => batches.id),
    version: integer("version").notNull(),
    /** `model` (the Manager's) or `rules` (AI Office's own). */
    draftedBy: text("drafted_by").notNull(),
    /** The Floor's Manager, whose Plan it is. */
    agentId: text("agent_id").notNull(),
    summary: text("summary").notNull(),
    items: jsonb("items").notNull(),
    overlaps: jsonb("overlaps").notNull(),
    parallel: jsonb("parallel").notNull(),
    leftOut: jsonb("left_out").notNull(),
    /** The version the Owner edited, which this one replans; null if none. */
    editedFrom: integer("edited_from"),
    /** The Owner's note sending `edited_from` back, which this answers; null if none. */
    changesRequested: text("changes_requested"),
    /**
     * The issues the Manager filed for the Owner's requests for changes
     * that this version still plans, each with the issue it was split
     * from (null for one the note added); empty for most versions.
     */
    filed: jsonb("filed").notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.batchId, table.version] }),
    check("plans_version", sql`${table.version} > 0`),
    check("plans_drafted_by", sql`${table.draftedBy} IN ('model', 'rules')`),
    check(
      "plans_edited_from",
      sql`${table.editedFrom} IS NULL OR (${table.editedFrom} > 0 AND ${table.editedFrom} < ${table.version})`,
    ),
    check(
      "plans_changes_requested",
      sql`${table.changesRequested} IS NULL OR ${table.editedFrom} IS NOT NULL`,
    ),
  ],
);

// The issues of a Batch whose work has started (PRD FR-25): each once,
// when the issues it depends on were done. In a Batch whose issues go in one
// pull request (ADR 0010), `base_sha` is where its branch stood as the
// issue started, so the issue's own work is what came after; null for the
// first, which starts the branch.
export const batchIssues = pgTable(
  "batch_issues",
  {
    batchId: bigint("batch_id", { mode: "number" })
      .notNull()
      .references(() => batches.id),
    issue: integer("issue").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    baseSha: text("base_sha"),
  },
  (table) => [
    primaryKey({ columns: [table.batchId, table.issue] }),
    check("batch_issues_issue", sql`${table.issue} > 0`),
  ],
);

// Each time a Floor's Manager curated its repository memory (PRD FR-53):
// at the end of a Batch (`batch`, once per Batch) or as the weekly tidy-up
// (`weekly`). `curated_by` is `model` (the Manager's) or `rules` (AI
// Office's own); `entries` how many the memory keeps; `pull_request` the
// pull request it opened or updated on GitHub, null when the memory was
// already as curated.
export const memoryCurations = pgTable(
  "memory_curations",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** `batch` or `weekly`. */
    reason: text("reason").notNull(),
    /** The Batch that ended, for `batch`. */
    batchId: bigint("batch_id", { mode: "number" }).references(
      () => batches.id,
    ),
    /** `model` or `rules`. */
    curatedBy: text("curated_by").notNull(),
    /** The Floor's Manager. */
    agentId: text("agent_id").notNull(),
    summary: text("summary").notNull(),
    entries: integer("entries").notNull(),
    pullRequest: integer("pull_request"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("memory_curations_floor_idx").on(table.floorId, table.id),
    unique("memory_curations_batch").on(table.batchId),
    check(
      "memory_curations_reason",
      sql`${table.reason} IN ('batch', 'weekly')`,
    ),
    check(
      "memory_curations_batch_reason",
      sql`(${table.reason} = 'batch') = (${table.batchId} IS NOT NULL)`,
    ),
    check(
      "memory_curations_curated_by",
      sql`${table.curatedBy} IN ('model', 'rules')`,
    ),
    check("memory_curations_entries", sql`${table.entries} >= 0`),
    check(
      "memory_curations_pull_request",
      sql`${table.pullRequest} IS NULL OR ${table.pullRequest} > 0`,
    ),
  ],
);

// The memory entries Agents proposed in their Handoffs (PRD FR-53), each
// one line, redacted, with the issue and Agent it came from. It waits
// (`curation_id` null) until the Manager's next curation takes it.
export const memoryProposals = pgTable(
  "memory_proposals",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    agentId: text("agent_id").notNull(),
    text: text("text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    curationId: bigint("curation_id", { mode: "number" }).references(
      () => memoryCurations.id,
    ),
  },
  (table) => [
    index("memory_proposals_pending_idx")
      .on(table.floorId, table.id)
      .where(sql`${table.curationId} IS NULL`),
    check("memory_proposals_issue", sql`${table.issue} > 0`),
    check(
      "memory_proposals_text",
      sql`length(${table.text}) BETWEEN 1 AND 300 AND position(E'\\n' in ${table.text}) = 0`,
    ),
  ],
);

// The office-wide memory (PRD FR-54, FR-56): one row, with `id` 1, holding
// the Markdown the Owner keeps in the office admin (coding standards,
// preferred libraries, review rules), mounted read-only into every sandbox
// and quoted in every reviewer's prompt. It never holds a credential: the
// credential check refuses it before it is kept.
export const officeMemory = pgTable(
  "office_memory",
  {
    id: integer("id").primaryKey().default(1),
    content: text("content").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("office_memory_single_row", sql`${table.id} = 1`),
    check("office_memory_content", sql`length(${table.content}) <= 12000`),
  ],
);

// Role memory (PRD FR-55, FR-56): what Agents of one Role on one Floor have
// learned, one line per entry. An Agent proposes an entry in its Handoff
// (`proposed`); the Floor's Manager or the Owner (`decided_by`) accepts or
// rejects it, and the Owner may remove an accepted one. Agents of its Role
// read the accepted entries. Rows are kept whatever becomes of them.
export const roleMemory = pgTable(
  "role_memory",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** Its library Role's id, such as `coder`; it goes with its Role. */
    role: text("role")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    /** One line, never a credential. */
    text: text("text").notNull(),
    /** `proposed`, `recommended`, `accepted`, `rejected` or `removed`. */
    status: text("status").notNull().default("proposed"),
    /** The issue whose Handoff proposed it. */
    issue: integer("issue").notNull(),
    /** The Agent that proposed it. */
    agentId: text("agent_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /**
     * `manager` or `owner`; null while it is proposed. Only the Manager
     * recommends, and only the Owner accepts (ADR 0005).
     */
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    reason: text("reason"),
  },
  (table) => [
    index("role_memory_floor_idx").on(table.floorId, table.role, table.id),
    check(
      "role_memory_text",
      sql`length(${table.text}) BETWEEN 1 AND 300 AND position(E'\\n' in ${table.text}) = 0`,
    ),
    check(
      "role_memory_status",
      sql`${table.status} IN ('proposed', 'recommended', 'accepted', 'rejected', 'removed')`,
    ),
    check("role_memory_issue", sql`${table.issue} > 0`),
    check(
      "role_memory_decided",
      sql`(${table.status} = 'proposed') = (${table.decidedBy} IS NULL) AND (${table.decidedBy} IS NULL) = (${table.decidedAt} IS NULL) AND (${table.decidedBy} IS NULL OR ${table.decidedBy} IN ('manager', 'owner')) AND (${table.status} <> 'recommended' OR ${table.decidedBy} = 'manager') AND (${table.status} NOT IN ('accepted', 'removed') OR ${table.decidedBy} = 'owner')`,
    ),
    check(
      "role_memory_reason",
      sql`${table.reason} IS NULL OR length(${table.reason}) <= 300`,
    ),
  ],
);

// The Communications Agent (PRD FR-90): the one office-wide Agent, made at
// first start, that tells the Owner outside AI Office through Connections.
// One row, with `id` 1. It belongs to no Floor, has no sandbox and no
// repository access, so it is not in `agents`. `event_cursor` is the last
// event it has taken in, so deliveries are queued from the event bus
// without missing any across a restart. `avatar` is how it looks at the
// lobby's reception desk (FR-90, FR-96).
export const communicationsAgent = pgTable(
  "communications_agent",
  {
    id: integer("id").primaryKey(),
    name: text("name").notNull(),
    /**
     * How it looks (FR-13), as `@ai-office/shared` defines an Avatar; null
     * until set, when it has the default look.
     */
    avatar: jsonb("avatar"),
    /** Such as `Claude`: for Digests and reports only. */
    aiProvider: text("ai_provider").notNull(),
    /** Its own Model; null uses its AI Provider's default. */
    modelOverride: text("model_override"),
    /** False while it is paused: deliveries queue until it resumes. */
    enabled: boolean("enabled").notNull().default(true),
    eventCursor: bigint("event_cursor", { mode: "number" })
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("communications_agent_single_row", sql`${table.id} = 1`),
    check("communications_agent_event_cursor", sql`${table.eventCursor} >= 0`),
  ],
);

// GitHub connections (ADR 0011): each GitHub App and access token the
// Owner added in Floor Settings, through which AI Office reaches GitHub.
// An App keeps its ID and PEM private key; an access token, itself and the
// read-only token sandboxes get. The key and the tokens are sealed with
// ENCRYPTION_KEY and never read back by the API; `hint` (their last
// characters) tells them apart. A disabled one is kept but not used.
export const githubConnections = pgTable(
  "github_connections",
  {
    id: text("id").primaryKey(),
    /** `app` or `access-token`. */
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    appId: text("app_id"),
    privateKey: text("private_key"),
    token: text("token"),
    readOnlyToken: text("read_only_token"),
    hint: text("hint").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("github_connections_app_id_unique").on(table.appId),
    check(
      "github_connections_kind",
      sql`(${table.kind} = 'app' AND ${table.appId} IS NOT NULL AND ${table.privateKey} IS NOT NULL AND ${table.token} IS NULL AND ${table.readOnlyToken} IS NULL) OR (${table.kind} = 'access-token' AND ${table.appId} IS NULL AND ${table.privateKey} IS NULL AND ${table.token} IS NOT NULL AND ${table.readOnlyToken} IS NOT NULL)`,
    ),
    check(
      "github_connections_private_key_sealed",
      sql`${table.privateKey} IS NULL OR ${table.privateKey} LIKE 'aio1:%'`,
    ),
    check(
      "github_connections_token_sealed",
      sql`${table.token} IS NULL OR ${table.token} LIKE 'aio1:%'`,
    ),
    check(
      "github_connections_read_only_token_sealed",
      sql`${table.readOnlyToken} IS NULL OR ${table.readOnlyToken} LIKE 'aio1:%'`,
    ),
  ],
);

// The repositories the GitHub connections reached when GitHub was last
// asked, so Add a Floor shows them at once: listing them takes GitHub a
// while when there are hundreds. A copy, replaced each time GitHub lists
// them; what may be done with a repository is always asked of GitHub.
export const githubRepositories = pgTable("github_repositories", {
  /** GitHub's id: it survives a rename. */
  id: bigint("id", { mode: "number" }).primaryKey(),
  /** `owner/name`. */
  fullName: text("full_name").notNull(),
  defaultBranch: text("default_branch").notNull(),
  private: boolean("private").notNull(),
  htmlUrl: text("html_url").notNull(),
});

// Floor Secrets (Steering work in flight PRD, FR-190, FR-191; ADR 0023):
// named values the Owner gives a Floor, which its sandboxes at the Stages
// each is ticked for (`work`, `qa`), and its Previews (`preview`), get in
// their environment. The value is
// sealed with ENCRYPTION_KEY for its own row and never read back by the
// API. A name is an environment variable's, one per Floor.
export const floorSecrets = pgTable(
  "floor_secrets",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    value: text("value").notNull(),
    stages: text("stages").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("floor_secrets_floor_name_unique").on(
      table.floorId,
      table.name,
    ),
    check(
      "floor_secrets_name",
      sql`${table.name} ~ '^[A-Z_][A-Z0-9_]*$' AND length(${table.name}) <= 128`,
    ),
    check("floor_secrets_value_sealed", sql`${table.value} LIKE 'aio1:%'`),
    check(
      "floor_secrets_stages",
      sql`cardinality(${table.stages}) > 0 AND ${table.stages} <@ ARRAY['work', 'qa', 'preview']::text[]`,
    ),
  ],
);

// Connections (PRD FR-91, FR-93): each outbound integration the Owner set
// up. Its credentials (a webhook's address and signing secret, a token, a
// password) are one JSON value sealed with ENCRYPTION_KEY, never read back
// by the API; `hint` identifies them without giving them away. `settings`
// holds what is not secret. After 5 failed deliveries in a row it is
// `failing` (FR-94).
export const connections = pgTable(
  "connections",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /**
     * A notification channel (`webhook`, `slack`, `email`, `ntfy`,
     * `pushover`, `telegram` or `twilio`) or a publishing destination (`confluence`, `notion`,
     * `google_sheets`, `google_docs`, `google_slides`, `google_drive` or
     * `google_calendar`).
     */
    type: text("type").notNull(),
    /** What it is sent, as `@ai-office/shared` defines Connection rules. */
    rules: jsonb("rules").notNull(),
    /** `links_only` or `titles_and_summaries` (FR-95). */
    detailLevel: text("detail_level").notNull().default("titles_and_summaries"),
    settings: jsonb("settings").notNull().default({}),
    credentials: text("credentials").notNull(),
    hint: text("hint").notNull(),
    paused: boolean("paused").notNull().default(false),
    /** `ok` or `failing`. */
    status: text("status").notNull().default("ok"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    /**
     * Its Digest's progress (FR-92): the last event a Digest summarised,
     * and when the last one was made (or the Digest was turned on).
     */
    digestCursor: bigint("digest_cursor", { mode: "number" })
      .notNull()
      .default(0),
    lastDigestAt: timestamp("last_digest_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("connections_name_unique").on(table.name),
    check(
      "connections_type",
      sql`${table.type} IN ('webhook', 'slack', 'email', 'ntfy', 'pushover', 'confluence', 'notion', 'google_sheets', 'google_docs', 'google_slides', 'google_drive', 'google_calendar', 'telegram', 'twilio')`,
    ),
    // One bot and one telephone account: the Owner has one Linked Chat and
    // one number (ADR 0042, ADR 0043).
    uniqueIndex("connections_one_telegram")
      .on(table.type)
      .where(sql`${table.type} = 'telegram'`),
    uniqueIndex("connections_one_twilio")
      .on(table.type)
      .where(sql`${table.type} = 'twilio'`),
    check(
      "connections_detail_level",
      sql`${table.detailLevel} IN ('links_only', 'titles_and_summaries')`,
    ),
    check("connections_status", sql`${table.status} IN ('ok', 'failing')`),
    check(
      "connections_consecutive_failures",
      sql`${table.consecutiveFailures} >= 0`,
    ),
  ],
);

// Google sign-in (PRD FR-91): the OAuth client the Owner registered in
// Google Cloud, and the one Google account signed in through it for the
// Google Connections. One row, with `id` 1. The client's secret and the
// tokens are sealed with ENCRYPTION_KEY and never read back by the API;
// the client's ID is not secret. `status` is `signed_out`, `signed_in`, or
// `revoked` once Google refused the refresh token.
export const googleSignIn = pgTable(
  "google_sign_in",
  {
    id: integer("id").primaryKey(),
    clientId: text("client_id").notNull(),
    clientSecret: text("client_secret").notNull(),
    status: text("status").notNull().default("signed_out"),
    refreshToken: text("refresh_token"),
    accessToken: text("access_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    /** The scopes Google granted at the last sign-in. */
    grantedScopes: jsonb("granted_scopes").notNull().default([]),
    signedInAt: timestamp("signed_in_at", { withTimezone: true }),
  },
  (table) => [
    check("google_sign_in_single_row", sql`${table.id} = 1`),
    check(
      "google_sign_in_status",
      sql`${table.status} IN ('signed_out', 'signed_in', 'revoked')`,
    ),
    // Signed in means a refresh token to sign in with.
    check(
      "google_sign_in_refresh_token",
      sql`${table.status} <> 'signed_in' OR ${table.refreshToken} IS NOT NULL`,
    ),
  ],
);

// The outbound queue and each Connection's delivery log (PRD FR-93,
// FR-94): one row per event per Connection (so each event is delivered at
// most once to each), or per "Send test" or Digest. A pending row waits for
// `next_attempt_at`; a failed one is retried with exponential backoff until
// 24 hours after its first attempt. The message is rendered, from a
// template, when the row is queued, and redacted.
export const connectionDeliveries = pgTable(
  "connection_deliveries",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    /** The event it tells of; null for a test. */
    eventId: bigint("event_id", { mode: "number" }),
    test: boolean("test").notNull().default(false),
    message: jsonb("message").notNull(),
    /**
     * `pending`, `delivered`, `failed` (given up), `summarised` (by a
     * Digest, instead of being sent after quiet hours) or `skipped` (its
     * Paid Feature was off or at its limit: Paid Features PRD, FR-698).
     */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    /** Why its last attempt failed, redacted. */
    error: text("error"),
    /** What a text or call cost, in US dollars (Texts and calls PRD, FR-738). */
    costUsd: doublePrecision("cost_usd"),
    /** The service's own id for it, to ask its price by. */
    externalId: text("external_id"),
  },
  (table) => [
    uniqueIndex("connection_deliveries_event_unique").on(
      table.connectionId,
      table.eventId,
    ),
    index("connection_deliveries_log_idx").on(
      table.connectionId,
      table.createdAt,
    ),
    index("connection_deliveries_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
    check(
      "connection_deliveries_status",
      sql`${table.status} IN ('pending', 'delivered', 'failed', 'summarised', 'skipped')`,
    ),
    check(
      "connection_deliveries_pending",
      sql`(${table.status} = 'pending') = (${table.nextAttemptAt} IS NOT NULL)`,
    ),
    check(
      "connection_deliveries_delivered",
      sql`(${table.status} = 'delivered') = (${table.deliveredAt} IS NOT NULL)`,
    ),
    // A test, like a Digest, tells of no one event.
    check(
      "connection_deliveries_test",
      sql`NOT ${table.test} OR ${table.eventId} IS NULL`,
    ),
    check("connection_deliveries_attempts", sql`${table.attempts} >= 0`),
    check(
      "connection_deliveries_cost",
      sql`${table.costUsd} IS NULL OR ${table.costUsd} >= 0`,
    ),
  ],
);

// The Scorecard (Scorecards PRD, FR-126, FR-127, FR-135): how each piece of
// work turned out, recorded when it ended (its issue merged or closed, or
// handed to the Owner), so the Scorecard outlives the events and Gateway
// requests it was built from. A row for each Agent that worked a Stage of
// it and each Model that served that Agent's requests; a piece of work
// that ends again (handed to the Owner, then merged) is recorded afresh.
// Kept for its own retention period (`retention_scorecard_days`).
export const scorecardRecords = pgTable(
  "scorecard_records",
  {
    floorId: text("floor_id").notNull(),
    issue: integer("issue").notNull(),
    agentId: text("agent_id").notNull(),
    /** Its name, Role (a library Role's id) and Stage when the work ended. */
    agentName: text("agent_name").notNull(),
    role: text("role").notNull(),
    stage: text("stage").notNull(),
    contractor: boolean("contractor").notNull().default(false),
    /** The Model that served its requests; its own, or empty, with none. */
    model: text("model").notNull(),
    /** The issue's Size from its triage; null when it had none. */
    size: text("size"),
    /** `merged`, `closed` or `handed_to_owner`. */
    outcome: text("outcome").notNull(),
    /** Review Loop rounds until every reviewer approved; null if none did. */
    roundsToApproval: integer("rounds_to_approval"),
    qaRoundsFailed: integer("qa_rounds_failed").notNull().default(0),
    /** The watchdog's stalls and failures charged to this Agent. */
    stalls: integer("stalls").notNull().default(0),
    failures: integer("failures").notNull().default(0),
    /** As a reviewer: rounds reviewed, and its blocking comments. */
    roundsReviewed: integer("rounds_reviewed").notNull().default(0),
    blockingComments: integer("blocking_comments").notNull().default(0),
    /**
     * As a reviewer (Proofs, Plan Checks and Sweeps PRD, FR-170, FR-172):
     * its blocking comments posted as Unproven, those whose Proofs held,
     * and the Plan Check findings it raised and the Manager accepted.
     */
    unprovenComments: integer("unproven_comments").notNull().default(0),
    proofsHeld: integer("proofs_held").notNull().default(0),
    planFindingsRaised: integer("plan_findings_raised").notNull().default(0),
    planFindingsAccepted: integer("plan_findings_accepted")
      .notNull()
      .default(0),
    /**
     * As a work Agent (FR-171): the Premise Rounds it was given, and those
     * that ended without a second stall.
     */
    premiseRounds: integer("premise_rounds").notNull().default(0),
    premiseRoundsResolved: integer("premise_rounds_resolved")
      .notNull()
      .default(0),
    /**
     * As a work Agent (Steering work in flight PRD, FR-185): the rounds
     * the Owner sent back to it, which counted toward no Round Cap.
     */
    ownerRounds: integer("owner_rounds").notNull().default(0),
    /**
     * How often its merge broke the default branch (Merge Watch PRD,
     * FR-214): only as the single Suspect, once the Owner merged its revert
     * or asked for the fix.
     */
    defaultBranchBreaks: integer("default_branch_breaks").notNull().default(0),
    /** Its Competing Attempts chosen, and not (its PRD, FR-646). */
    attemptsWon: integer("attempts_won").notNull().default(0),
    attemptsLost: integer("attempts_lost").notNull().default(0),
    /**
     * The issue's Test Strength in its first round measured, before QA added
     * any test (Test Strength PRD, FR-424): the Planted Breaks noticed, out
     * of those tried; null when none was measured.
     */
    breaksNoticed: integer("breaks_noticed"),
    breaksTried: integer("breaks_tried"),
    /**
     * How many Production Errors the Owner said its pull request caused
     * (Production Watch PRD, FR-459).
     */
    productionErrors: integer("production_errors").notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    outputTokens: bigint("output_tokens", { mode: "number" })
      .notNull()
      .default(0),
    estimatedCostUsd: doublePrecision("estimated_cost_usd")
      .notNull()
      .default(0),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.floorId, table.issue, table.agentId, table.model],
    }),
    index("scorecard_records_ended_at").on(table.endedAt),
    check(
      "scorecard_records_test_strength",
      sql`(${table.breaksNoticed} IS NULL) = (${table.breaksTried} IS NULL) AND (${table.breaksTried} IS NULL OR (${table.breaksTried} > 0 AND ${table.breaksNoticed} BETWEEN 0 AND ${table.breaksTried}))`,
    ),
    check(
      "scorecard_records_outcome",
      sql`${table.outcome} IN ('merged', 'closed', 'handed_to_owner')`,
    ),
    check(
      "scorecard_records_stage",
      sql`${table.stage} IN ('work', 'review', 'qa', 'docs')`,
    ),
    check(
      "scorecard_records_size",
      sql`${table.size} IS NULL OR ${table.size} IN ('small', 'medium', 'large')`,
    ),
    check(
      "scorecard_records_attempts",
      sql`${table.attemptsWon} >= 0 AND ${table.attemptsLost} >= 0`,
    ),
    check(
      "scorecard_records_counts",
      sql`${table.issue} > 0 AND (${table.roundsToApproval} IS NULL OR ${table.roundsToApproval} > 0) AND ${table.qaRoundsFailed} >= 0 AND ${table.stalls} >= 0 AND ${table.failures} >= 0 AND ${table.roundsReviewed} >= 0 AND ${table.blockingComments} >= 0 AND ${table.unprovenComments} >= 0 AND ${table.proofsHeld} >= 0 AND ${table.planFindingsAccepted} >= 0 AND ${table.planFindingsAccepted} <= ${table.planFindingsRaised} AND ${table.premiseRoundsResolved} >= 0 AND ${table.premiseRoundsResolved} <= ${table.premiseRounds} AND ${table.ownerRounds} >= 0 AND ${table.defaultBranchBreaks} >= 0 AND ${table.productionErrors} >= 0 AND ${table.inputTokens} >= 0 AND ${table.outputTokens} >= 0 AND ${table.estimatedCostUsd} >= 0`,
    ),
  ],
);

// Merge Watch (its own PRD, FR-202 to FR-214; ADR 0024): what is watched on
// each Floor, from which commit, and the failed checks re-run there, each
// commit's once. The rest is read from GitHub each time.
export const mergeWatches = pgTable("merge_watches", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id),
  /** The default branch watched: another starts a new watch. */
  branch: text("branch").notNull(),
  /** Its head when watching began: nothing broken before it is reported. */
  sinceSha: text("since_sha").notNull(),
  /** Whether any check ran on it; there is nothing to watch without. */
  hasCi: boolean("has_ci").notNull().default(true),
  /** The re-runs asked for, by commit, as the orchestrator keeps them. */
  reruns: jsonb("reruns")
    .notNull()
    .default(sql`'[]'`),
});

// Each time a Floor's default branch broke (FR-203): the checks that broke
// it with their Suspects, the revert pull request prepared (FR-211), what
// the Owner chose (FR-212), the issue filed for a coder (FR-213) and the
// merges held meanwhile (FR-207). One is open on a Floor at a time, until
// the branch is green.
export const mergeBreaks = pgTable(
  "merge_breaks",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    branch: text("branch").notNull(),
    /** Each check that broke it, with its Suspects. */
    checks: jsonb("checks").notNull(),
    brokenAt: timestamp("broken_at", { withTimezone: true }).notNull(),
    /** When it was green again, or no longer watched; null while open. */
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** Its Notice on the Notice Board. */
    noticeId: text("notice_id"),
    /** The revert pull request, or why there is none. */
    revert: jsonb("revert"),
    /** `revert`, `fix` or `leave`; null until the Owner chooses. */
    choice: text("choice"),
    /** The issue filed for a coder. */
    fixIssue: integer("fix_issue"),
    /** The merges held until it is green, with the Notice of each. */
    held: jsonb("held")
      .notNull()
      .default(sql`'[]'`),
    /** The issues the Scorecard counts it against, once it does. */
    blamedIssues: integer("blamed_issues")
      .array()
      .notNull()
      .default(sql`'{}'`),
  },
  (table) => [
    uniqueIndex("merge_breaks_one_open")
      .on(table.floorId)
      .where(sql`${table.endedAt} IS NULL`),
    index("merge_breaks_fix_idx").on(table.floorId, table.fixIssue),
    check(
      "merge_breaks_choice",
      sql`${table.choice} IS NULL OR ${table.choice} IN ('revert', 'fix', 'leave')`,
    ),
    check(
      "merge_breaks_fix_issue",
      sql`${table.fixIssue} IS NULL OR ${table.fixIssue} > 0`,
    ),
  ],
);

// Test Strength (its own PRD, FR-413 to FR-424): what each round of QA
// measured of an issue's changed lines. `head_sha` is the commit measured,
// before QA added any test; `checked_sha` has QA's tests, which the gaps
// filled were checked on.
export const testStrengths = pgTable(
  "test_strengths",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    pullRequest: integer("pull_request").notNull(),
    round: integer("round").notNull(),
    headSha: text("head_sha").notNull(),
    checkedSha: text("checked_sha").notNull(),
    /** As `@ai-office/shared`'s `testStrengthResultSchema` has it. */
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("test_strengths_one_per_round").on(
      table.floorId,
      table.issue,
      table.round,
    ),
    index("test_strengths_pull_request_idx").on(
      table.floorId,
      table.pullRequest,
    ),
    check(
      "test_strengths_numbers",
      sql`${table.issue} > 0 AND ${table.pullRequest} > 0 AND ${table.round} > 0`,
    ),
  ],
);

// Risk Scores (their own PRD, FR-425 to FR-430; ADR 0030): one for each
// head commit a pull request had as it was ready to merge, with the rules
// that decided it and what they were given.
export const riskScores = pgTable(
  "risk_scores",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    pullRequest: integer("pull_request").notNull(),
    headSha: text("head_sha").notNull(),
    score: text("score").notNull(),
    /** As `riskReasonSchema` has them. */
    reasons: jsonb("reasons").notNull(),
    rulesVersion: integer("rules_version").notNull(),
    /** What was measured, for the look back (FR-434). */
    inputs: jsonb("inputs").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.pullRequest, table.headSha] }),
    check(
      "risk_scores_score",
      sql`${table.score} IN ('low', 'medium', 'high')`,
    ),
    check("risk_scores_pull_request", sql`${table.pullRequest} > 0`),
  ],
);

// Regression Budgets (their own PRD, FR-555): one result for each head,
// commit compared with and settings, so the same three are never measured
// twice and an unchanged commit keeps its verdict.
export const budgetResults = pgTable(
  "budget_results",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    pullRequest: integer("pull_request").notNull(),
    headSha: text("head_sha").notNull(),
    baseSha: text("base_sha").notNull(),
    /** A hash of the settings it was measured with. */
    settings: text("settings").notNull(),
    /** As `budgetFindingSchema` has them. */
    findings: jsonb("findings").notNull(),
    /** Whether its page speed was measured (FR-553). */
    speedMeasured: boolean("speed_measured").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.floorId,
        table.issue,
        table.headSha,
        table.baseSha,
        table.settings,
      ],
    }),
    index("budget_results_pull_request_idx").on(
      table.floorId,
      table.pullRequest,
    ),
    check(
      "budget_results_numbers",
      sql`${table.issue} > 0 AND ${table.pullRequest} > 0`,
    ),
  ],
);

// Flaky tests (Flaky Test Quarantine PRD, FR-560 to FR-569; ADR 0040): each
// test seen both passing and failing on one commit, and its Quarantine.
// Only the Owner's signed-in requests set one in Quarantine.
export const flakyTests = pgTable(
  "flaky_tests",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** The test's file and full name, as its runner's report has them. */
    name: text("name").notNull(),
    /** `suspected`, `proposed`, `quarantined`, `ended` or `declined`. */
    state: text("state").notNull(),
    noticeId: text("notice_id"),
    /** The issue filed to fix it, as its Quarantine began. */
    issue: integer("issue"),
    issueUrl: text("issue_url"),
    quarantinedAt: timestamp("quarantined_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    /** `expired`, `fix_merged` or `owner`. */
    endReason: text("end_reason"),
    /** Evidence up to here was decided on already. */
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("flaky_tests_one_each").on(table.floorId, table.name),
    check(
      "flaky_tests_state",
      sql`${table.state} IN ('suspected', 'proposed', 'quarantined', 'ended', 'declined')`,
    ),
    check(
      "flaky_tests_quarantine",
      sql`${table.state} <> 'quarantined' OR (${table.quarantinedAt} IS NOT NULL AND ${table.endsAt} IS NOT NULL)`,
    ),
    check(
      "flaky_tests_end_reason",
      sql`${table.endReason} IS NULL OR ${table.endReason} IN ('expired', 'fix_merged', 'owner')`,
    ),
  ],
);

/** Each commit a test both passed and failed on, with both runs. */
export const flakyTestEvidence = pgTable(
  "flaky_test_evidence",
  {
    flakyTestId: text("flaky_test_id")
      .notNull()
      .references(() => flakyTests.id, { onDelete: "cascade" }),
    sha: text("sha").notNull(),
    failedUrl: text("failed_url").notNull(),
    passedUrl: text("passed_url").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.flakyTestId, table.sha] })],
);

// Exploratory QA (its own PRD, FR-570 to FR-579; ADR 0041): each
// exploration of a pull request's head, what it found, and a screenshot
// after each step that reproduced it.
export const explorations = pgTable(
  "explorations",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    pullRequest: integer("pull_request").notNull(),
    headSha: text("head_sha").notNull(),
    /** `running`, `finished`, `time_limit`, `token_limit` or `failed`. */
    outcome: text("outcome").notNull(),
    reason: text("reason").notNull().default(""),
    tokens: integer("tokens").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("explorations_one_per_head").on(
      table.floorId,
      table.pullRequest,
      table.headSha,
    ),
    check(
      "explorations_outcome",
      sql`${table.outcome} IN ('running', 'finished', 'time_limit', 'token_limit', 'failed')`,
    ),
    check(
      "explorations_numbers",
      sql`${table.issue} > 0 AND ${table.pullRequest} > 0 AND ${table.tokens} >= 0`,
    ),
  ],
);

export const exploratoryFindings = pgTable(
  "exploratory_findings",
  {
    id: text("id").primaryKey(),
    explorationId: text("exploration_id")
      .notNull()
      .references(() => explorations.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    title: text("title").notNull(),
    observed: text("observed").notNull(),
    steps: text("steps").array().notNull(),
    /** `waiting`, `accepted` or `dismissed`. */
    state: text("state").notNull().default("waiting"),
    issue: integer("issue"),
    issueUrl: text("issue_url"),
    /** When the Owner decided: its recording is kept for a while after. */
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (table) => [
    index("exploratory_findings_exploration_idx").on(table.explorationId),
    check(
      "exploratory_findings_state",
      sql`${table.state} IN ('waiting', 'accepted', 'dismissed') AND (${table.state} = 'waiting') = (${table.decidedAt} IS NULL)`,
    ),
  ],
);

/** A finding's recording: a screenshot after each step (FR-577). */
export const exploratoryRecordings = pgTable(
  "exploratory_recordings",
  {
    id: text("id").primaryKey(),
    findingId: text("finding_id")
      .notNull()
      .references(() => exploratoryFindings.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    mediaType: text("media_type").notNull(),
    content: bytea("content").notNull(),
  },
  (table) => [
    index("exploratory_recordings_finding_idx").on(table.findingId),
    check(
      "exploratory_recordings_media_type",
      sql`${table.mediaType} IN ('image/png', 'image/jpeg', 'image/webp')`,
    ),
    check(
      "exploratory_recordings_size",
      sql`octet_length(${table.content}) BETWEEN 1 AND 4194304`,
    ),
  ],
);

// Joint Batches (their own PRD, FR-323 to FR-336; ADR 0028): one Goal
// worked across up to three Floors. The first of `floor_ids` leads. Each
// version of the combined Plan is kept (`joint_batch_plans`), and each issue
// once it is filed (`joint_batch_issues`), with the ordinary Batch that
// works it on its Floor.
export const jointBatches = pgTable(
  "joint_batches",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    leadFloorId: text("lead_floor_id")
      .notNull()
      .references(() => floors.id),
    /** Fixed when the Goal is typed (FR-325). */
    floorIds: text("floor_ids").array().notNull(),
    /** The Owner's words, redacted. */
    goal: text("goal").notNull(),
    status: text("status").notNull(),
    chatMessageId: bigint("chat_message_id", { mode: "number" }).references(
      (): AnyPgColumn => managerChatMessages.id,
    ),
    /** The version being worked; null until one is approved. */
    approvedVersion: integer("approved_version"),
    /** Why it could not be planned, or filed; null otherwise. */
    problem: text("problem"),
    /** Its open Notice: a Plan to approve, or what holds it back. */
    noticeId: text("notice_id"),
    /** What that Notice says is failing, so it is raised once. */
    noticeAbout: text("notice_about"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("joint_batches_floors_idx").using("gin", table.floorIds),
    index("joint_batches_status_idx").on(table.status),
    check(
      "joint_batches_status",
      sql`${table.status} IN ('planning', 'awaiting_approval', 'in_progress', 'finished', 'stopped', 'discarded', 'not_planned')`,
    ),
    check(
      "joint_batches_floors",
      sql`cardinality(${table.floorIds}) BETWEEN 2 AND 3 AND ${table.floorIds}[1] = ${table.leadFloorId}`,
    ),
  ],
);

export const jointBatchPlans = pgTable(
  "joint_batch_plans",
  {
    jointBatchId: bigint("joint_batch_id", { mode: "number" })
      .notNull()
      .references(() => jointBatches.id),
    version: integer("version").notNull(),
    summary: text("summary").notNull(),
    /** Another Floor the Goal would need, in the Manager's words. */
    suggestion: text("suggestion").notNull(),
    /** The Owner's note it answers. */
    note: text("note"),
    /** Its issues in order, each with its Floor and what it depends on. */
    items: jsonb("items").notNull(),
    /** What each other Floor's Manager said (FR-327). */
    checks: jsonb("checks").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.jointBatchId, table.version] }),
    check("joint_batch_plans_version", sql`${table.version} > 0`),
  ],
);

export const jointBatchIssues = pgTable(
  "joint_batch_issues",
  {
    jointBatchId: bigint("joint_batch_id", { mode: "number" })
      .notNull()
      .references(() => jointBatches.id),
    /** Its number in the Joint Batch, the same in every version. */
    key: integer("key").notNull(),
    /** The latest approved version it is in. */
    version: integer("version").notNull(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    issue: integer("issue").notNull(),
    url: text("url").notNull(),
    /** The Batch that works it; null until it is made. */
    batchId: bigint("batch_id", { mode: "number" }).references(
      () => batches.id,
    ),
    state: text("state").notNull(),
    pullRequest: integer("pull_request"),
    pullRequestUrl: text("pull_request_url"),
    /** The commit its pull request merged as (FR-330). */
    mergeSha: text("merge_sha"),
  },
  (table) => [
    primaryKey({ columns: [table.jointBatchId, table.key] }),
    uniqueIndex("joint_batch_issues_issue_idx").on(table.floorId, table.issue),
    check(
      "joint_batch_issues_state",
      sql`${table.state} IN ('waiting', 'working', 'merged', 'failed', 'dropped')`,
    ),
    check(
      "joint_batch_issues_numbers",
      sql`${table.key} > 0 AND ${table.version} > 0 AND ${table.issue} > 0 AND (${table.pullRequest} IS NULL OR ${table.pullRequest} > 0)`,
    ),
  ],
);

// Each Floor's Recurring Goals (Scorecards PRD, FR-136 to FR-141; ADR
// 0018): a Goal the Owner saved with a schedule, daily or weekly on chosen
// days (`days`, 0 for Sunday) at a time (`time`, HH:MM) in the Office's
// time zone, which the Floor's Manager works each time it comes round
// (`next_run_at`, null while it is off), proposing a Plan that waits for
// the Owner. Each run may use at most `token_cap` tokens, the Manager's and
// its research Contractor's together; null for the office's daily Token
// Cap. Three failed runs in a row (`failures`) turn it off. Only the Owner
// makes, changes, runs and deletes them.
export const recurringGoals = pgTable(
  "recurring_goals",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    words: text("words").notNull(),
    frequency: text("frequency").notNull(),
    days: integer("days").array().notNull(),
    time: text("time").notNull(),
    tokenCap: bigint("token_cap", { mode: "number" }),
    /**
     * The Sweep it runs (Proofs, Plan Checks and Sweeps PRD, FR-148), such
     * as `test-audit`: it files issues and proposes no Plan. Null for a
     * Goal in the Owner's words.
     */
    sweep: text("sweep"),
    enabled: boolean("enabled").notNull(),
    failures: integer("failures").notNull().default(0),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("recurring_goals_name_unique").on(
      table.floorId,
      sql`lower(${table.name})`,
    ),
    check(
      "recurring_goals_name",
      sql`length(${table.name}) BETWEEN 1 AND 100 AND ${table.name} = btrim(${table.name})`,
    ),
    check(
      "recurring_goals_words",
      sql`length(${table.words}) BETWEEN 1 AND 2000`,
    ),
    check(
      "recurring_goals_schedule",
      sql`((${table.frequency} = 'daily' AND cardinality(${table.days}) = 0) OR (${table.frequency} = 'weekly' AND cardinality(${table.days}) BETWEEN 1 AND 7 AND ${table.days} <@ ARRAY[0, 1, 2, 3, 4, 5, 6])) AND ${table.time} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    ),
    check(
      "recurring_goals_token_cap",
      sql`${table.tokenCap} IS NULL OR ${table.tokenCap} > 0`,
    ),
    check("recurring_goals_failures", sql`${table.failures} >= 0`),
    check(
      "recurring_goals_sweep",
      sql`${table.sweep} IS NULL OR ${table.sweep} IN ('test-audit', 'code-health', 'ci-audit', 'shared-code')`,
    ),
  ],
);

// Each run of a Recurring Goal (FR-140, FR-141): `running` until it ends,
// then `planned` (it filed issues and proposed its Batch's Plan, which
// waits for the Owner), `filed` (a Sweep's run, which files issues and
// proposes no Plan; Proofs, Plan Checks and Sweeps PRD, FR-148), `skipped`
// or `failed`, with why (`reason`); the
// issues it filed, which later runs never file again while they are
// open (FR-139); its Manager chat message; and the tokens it used.
// Deleting a Recurring Goal deletes its runs.
export const recurringGoalRuns = pgTable(
  "recurring_goal_runs",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    goalId: bigint("goal_id", { mode: "number" })
      .notNull()
      .references(() => recurringGoals.id, { onDelete: "cascade" }),
    floorId: text("floor_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: text("outcome").notNull(),
    reason: text("reason").notNull().default(""),
    batchId: bigint("batch_id", { mode: "number" }).references(
      (): AnyPgColumn => batches.id,
    ),
    issues: integer("issues")
      .array()
      .notNull()
      .default(sql`'{}'`),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    index("recurring_goal_runs_goal_idx").on(table.goalId, table.id),
    check(
      "recurring_goal_runs_outcome",
      sql`${table.outcome} IN ('running', 'planned', 'filed', 'skipped', 'failed') AND (${table.outcome} = 'running') = (${table.finishedAt} IS NULL)`,
    ),
    check("recurring_goal_runs_tokens", sql`${table.tokens} >= 0`),
  ],
);

// Release proposals (Releases PRD, FR-381, FR-390, FR-391): what "release"
// in a Floor's Manager chat proposed. One is `open` until the Owner approves
// it; `publishing` is kept before GitHub is asked for anything, with the
// version and notes approved, so approving again after a crash or a failure
// finishes the same release; then `published`, with its page. One asked for
// again is `replaced`, and one the Owner did not want `discarded`: neither
// can be approved. A Floor has at most one open or publishing.

export const releaseProposals = pgTable(
  "release_proposals",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** `owner/name`, as it was when proposed. */
    repository: text("repository").notNull(),
    state: text("state").notNull(),
    /** Its tag: as proposed, then as approved. */
    version: text("version").notNull(),
    /** The last release's tag; null for a first release. */
    lastVersion: text("last_version"),
    commitSha: text("commit_sha").notNull(),
    branch: text("branch").notNull(),
    notes: text("notes").notNull(),
    pullRequests: integer("pull_requests").notNull(),
    /** The workflows its tag starts, by path. */
    workflows: text("workflows")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Approved though a check had failed or was running. */
    anyway: boolean("anyway").notNull().default(false),
    /** The Owner's Manager chat message that asked for it. */
    messageId: bigint("message_id", { mode: "number" }),
    /** The release's page, once published. */
    url: text("url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("release_proposals_open_unique")
      .on(table.floorId)
      .where(sql`${table.state} IN ('open', 'publishing')`),
    check(
      "release_proposals_state",
      sql`${table.state} IN ('open', 'publishing', 'published', 'replaced', 'discarded') AND (${table.state} = 'published') = (${table.url} IS NOT NULL)`,
    ),
    check(
      "release_proposals_commit",
      sql`${table.commitSha} ~ '^[0-9a-f]{40,64}$'`,
    ),
    check("release_proposals_pull_requests", sql`${table.pullRequests} > 0`),
  ],
);

// Backups (Backups PRD, FR-267 to FR-276; ADR 0026): how the Owner has them
// made. One row, with `id` 1; none until the Owner sets them up or
// dismisses the reminder. The passphrase and the storage's credentials
// (one JSON value) are sealed with ENCRYPTION_KEY and never read back by
// the API.
export const backupSettings = pgTable(
  "backup_settings",
  {
    id: integer("id").primaryKey().default(1),
    enabled: boolean("enabled").notNull().default(false),
    /** The time of day it is made at, in the Office's time zone. */
    time: text("time").notNull().default("02:00"),
    /** How many are kept (FR-272). */
    keep: integer("keep").notNull().default(14),
    /** `folder` (on the server) or `s3`. */
    destination: text("destination").notNull().default("folder"),
    folder: text("folder"),
    /** The endpoint, region, bucket and folder. */
    s3: jsonb("s3"),
    s3Credentials: text("s3_credentials"),
    passphrase: text("passphrase"),
    /** When the Owner confirmed the passphrase and key are saved (FR-269). */
    savedElsewhereAt: timestamp("saved_elsewhere_at", { withTimezone: true }),
    /** Times of day before this were not missed: set as the time is. */
    scheduledSince: timestamp("scheduled_since", { withTimezone: true }),
    reminderDismissedAt: timestamp("reminder_dismissed_at", {
      withTimezone: true,
    }),
  },
  (table) => [
    check("backup_settings_single_row", sql`${table.id} = 1`),
    check(
      "backup_settings_destination",
      sql`${table.destination} IN ('folder', 's3')`,
    ),
    check("backup_settings_keep", sql`${table.keep} > 0`),
    check(
      "backup_settings_sealed",
      sql`${table.s3Credentials} LIKE 'aio1:%' AND ${table.passphrase} LIKE 'aio1:%'`,
    ),
    // None is made until the passphrase is set and saved (FR-269).
    check(
      "backup_settings_enabled",
      sql`NOT ${table.enabled} OR (${table.passphrase} IS NOT NULL AND ${table.savedElsewhereAt} IS NOT NULL AND ${table.scheduledSince} IS NOT NULL)`,
    ),
  ],
);

// Each Backup (FR-272, FR-273, FR-276): only files named here were written
// by AI Office, so only they are ever deleted. `destination` says where it
// was sent. `row_counts` and `schema_version` are recorded as it is made,
// for its test restore to be compared with; `test_database` names the
// temporary database while there is one, so a restart removes it.
export const backups = pgTable(
  "backups",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().unique(),
    /** `schedule` or `owner` (Back up now). */
    trigger: text("trigger").notNull(),
    destination: text("destination").notNull(),
    /** `making`, `testing`, `passed`, `failed` or `interrupted`. */
    status: text("status").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    /** The sha256 of its schema.sql. */
    schemaVersion: text("schema_version"),
    appVersion: text("app_version").notNull(),
    /** Each table's rows, by its name. */
    rowCounts: jsonb("row_counts"),
    error: text("error"),
    testDatabase: text("test_database"),
  },
  (table) => [
    index("backups_started_at_index").on(table.startedAt),
    check("backups_trigger", sql`${table.trigger} IN ('schedule', 'owner')`),
    check(
      "backups_status",
      sql`${table.status} IN ('making', 'testing', 'passed', 'failed', 'interrupted')`,
    ),
  ],
);

// MCP Servers (MCP Servers PRD, FR-277; ADR 0027): outside services the
// Owner added, each with one sign-in every caller allowed to use it shares.
// Its credentials (a pasted token, or an OAuth app's secret and the tokens
// it was given) are each sealed with ENCRYPTION_KEY for their own row and
// column, never read back by the API and sent only to their own server;
// `oauth` holds what is not secret about the sign-in. `state` is what the
// last answers said of it (FR-299); a paused server keeps its own.
export const mcpServers = pgTable(
  "mcp_servers",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** Its name as its tools carry it: `slack` in `slack__send_message`. */
    slug: text("slug").notNull().unique(),
    /** The MCP Catalogue entry it was added from; null for any other address. */
    service: text("service"),
    url: text("url").notNull(),
    /** `none`, `token` or `oauth`. */
    auth: text("auth").notNull(),
    /** Sealed: a pasted token. */
    token: text("token"),
    /** Sealed: the OAuth app's secret. */
    clientSecret: text("client_secret"),
    /** Sealed: what the service gave when the Owner signed in. */
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    /** The service's sign-in addresses, client ID and scopes; null for none. */
    oauth: jsonb("oauth"),
    /**
     * Sealed: its Advanced Configuration as JSON, the headers, query
     * parameters and body its requests are sent with; null for none.
     */
    advanced: text("advanced"),
    paused: boolean("paused").notNull().default(false),
    /** The MCP version it last answered in; null until it has. */
    protocolVersion: text("protocol_version"),
    /** `checking`, `working`, `slow`, `sign_in_needed` or `not_working`. */
    state: text("state").notNull(),
    stateSince: timestamp("state_since", { withTimezone: true }).notNull(),
    /** Failures in a row: two make it `not_working` (FR-300). */
    failures: integer("failures").notNull().default(0),
    // What is wrong (FR-301): its kind, the server's own words, redacted,
    // and when it began. All null while nothing is.
    errorKind: text("error_kind"),
    errorDetails: text("error_details"),
    errorSince: timestamp("error_since", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    /** When it last answered as it should: mends its lines (FR-304). */
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
    latencyMs: integer("latency_ms"),
    /** Its limits (FR-297), for each caller. */
    callsPerMinute: integer("calls_per_minute").notNull().default(60),
    maxResultBytes: integer("max_result_bytes").notNull().default(1048576),
    /** The action Notice that says it needs the Owner; null for none. */
    noticeId: text("notice_id"),
    /** The one that says its tools wait for a review; null for none. */
    toolsNoticeId: text("tools_notice_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("mcp_servers_name_unique").on(sql`lower(${table.name})`),
    check(
      "mcp_servers_name",
      sql`length(${table.name}) BETWEEN 1 AND 60 AND ${table.name} = btrim(${table.name})`,
    ),
    check("mcp_servers_slug", sql`${table.slug} ~ '^[a-z0-9_]{1,24}$'`),
    check("mcp_servers_auth", sql`${table.auth} IN ('none', 'token', 'oauth')`),
    check(
      "mcp_servers_sealed",
      sql`(${table.token} IS NULL OR ${table.token} LIKE 'aio1:%') AND (${table.clientSecret} IS NULL OR ${table.clientSecret} LIKE 'aio1:%') AND (${table.accessToken} IS NULL OR ${table.accessToken} LIKE 'aio1:%') AND (${table.refreshToken} IS NULL OR ${table.refreshToken} LIKE 'aio1:%') AND (${table.advanced} IS NULL OR ${table.advanced} LIKE 'aio1:%')`,
    ),
    check(
      "mcp_servers_state",
      sql`${table.state} IN ('checking', 'working', 'slow', 'sign_in_needed', 'not_working')`,
    ),
    check(
      "mcp_servers_error",
      sql`(${table.errorKind} IS NULL) = (${table.errorSince} IS NULL)`,
    ),
    check(
      "mcp_servers_limits",
      sql`${table.callsPerMinute} > 0 AND ${table.maxResultBytes} > 0 AND ${table.failures} >= 0`,
    ),
  ],
);

// Each tool an MCP Server offers (FR-287 to FR-289), as it last described
// itself, and the Owner's setting for it: off until they confirm one. A
// tool that is `new`, or `changed` since the Owner set it, waits for their
// review; `previous` is what a changed one said then. One the server no
// longer lists is kept, not `present`, so its setting is not lost, but is
// `changed` if it comes back different.
export const mcpServerTools = pgTable(
  "mcp_server_tools",
  {
    serverId: text("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Its place in the server's own list. */
    position: integer("position").notNull(),
    title: text("title"),
    description: text("description"),
    inputSchema: jsonb("input_schema").notNull(),
    /** The server's own label; null when it says nothing. */
    readOnly: boolean("read_only"),
    /** `allow`, `ask` or `off`. */
    setting: text("setting").notNull(),
    /** What AI Office suggests, or an import held (FR-288, FR-308). */
    suggestion: text("suggestion").notNull(),
    /** `new` or `changed` while it waits for the Owner; null otherwise. */
    review: text("review"),
    previous: jsonb("previous"),
    present: boolean("present").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.serverId, table.name] }),
    check(
      "mcp_server_tools_setting",
      sql`${table.setting} IN ('allow', 'ask', 'off') AND ${table.suggestion} IN ('allow', 'ask', 'off')`,
    ),
    // A tool the Owner has not reviewed is never on.
    check(
      "mcp_server_tools_review",
      sql`${table.review} IS NULL OR (${table.review} IN ('new', 'changed') AND ${table.setting} = 'off')`,
    ),
  ],
);

// Which callers may use an MCP Server (FR-284 to FR-286): an Agent, by its
// id, or one of the Owner's own tools' Gateway Keys, by the key's. No row,
// no access: a new server, Agent or key has none.
export const mcpServerAccess = pgTable(
  "mcp_server_access",
  {
    serverId: text("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    /** `agent` or `key`. */
    callerKind: text("caller_kind").notNull(),
    callerId: text("caller_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.serverId, table.callerKind, table.callerId],
    }),
    index("mcp_server_access_caller_idx").on(table.callerKind, table.callerId),
    check(
      "mcp_server_access_caller_kind",
      sql`${table.callerKind} IN ('agent', 'key')`,
    ),
  ],
);

// Each time an Agent asked, through its Floor's Manager, to use an MCP
// Server (MCP Servers PRD, §6.8): `waiting` on its Notice until the Owner
// accepts or declines it, or `withdrawn` when it no longer stands. An Agent
// has one waiting for each server at most. One answered is kept as long as
// the calls are, so a declined Agent does not ask again at once.
export const mcpAccessRequests = pgTable(
  "mcp_access_requests",
  {
    id: text("id").primaryKey(),
    serverId: text("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    /** Why, in the Agent's own words, redacted. */
    reason: text("reason").notNull(),
    /** `waiting`, `accepted`, `declined` or `withdrawn`. */
    status: text("status").notNull(),
    /** The Notice that asks the Owner; null until it is raised. */
    noticeId: text("notice_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    /** Which password's session answered. */
    answeredBy: text("answered_by"),
  },
  (table) => [
    uniqueIndex("mcp_access_requests_one_waiting")
      .on(table.serverId, table.agentId)
      .where(sql`${table.status} = 'waiting'`),
    index("mcp_access_requests_agent_idx").on(table.agentId, table.createdAt),
    check(
      "mcp_access_requests_status",
      sql`${table.status} IN ('waiting', 'accepted', 'declined', 'withdrawn') AND (${table.status} = 'waiting') = (${table.answeredAt} IS NULL)`,
    ),
  ],
);

// Each call to an MCP Server's tool (FR-298): who made it, how it ended and
// its inputs, redacted; never its result. It names its server and caller
// rather than referring to them, so it outlives both, for as long as
// Gateway request metadata is kept. One that asked the Owner is `waiting`
// until it is answered (FR-295); one still waiting when AI Office starts is
// refused then.
export const mcpCalls = pgTable(
  "mcp_calls",
  {
    id: text("id").primaryKey(),
    serverId: text("server_id").notNull(),
    serverName: text("server_name").notNull(),
    callerKind: text("caller_kind").notNull(),
    callerId: text("caller_id").notNull(),
    callerName: text("caller_name").notNull(),
    /** The Agent's Floor, and the issue it worked on; null for a key. */
    floorId: text("floor_id"),
    issue: integer("issue"),
    tool: text("tool").notNull(),
    outcome: text("outcome").notNull(),
    /** Where a failure happened: `caller`, `ai_office` or `server`. */
    place: text("place"),
    errorKind: text("error_kind"),
    /** Why AI Office, or the Owner, refused it. */
    refusal: text("refusal"),
    /** Redacted JSON, cut to a length worth keeping. */
    inputs: text("inputs").notNull(),
    /** What the Owner answered, when, and in whose session. */
    answer: text("answer"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answeredBy: text("answered_by"),
    noticeId: text("notice_id"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    durationMs: integer("duration_ms"),
  },
  (table) => [
    index("mcp_calls_server_idx").on(table.serverId, table.startedAt),
    index("mcp_calls_caller_idx").on(
      table.callerKind,
      table.callerId,
      table.startedAt,
    ),
    index("mcp_calls_started_at_idx").on(table.startedAt),
    check(
      "mcp_calls_caller_kind",
      sql`${table.callerKind} IN ('agent', 'key')`,
    ),
    check(
      "mcp_calls_outcome",
      sql`${table.outcome} IN ('waiting', 'ok', 'tool_error', 'failed', 'refused', 'not_answered')`,
    ),
    check(
      "mcp_calls_place",
      sql`${table.place} IS NULL OR ${table.place} IN ('caller', 'ai_office', 'server')`,
    ),
    check(
      "mcp_calls_answer",
      sql`${table.answer} IS NULL OR (${table.answer} IN ('allowed', 'refused') AND ${table.answeredAt} IS NOT NULL)`,
    ),
  ],
);

// Each Floor's weekly Bottleneck Reports (its own PRD, FR-616 to FR-626),
// one a week, kept until their Floor is deleted. What was suggested, what
// the Owner applied, and which later report judged it.
export const bottleneckReports = pgTable(
  "bottleneck_reports",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    /** The Monday the week began on. */
    week: text("week").notNull(),
    writtenAt: timestamp("written_at", { withTimezone: true }).notNull(),
    figures: jsonb("figures").notNull(),
    /** Null when it suggests nothing, and why in `noSuggestion`. */
    suggestion: jsonb("suggestion"),
    noSuggestion: text("no_suggestion").notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    /** The `config.changed` event applying it made. */
    appliedEventId: bigint("applied_event_id", { mode: "number" }),
    /** The Agent applying it added. */
    appliedAgentId: text("applied_agent_id"),
    /** When a later report judged it. */
    judgedAt: timestamp("judged_at", { withTimezone: true }),
    /** What this report says of an earlier one's suggestion. */
    verdict: jsonb("verdict"),
  },
  (table) => [
    uniqueIndex("bottleneck_reports_week").on(table.floorId, table.week),
    check(
      "bottleneck_reports_applied",
      sql`(${table.appliedAt} IS NULL OR ${table.suggestion} IS NOT NULL) AND (${table.judgedAt} IS NULL OR ${table.appliedAt} IS NOT NULL)`,
    ),
  ],
);

// The Code Map (its PRD, FR-627 to FR-631; ADR 0037): the commits mapped,
// each with its files. Each Floor's default branch's latest is kept, and
// others for 30 days.
export const codeMapCommits = pgTable(
  "code_map_commits",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    commit: text("commit").notNull(),
    /** Whether it is the latest of the default branch that was mapped. */
    isDefault: boolean("is_default").notNull(),
    /** The files mapped, as `[path, blob, dialect]`. */
    files: jsonb("files").notNull(),
    /** How many files its size limits left out. */
    leftOut: integer("left_out").notNull(),
    mappedAt: timestamp("mapped_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.floorId, table.commit] }),
    uniqueIndex("code_map_commits_default")
      .on(table.floorId)
      .where(sql`${table.isDefault}`),
    check("code_map_commits_left_out", sql`${table.leftOut} >= 0`),
  ],
);

// What the Code Map read of each file, by its content (its Git blob) and
// how it was parsed, so that a file is parsed once however many commits it
// is in. Deleted once no mapped commit has it.
export const codeMapFiles = pgTable(
  "code_map_files",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    blob: text("blob").notNull(),
    dialect: text("dialect").notNull(),
    /** `factsVersion` when it was parsed: another's is parsed again. */
    version: integer("version").notNull(),
    /** What ties it to other files, read for every file of a commit. */
    ties: jsonb("ties").notNull(),
    /** The names it uses and where, read only for files that may matter. */
    uses: jsonb("uses").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.floorId, table.blob, table.dialect, table.version],
    }),
  ],
);

// Which mapped commit of the default branch last changed a symbol's
// declaration (Code Map PRD, FR-631). One that has not changed since the
// Floor's first map has no row.
export const codeMapChanges = pgTable(
  "code_map_changes",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    name: text("name").notNull(),
    commit: text("commit").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.floorId, table.path, table.name] })],
);

// Competing Attempts (its PRD, FR-637 to FR-648; ADR 0038): each issue that
// two or three Models tried first, and which attempt carried on. Kept for 90
// days.
export const competitions = pgTable(
  "competitions",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    issue: integer("issue").notNull(),
    issueTitle: text("issue_title").notNull(),
    issueUrl: text("issue_url").notNull(),
    size: text("size"),
    /** The coder that made every attempt. */
    agentId: text("agent_id").notNull(),
    status: text("status").notNull(),
    chosenBy: text("chosen_by"),
    /** The reviewer that chose, by name as it was then. */
    reviewer: text("reviewer"),
    reason: text("reason").notNull().default(""),
    /** What asking the reviewer used. */
    choosingTokens: bigint("choosing_tokens", { mode: "number" })
      .notNull()
      .default(0),
    /** Estimated, in US dollars; null when its Model has no price. */
    choosingCost: doublePrecision("choosing_cost").default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    index("competitions_floor").on(table.floorId, table.issue, table.id),
    index("competitions_started_at").on(table.startedAt),
    check(
      "competitions_status",
      sql`${table.status} IN ('running', 'chosen', 'all_failed', 'nothing', 'interrupted') AND (${table.status} = 'running') = (${table.endedAt} IS NULL)`,
    ),
    check(
      "competitions_chosen_by",
      sql`${table.chosenBy} IS NULL OR ${table.chosenBy} IN ('tests', 'reviewer', 'smallest', 'fewest_failures')`,
    ),
    check(
      "competitions_counts",
      sql`${table.issue} > 0 AND ${table.choosingTokens} >= 0 AND (${table.size} IS NULL OR ${table.size} IN ('small', 'medium', 'large'))`,
    ),
  ],
);

// One Model's attempt. Its diff and test output are redacted before they
// are written here.
export const competingAttempts = pgTable(
  "competing_attempts",
  {
    competitionId: bigint("competition_id", { mode: "number" })
      .notNull()
      .references(() => competitions.id, { onDelete: "cascade" }),
    /** What the reviewer knew it as: A, B or C, in random order. */
    letter: text("letter").notNull(),
    aiProvider: text("ai_provider").notNull(),
    model: text("model").notNull(),
    status: text("status").notNull(),
    tests: text("tests"),
    failingTests: integer("failing_tests"),
    changedLines: integer("changed_lines").notNull().default(0),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
    cost: doublePrecision("cost"),
    chosen: boolean("chosen").notNull().default(false),
    problem: text("problem").notNull().default(""),
    diff: text("diff").notNull().default(""),
    testOutput: text("test_output").notNull().default(""),
  },
  (table) => [
    primaryKey({ columns: [table.competitionId, table.letter] }),
    uniqueIndex("competing_attempts_one_chosen")
      .on(table.competitionId)
      .where(sql`${table.chosen}`),
    check(
      "competing_attempts_status",
      sql`${table.letter} IN ('A', 'B', 'C') AND ${table.status} IN ('running', 'finished', 'failed', 'no_change', 'not_run') AND (${table.tests} IS NULL OR ${table.tests} IN ('passed', 'failed', 'could_not_run', 'no_command'))`,
    ),
    check(
      "competing_attempts_counts",
      sql`${table.changedLines} >= 0 AND ${table.tokens} >= 0 AND (${table.failingTests} IS NULL OR ${table.failingTests} >= 0)`,
    ),
  ],
);

// Dependency Upkeep (Dependency Upkeep PRD, FR-649): each Floor's setting,
// off without a row, and when it next runs.
export const dependencyUpkeepSettings = pgTable(
  "dependency_upkeep_settings",
  {
    floorId: text("floor_id")
      .primaryKey()
      .references(() => floors.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull(),
    /** 0 is Sunday. */
    day: integer("day").notNull(),
    time: text("time").notNull(),
    /** Null while it is off. */
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "dependency_upkeep_settings_when",
      sql`${table.day} BETWEEN 0 AND 6 AND ${table.enabled} = (${table.nextRunAt} IS NOT NULL)`,
    ),
  ],
);

// Its runs (FR-650 to FR-660). One a week makes a pull request, and one at
// a time on a Floor: the two partial unique indexes.
export const dependencyUpkeepRuns = pgTable(
  "dependency_upkeep_runs",
  {
    /** Its own id, which its issue's text carries. */
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    /** The Monday of its week, `YYYY-MM-DD`. */
    week: text("week").notNull(),
    status: text("status").notNull(),
    /** Whether its upgrades are chosen, so its issue may have been filed. */
    chosen: boolean("chosen").notNull().default(false),
    issue: integer("issue"),
    url: text("url"),
    pullRequest: integer("pull_request"),
    upgrades: jsonb("upgrades").notNull(),
    leftOut: jsonb("left_out").notNull(),
    majors: jsonb("majors").notNull(),
    reason: text("reason").notNull().default(""),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("dependency_upkeep_runs_floor").on(table.floorId, table.startedAt),
    uniqueIndex("dependency_upkeep_runs_one_a_week")
      .on(table.floorId, table.week)
      .where(sql`${table.status} NOT IN ('nothing', 'failed')`),
    uniqueIndex("dependency_upkeep_runs_one_open")
      .on(table.floorId)
      .where(sql`${table.status} IN ('choosing', 'working')`),
    check(
      "dependency_upkeep_runs_status",
      sql`${table.status} IN ('choosing', 'working', 'merged', 'closed', 'nothing', 'failed') AND (${table.status} NOT IN ('working', 'merged', 'closed') OR ${table.issue} IS NOT NULL)`,
    ),
  ],
);

// Migration Campaigns (Migration Campaigns PRD, FR-661 to FR-673): each
// one, its groups, and its Places. One at a time is under way on a Floor.
export const campaigns = pgTable(
  "campaigns",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    instructions: text("instructions").notNull(),
    pattern: text("pattern").notNull(),
    globs: text("globs").array().notNull(),
    groupSize: integer("group_size").notNull(),
    status: text("status").notNull(),
    /** What it waits for, or why it stopped. */
    waiting: text("waiting").notNull().default(""),
    /** The groups that failed in a row (FR-667). */
    failures: integer("failures").notNull().default(0),
    /** The pull request of the sample the Owner merged; null until then. */
    samplePullRequest: integer("sample_pull_request"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("campaigns_floor").on(table.floorId, table.id),
    uniqueIndex("campaigns_one_under_way")
      .on(table.floorId)
      .where(sql`${table.status} IN ('running', 'paused', 'stopped')`),
    check(
      "campaigns_status",
      sql`${table.status} IN ('confirming', 'running', 'paused', 'stopped', 'finished', 'ended')`,
    ),
    check(
      "campaigns_counts",
      sql`${table.groupSize} BETWEEN 1 AND 25 AND ${table.failures} >= 0`,
    ),
  ],
);

export const campaignGroups = pgTable(
  "campaign_groups",
  {
    campaignId: bigint("campaign_id", { mode: "number" })
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    /** Its own id, which its issue's text carries. */
    marker: text("marker").notNull(),
    sample: boolean("sample").notNull(),
    status: text("status").notNull(),
    files: text("files").array().notNull(),
    issue: integer("issue"),
    url: text("url"),
    pullRequest: integer("pull_request"),
    pullRequestUrl: text("pull_request_url"),
    /** The commit its merge made on the default branch. */
    mergeSha: text("merge_sha"),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    reason: text("reason").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.campaignId, table.number] }),
    index("campaign_groups_issue").on(table.issue),
    uniqueIndex("campaign_groups_one_under_way")
      .on(table.campaignId)
      .where(sql`${table.status} IN ('filing', 'working', 'merged')`),
    check(
      "campaign_groups_status",
      sql`${table.status} IN ('filing', 'working', 'merged', 'done', 'failed')`,
    ),
  ],
);

export const campaignPlaces = pgTable(
  "campaign_places",
  {
    campaignId: bigint("campaign_id", { mode: "number" })
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    state: text("state").notNull(),
    /** The group it is, or was last, in. */
    groupNumber: integer("group_number"),
    /** The order it is taken in: a failed group's go to the back. */
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.campaignId, table.path] }),
    check(
      "campaign_places_state",
      sql`${table.state} IN ('left', 'under_way', 'done', 'left_out', 'still_matches')`,
    ),
  ],
);

// Runners (Remote sandbox runners PRD, FR-674 to FR-687; ADR 0039): the
// Owner's other machines that run sandboxes. A Runner's key is kept only as
// its hash, and so is the code it was enrolled with, which works once.
// Removing a Runner deletes its row, and so its key.
export const runners = pgTable("runners", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique("runners_name"),
  keyHash: text("key_hash").notNull().unique("runners_key_hash"),
  capacity: integer("capacity").notNull(),
  enrolledAt: timestamp("enrolled_at", { withTimezone: true }).notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  /** Whether it should be connected: until it is lost or says it stops. */
  online: boolean("online").notNull().default(false),
});

export const runnerCodes = pgTable("runner_codes", {
  codeHash: text("code_hash").primaryKey(),
  name: text("name").notNull(),
  capacity: integer("capacity").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

// Each piece of work a Runner holds, on a lease (FR-680, FR-681). Its
// number is the row's id, so it only ever goes up, whichever Runner has it.
export const runnerLeases = pgTable(
  "runner_leases",
  {
    number: bigint("number", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    runnerId: text("runner_id")
      .notNull()
      .references(() => runners.id, { onDelete: "cascade" }),
    floorId: text("floor_id").notNull(),
    issue: integer("issue").notNull(),
    agentId: text("agent_id").notNull(),
    stage: text("stage").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** How it ended: null while it runs. */
    outcome: text("outcome"),
  },
  (table) => [
    index("runner_leases_running")
      .on(table.runnerId)
      .where(sql`${table.endedAt} IS NULL`),
    check(
      "runner_leases_outcome",
      sql`(${table.endedAt} IS NULL) = (${table.outcome} IS NULL) AND (${table.outcome} IS NULL OR ${table.outcome} IN ('finished', 'lost', 'removed', 'stopped'))`,
    ),
  ],
);

// What the Owner started on the Manager Screen (its PRD, FR-490), by the id
// made as its summary was shown: pressed twice, or again after a lost
// connection, it starts one piece of work. The id is claimed before
// anything starts, and given back when nothing did.
export const managerStarts = pgTable(
  "manager_starts",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    /** Its Starting Choice. */
    choice: text("choice").notNull(),
    /** The typed command that does exactly the same; null for none. */
    command: text("command"),
    /** The Owner's message it is kept as; null until then. */
    messageId: bigint("message_id", { mode: "number" }).references(
      () => managerChatMessages.id,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("manager_starts_message_idx").on(table.messageId)],
);

// The Next Step the Owner chose on one of the Manager's messages (Manager
// Screen PRD, FR-494), which it shows from then on.
export const managerNextSteps = pgTable("manager_next_steps", {
  messageId: bigint("message_id", { mode: "number" })
    .primaryKey()
    .references(() => managerChatMessages.id),
  /** The Next Step, by its id. */
  step: text("step").notNull(),
  label: text("label").notNull(),
  /** The typed command that does exactly the same; null for none. */
  command: text("command"),
  chosenAt: timestamp("chosen_at", { withTimezone: true }).notNull(),
});

// New Products (their PRD, FR-542): each one's step, kept as it changes, so
// it carries on after a restart, and can be stopped and picked up again. The
// repository is claimed by the one New Product that is not removed.
export const newProducts = pgTable(
  "new_products",
  {
    id: text("id").primaryKey(),
    /** The Floor it was started on. */
    startedOn: text("started_on")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    idea: text("idea").notNull(),
    kind: text("kind").notNull(),
    /** `owner/name` on GitHub. */
    repository: text("repository").notNull(),
    /** `repository`, `spec`, `scaffold`, `merge` or `ready`. */
    step: text("step").notNull(),
    /** Its own Floor, once its repository is ready. */
    floorId: text("floor_id").references(() => floors.id),
    /** Its first Spec's Grilling Session. */
    sessionId: bigint("session_id", { mode: "number" }).references(
      () => grillingSessions.id,
    ),
    /** Its Scaffold's pull request. */
    pullRequest: integer("pull_request"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("new_products_repository_unique")
      .on(sql`lower(${table.repository})`)
      .where(sql`${table.removedAt} IS NULL`),
    check(
      "new_products_step",
      sql`${table.step} IN ('repository', 'spec', 'scaffold', 'merge', 'ready')`,
    ),
    check(
      "new_products_kind",
      sql`${table.kind} IN ('web-app', 'api-service', 'library', 'static-site')`,
    ),
  ],
);

// Deployments (their PRD, FR-438 to FR-448; ADR 0031): each run of the
// Floor's own deployment workflow, for one Environment and one commit. A row
// is kept before GitHub is asked for its run, whose title carries the row's
// id, so a restart finds it again and starts no second one.
export const deployments = pgTable(
  "deployments",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    environment: text("environment").notNull(),
    /** The Environment's name, repository, branch and workflow, as then. */
    environmentName: text("environment_name").notNull(),
    repository: text("repository").notNull(),
    branch: text("branch").notNull(),
    workflow: text("workflow").notNull(),
    commitSha: text("commit_sha").notNull(),
    state: text("state").notNull(),
    /** The pull requests it brings, or that a rollback takes out. */
    pullRequests: jsonb("pull_requests")
      .$type<
        {
          number: number;
          title: string;
          url: string;
          migration?: boolean | undefined;
        }[]
      >()
      .notNull(),
    /** The Deployment a rollback is of; null for any other. */
    rollsBack: text("rolls_back"),
    reason: text("reason").notNull().default(""),
    runId: bigint("run_id", { mode: "number" }),
    runUrl: text("run_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** When it left the queue: its 60 minutes run from here. */
    startedAt: timestamp("started_at", { withTimezone: true }),
    /** When GitHub was asked for its run, and when it said yes. */
    requestedAt: timestamp("requested_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** When how it ended was told, and the Notice that says so. */
    toldAt: timestamp("told_at", { withTimezone: true }),
    noticeId: text("notice_id"),
    /** When the Owner said they saw this rollback (FR-446). */
    seenAt: timestamp("seen_at", { withTimezone: true }),
  },
  (table) => [
    index("deployments_floor_idx").on(table.floorId, table.createdAt),
    uniqueIndex("deployments_active_unique")
      .on(table.floorId, table.environment)
      .where(
        sql`${table.state} IN ('starting', 'running', 'waiting_for_github')`,
      ),
    uniqueIndex("deployments_waiting_unique")
      .on(table.floorId, table.environment)
      .where(sql`${table.state} = 'waiting'`),
    check(
      "deployments_environment",
      sql`${table.environment} IN ('staging', 'production')`,
    ),
    check(
      "deployments_state",
      sql`${table.state} IN ('waiting', 'starting', 'running', 'waiting_for_github', 'succeeded', 'failed', 'cancelled', 'unknown')`,
    ),
    check("deployments_commit", sql`${table.commitSha} ~ '^[0-9a-f]{40}$'`),
    check(
      "deployments_ended",
      sql`(${table.endedAt} IS NOT NULL) = (${table.state} IN ('succeeded', 'failed', 'cancelled', 'unknown'))`,
    ),
  ],
);

// How far each Floor's default branch has been looked at for a Deployment
// (FR-438), and the commit the Owner was last told is ready (FR-439).
export const deploymentWatches = pgTable("deployment_watches", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id, { onDelete: "cascade" }),
  repository: text("repository").notNull(),
  branch: text("branch").notNull(),
  /** The head when it was set up. */
  baselineSha: text("baseline_sha").notNull(),
  /** Everything up to this commit has been deployed, or was there before. */
  consideredSha: text("considered_sha").notNull(),
  /** The head last seen, and since when, for one that starts no check. */
  headSha: text("head_sha").notNull(),
  headAt: timestamp("head_at", { withTimezone: true }).notNull(),
  readySha: text("ready_sha"),
  noticeId: text("notice_id"),
});

// The tokens of the services a Floor is connected to: Sentry (Production
// Watch PRD, FR-449) and Unleash (Staged Rollouts PRD, FR-506). Each is
// sealed with ENCRYPTION_KEY for its Floor, service and address, so it is
// never sent to another address than the one it was given for.
export const serviceTokens = pgTable(
  "service_tokens",
  {
    /** The Floor, service and address, which the value is sealed for. */
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    service: text("service").notNull(),
    address: text("address").notNull(),
    /** Sealed; never in clear. */
    value: text("value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("service_tokens_unique").on(table.floorId, table.service),
    check(
      "service_tokens_service",
      sql`${table.service} IN ('sentry', 'unleash')`,
    ),
  ],
);

// Production Watch (its PRD, FR-449 to FR-462; ADR 0032): how reading each
// Floor's Sentry project goes. `connection` is what was read, so another
// project begins with a baseline of its own.
export const productionWatches = pgTable("production_watches", {
  floorId: text("floor_id")
    .primaryKey()
    .references(() => floors.id, { onDelete: "cascade" }),
  connection: text("connection").notNull(),
  /** When what was already there was read; null until it has been. */
  baselineAt: timestamp("baseline_at", { withTimezone: true }),
  /** When it was last read, whole. */
  readAt: timestamp("read_at", { withTimezone: true }),
  failures: integer("failures").notNull().default(0),
  reason: text("reason").notNull().default(""),
  /** The Notice that it cannot be read, while it cannot. */
  noticeId: text("notice_id"),
  /** The day the Owner was last told that the limit was reached. */
  limitDay: text("limit_day"),
  waiting: integer("waiting").notNull().default(0),
});

// The errors read there: only what FR-453 names, cleaned (FR-460).
export const productionErrors = pgTable(
  "production_errors",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    connection: text("connection").notNull(),
    /** Its id in Sentry. */
    errorId: text("error_id").notNull(),
    /** There at the first reading: nothing is filed for it. */
    baseline: boolean("baseline").notNull(),
    type: text("type").notNull(),
    message: text("message").notNull(),
    sentryUrl: text("sentry_url").notNull(),
    occurrences: bigint("occurrences", { mode: "number" }).notNull(),
    people: bigint("people", { mode: "number" }).notNull(),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull(),
    resolved: boolean("resolved").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("production_errors_unique").on(
      table.floorId,
      table.connection,
      table.errorId,
    ),
  ],
);

// The issues filed for them. A row is kept before its issue is filed, and
// the issue's text carries the row's id, so one interrupted is found again.
// An error has one issue that is not closed at most.
export const productionErrorIssues = pgTable(
  "production_error_issues",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    errorId: text("error_id")
      .notNull()
      .references(() => productionErrors.id, { onDelete: "cascade" }),
    issue: integer("issue"),
    url: text("url"),
    /** The frames in the repository's own code, cleaned. */
    frames: jsonb("frames")
      .$type<{ file: string; function: string; line: number | null }[]>()
      .notNull(),
    suspects: jsonb("suspects")
      .$type<
        { number: number; title: string; url: string; file: string | null }[]
      >()
      .notNull(),
    /** Whether the suspects are of a Deployment. */
    certain: boolean("certain").notNull(),
    /** The issue filed for it before, when it came back. */
    previousIssue: integer("previous_issue"),
    /** The one comment that holds the counts, and what it says. */
    commentId: bigint("comment_id", { mode: "number" }),
    counted: bigint("counted", { mode: "number" }).notNull(),
    countedAt: timestamp("counted_at", { withTimezone: true }).notNull(),
    /** When it was said that Sentry has the error resolved. */
    settledAt: timestamp("settled_at", { withTimezone: true }),
    /** When the issue was closed. */
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** The pull request the Owner said caused it (FR-459). */
    confirmedPullRequest: integer("confirmed_pull_request"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("production_error_issues_floor_idx").on(table.floorId),
    uniqueIndex("production_error_issues_open_unique")
      .on(table.errorId)
      .where(sql`${table.closedAt} IS NULL`),
    check(
      "production_error_issues_filed",
      sql`(${table.issue} IS NULL) = (${table.url} IS NULL)`,
    ),
  ],
);

// How many errors each reading found since the one before, for the figures
// of a Staged Rollout (Staged Rollouts PRD, FR-510).
export const productionErrorCounts = pgTable(
  "production_error_counts",
  {
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull(),
    occurrences: integer("occurrences").notNull(),
    newErrors: integer("new_errors").notNull(),
  },
  (table) => [primaryKey({ columns: [table.floorId, table.at] })],
);

// Staged Rollouts (their PRD, FR-506 to FR-517; ADR 0035): a flag in the
// Owner's Unleash, and the change the Owner chose that is not yet known to
// be made there, kept before Unleash is asked for it.
export const rollouts = pgTable(
  "rollouts",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    /** The Unleash, project and environment the flag is in. */
    connection: text("connection").notNull(),
    flag: text("flag").notNull(),
    issue: integer("issue"),
    steps: integer("steps").array().notNull(),
    hours: integer("hours").notNull(),
    state: text("state").notNull(),
    percent: integer("percent").notNull(),
    stepAt: timestamp("step_at", { withTimezone: true }),
    pending: jsonb("pending").$type<{ from: number; to: number }>(),
    suggestion: jsonb("suggestion").$type<{
      verdict: "widen" | "turn_off" | "too_few" | "wait";
      before: number;
      since: number;
      newErrors: number;
      hours: number;
      text: string;
    }>(),
    /** What the open Notice suggests, so each is said once a step. */
    noticeId: text("notice_id"),
    told: text("told"),
    removalIssue: integer("removal_issue"),
    removalUrl: text("removal_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("rollouts_floor_idx").on(table.floorId),
    uniqueIndex("rollouts_flag_unique")
      .on(table.floorId, table.flag)
      .where(sql`${table.state} IN ('off', 'rolling_out')`),
    check(
      "rollouts_state",
      sql`${table.state} IN ('off', 'rolling_out', 'finished', 'ended')`,
    ),
    check("rollouts_percent", sql`${table.percent} BETWEEN 0 AND 100`),
  ],
);

// Outcome Checks (their PRD, FR-518 to FR-524): the measure a Spec named,
// when its work was live, and the figures the Owner entered.
export const outcomeChecks = pgTable(
  "outcome_checks",
  {
    id: text("id").primaryKey(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id, { onDelete: "cascade" }),
    /** The Grilling Session whose Spec it is. */
    sessionId: bigint("session_id", { mode: "number" }).notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    outcome: jsonb("outcome")
      .$type<{
        measure: string;
        direction: "at_least" | "at_most";
        target: number;
        unit: string;
        days: number;
      }>()
      .notNull(),
    issues: integer("issues").array().notNull(),
    state: text("state").notNull(),
    ownerSays: boolean("owner_says").notNull(),
    liveAt: timestamp("live_at", { withTimezone: true }),
    dueAt: timestamp("due_at", { withTimezone: true }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    before: doublePrecision("before"),
    after: doublePrecision("after"),
    result: text("result"),
    noticeId: text("notice_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("outcome_checks_floor_idx").on(table.floorId),
    uniqueIndex("outcome_checks_session_unique").on(
      table.floorId,
      table.sessionId,
    ),
    check(
      "outcome_checks_state",
      sql`${table.state} IN ('being_built', 'not_live', 'counting', 'asked', 'done', 'dropped')`,
    ),
    check(
      "outcome_checks_result",
      sql`(${table.state} = 'done') = (${table.result} IS NOT NULL) AND (${table.result} IS NULL OR ${table.result} IN ('met', 'missed', 'cant_tell'))`,
    ),
  ],
);

/**
 * What Brief Output did on each Floor (its PRD, FR-786): totals, about, and
 * nothing any command printed.
 */
export const briefOutputTotals = pgTable(
  "brief_output_totals",
  {
    floorId: text("floor_id")
      .primaryKey()
      .references(() => floors.id),
    shortened: integer("shortened").notNull(),
    tokensSaved: bigint("tokens_saved", { mode: "number" }).notNull(),
    /** How often an Agent opened the file with the whole output. */
    opened: integer("opened").notNull(),
    /** How often one ran the command again without `brief`. */
    runAgain: integer("run_again").notNull(),
    since: timestamp("since", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "brief_output_totals_numbers",
      sql`${table.shortened} >= 0 AND ${table.tokensSaved} >= 0 AND ${table.opened} >= 0 AND ${table.runAgain} >= 0`,
    ),
  ],
);

// Paid Features (their PRD, FR-696 to FR-704): the optional features that can
// cost money, each off until the Owner turns it on. `imported_on` says that
// the last configuration imported had it on, which never turns it on here.
const paidFeatureNames = sql.raw(
  "'telegram', 'texts', 'calls', 'dictation', 'webhook_hooks', 'skill_proposals'",
);

export const paidFeatures = pgTable(
  "paid_features",
  {
    feature: text("feature").primaryKey(),
    enabled: boolean("enabled").notNull().default(false),
    importedOn: boolean("imported_on").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "paid_features_feature",
      sql`${table.feature} IN (${paidFeatureNames})`,
    ),
  ],
);

// Each Paid Feature's monthly limit (FR-699): `texts_and_calls` is Texts' and
// Calls' together. In tokens, or in money, as the Owner gave it and in US
// dollars at that day's rate. `warned_month` and `warned_percent` say which
// Notice was last raised (FR-704), so each comes once a month.
export const paidFeatureLimits = pgTable(
  "paid_feature_limits",
  {
    group: text("limit_group").primaryKey(),
    tokens: bigint("tokens", { mode: "number" }),
    amount: doublePrecision("amount"),
    currency: text("currency"),
    usd: doublePrecision("usd"),
    warnedMonth: text("warned_month"),
    warnedPercent: integer("warned_percent").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "paid_feature_limits_group",
      sql`${table.group} IN ('telegram', 'texts_and_calls', 'dictation', 'webhook_hooks', 'skill_proposals')`,
    ),
    check(
      "paid_feature_limits_limit",
      sql`(${table.tokens} IS NOT NULL AND ${table.tokens} > 0 AND ${table.usd} IS NULL AND ${table.amount} IS NULL AND ${table.currency} IS NULL) OR (${table.tokens} IS NULL AND ${table.usd} > 0 AND ${table.amount} > 0 AND ${table.currency} IS NOT NULL)`,
    ),
    check(
      "paid_feature_limits_warned",
      sql`${table.warnedPercent} IN (0, 80, 100) AND (${table.warnedMonth} IS NULL OR ${table.warnedMonth} ~ '^[0-9]{4}-[0-9]{2}$')`,
    ),
  ],
);

// What each Paid Feature used (FR-701): a text or a call at its estimated
// cost before it is sent, corrected once the provider gives the price, and
// each Model call as the AI Gateway records it. Kept 70 days, longer than
// any month.
export const paidFeatureUses = pgTable(
  "paid_feature_uses",
  {
    id: text("id").primaryKey(),
    feature: text("feature").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
    usd: doublePrecision("usd").notNull().default(0),
    /** Whether `usd` is still an estimate. */
    estimated: boolean("estimated").notNull().default(false),
  },
  (table) => [
    index("paid_feature_uses_feature_at").on(table.feature, table.at),
    check(
      "paid_feature_uses_feature",
      sql`${table.feature} IN (${paidFeatureNames})`,
    ),
    check(
      "paid_feature_uses_amounts",
      sql`${table.tokens} >= 0 AND ${table.usd} >= 0`,
    ),
  ],
);

// The Owner's Telegram bot (Telegram PRD, FR-705 to FR-719; ADR 0042), beside
// its Connection, which holds its token: the code to link with, as a hash;
// the account offered, then linked; the Floor it talks to; and which update
// is asked for next. Only `linked_user_id` in `linked_chat_id` is ever read.
export const telegramBots = pgTable(
  "telegram_bots",
  {
    connectionId: text("connection_id")
      .primaryKey()
      .references(() => connections.id, { onDelete: "cascade" }),
    nextUpdateId: bigint("next_update_id", { mode: "number" })
      .notNull()
      .default(0),
    /** Messages dropped unread: not from the linked account (FR-707). */
    ignored: integer("ignored").notNull().default(0),
    codeHash: text("code_hash"),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
    codeTries: integer("code_tries").notNull().default(0),
    offeredUserId: text("offered_user_id"),
    offeredChatId: text("offered_chat_id"),
    offeredName: text("offered_name"),
    linkedUserId: text("linked_user_id"),
    linkedChatId: text("linked_chat_id"),
    linkedName: text("linked_name"),
    linkedAt: timestamp("linked_at", { withTimezone: true }),
    floorId: text("floor_id").references(() => floors.id),
  },
  (table) => [
    check(
      "telegram_bots_code",
      sql`(${table.codeHash} IS NULL) = (${table.codeExpiresAt} IS NULL) AND ${table.codeTries} >= 0 AND ${table.ignored} >= 0`,
    ),
    check(
      "telegram_bots_offered",
      sql`(${table.offeredUserId} IS NULL) = (${table.offeredChatId} IS NULL) AND (${table.offeredUserId} IS NULL) = (${table.offeredName} IS NULL)`,
    ),
    check(
      "telegram_bots_linked",
      sql`(${table.linkedUserId} IS NULL) = (${table.linkedChatId} IS NULL) AND (${table.linkedUserId} IS NULL) = (${table.linkedAt} IS NULL) AND (${table.linkedUserId} IS NULL) = (${table.linkedName} IS NULL)`,
    ),
  ],
);

// The linked account's messages (FR-709): each kept, sealed, before Telegram
// is told it was read, so a restart neither loses one nor acts on it twice.
// Its text goes once it is acted on; the row stays a while, to know it by.
export const telegramMessages = pgTable(
  "telegram_messages",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    updateId: bigint("update_id", { mode: "number" }).notNull(),
    /** `received`, `acting` or `done`. */
    state: text("state").notNull(),
    /** Sealed with ENCRYPTION_KEY; null once acted on. */
    text: text("text"),
    /** The bot's message it replies to, if any. */
    replyTo: bigint("reply_to", { mode: "number" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    /** Whether it reached a Model, for the hourly limit (FR-718). */
    reachedModel: boolean("reached_model").notNull().default(false),
    /** The Manager chat's message it became, whose reply is owed. */
    chatMessageId: bigint("chat_message_id", { mode: "number" }).references(
      () => managerChatMessages.id,
      { onDelete: "set null" },
    ),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.updateId] }),
    index("telegram_messages_chat").on(table.chatMessageId),
    check(
      "telegram_messages_state",
      sql`${table.state} IN ('received', 'acting', 'done') AND (${table.state} = 'done' OR ${table.text} IS NOT NULL)`,
    ),
  ],
);

// What the bot asked (FR-712, FR-713), by its message's id, so a reply to it
// answers that question on the Floor that asked, whatever Floor is chosen.
// `subject` is the Open Decision or round; `fingerprint` tells whether it is
// still the same question.
export const telegramQuestions = pgTable(
  "telegram_questions",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    messageId: bigint("message_id", { mode: "number" }).notNull(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    subject: text("subject").notNull(),
    fingerprint: text("fingerprint").notNull(),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.messageId] }),
    index("telegram_questions_subject").on(
      table.connectionId,
      table.floorId,
      table.subject,
      table.fingerprint,
    ),
  ],
);

// Texts and calls (their PRD, FR-720 to FR-738; ADR 0043), one row beside the
// Twilio Connection: the Owner's number, sealed, and the code that confirms
// it; the Phone PIN, as a hash; which kinds of Notice may ring, after how
// long, and how often a day; and what a text and a minute's call cost.
export const phoneSettings = pgTable(
  "phone_settings",
  {
    connectionId: text("connection_id")
      .primaryKey()
      .references(() => connections.id, { onDelete: "cascade" }),
    number: text("number"),
    /** The number's last three digits, all of it that is ever shown. */
    numberHint: text("number_hint"),
    numberConfirmedAt: timestamp("number_confirmed_at", {
      withTimezone: true,
    }),
    codeHash: text("code_hash"),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
    codeTries: integer("code_tries").notNull().default(0),
    pinHash: text("pin_hash"),
    callKinds: text("call_kinds").array().notNull().default([]),
    waitMinutes: integer("wait_minutes").notNull().default(15),
    callsPerDay: integer("calls_per_day").notNull().default(5),
    textsPerDay: integer("texts_per_day").notNull().default(20),
    textPriceUsd: doublePrecision("text_price_usd"),
    callMinutePriceUsd: doublePrecision("call_minute_price_usd"),
  },
  (table) => [
    check(
      "phone_settings_number",
      sql`(${table.number} IS NULL) = (${table.numberHint} IS NULL) AND (${table.number} IS NULL OR (${table.number} LIKE 'aio1:%' AND ${table.numberHint} ~ '^[0-9]{3}$')) AND (${table.numberConfirmedAt} IS NULL OR ${table.number} IS NOT NULL)`,
    ),
    check(
      "phone_settings_code",
      sql`(${table.codeHash} IS NULL) = (${table.codeExpiresAt} IS NULL) AND ${table.codeTries} >= 0`,
    ),
    check(
      "phone_settings_kinds",
      sql`${table.callKinds} <@ ARRAY['failed_deployments', 'production_errors', 'questions', 'other_actions']`,
    ),
    check(
      "phone_settings_limits",
      sql`${table.waitMinutes} BETWEEN 0 AND 240 AND ${table.callsPerDay} BETWEEN 0 AND 50 AND ${table.textsPerDay} BETWEEN 0 AND 200`,
    ),
    check(
      "phone_settings_prices",
      sql`(${table.textPriceUsd} IS NULL OR ${table.textPriceUsd} > 0) AND (${table.callMinutePriceUsd} IS NULL OR ${table.callMinutePriceUsd} > 0)`,
    ),
  ],
);

// The Notices that may ring the Owner (FR-725 to FR-728): when each is due,
// how often it rang, and whether it is finished with. One never rings again
// after its second call.
export const phoneWaits = pgTable(
  "phone_waits",
  {
    noticeId: text("notice_id")
      .primaryKey()
      .references(() => notices.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    calls: integer("calls").notNull().default(0),
    doneAt: timestamp("done_at", { withTimezone: true }),
  },
  (table) => [
    index("phone_waits_due")
      .on(table.dueAt)
      .where(sql`${table.doneAt} IS NULL`),
    check("phone_waits_calls", sql`${table.calls} BETWEEN 0 AND 2`),
  ],
);

// Each text whose price Twilio has not given yet (FR-737, FR-738): kept
// until it has, so that a restart does not leave the estimate standing.
export const phoneTexts = pgTable("phone_texts", {
  deliveryId: text("delivery_id").primaryKey(),
  connectionId: text("connection_id")
    .notNull()
    .references(() => connections.id, { onDelete: "cascade" }),
  sid: text("sid").notNull(),
  /** Empty for the code that confirms a number while Texts are off. */
  useId: text("use_id").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
});

// Each call AI Office placed (FR-729 to FR-736). `address_hash` is of the
// address made for it, `step` of how many of Twilio's requests it took, so a
// request sent again is refused; `heard` is an answer not accepted yet,
// sealed, gone when the call ends. Never the PIN, nor what was said.
export const phoneCalls = pgTable(
  "phone_calls",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    addressHash: text("address_hash").notNull().unique(),
    sid: text("sid"),
    noticeIds: text("notice_ids").array().notNull(),
    /** Whether it may ask, or only tells (FR-736). */
    asks: boolean("asks").notNull(),
    state: text("state").notNull(),
    step: integer("step").notNull().default(0),
    pinTries: integer("pin_tries").notNull().default(0),
    pinPassed: boolean("pin_passed").notNull().default(false),
    /** The question being asked: its Floor, issue and what it asked. */
    question: jsonb("question"),
    heard: text("heard"),
    result: text("result"),
    useId: text("use_id"),
    deliveryId: text("delivery_id"),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    index("phone_calls_placed").on(table.placedAt),
    uniqueIndex("phone_calls_one_going")
      .on(table.connectionId)
      .where(sql`${table.endedAt} IS NULL`),
    check(
      "phone_calls_state",
      sql`${table.state} IN ('placed', 'pin', 'asking', 'confirming', 'ended') AND (${table.state} = 'ended') = (${table.endedAt} IS NOT NULL)`,
    ),
    check(
      "phone_calls_counts",
      sql`${table.step} >= 0 AND ${table.pinTries} BETWEEN 0 AND 3`,
    ),
    check(
      "phone_calls_heard",
      sql`${table.heard} IS NULL OR (${table.heard} LIKE 'aio1:%' AND ${table.pinPassed} AND ${table.endedAt} IS NULL)`,
    ),
  ],
);

// The weekly run's second part (Skill Proposals PRD, FR-757 to FR-765), as
// `correction_runs` is its first's: each run's outcome, and its tokens.
export const skillProposalRuns = pgTable(
  "skill_proposal_runs",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: text("outcome").notNull(),
    reason: text("reason").notNull().default(""),
    proposed: boolean("proposed").notNull().default(false),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    index("skill_proposal_runs_floor").on(table.floorId, table.id),
    check(
      "skill_proposal_runs_outcome",
      sql`${table.outcome} IN ('running', 'finished', 'skipped', 'failed') AND (${table.outcome} = 'running') = (${table.finishedAt} IS NULL)`,
    ),
    check("skill_proposal_runs_tokens", sql`${table.tokens} >= 0`),
  ],
);

// Skill Proposals (FR-760 to FR-763): one `SKILL.md` under `.agents/skills/`,
// new or changed, which waits (`proposed`) until the Owner opens it as a pull
// request (`opened`) or rejects it, with the merged issues it came from.
export const skillProposals = pgTable(
  "skill_proposals",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    floorId: text("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    description: text("description").notNull(),
    content: text("content").notNull(),
    /** The Skill's text it changes, as it was read; null for a new one. */
    before: text("before"),
    status: text("status").notNull().default("proposed"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    pullRequest: integer("pull_request"),
    url: text("url"),
  },
  (table) => [
    index("skill_proposals_floor").on(table.floorId, table.status),
    uniqueIndex("skill_proposals_waiting")
      .on(table.floorId, table.name)
      .where(sql`${table.status} = 'proposed'`),
    check(
      "skill_proposals_name",
      sql`${table.name} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(${table.name}) <= 64`,
    ),
    check(
      "skill_proposals_content",
      sql`length(${table.content}) BETWEEN 1 AND 20000`,
    ),
    check(
      "skill_proposals_status",
      sql`${table.status} IN ('proposed', 'opened', 'rejected') AND (${table.status} = 'proposed') = (${table.decidedAt} IS NULL) AND (${table.status} = 'opened') = (${table.pullRequest} IS NOT NULL AND ${table.url} IS NOT NULL)`,
    ),
  ],
);

export const skillProposalIssues = pgTable(
  "skill_proposal_issues",
  {
    proposalId: bigint("proposal_id", { mode: "number" })
      .notNull()
      .references(() => skillProposals.id, { onDelete: "cascade" }),
    issue: integer("issue").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.proposalId, table.issue] }),
    check("skill_proposal_issues_issue", sql`${table.issue} > 0`),
  ],
);
