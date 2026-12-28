// Every setting Office Search can find (Office search PRD, FR-360, FR-364):
// its name, what it does, and its place, the page and the element there.
// Names and words only, never what a setting is set to. A Floor's settings
// are offered once for each Floor.

export interface CataloguedSetting {
  readonly name: string;
  readonly description: string;
  /** Its page; `{floor}` stands for the Floor's id. */
  readonly path: string;
  /** The id of its element on that page; none for the page itself. */
  readonly anchor?: string;
}

const floorPage = "/floor-settings/{floor}";

const onFloor = (
  anchor: string,
  name: string,
  description: string,
): CataloguedSetting => ({ name, description, path: floorPage, anchor });

/** The settings each Floor has of its own. */
export const floorSettingsCatalogue: readonly CataloguedSetting[] = [
  onFloor("floor-name", "Name", "What this Floor is called everywhere."),
  onFloor(
    "floor-default-branch",
    "Default branch",
    "Pull requests merge into it.",
  ),
  onFloor(
    "floor-setup-command",
    "Setup command",
    "Run in the sandbox before work starts.",
  ),
  onFloor(
    "floor-test-command",
    "Test command",
    "Run in the sandbox to test the work.",
  ),
  onFloor(
    "floor-preview-command",
    "Start command",
    "Runs the app for a Preview of a pull request.",
  ),
  onFloor(
    "floor-preview-port",
    "Port",
    "Where the Start command serves the app for a Preview.",
  ),
  onFloor(
    "floor-merge-policy",
    "Merge Policy",
    "What happens to a pull request that passes its Review Loop.",
  ),
  onFloor(
    "floor-sensitive-paths",
    "Sensitive paths",
    "Files whose changes make a pull request's Risk Score High.",
  ),
  onFloor(
    "floor-test-strength",
    "Test Strength",
    "Plants small breaks in changed lines to see whether the tests notice.",
  ),
  onFloor(
    "floor-regression-budgets",
    "Regression Budgets",
    "Limits on bundle size, new accessibility problems and page speed.",
  ),
  onFloor(
    "floor-exploratory-qa",
    "Exploratory QA",
    "The QA Agent uses a pull request's app as a careless person would.",
  ),
  onFloor(
    "floor-brief-output",
    "Brief Output",
    "Shows Agents what matters of a long test run, and keeps the whole.",
  ),
  onFloor(
    "floor-flaky-tests",
    "Flaky tests",
    "Tests that fail at random, and their Quarantines.",
  ),
  onFloor(
    "floor-merge-watch",
    "Merge Watch",
    "Reads the default branch's checks after every merge, and holds automatic merges while it is broken.",
  ),
  onFloor(
    "floor-round-cap",
    "Round Cap",
    "Review Loop rounds before the pull request goes to you.",
  ),
  onFloor(
    "floor-stall-detection",
    "Stall detection",
    "Sends a Review Loop that is getting nowhere to you early.",
  ),
  onFloor(
    "floor-proofs-required",
    "Proofs required",
    "Reviewers prove the bugs they block on.",
  ),
  onFloor(
    "floor-owner-only-paths",
    "Owner-only Paths",
    "Files whose changes always go to you.",
  ),
  onFloor(
    "floor-changed-lines-limit",
    "Changed-lines limit",
    "A bigger pull request goes to you.",
  ),
  onFloor(
    "floor-fresh-start-threshold",
    "Fresh Start threshold",
    "The Context Usage at which a sandbox Agent starts afresh from a summary.",
  ),
  onFloor(
    "floor-daily-token-cap",
    "Daily Token Cap",
    "Tokens a day for this Floor.",
  ),
  onFloor(
    "floor-monthly-token-cap",
    "Monthly Token Cap",
    "Tokens a month for this Floor.",
  ),
  onFloor(
    "floor-concurrency-limit",
    "Concurrency limit",
    "Sandboxes this Floor may run at once.",
  ),
  onFloor(
    "floor-most-agents",
    "Most Agents",
    "How many Agents the Floor may have, Contractors included.",
  ),
  onFloor(
    "floor-priority",
    "Priority",
    "Queued work on a higher-priority Floor starts first.",
  ),
  onFloor(
    "floor-git-name",
    "Commit author name",
    "Who this Floor's commits are by.",
  ),
  onFloor(
    "floor-git-email",
    "Commit author email",
    "The email this Floor's commits are by.",
  ),
  onFloor(
    "floor-plan-approval",
    "Plan approval",
    "Whether a Batch's Plan waits for you before work starts.",
  ),
  onFloor(
    "floor-spin-off-from-chat",
    "Work from chat",
    "The Manager files issues and starts work you ask for in its chat.",
  ),
  onFloor(
    "floor-hourly-status-updates",
    "Hourly Status updates",
    "The Manager gives a Status update every hour while there is work.",
  ),
  onFloor(
    "floor-learn-from-corrections",
    "Learn from Corrections",
    "A weekly run proposes Guidelines from your Corrections: its day, time and tokens.",
  ),
  onFloor(
    "floor-skill-proposals",
    "Skill Proposals",
    "The weekly run proposes a Skill from steps Agents repeat on merged issues: its switch and tokens.",
  ),
  onFloor(
    "floor-work-hours",
    "Work Hours",
    "When this Floor's Agents may start work.",
  ),
  onFloor(
    "floor-spend-caps",
    "Spend Caps",
    "The most this Floor may spend a day and a month on AI Accounts billed by use.",
  ),
  onFloor(
    "guidelines",
    "Guidelines",
    "The repository's rules for Agents, and approving a changed one.",
  ),
  onFloor(
    "hooks",
    "Hooks",
    "Work Agents do on their own when something happens on the Floor.",
  ),
  onFloor(
    "recurring-goals",
    "Recurring Goals",
    "Goals the Manager plans on a schedule.",
  ),
  onFloor(
    "request-inbox",
    "Request inbox",
    "Issues other people opened, to adopt or dismiss.",
  ),
  onFloor(
    "security-alerts",
    "Security alerts",
    "Which severities of GitHub's alerts are filed as issues.",
  ),
  onFloor(
    "dependency-upkeep",
    "Dependency Upkeep",
    "One pull request of tested upgrades a week, which you merge.",
  ),
  onFloor(
    "deployments",
    "Deployments",
    "The workflow and Environments this Floor deploys with.",
  ),
  onFloor(
    "production-watch",
    "Production Watch",
    "The Sentry project whose new errors are filed as issues, and its limit a day.",
  ),
  onFloor(
    "staged-rollouts",
    "Staged Rollouts",
    "The Unleash whose flags widen a change step by step, as you approve.",
  ),
  onFloor(
    "outcome-checks",
    "Outcome Checks",
    "What each Spec was to change for people, and whether it did.",
  ),
  onFloor(
    "reviewer-trials",
    "Reviewer trials",
    "Known Bugs, and comparing reviewer Models over them.",
  ),
  onFloor(
    "coder-trials",
    "Coder trials",
    "Trying another Model, instructions or Skills for a coder on finished issues.",
  ),
  onFloor(
    "model-recommendations",
    "Model Recommendations",
    "Cheaper Models that do an Agent's work well enough, for each Size.",
  ),
  onFloor(
    "bottleneck-reports",
    "Bottleneck Reports",
    "Where issues wait each week, and one suggested change.",
  ),
  onFloor(
    "competing-attempts",
    "Competing Attempts",
    "Which issues several Models each try first, and how the last ones went.",
  ),
  onFloor(
    "floor-skills",
    "Skills",
    "Which Skills this Floor's Agents may use.",
  ),
  onFloor(
    "floor-secrets",
    "Floor Secrets",
    "Secrets this Floor's sandboxes are given.",
  ),
  {
    name: "Agents",
    description:
      "This Floor's Agents: their names, Models, effort, instructions, Token Caps and Role memory.",
    path: "/agent-settings?floor={floor}",
  },
];

const general = "/general-settings";
const ai = "/ai-settings";

const on = (
  path: string,
  anchor: string,
  name: string,
  description: string,
): CataloguedSetting => ({ name, description, path, anchor });

/** The settings of the whole Office. */
export const officeSettingsCatalogue: readonly CataloguedSetting[] = [
  on(general, "appearance", "Appearance", "Light, dark or as your device is."),
  on(general, "currency", "Currency", "What estimated costs are shown in."),
  on(
    general,
    "paid-features",
    "Paid Features",
    "The features that can cost money: each one's switch and monthly limit.",
  ),
  on(
    general,
    "seasonal-events",
    "Seasonal events",
    "Decorations in the Office through the year.",
  ),
  on(
    general,
    "role-library",
    "Role library",
    "The Roles Agents fill, and their instructions.",
  ),
  on(
    general,
    "floor-templates",
    "Floor Templates",
    "What a new Floor starts with.",
  ),
  on(
    general,
    "office-skills",
    "Skills",
    "The Office's Skills: add, edit or upload one.",
  ),
  on(
    general,
    "office-wide-memory",
    "Office-wide memory",
    "What every Agent on every Floor is told.",
  ),
  on(
    general,
    "prompt-budgets",
    "Prompt budgets",
    "How much memory and Guidelines a prompt may hold.",
  ),
  on(
    general,
    "intake",
    "Intake",
    "Your GitHub login, and how often issues are looked for.",
  ),
  on(
    general,
    "github-webhooks",
    "GitHub webhooks",
    "Hears of changes on GitHub at once.",
  ),
  on(
    general,
    "sandboxes",
    "Sandboxes",
    "How many run at once, and what each may use.",
  ),
  {
    name: "Runners",
    description: "Your other machines that run sandboxes: add or remove one.",
    path: "/general-settings/runners",
  },
  on(
    general,
    "previews",
    "Previews",
    "The domain pull requests' Previews are served from, and how many run.",
  ),
  on(general, "watchdog", "Watchdog", "Stops an Agent that has stalled."),
  on(
    general,
    "git-identity",
    "Git identity",
    "The name and email commits are by.",
  ),
  on(
    general,
    "prompt-cache",
    "Prompt cache TTL",
    "How long AI Providers keep a prompt cached.",
  ),
  on(
    general,
    "retention",
    "Retention",
    "How long history is kept: requests, the Activity Feed, Notices.",
  ),
  on(
    general,
    "storage",
    "Storage",
    "How much history takes, and deleting the oldest.",
  ),
  on(
    general,
    "backups",
    "Backups",
    "Daily encrypted copies of the database, and where they are kept.",
  ),
  on(
    general,
    "configuration",
    "Configuration",
    "Export or import the Office's settings.",
  ),
  on(
    general,
    "browser-notifications",
    "Browser notifications",
    "Tells you of a new Notice, with a sound if you like.",
  ),
  on(
    general,
    "communications",
    "Communications",
    "Connections to Slack, email, ntfy and others.",
  ),
  on(
    general,
    "two-step-sign-in",
    "Two-step sign-in (TOTP)",
    "A code from your authenticator app, and recovery codes.",
  ),
  on(
    general,
    "version",
    "Version",
    "The version running, and whether a newer one is out.",
  ),
  on(
    "/floor-settings",
    "github",
    "GitHub",
    "The GitHub Apps and access tokens the Office works through.",
  ),
  on("/floor-settings", "floors", "Floors", "Add, rename or archive a Floor."),
  on(
    ai,
    "ai-accounts",
    "AI Accounts",
    "The subscriptions and API keys the AI Gateway serves from.",
  ),
  on(
    ai,
    "ai-providers",
    "AI Providers",
    "Which are on, and each one's default Model.",
  ),
  on(
    ai,
    "decision-model",
    "Decision Model",
    "Judges triage and Notices before a Model is asked.",
  ),
  on(
    ai,
    "dictation",
    "Dictation",
    "The Model that turns what you say into text.",
  ),
  on(
    ai,
    "load-balancing",
    "Load balancing",
    "How requests are shared between AI Accounts.",
  ),
  on(
    ai,
    "usage-throttling",
    "Usage throttling",
    "Paces an account's five-hour and weekly limits.",
  ),
  on(
    ai,
    "auto-refresh",
    "Auto-refresh",
    "Keeps AI Accounts' sign-ins and usage up to date.",
  ),
  on(
    ai,
    "keep-alive",
    "Prompt-cache keep-alive",
    "Keeps an Agent's prompt cached between turns.",
  ),
  on(
    ai,
    "retries",
    "Retries",
    "How often a failed model request is tried again.",
  ),
  on(
    ai,
    "outbound-proxy",
    "Outbound proxy",
    "The proxy requests to AI Providers go through.",
  ),
  on(ai, "combos", "Combos", "Models tried in order when one fails."),
  on(
    ai,
    "model-mappings",
    "Model mappings",
    "Serves one Model in place of another.",
  ),
  on(
    ai,
    "gateway-keys",
    "Gateway Keys",
    "Keys for your own tools to use the AI Gateway.",
  ),
  on(
    ai,
    "model-prices",
    "Model prices",
    "What estimated costs are worked out from.",
  ),
  on(
    ai,
    "request-history",
    "Request history",
    "Whether prompts and replies are kept.",
  ),
  on(
    ai,
    "token-caps",
    "Token Caps",
    "The Office's daily and monthly limits, and each issue's.",
  ),
  on(
    ai,
    "headroom-check",
    "Headroom Check",
    "Holds an issue until its Token Caps can probably finish it.",
  ),
  on(
    ai,
    "tool-search",
    "Tool search",
    "Whether Agents with many MCP tools look up the ones they need.",
  ),
  on(
    ai,
    "spend-caps",
    "Spend Caps",
    "The most the Office may spend a day and a month on AI Accounts billed by use.",
  ),
  {
    name: "Owner passwords",
    description: "Passwords and passcodes to sign in with, and API keys.",
    path: "/api-keys",
  },
  {
    name: "Passkeys",
    description: "Sign in with your device or a security key.",
    path: "/api-keys",
  },
  {
    name: "MCP Servers",
    description: "The tools from MCP Servers that Agents may use.",
    path: "/mcp-servers",
  },
];

/** Where a setting is, on a Floor when it is one of a Floor's. */
export const settingHref = (
  setting: CataloguedSetting,
  floorId?: string,
): string =>
  setting.path.replace("{floor}", encodeURIComponent(floorId ?? "")) +
  (setting.anchor === undefined ? "" : `#${setting.anchor}`);
