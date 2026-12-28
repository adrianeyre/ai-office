import { redactedText } from "@ai-office/shared";

import type { ConfigChange, EventOfType } from "./schema.ts";

// Put back (Undo a settings change PRD, FR-215): which of the settings a
// `config.changed` event records can be returned to their earlier value,
// and why the others cannot. The web app says so beside each, and the
// server checks it again.
//
// Every setting a `config.changed` event can name is matched here, either
// to the settings page it is put back through or as unsupported. A new
// one that is neither is refused, and fails the server's test of them all
// (`put-back/routes.test.ts`).

type ConfigChanged = EventOfType<"config.changed">;

/** The settings pages a setting is put back through (FR-216). */
export type PutBackPage =
  | "activities"
  | "agent"
  | "aiAccount"
  | "aiProvider"
  | "autoRefresh"
  | "combo"
  | "comboSettings"
  | "communicationsAgent"
  | "currency"
  | "decisionModel"
  | "dependencyUpkeep"
  | "dictation"
  | "floor"
  | "floorSecret"
  | "floorSkill"
  | "floorSpendCaps"
  | "gitIdentity"
  | "headroomCheck"
  | "intake"
  | "issueTokenCaps"
  | "keepAlive"
  | "loadBalancing"
  | "lobbyCast"
  | "modelMapping"
  | "modelPrice"
  | "officeSpendCaps"
  | "officeTokenCaps"
  | "outboundProxy"
  | "ownerProfile"
  | "previews"
  | "promptBudget"
  | "promptCache"
  | "requestBodies"
  | "retention"
  | "retries"
  | "sandboxes"
  | "seasonalEvents"
  | "toolSearch"
  | "usageThrottling"
  | "watchdog"
  | "webhooks";

/** Where a setting is: its page, what the page is about, and its field. */
export interface PutBackPlace {
  readonly page: PutBackPage;
  /** What the page is about: an issue, a Skill and Role, a Model… */
  readonly of: readonly string[];
  /** The setting's path in the page's body; empty for all of it. */
  readonly field: string;
}

/**
 * Why a setting cannot be put back:
 * - `hidden`: a credential, or a value the redactor hid part of;
 * - `long`: a long text, recorded by its length alone;
 * - `gone`: a thing deleted, which is not brought back;
 * - `unsupported`: not a setting with an earlier value to return to, or
 *   one only its own page may change.
 */
export type PutBackBlock = "hidden" | "long" | "gone" | "unsupported";

/** Each reason, as the Activity Feed says it. */
export const putBackBlockText: Readonly<Record<PutBackBlock, string>> = {
  hidden: "value hidden",
  long: "text not kept",
  gone: "no longer exists",
  unsupported: "cannot be put back here",
};

interface Rule {
  readonly scope: ConfigChanged["scope"];
  /** Its groups are `of`, and one named `field` the field. */
  readonly key: RegExp;
  readonly to: PutBackPage | "gone" | "unsupported";
  /** Whether the page is one of several, which `subjectId` names. */
  readonly subject?: true;
}

/** The first rule that matches a setting applies. */
const rules: readonly Rule[] = [
  // The office.
  { scope: "office", key: /^gitIdentity$/, to: "gitIdentity" },
  { scope: "office", key: /^intake\.(?<field>.+)$/, to: "intake" },
  { scope: "office", key: /^sandboxes\.(?<field>.+)$/, to: "sandboxes" },
  { scope: "office", key: /^previews\.(?<field>.+)$/, to: "previews" },
  // Where a copy of everything goes needs a fresh proof of the Owner (Backups
  // PRD), which only its own page asks for.
  { scope: "office", key: /^backups\./, to: "unsupported" },
  // Turning one on can cost money and needs a limit (Paid Features PRD,
  // FR-699), which only its own card asks for.
  { scope: "office", key: /^paidFeatures\./, to: "unsupported" },
  { scope: "office", key: /^tokenCaps\.(?<field>.+)$/, to: "officeTokenCaps" },
  { scope: "office", key: /^(?<field>headroomCheck)$/, to: "headroomCheck" },
  { scope: "office", key: /^(?<field>lookUpTools)$/, to: "toolSearch" },
  { scope: "office", key: /^spendCaps\.(?<field>.+)$/, to: "officeSpendCaps" },
  { scope: "office", key: /^retention\.(?<field>.+)$/, to: "retention" },
  { scope: "office", key: /^promptBudget\.(?<field>.+)$/, to: "promptBudget" },
  {
    scope: "office",
    key: /^decisionModel\.(?<field>.+)$/,
    to: "decisionModel",
  },
  { scope: "office", key: /^dictation\.(?<field>model)$/, to: "dictation" },
  { scope: "office", key: /^ownerProfile\.(?<field>.+)$/, to: "ownerProfile" },
  { scope: "office", key: /^seasonalEvents$/, to: "seasonalEvents" },
  { scope: "office", key: /^watchdog\.(?<field>.+)$/, to: "watchdog" },
  { scope: "office", key: /^currency\.(?<field>.+)$/, to: "currency" },
  { scope: "office", key: /^lobbyCast\.([^.]+)$/, to: "lobbyCast" },
  {
    scope: "office",
    key: /^aiProviders\.(.+)\.(?<field>defaultModel)$/,
    to: "aiProvider",
  },
  { scope: "office", key: /^webhooks\.(?<field>enabled)$/, to: "webhooks" },
  { scope: "office", key: /^configuration\.imported$/, to: "unsupported" },
  // The AI Gateway.
  {
    scope: "gateway",
    key: /^requestBodies\.(?<field>.+)$/,
    to: "requestBodies",
  },
  {
    scope: "gateway",
    key: /^loadBalancing\.(?<field>.+)$/,
    to: "loadBalancing",
  },
  { scope: "gateway", key: /^retries\.(?<field>.+)$/, to: "retries" },
  {
    scope: "gateway",
    key: /^usageThrottling\.(?<field>.+)$/,
    to: "usageThrottling",
  },
  { scope: "gateway", key: /^promptCache\.(?<field>.+)$/, to: "promptCache" },
  { scope: "gateway", key: /^autoRefresh\.(?<field>.+)$/, to: "autoRefresh" },
  {
    scope: "gateway",
    key: /^comboSettings\.(?<field>.+)$/,
    to: "comboSettings",
  },
  { scope: "gateway", key: /^keepAlive\.(?<field>.+)$/, to: "keepAlive" },
  {
    scope: "gateway",
    key: /^outboundProxy\.(?<field>.+)$/,
    to: "outboundProxy",
  },
  { scope: "gateway", key: /^modelPrices\.(.+)$/, to: "modelPrice" },
  { scope: "gateway", key: /^combos\.deleted$/, to: "gone" },
  { scope: "gateway", key: /^combos\.added$/, to: "unsupported" },
  {
    scope: "gateway",
    key: /^combos\.(?<field>name|modelFamilies|slots|enabled)$/,
    to: "combo",
    subject: true,
  },
  { scope: "gateway", key: /^modelMappings\.deleted$/, to: "gone" },
  { scope: "gateway", key: /^modelMappings\.added$/, to: "unsupported" },
  {
    scope: "gateway",
    key: /^modelMappings\.changed$/,
    to: "modelMapping",
    subject: true,
  },
  { scope: "gateway", key: /^aiAccounts\.deleted$/, to: "gone" },
  {
    scope: "gateway",
    key: /^aiAccounts\.(?:added|imported|limitsReset|reauthenticated)$/,
    to: "unsupported",
  },
  {
    scope: "gateway",
    key: /^aiAccounts\.(?<field>name|priority|paused|fiveHourPauseThreshold|weeklyPauseThreshold|forcedModel|extraUsage|contextWindow)$/,
    to: "aiAccount",
    subject: true,
  },
  // A key may sign in, so widening one needs a fresh proof of the Owner
  // (A1-3), which only its own page asks for.
  { scope: "gateway", key: /^gatewayKeys\.revoked$/, to: "gone" },
  { scope: "gateway", key: /^gatewayKeys\./, to: "unsupported" },
  // An MCP Server gives Agents and API keys the Owner's accounts, so giving
  // access or loosening a tool needs a fresh proof of the Owner (MCP Servers
  // PRD, FR-290), which only its own page asks for.
  { scope: "mcp", key: /./, to: "unsupported" },
  // A Floor.
  { scope: "floor", key: /^activities$/, to: "activities" },
  {
    scope: "floor",
    key: /^issues\.(\d+)\.tokenCaps\.(?<field>daily|monthly)$/,
    to: "issueTokenCaps",
  },
  {
    scope: "floor",
    key: /^spendCaps\.(?<field>daily|monthly)$/,
    to: "floorSpendCaps",
  },
  {
    scope: "floor",
    key: /^dependencyUpkeep\.(?<field>enabled|day|time)$/,
    to: "dependencyUpkeep",
  },
  { scope: "floor", key: /^skills\.[^.]+\.reviewed$/, to: "unsupported" },
  { scope: "floor", key: /^skills\.([^.]+)\.([^.]+)$/, to: "floorSkill" },
  {
    scope: "floor",
    key: /^secrets\.([^.]+)\.(?<field>stages)$/,
    to: "floorSecret",
  },
  {
    scope: "floor",
    key: /^(?<field>name|defaultBranch|setupCommand|testCommand|previewCommand|previewPort|briefOutput|mergePolicy|roundCap|stallDetection|proofsRequired|ownerOnlyPaths|changedLinesLimit|mergeUpTo|sensitivePaths|testStrength|testStrengthMinutes|regressionBudgets|budgetBuildCommand|budgetBuildOutput|budgetPages|budgetBundlePercent|budgetBundleKb|budgetSpeedBlocks|flakyChecks|exploratoryQa|exploratoryMinutes|exploratoryTokens|mergeWatch|tokenCaps(?:\.(?:daily|monthly))?|concurrencyLimit|priority|requiredReviewerAgentIds|planApproval|mostAgents|spinOffFromChat|hourlyStatusUpdates|workHours|freshStartThreshold|learnFromCorrections|corrections(?:Day|Time|TokenCap)|skillProposals(?:TokenCap)?|alertSeverities|deployments|productionWatch|stagedRollouts|competingAttempts|gitIdentity)$/,
    to: "floor",
  },
  // An Agent.
  { scope: "agent", key: /^(?:leaving|role)$/, to: "unsupported" },
  {
    scope: "agent",
    key: /^(?<field>name|aiProvider|modelOverride|effort|extraInstructions|enabled|tokenCaps(?:\.(?:daily|monthly))?|freshStartThreshold|sizes|setups|skills|avatar)$/,
    to: "agent",
  },
  // The Communications Agent, Google sign-in and how the Owner signs in.
  {
    scope: "communications",
    key: /^(?<field>name|aiProvider|modelOverride|enabled|avatar)$/,
    to: "communicationsAgent",
  },
  // A client is its id and its secret together, and the secret is hidden.
  { scope: "google", key: /^clientId$/, to: "unsupported" },
  {
    scope: "security",
    key: /^(?:ownerPasswords|passkeys|totp)\./,
    to: "unsupported",
  },
];

/** Whether AI Office knows the setting: put back, or listed as not. */
export const knowsSetting = (
  scope: ConfigChanged["scope"],
  key: string,
): boolean => rules.some((rule) => rule.scope === scope && rule.key.test(key));

/** Where one setting of `event` is put back, or why it cannot be. */
export function putBackPlace(
  event: ConfigChanged,
  change: ConfigChange,
): PutBackPlace | PutBackBlock {
  if ("hidden" in change) {
    return "hidden";
  }
  for (const { scope, key, to, subject } of rules) {
    const found = scope === event.scope ? key.exec(change.key) : null;
    if (found === null) {
      continue;
    }
    if (to === "gone" || to === "unsupported") {
      return to;
    }
    if ("characters" in change) {
      return "long";
    }
    if (JSON.stringify(change.before).includes(redactedText)) {
      return "hidden";
    }
    // Recorded before AI Office kept which one it was.
    if (subject && event.subjectId === undefined) {
      return "unsupported";
    }
    const field = found.groups?.["field"];
    return {
      page: to,
      of: subject
        ? [event.subjectId ?? ""]
        : [...found]
            .slice(1)
            // A group the setting's name has no part for is undefined.
            .filter((group: string | undefined) => group !== undefined)
            .filter((group) => group !== field),
      field: field ?? "",
    };
  }
  return "characters" in change ? "long" : "unsupported";
}

/** Why a setting cannot be put back; undefined when it can. */
export function putBackBlock(
  event: ConfigChanged,
  change: ConfigChange,
): PutBackBlock | undefined {
  const place = putBackPlace(event, change);
  return typeof place === "string" ? place : undefined;
}
