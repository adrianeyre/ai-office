import type { McpServer } from "./mcp-servers.ts";

// The MCP Catalogue (MCP Servers PRD, FR-278 and FR-337 to FR-341): the
// services AI Office knows how to connect to, each with its server's address,
// one category, how to sign in to it, and the steps that takes, with links to
// the service's own documentation. Data only: a server added from it is like
// any other, and any address can be added without it.
//
// An entry goes in only when its server answers AI Office at this address and
// the service's own documentation covers it. `pnpm mcp:check-catalogue` asks
// every address again. Services that admit only clients they have approved,
// or that take a key other than as a bearer token, are left out: they are
// listed in docs/verification/mcp-catalogue.md.

/** What a service is mostly for; each has exactly one. */
export const mcpCategories = {
  communication: "Communication",
  calendar: "Email & calendar",
  files: "Files & documents",
  projects: "Project management",
  development: "Development",
  cloud: "Cloud & hosting",
  data: "Databases & data",
  monitoring: "Monitoring",
  design: "Design",
  sales: "Sales & CRM",
  marketing: "Marketing",
  support: "Support",
  finance: "Finance & payments",
  automation: "Automation",
  search: "Search & web",
  media: "AI & media",
} as const;
export type McpCategory = keyof typeof mcpCategories;

/**
 * How AI Office signs in, which is an entry's type: `oauth` where the service
 * registers AI Office by itself, `oauth_app` where the Owner registers an app
 * there first, `token` for one pasted, `none` where it asks for nothing.
 */
export const mcpSignInTypes = {
  oauth: "Sign in at the service",
  oauth_app: "Needs your own app",
  token: "Paste a token",
  none: "No sign-in",
} as const;
export type McpSignInType = keyof typeof mcpSignInTypes;

/** One thing to do before signing in. */
export interface McpCatalogueStep {
  readonly text: string;
  /** Where at the service it is done. */
  readonly url?: string;
  /** Something to copy there: scopes, or `callback` for AI Office's address. */
  readonly copy?: readonly string[] | "callback";
}

/** A part of an entry's address that differs from customer to customer. */
export interface McpCatalogueBlank {
  /** Where it goes: `{key}` in the entry's `url`. */
  readonly key: string;
  readonly label: string;
  /** Where to find it. */
  readonly hint: string;
  /** The only values there are, such as regions, the first the usual one. */
  readonly options?: readonly {
    readonly label: string;
    readonly value: string;
  }[];
}

export interface McpCatalogueEntry {
  /** Kept as the server's `service`. */
  readonly id: string;
  readonly name: string;
  readonly category: McpCategory;
  /** What it lets a caller do, in a few words. */
  readonly about: string;
  /** Its address, with a `{key}` for each of its `blanks`. */
  readonly url: string;
  readonly blanks?: readonly McpCatalogueBlank[];
  readonly signIn: McpSignInType;
  /** What an `oauth_app` asks for; the server's own list when absent. */
  readonly scopes?: readonly string[];
  readonly steps: readonly McpCatalogueStep[];
  /** The service's own documentation of its MCP server. */
  readonly docs: string;
  /** When the steps and address were last checked against it. */
  readonly checked: string;
  /** When the Owner used it with a real account; absent until they have. */
  readonly tried?: string;
}

const checked = "2026-12-26";
const googleScope = (name: string) => `https://www.googleapis.com/auth/${name}`;

/** What each Google service's steps share: one OAuth app serves them all. */
const google = (given: {
  readonly id: string;
  readonly name: string;
  readonly category: McpCategory;
  readonly about: string;
  /** Its MCP API, as Google Cloud names it. */
  readonly api: string;
  readonly host: string;
  readonly apis: readonly string[];
  readonly scopes: readonly string[];
  readonly docs: string;
}): McpCatalogueEntry => ({
  id: given.id,
  name: given.name,
  category: given.category,
  about: given.about,
  url: `https://${given.host}/mcp/v1`,
  signIn: "oauth_app",
  scopes: given.scopes.map(googleScope),
  steps: [
    {
      text: `In a Google Cloud project, turn on the ${given.name} API and the ${given.api}.`,
      url: `https://console.cloud.google.com/apis/enableflow?apiid=${given.apis.join(",")}`,
      copy: given.apis,
    },
    {
      text: "Set up the consent screen. Choose Internal if your account is a Google Workspace one, or External with yourself as a test user. While an External app is in testing, Google ends its sign-in after 7 days.",
      url: "https://console.cloud.google.com/auth/overview",
    },
    {
      text: "Under Data access, add these scopes.",
      url: "https://console.cloud.google.com/auth/scopes",
      copy: given.scopes.map(googleScope),
    },
    {
      text: "Under Clients, create a client of the type Web application, tick “Use this client for an AI-powered agent”, and add this as an authorized redirect URI.",
      url: "https://console.cloud.google.com/auth/clients",
      copy: "callback",
    },
    {
      text: "Paste its client ID and client secret here. The same app can serve Gmail, Google Drive and Google Calendar.",
    },
  ],
  docs: given.docs,
  checked,
});

/** A Google Cloud service: an OAuth app in the project its tools work on. */
const googleCloud = (given: {
  readonly id: string;
  readonly name: string;
  readonly category: McpCategory;
  readonly about: string;
  readonly host: string;
  readonly scope: string;
  readonly docs: string;
}): McpCatalogueEntry => ({
  id: given.id,
  name: given.name,
  category: given.category,
  about: given.about,
  url: `https://${given.host}/mcp`,
  signIn: "oauth_app",
  scopes: [googleScope(given.scope)],
  steps: [
    {
      text: `In your Google Cloud project, turn on the ${given.name} API. Your account also needs the role MCP Tool User there.`,
      url: `https://console.cloud.google.com/apis/enableflow?apiid=${given.host}`,
      copy: ["roles/mcp.toolUser"],
    },
    {
      text: "Set up the consent screen, and under Data access add this scope.",
      url: "https://console.cloud.google.com/auth/scopes",
      copy: [googleScope(given.scope)],
    },
    {
      text: "Under Clients, create a client of the type Web application, and add this as an authorized redirect URI.",
      url: "https://console.cloud.google.com/auth/clients",
      copy: "callback",
    },
    { text: "Paste its client ID and client secret here." },
  ],
  docs: given.docs,
  checked,
});

type Given = Pick<
  McpCatalogueEntry,
  "id" | "name" | "about" | "url" | "docs" | "blanks"
> & {
  /** What else to know or do first. */
  readonly first?: string;
};

/** A service that registers AI Office by itself. */
const oauth = (
  category: McpCategory,
  { first, ...given }: Given,
): McpCatalogueEntry => ({
  ...given,
  category,
  signIn: "oauth",
  steps: [
    ...(first === undefined ? [] : [{ text: first }]),
    {
      text: `${first === undefined ? "Nothing to set up. " : ""}${given.name} asks you to sign in, and what your account can do there, whoever you allow can too.`,
    },
  ],
  checked,
});

/** A service anyone may use without an account. */
const open = (
  category: McpCategory,
  { first, ...given }: Given,
): McpCatalogueEntry => ({
  ...given,
  category,
  signIn: "none",
  steps: [
    {
      text: first ?? "Nothing to set up, and no account is needed.",
    },
  ],
  checked,
});

/** Where a customer's data is, as part of the address. */
const region = (
  hint: string,
  options: readonly (readonly [label: string, value: string])[],
): readonly McpCatalogueBlank[] => [
  {
    key: "region",
    label: "Region",
    hint,
    options: options.map(([label, value]) => ({ label, value })),
  },
];

const slackScopes = [
  "channels:read",
  "groups:read",
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
  "search:read.public",
  "search:read.private",
  "search:read.im",
  "search:read.mpim",
  "search:read.files",
  "search:read.users",
  "users:read",
  "users:read.email",
  "files:read",
  "canvases:read",
  "canvases:write",
  "chat:write",
] as const;

export const mcpCatalogue: readonly McpCatalogueEntry[] = [
  // Communication
  {
    id: "slack",
    name: "Slack",
    category: "communication",
    about: "Search and read messages, and post them",
    url: "https://mcp.slack.com/mcp",
    signIn: "oauth_app",
    scopes: slackScopes,
    steps: [
      {
        text: "Create a Slack app from scratch, in your workspace. Slack lets only an internal app, or one in its Marketplace, use its MCP server.",
        url: "https://api.slack.com/apps",
      },
      {
        text: "In its Agents section, turn on “Slack Model Context Protocol (MCP) Server”.",
      },
      {
        text: "Under OAuth & Permissions, add this redirect URL. Slack takes only one that starts https://, so AI Office must be reached at such an address.",
        copy: "callback",
      },
      {
        text: "There too, add these under User Token Scopes.",
        copy: slackScopes,
      },
      {
        text: "Under Basic Information, copy the client ID and client secret, and paste them here.",
      },
    ],
    docs: "https://docs.slack.dev/ai/slack-mcp-server/",
    checked,
  },
  oauth("communication", {
    id: "avoma",
    name: "Avoma",
    about: "Search meetings, transcripts and notes",
    url: "https://mcp.avoma.com/mcp",
    docs: "https://help.avoma.com/admins-add-avoma-mcp-connector-in-claude",
    first:
      "Avoma needs an Organization or Enterprise plan, or its API Access add-on.",
  }),
  oauth("communication", {
    id: "circleback",
    name: "Circleback",
    about: "Search meeting notes, transcripts and action items",
    url: "https://circleback.ai/api/mcp",
    docs: "https://circleback.ai/docs/mcp",
  }),
  oauth("communication", {
    id: "fathom",
    name: "Fathom",
    about: "Find and read meeting recordings and summaries",
    url: "https://api.fathom.ai/mcp",
    docs: "https://developers.fathom.ai/mcp-docs",
  }),
  oauth("communication", {
    id: "fellow",
    name: "Fellow",
    about: "Search meeting notes, transcripts and action items",
    url: "https://fellow.app/mcp",
    docs: "https://help.fellow.ai/en/articles/12622641-fellow-s-mcp-server",
    first:
      "A Fellow administrator must turn on its MCP server in Workspace Settings first.",
  }),
  oauth("communication", {
    id: "fireflies",
    name: "Fireflies.ai",
    about: "Search meeting transcripts and summaries",
    url: "https://api.fireflies.ai/mcp",
    docs: "https://docs.fireflies.ai/getting-started/mcp-configuration",
  }),
  oauth("communication", {
    id: "granola",
    name: "Granola",
    about: "Search and read your meeting notes",
    url: "https://mcp.granola.ai/mcp",
    docs: "https://docs.granola.ai/help-center/sharing/integrations/mcp",
  }),
  oauth("communication", {
    id: "knock",
    name: "Knock",
    about: "Manage notification workflows and messages",
    url: "https://mcp.knock.app/mcp",
    docs: "https://docs.knock.app/ai/mcp-server",
  }),
  oauth("communication", {
    id: "krisp",
    name: "Krisp",
    about: "Search meeting notes and transcripts",
    url: "https://mcp.krisp.ai/mcp",
    docs: "https://help.krisp.ai/hc/en-us/articles/25396920405148-Krisp-MCP",
  }),
  oauth("communication", {
    id: "meetgeek",
    name: "MeetGeek",
    about: "Search meeting summaries and transcripts",
    url: "https://mcp.meetgeek.ai/mcp",
    docs: "https://docs.meetgeek.ai/mcp/cloud-mcp/setup",
  }),
  oauth("communication", {
    id: "novu",
    name: "Novu",
    about: "Manage notification workflows and subscribers",
    url: "https://{region}/",
    docs: "https://docs.novu.co/platform/build-with-ai/mcp",
    blanks: region("Your Novu dashboard's region.", [
      ["United States", "mcp.novu.co"],
      ["Europe", "eu.mcp.novu.co"],
    ]),
  }),
  oauth("communication", {
    id: "otter",
    name: "Otter.ai",
    about: "Search and read meeting transcripts",
    url: "https://mcp.otter.ai/mcp",
    docs: "https://help.otter.ai/hc/en-us/articles/35287607569687-Otter-MCP-Server",
  }),
  oauth("communication", {
    id: "quo",
    name: "Quo",
    about: "Read calls and messages, and send texts",
    url: "https://mcp.quo.com/mcp",
    docs: "https://support.quo.com/core-concepts/integrations/mcp/other-ai-agents",
  }),
  oauth("communication", {
    id: "tactiq",
    name: "Tactiq",
    about: "Search meeting transcripts",
    url: "https://mcp.tactiq.io/",
    docs: "https://tactiq.io/mcp",
  }),
  oauth("communication", {
    id: "telnyx",
    name: "Telnyx",
    about: "Send messages, make calls and manage phone numbers",
    url: "https://api.telnyx.com/v2/mcp",
    docs: "https://developers.telnyx.com/docs/mcp/remote-mcp",
  }),
  oauth("communication", {
    id: "wati",
    name: "Wati",
    about: "Read and send WhatsApp messages",
    url: "https://mcp.wati.io/mcp",
    docs: "https://support.wati.io/en/articles/17594651-how-to-connect-wati-mcp-to-meta-muse-or-gemini-cli",
  }),
  {
    id: "zoom",
    name: "Zoom",
    category: "communication",
    about: "Search meetings, and read recordings and notes",
    url: "https://mcp.zoom.us/mcp/zoom/streamable",
    signIn: "oauth_app",
    scopes: [
      "cloud_recording:read:list_user_recordings",
      "cloud_recording:read:content",
      "meeting:read:assets",
      "meeting:read:search",
      "agentic_search:read:search",
      "my_notes:read:content",
    ],
    steps: [
      {
        text: "In the Zoom App Marketplace, choose Develop, then Build app, and create a General app.",
        url: "https://marketplace.zoom.us/",
      },
      { text: "Add this as its OAuth redirect URL.", copy: "callback" },
      {
        text: "Under Scopes, add these.",
        copy: [
          "cloud_recording:read:list_user_recordings",
          "cloud_recording:read:content",
          "meeting:read:assets",
          "meeting:read:search",
          "agentic_search:read:search",
          "my_notes:read:content",
        ],
      },
      { text: "Paste its client ID and client secret here." },
    ],
    docs: "https://developers.zoom.us/docs/mcp/",
    checked,
  },

  // Email & calendar
  google({
    id: "gmail",
    name: "Gmail",
    category: "calendar",
    about: "Search and read mail, and draft, send and label it",
    api: "Gmail MCP API",
    host: "gmailmcp.googleapis.com",
    apis: ["gmail.googleapis.com", "gmailmcp.googleapis.com"],
    scopes: ["gmail.readonly", "gmail.compose", "gmail.modify"],
    docs: "https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server",
  }),
  google({
    id: "google-calendar",
    name: "Google Calendar",
    category: "calendar",
    about: "Read calendars, find free times and manage events",
    api: "Calendar MCP API",
    host: "calendarmcp.googleapis.com",
    apis: ["calendar-json.googleapis.com", "calendarmcp.googleapis.com"],
    scopes: [
      "calendar.calendarlist.readonly",
      "calendar.events.freebusy",
      "calendar.events.readonly",
      "calendar.events",
    ],
    docs: "https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server",
  }),
  oauth("calendar", {
    id: "agentmail",
    name: "AgentMail",
    about: "Give Agents inboxes of their own, to send and read mail",
    url: "https://mcp.agentmail.to/mcp",
    docs: "https://docs.agentmail.to/integrations/mcp",
  }),
  oauth("calendar", {
    id: "cal-com",
    name: "Cal.com",
    about: "Manage bookings, event types and availability",
    url: "https://mcp.cal.com/mcp",
    docs: "https://cal.com/docs/mcp-server",
  }),
  oauth("calendar", {
    id: "calendly",
    name: "Calendly",
    about: "Manage event types, bookings and availability",
    url: "https://mcp.calendly.com",
    docs: "https://developer.calendly.com/calendly-mcp-server",
  }),
  oauth("calendar", {
    id: "fastmail",
    name: "Fastmail",
    about: "Work with mail, contacts and calendars",
    url: "https://api.fastmail.com/mcp",
    docs: "https://www.fastmail.com/blog/an-mcp-server-for-fastmail/",
  }),
  oauth("calendar", {
    id: "resend",
    name: "Resend",
    about: "Send email, and manage domains and contacts",
    url: "https://mcp.resend.com/mcp",
    docs: "https://resend.com/docs/mcp-server",
  }),

  // Files & documents
  google({
    id: "google-drive",
    name: "Google Drive",
    category: "files",
    about: "Find and read files, and create them",
    api: "Drive MCP API",
    host: "drivemcp.googleapis.com",
    apis: ["drive.googleapis.com", "drivemcp.googleapis.com"],
    scopes: ["drive.readonly", "drive.file"],
    docs: "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server",
  }),
  {
    id: "notion",
    name: "Notion",
    category: "files",
    about: "Search, read and write pages",
    url: "https://mcp.notion.com/mcp",
    signIn: "oauth",
    steps: [
      {
        text: "Nothing to set up. Notion asks which workspace to connect, and what it holds that you can see, AI Office can too.",
      },
    ],
    docs: "https://developers.notion.com/guides/mcp/get-started-with-mcp",
    checked,
  },
  {
    id: "box",
    name: "Box",
    category: "files",
    about: "Search, read and manage files",
    url: "https://mcp.box.com",
    signIn: "oauth_app",
    steps: [
      {
        text: "In the Box Admin Console, open Integrations and find the Box MCP server. You must be an administrator.",
        url: "https://app.box.com/master",
      },
      {
        text: "Add Integration Credentials, choose the access scopes your Agents and tools need, and add this as the redirect URI.",
        copy: "callback",
      },
      { text: "Paste its client ID and client secret here." },
    ],
    docs: "https://developer.box.com/guides/box-mcp/remote",
    checked,
  },
  oauth("files", {
    id: "coda",
    name: "Coda",
    about: "Read and edit docs, pages and tables",
    url: "https://coda.io/apis/mcp",
    docs: "https://help.coda.io/hc/en-us/articles/44719280652173",
  }),
  oauth("files", {
    id: "craft",
    name: "Craft",
    about: "Read and write documents",
    url: "https://mcp.craft.do/my/mcp",
    docs: "https://support.craft.do/en/integrate/mcp/setup-guides",
  }),
  {
    id: "docusign",
    name: "Docusign",
    category: "files",
    about: "Send, track and search agreements",
    url: "https://mcp.docusign.com/mcp",
    signIn: "oauth_app",
    scopes: [
      "adm_store_unified_repo_read",
      "aow_manage",
      "cors",
      "signature",
      "spring_read",
      "spring_write",
    ],
    steps: [
      {
        text: "In Docusign Admin, open Apps and Keys, and add an app. Its Integration Key is the client ID; add a secret key too.",
        url: "https://admin.docusign.com/apps-and-keys",
      },
      {
        text: "Under Authentication, add this redirect URI.",
        copy: "callback",
      },
      {
        text: "Paste the Integration Key as the client ID, and the secret key as the client secret.",
      },
    ],
    docs: "https://developers.docusign.com/platform/mcp-server/custom-connectors/",
    checked,
  },
  oauth("files", {
    id: "dropbox",
    name: "Dropbox",
    about: "Search, read and organize files",
    url: "https://mcp.dropbox.com/mcp",
    docs: "https://help.dropbox.com/integrations/connect-dropbox-mcp-server",
  }),
  oauth("files", {
    id: "evernote",
    name: "Evernote",
    about: "Search, read and write notes",
    url: "https://mcp.evernote.com/mcp",
    docs: "https://evernote.com/mcp",
  }),
  oauth("files", {
    id: "gitbook",
    name: "GitBook",
    about: "Search and edit documentation",
    url: "https://mcp.gitbook.com/mcp",
    docs: "https://gitbook.com/docs/docs-as-code/gitbook-mcp",
  }),
  oauth("files", {
    id: "mem",
    name: "Mem",
    about: "Search, read and write notes",
    url: "https://mcp.mem.ai/mcp",
    docs: "https://docs.mem.ai/mcp/setup",
  }),
  oauth("files", {
    id: "nuclino",
    name: "Nuclino",
    about: "Search, read and edit a team's pages",
    url: "https://api.nuclino.com/mcp",
    docs: "https://help.nuclino.com/70af7f4f-connect-nuclino-to-ai-assistants-with-mcp",
  }),
  oauth("files", {
    id: "readwise",
    name: "Readwise",
    about: "Search highlights and saved reading",
    url: "https://mcp2.readwise.io/mcp",
    docs: "https://readwise.io/mcp",
  }),
  oauth("files", {
    id: "slite",
    name: "Slite",
    about: "Search and edit a team's knowledge base",
    url: "https://api.slite.com/mcp",
    docs: "https://slite.com/mcp",
  }),

  // Project management
  {
    id: "linear",
    name: "Linear",
    category: "projects",
    about: "Find, create and update issues and projects",
    url: "https://mcp.linear.app/mcp",
    signIn: "oauth",
    steps: [
      { text: "Nothing to set up. Linear asks which workspace to connect." },
    ],
    docs: "https://linear.app/docs/mcp",
    checked,
  },
  {
    id: "atlassian",
    name: "Atlassian",
    category: "projects",
    about: "Work with Jira issues and Confluence pages",
    url: "https://mcp.atlassian.com/v2/mcp?tools=all",
    signIn: "oauth",
    steps: [
      {
        text: "Nothing to set up. Atlassian asks which site to connect. If your organization controls which apps may connect, an administrator may have to allow AI Office first.",
      },
    ],
    docs: "https://developer.atlassian.com/cloud/rovo-mcp/guides/getting-started/",
    checked,
  },
  oauth("projects", {
    id: "airtable",
    name: "Airtable",
    about: "Read and change bases, tables and records",
    url: "https://mcp.airtable.com/mcp",
    docs: "https://support.airtable.com/docs/using-the-airtable-mcp-server",
    first: "An Airtable administrator may have to allow AI Office first.",
  }),
  {
    id: "asana",
    name: "Asana",
    category: "projects",
    about: "Find, create and update tasks and projects",
    url: "https://mcp.asana.com/v2/mcp",
    signIn: "oauth_app",
    steps: [
      {
        text: "In Asana's developer console, create a new app of the type MCP app.",
        url: "https://app.asana.com/0/my-apps",
      },
      { text: "Under OAuth, add this redirect URL.", copy: "callback" },
      {
        text: "Under Manage distribution, choose the workspaces that can use it.",
      },
      { text: "Paste its client ID and client secret here." },
    ],
    docs: "https://developers.asana.com/docs/integrating-with-asanas-mcp-server",
    checked,
  },
  oauth("projects", {
    id: "basecamp",
    name: "Basecamp",
    about: "Work with projects, to-dos and messages",
    url: "https://mcp.basecamp.com/mcp",
    docs: "https://basecamp.com/mcp",
  }),
  oauth("projects", {
    id: "clickup",
    name: "ClickUp",
    about: "Find, create and update tasks and docs",
    url: "https://mcp.clickup.com/mcp",
    docs: "https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server",
  }),
  oauth("projects", {
    id: "everhour",
    name: "Everhour",
    about: "Track time and read projects and reports",
    url: "https://api.everhour.com/mcp",
    docs: "https://developers.everhour.com/mcp-connect",
  }),
  oauth("projects", {
    id: "fibery",
    name: "Fibery",
    about: "Query and update a workspace",
    url: "https://mcp.fibery.io/mcp",
    docs: "https://the.fibery.io/@public/User_Guide/Guide/Fibery-MCP-Server-401",
  }),
  oauth("projects", {
    id: "monday",
    name: "monday.com",
    about: "Read and change boards, items and updates",
    url: "https://mcp.monday.com/mcp",
    docs: "https://github.com/mondaycom/mcp",
  }),
  oauth("projects", {
    id: "productboard",
    name: "Productboard",
    about: "Read and update features, notes and roadmaps",
    url: "https://mcp.productboard.com",
    docs: "https://www.productboard.com/integrations/mcp-server/",
  }),
  oauth("projects", {
    id: "shortcut",
    name: "Shortcut",
    about: "Find and update stories, epics and iterations",
    url: "https://mcp.shortcut.com/mcp",
    docs: "https://www.shortcut.com/help/integrations/mcp-server/",
  }),
  {
    id: "smartsheet",
    name: "Smartsheet",
    category: "projects",
    about: "Read and change sheets, rows and reports",
    url: "https://{region}",
    signIn: "token",
    blanks: region("Where your Smartsheet account is.", [
      ["United States", "mcp.smartsheet.com"],
      ["Europe", "mcp.smartsheet.eu"],
    ]),
    steps: [
      {
        text: "In Smartsheet, open Personal Settings, then API Access, and generate a new access token. It can do whatever you can.",
      },
      { text: "Copy the token, and paste it here." },
    ],
    docs: "https://developers.smartsheet.com/ai-mcp/smartsheet/mcp-quickstart",
    checked,
  },
  oauth("projects", {
    id: "ticktick",
    name: "TickTick",
    about: "Manage tasks, lists and habits",
    url: "https://mcp.ticktick.com",
    docs: "https://help.ticktick.com/articles/7438129581631995904",
  }),
  oauth("projects", {
    id: "todoist",
    name: "Todoist",
    about: "Find, add and complete tasks",
    url: "https://ai.todoist.net/mcp",
    docs: "https://developer.todoist.com/api/v1/",
  }),
  oauth("projects", {
    id: "trello",
    name: "Trello",
    about: "Work with boards, lists and cards",
    url: "https://mcp.trello.com/v1",
    docs: "https://trello.com/mcp",
  }),
  oauth("projects", {
    id: "zenhub",
    name: "Zenhub",
    about: "Find and update issues, epics and sprints",
    url: "https://api.zenhub.com/mcp",
    docs: "https://developers.zenhub.com/mcp/index.html",
  }),

  // Development
  {
    id: "github",
    name: "GitHub",
    category: "development",
    about: "Read and change repositories, issues and pull requests",
    url: "https://api.githubcopilot.com/mcp/",
    signIn: "token",
    steps: [
      {
        text: "Create a fine-grained personal access token. Choose only the repositories and permissions your Agents and tools need: whatever it can do, they can do.",
        url: "https://github.com/settings/personal-access-tokens/new",
      },
      { text: "Copy the token, and paste it here." },
    ],
    docs: "https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp/set-up-the-github-mcp-server",
    checked,
  },
  oauth("development", {
    id: "alchemy",
    name: "Alchemy",
    about: "Query blockchains and manage apps",
    url: "https://mcp.alchemy.com/mcp",
    docs: "https://www.alchemy.com/docs/alchemy-mcp-server",
  }),
  oauth("development", {
    id: "braintrust",
    name: "Braintrust",
    about: "Query AI logs, experiments and datasets",
    url: "https://{region}/mcp",
    docs: "https://docs.braintrust.dev/integrations/developer-tools/mcp",
    blanks: region(
      "Where your Braintrust organization is. Under Settings, Data plane.",
      [
        ["United States", "api.braintrust.dev"],
        ["Europe", "api-eu.braintrust.dev"],
      ],
    ),
  }),
  oauth("development", {
    id: "browserstack",
    name: "BrowserStack",
    about: "Run and debug tests on real browsers and devices",
    url: "https://mcp.browserstack.com/mcp",
    docs: "https://www.browserstack.com/docs/browserstack-mcp-server/get-started/remote-mcp-server",
  }),
  oauth("development", {
    id: "buildkite",
    name: "Buildkite",
    about: "Look into pipelines, builds and test results",
    url: "https://mcp.buildkite.com/mcp",
    docs: "https://buildkite.com/docs/apis/mcp-server",
  }),
  oauth("development", {
    id: "clerk",
    name: "Clerk",
    about: "Manage applications, users and sign-in settings",
    url: "https://mcp.clerk.com/mcp",
    docs: "https://clerk.com/docs/guides/ai/mcp/clerk-mcp-server",
  }),
  oauth("development", {
    id: "coderabbit",
    name: "CodeRabbit",
    about: "Read code reviews and their findings",
    url: "https://{region}/",
    docs: "https://docs.coderabbit.ai/api/mcp",
    blanks: region("Europe if you use CodeRabbit at app.eu.coderabbit.ai.", [
      ["United States", "mcp.coderabbit.ai"],
      ["Europe", "mcp.eu.coderabbit.ai"],
    ]),
  }),
  open("development", {
    id: "context7",
    name: "Context7",
    about: "Look up current documentation for libraries",
    url: "https://mcp.context7.com/mcp",
    docs: "https://context7.com/docs/resources/all-clients",
  }),
  oauth("development", {
    id: "cubic",
    name: "cubic",
    about: "Read code reviews and their findings",
    url: "https://www.cubic.dev/api/mcp",
    docs: "https://docs.cubic.dev/ide/mcp-server",
  }),
  open("development", {
    id: "deepwiki",
    name: "DeepWiki",
    about: "Ask about any public GitHub repository",
    url: "https://mcp.deepwiki.com/mcp",
    docs: "https://docs.devin.ai/work-with-devin/deepwiki-mcp",
  }),
  oauth("development", {
    id: "expo",
    name: "Expo",
    about: "Look up Expo documentation, and manage builds",
    url: "https://mcp.expo.dev/mcp",
    docs: "https://docs.expo.dev/eas/ai/mcp/",
  }),
  oauth("development", {
    id: "gitguardian",
    name: "GitGuardian",
    about: "Find leaked secrets and manage incidents",
    url: "https://{region}/mcp",
    docs: "https://docs.gitguardian.com/ggmcp-docs/installation",
    blanks: region("Where your GitGuardian workspace is.", [
      ["United States", "mcp.gitguardian.com"],
      ["Europe", "mcp.eu1.gitguardian.com"],
    ]),
  }),
  oauth("development", {
    id: "gitlab",
    name: "GitLab",
    about: "Read and change projects, issues and merge requests",
    url: "https://gitlab.com/api/v4/mcp",
    docs: "https://docs.gitlab.com/user/model_context_protocol/mcp_server/",
    first:
      "This is for GitLab.com. Add a GitLab of your own as another server, at /api/v4/mcp on its address.",
  }),
  oauth("development", {
    id: "growthbook",
    name: "GrowthBook",
    about: "Manage feature flags and experiments",
    url: "https://mcp.growthbook.io/mcp",
    docs: "https://docs.growthbook.io/integrations/mcp",
  }),
  oauth("development", {
    id: "inngest",
    name: "Inngest",
    about: "Look into functions, runs and events",
    url: "https://api.inngest.com/mcp",
    docs: "https://www.inngest.com/docs/ai-dev-tools/mcp",
  }),
  oauth("development", {
    id: "jam",
    name: "Jam",
    about: "Read bug reports, with their logs and recordings",
    url: "https://mcp.jam.dev/mcp",
    docs: "https://jam.dev/docs/jam-mcp",
  }),
  oauth("development", {
    id: "launchdarkly",
    name: "LaunchDarkly",
    about: "Manage feature flags and experiments",
    url: "https://mcp.launchdarkly.com/mcp",
    docs: "https://launchdarkly.com/docs/home/getting-started/mcp-hosted",
  }),
  oauth("development", {
    id: "liveblocks",
    name: "Liveblocks",
    about: "Manage rooms, threads and notifications",
    url: "https://mcp.liveblocks.io/mcp",
    docs: "https://liveblocks.io/docs/tools/mcp-server",
  }),
  oauth("development", {
    id: "lokalise",
    name: "Lokalise",
    about: "Manage translation projects, keys and tasks",
    url: "https://mcp.lokalise.com/mcp",
    docs: "https://docs.lokalise.com/en/articles/13547066-setting-up-and-using-the-lokalise-mcp-server",
  }),
  oauth("development", {
    id: "lovable",
    name: "Lovable",
    about: "Create and edit apps",
    url: "https://mcp.lovable.dev",
    docs: "https://docs.lovable.dev/integrations/lovable-mcp-server",
  }),
  oauth("development", {
    id: "mapbox",
    name: "Mapbox",
    about: "Find places, routes and travel times",
    url: "https://mcp.mapbox.com/mcp",
    docs: "https://docs.mapbox.com/location-ai/mcp-servers/mcp-server/",
  }),
  open("development", {
    id: "microsoft-learn",
    name: "Microsoft Learn",
    about: "Search Microsoft documentation and code samples",
    url: "https://learn.microsoft.com/api/mcp",
    docs: "https://learn.microsoft.com/en-us/training/support/mcp",
  }),
  oauth("development", {
    id: "postman",
    name: "Postman",
    about: "Work with API collections, specs and workspaces",
    url: "https://mcp.postman.com/minimal",
    docs: "https://github.com/postmanlabs/postman-mcp-server",
  }),
  oauth("development", {
    id: "retool",
    name: "Retool",
    about: "Build and manage internal apps",
    url: "https://mcp.retool.com/mcp",
    docs: "https://docs.retool.com/org-users/guides/mcp",
  }),
  oauth("development", {
    id: "smartling",
    name: "Smartling",
    about: "Translate text and manage translation jobs",
    url: "https://mcp.smartling.com/mcp",
    docs: "https://help.smartling.com/en-us/articles/16965748-smartling-mcp-server-connect-your-ai-chat-tools-to-smartling",
  }),
  oauth("development", {
    id: "socket",
    name: "Socket",
    about: "Check dependencies for supply chain risks",
    url: "https://mcp.socket.dev/",
    docs: "https://docs.socket.dev/docs/remote-socket-mcp",
  }),
  oauth("development", {
    id: "sourcery",
    name: "Sourcery",
    about: "Read code reviews and security findings",
    url: "https://mcp.sourcery.ai/mcp",
    docs: "https://docs.sourcery.ai/api/mcp-server/",
  }),
  oauth("development", {
    id: "statsig",
    name: "Statsig",
    about: "Manage feature gates and experiments",
    url: "https://api.statsig.com/v3/mcp",
    docs: "https://docs.statsig.com/integrations/mcp/migrate-to-v3",
  }),
  oauth("development", {
    id: "stytch",
    name: "Stytch",
    about: "Manage sign-in projects and settings",
    url: "https://mcp.stytch.dev/mcp",
    docs: "https://stytch.com/docs/workspace-management/stytch-mcp",
  }),
  oauth("development", {
    id: "swarmia",
    name: "Swarmia",
    about: "Query engineering metrics",
    url: "https://app.swarmia.com/api/v1/mcp",
    docs: "https://www.swarmia.com/product/mcp/",
  }),
  oauth("development", {
    id: "workos",
    name: "WorkOS",
    about: "Manage organizations, users and single sign-on",
    url: "https://mcp.workos.com/mcp",
    docs: "https://workos.com/docs/mcp",
  }),

  // Cloud & hosting
  oauth("cloud", {
    id: "appwrite",
    name: "Appwrite",
    about: "Manage databases, users, storage and functions",
    url: "https://mcp.appwrite.io/",
    docs: "https://appwrite.io/docs/tooling/ai/mcp-servers/api",
  }),
  open("cloud", {
    id: "aws-knowledge",
    name: "AWS Knowledge",
    about: "Search AWS documentation and guidance",
    url: "https://knowledge-mcp.global.api.aws",
    docs: "https://awslabs.github.io/mcp/servers/aws-knowledge-mcp-server",
  }),
  oauth("cloud", {
    id: "cloudflare",
    name: "Cloudflare",
    about: "Manage DNS, Workers, storage and security",
    url: "https://mcp.cloudflare.com/mcp",
    docs: "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/",
  }),
  open("cloud", {
    id: "cloudflare-docs",
    name: "Cloudflare Docs",
    about: "Search Cloudflare documentation",
    url: "https://docs.mcp.cloudflare.com/mcp",
    docs: "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/",
  }),
  oauth("cloud", {
    id: "digitalocean-apps",
    name: "DigitalOcean Apps",
    about: "Deploy and manage App Platform apps",
    url: "https://apps.mcp.digitalocean.com/mcp",
    docs: "https://docs.digitalocean.com/reference/mcp/configure-mcp/",
  }),
  googleCloud({
    id: "google-cloud-run",
    name: "Cloud Run",
    category: "cloud",
    about: "Deploy and look into services",
    host: "run.googleapis.com",
    scope: "run",
    docs: "https://docs.cloud.google.com/run/docs/use-cloud-run-mcp",
  }),
  googleCloud({
    id: "google-compute-engine",
    name: "Compute Engine",
    category: "cloud",
    about: "Manage virtual machines",
    host: "compute.googleapis.com",
    scope: "compute.read-write",
    docs: "https://docs.cloud.google.com/compute/docs/use-compute-engine-mcp",
  }),
  googleCloud({
    id: "google-kubernetes-engine",
    name: "Kubernetes Engine",
    category: "cloud",
    about: "Look into and manage clusters",
    host: "container.googleapis.com",
    scope: "container",
    docs: "https://docs.cloud.google.com/kubernetes-engine/docs/how-to/use-gke-mcp",
  }),
  oauth("cloud", {
    id: "fly-io",
    name: "Fly.io",
    about: "Manage apps, machines and volumes",
    url: "https://mcp.fly.io/",
    docs: "https://fly.io/mcp/",
  }),
  oauth("cloud", {
    id: "heroku",
    name: "Heroku",
    about: "Manage apps, add-ons and databases",
    url: "https://mcp.heroku.com/mcp",
    docs: "https://devcenter.heroku.com/articles/heroku-remote-mcp-server",
  }),
  oauth("cloud", {
    id: "hostinger",
    name: "Hostinger",
    about: "Manage websites, domains and servers",
    url: "https://mcp.hostinger.com/",
    docs: "https://docs.hostinger.com/getting-started/hostinger-mcp-server",
  }),
  oauth("cloud", {
    id: "netlify",
    name: "Netlify",
    about: "Create, deploy and manage sites",
    url: "https://netlify-mcp.netlify.app/mcp",
    docs: "https://docs.netlify.com/build/build-with-ai/netlify-mcp-server/",
  }),
  oauth("cloud", {
    id: "railway",
    name: "Railway",
    about: "Deploy and manage projects and services",
    url: "https://mcp.railway.com",
    docs: "https://docs.railway.com/ai/mcp-server",
  }),
  {
    id: "render",
    name: "Render",
    category: "cloud",
    about: "Manage services, and read their logs and metrics",
    url: "https://mcp.render.com/mcp",
    signIn: "token",
    steps: [
      {
        text: "In Render, open Account Settings and create an API key. It can reach every workspace you can.",
        url: "https://dashboard.render.com/settings#api-keys",
      },
      { text: "Copy the key, and paste it here as the token." },
    ],
    docs: "https://render.com/docs/mcp-server",
    checked,
  },
  oauth("cloud", {
    id: "runpod",
    name: "Runpod",
    about: "Manage GPU pods and endpoints",
    url: "https://mcp.runpod.io/",
    docs: "https://docs.runpod.io/get-started/mcp-servers",
  }),

  // Databases & data
  oauth("data", {
    id: "amplitude",
    name: "Amplitude",
    about: "Explore product analytics, charts and experiments",
    url: "https://{region}/mcp",
    docs: "https://amplitude.com/docs/amplitude-ai/amplitude-mcp",
    blanks: region("Where your Amplitude data is kept.", [
      ["United States", "mcp.amplitude.com"],
      ["Europe", "mcp.eu.amplitude.com"],
    ]),
  }),
  oauth("data", {
    id: "baserow",
    name: "Baserow",
    about: "Read and update databases",
    url: "https://api.baserow.io/mcp",
    docs: "https://baserow.io/user-docs/mcp-server",
  }),
  googleCloud({
    id: "bigquery",
    name: "BigQuery",
    category: "data",
    about: "Explore datasets and run queries",
    host: "bigquery.googleapis.com",
    scope: "bigquery",
    docs: "https://docs.cloud.google.com/bigquery/docs/use-bigquery-mcp",
  }),
  open("data", {
    id: "blockscout",
    name: "Blockscout",
    about: "Look into blockchain addresses, tokens and transactions",
    url: "https://mcp.blockscout.com/mcp",
    docs: "https://docs.blockscout.com/devs/mcp-server",
  }),
  oauth("data", {
    id: "clickhouse",
    name: "ClickHouse Cloud",
    about: "Explore databases and run queries",
    url: "https://mcp.clickhouse.cloud/mcp",
    docs: "https://clickhouse.com/docs/use-cases/AI/MCP/remote_mcp",
    first:
      "In ClickHouse Cloud, open your service, choose Connect, then MCP, and turn it on.",
  }),
  oauth("data", {
    id: "datahub",
    name: "DataHub Cloud",
    about: "Search a data catalogue, its lineage and queries",
    url: "https://mcp.datahub.com/mcp",
    docs: "https://docs.datahub.com/docs/features/feature-guides/mcp",
    first:
      "DataHub asks for your DataHub Cloud address first, such as acme.acryl.io.",
  }),
  oauth("data", {
    id: "digitalocean-databases",
    name: "DigitalOcean Databases",
    about: "Manage database clusters and users",
    url: "https://databases.mcp.digitalocean.com/mcp",
    docs: "https://docs.digitalocean.com/reference/mcp/configure-mcp/",
  }),
  oauth("data", {
    id: "dune",
    name: "Dune",
    about: "Query blockchain data",
    url: "https://api.dune.com/mcp/v1",
    docs: "https://dune.com/docs/docs/agents/mcp",
  }),
  oauth("data", {
    id: "hex",
    name: "Hex",
    about: "Ask questions of data, and find projects",
    url: "https://{region}/mcp",
    docs: "https://learn.hex.tech/docs/administration/mcp-server",
    blanks: region(
      "The start of your Hex address. With an address of your company's own, add Hex as another server.",
      [
        ["United States", "app.hex.tech"],
        ["Europe", "eu.hex.tech"],
        ["HIPAA", "hc.hex.tech"],
      ],
    ),
  }),
  oauth("data", {
    id: "keboola",
    name: "Keboola",
    about: "Query data and manage pipelines",
    url: "https://{region}/mcp",
    docs: "https://help.keboola.com/ai/mcp-server/",
    blanks: region("Your Keboola stack, as in the address you use it at.", [
      ["AWS US East (N. Virginia)", "mcp.keboola.com"],
      ["Google Cloud US East (Virginia)", "mcp.us-east4.gcp.keboola.com"],
      ["AWS Europe (Frankfurt)", "mcp.eu-central-1.keboola.com"],
      ["Azure North Europe (Ireland)", "mcp.north-europe.azure.keboola.com"],
      ["Google Cloud Europe (Frankfurt)", "mcp.europe-west3.gcp.keboola.com"],
    ]),
  }),
  oauth("data", {
    id: "mixpanel",
    name: "Mixpanel",
    about: "Explore product analytics and reports",
    url: "https://mcp.mixpanel.com/mcp",
    docs: "https://docs.mixpanel.com/docs/mcp",
    first:
      "A Mixpanel organization administrator may have to turn on MCP first, under AI Settings.",
  }),
  oauth("data", {
    id: "motherduck",
    name: "MotherDuck",
    about: "Explore databases and run queries",
    url: "https://api.motherduck.com/mcp",
    docs: "https://motherduck.com/docs/sql-reference/mcp/",
  }),
  oauth("data", {
    id: "neon",
    name: "Neon",
    about: "Manage Postgres projects, branches and queries",
    url: "https://mcp.neon.tech/mcp",
    docs: "https://neon.com/docs/ai/neon-mcp-server",
  }),
  oauth("data", {
    id: "omni",
    name: "Omni",
    about: "Ask questions of business data",
    url: "https://callbacks.omniapp.co/callback/mcp",
    docs: "https://docs.omni.co/ai/mcp/cursor",
  }),
  oauth("data", {
    id: "planetscale",
    name: "PlanetScale",
    about: "Explore databases, schemas and query insights",
    url: "https://mcp.pscale.dev/mcp/planetscale",
    docs: "https://planetscale.com/docs/connect/mcp",
  }),
  oauth("data", {
    id: "posthog",
    name: "PostHog",
    about: "Explore analytics, flags, errors and experiments",
    url: "https://mcp.posthog.com/mcp",
    docs: "https://posthog.com/docs/model-context-protocol",
  }),
  oauth("data", {
    id: "prisma",
    name: "Prisma Postgres",
    about: "Manage Postgres databases and backups",
    url: "https://mcp.prisma.io/mcp",
    docs: "https://www.prisma.io/docs/postgres/integrations/mcp-server",
  }),
  oauth("data", {
    id: "rudderstack",
    name: "RudderStack",
    about: "Look into sources, destinations and events",
    url: "https://mcp.rudderstack.com/mcp",
    docs: "https://www.rudderstack.com/docs/ai-features/rudderstack-mcp/connect/",
  }),
  {
    id: "snowflake",
    name: "Snowflake",
    category: "data",
    about: "Search and query data, through an MCP server you create",
    url: "https://{account}.snowflakecomputing.com/api/v2/databases/{database}/schemas/{schema}/mcp-servers/{server}",
    signIn: "token",
    blanks: [
      {
        key: "account",
        label: "Account",
        hint: "The start of your Snowflake address, before .snowflakecomputing.com. Write - for any _.",
      },
      {
        key: "database",
        label: "Database",
        hint: "The database the MCP server is in.",
      },
      {
        key: "schema",
        label: "Schema",
        hint: "The schema the MCP server is in.",
      },
      {
        key: "server",
        label: "MCP server",
        hint: "The name it was created with.",
      },
    ],
    steps: [
      {
        text: "In Snowflake, create an MCP server with the tools you want, as its guide shows.",
      },
      {
        text: "Create a programmatic access token, set to the role with the least access that can use the server.",
      },
      { text: "Paste the token here." },
    ],
    docs: "https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents-mcp",
    checked,
  },
  oauth("data", {
    id: "supabase",
    name: "Supabase",
    about: "Manage projects, databases and functions",
    url: "https://mcp.supabase.com/mcp",
    docs: "https://supabase.com/docs/guides/getting-started/mcp",
  }),
  oauth("data", {
    id: "upstash",
    name: "Upstash",
    about: "Manage Redis databases, queues and workflows",
    url: "https://mcp.upstash.com/mcp",
    docs: "https://upstash.com/docs/agent-resources/mcp",
  }),

  // Monitoring
  oauth("monitoring", {
    id: "axiom",
    name: "Axiom",
    about: "Query logs, traces and metrics",
    url: "https://mcp.axiom.co/mcp",
    docs: "https://axiom.co/docs/console/intelligence/mcp-server",
  }),
  oauth("monitoring", {
    id: "better-stack",
    name: "Better Stack",
    about: "Look into uptime, incidents, logs and errors",
    url: "https://mcp.betterstack.com",
    docs: "https://betterstack.com/docs/getting-started/integrations/mcp/",
  }),
  oauth("monitoring", {
    id: "dash0",
    name: "Dash0",
    about: "Query logs, traces and metrics",
    url: "https://{region}/mcp",
    docs: "https://www.dash0.com/docs/dash0/mcp",
    blanks: region("In Dash0, under Settings, Endpoints, MCP.", [
      ["AWS Europe (Ireland)", "api.eu-west-1.aws.dash0.com"],
      ["AWS Europe (Frankfurt)", "api.eu-central-1.aws.dash0.com"],
      ["Google Cloud Europe (Netherlands)", "api.europe-west4.gcp.dash0.com"],
      ["AWS US East (N. Virginia)", "api.us-east-1.aws.dash0.com"],
      ["AWS US West (Oregon)", "api.us-west-2.aws.dash0.com"],
    ]),
  }),
  oauth("monitoring", {
    id: "datadog",
    name: "Datadog",
    about: "Query logs, metrics, traces, monitors and incidents",
    url: "https://{region}/v1/mcp",
    docs: "https://docs.datadoghq.com/bits_ai/mcp_server/setup/",
    blanks: region("Your Datadog site, as in the address you use it at.", [
      ["US1", "mcp.datadoghq.com"],
      ["US3", "mcp.us3.datadoghq.com"],
      ["US5", "mcp.us5.datadoghq.com"],
      ["EU1", "mcp.datadoghq.eu"],
      ["UK1", "mcp.uk1.datadoghq.com"],
      ["AP1", "mcp.ap1.datadoghq.com"],
      ["AP2", "mcp.ap2.datadoghq.com"],
    ]),
  }),
  oauth("monitoring", {
    id: "globalping",
    name: "Globalping",
    about: "Run ping, DNS and HTTP checks around the world",
    url: "https://mcp.globalping.dev/mcp",
    docs: "https://github.com/jsdelivr/globalping-mcp-server",
  }),
  oauth("monitoring", {
    id: "honeycomb",
    name: "Honeycomb",
    about: "Query traces, boards and service levels",
    url: "https://{region}/mcp",
    docs: "https://docs.honeycomb.io/integrations/mcp/configuration-guide",
    blanks: region("Where your Honeycomb team is.", [
      ["United States", "mcp.honeycomb.io"],
      ["Europe", "mcp.eu1.honeycomb.io"],
    ]),
  }),
  oauth("monitoring", {
    id: "incident-io",
    name: "incident.io",
    about: "Look into and manage incidents and on-call",
    url: "https://mcp.incident.io/mcp",
    docs: "https://docs.incident.io/ai/remote-mcp",
  }),
  oauth("monitoring", {
    id: "logfire",
    name: "Pydantic Logfire",
    about: "Query traces, logs and errors",
    url: "https://{region}/mcp",
    docs: "https://logfire.pydantic.dev/docs/how-to-guides/mcp-server/",
    blanks: region("Where your Logfire data is kept.", [
      ["United States", "logfire-us.pydantic.dev"],
      ["Europe", "logfire-eu.pydantic.dev"],
    ]),
  }),
  oauth("monitoring", {
    id: "embrace",
    name: "Embrace",
    about: "Look into mobile and web app crashes and sessions",
    url: "https://mcp.embrace.io/mcp",
    docs: "https://embrace.io/docs/mcp/",
  }),
  oauth("monitoring", {
    id: "grafana-cloud",
    name: "Grafana Cloud",
    about: "Query metrics, logs, dashboards and alerts",
    url: "https://mcp.grafana.com/mcp",
    docs: "https://grafana.com/docs/grafana-cloud/ai-tools/mcp-servers/cloud-mcp/",
  }),
  oauth("monitoring", {
    id: "honeybadger",
    name: "Honeybadger",
    about: "Look into errors, uptime and logs",
    url: "https://{region}/mcp",
    docs: "https://docs.honeybadger.io/tools/mcp/",
    blanks: region("Where your Honeybadger account is.", [
      ["United States", "mcp.honeybadger.io"],
      ["Europe", "eu-mcp.honeybadger.io"],
    ]),
  }),
  oauth("monitoring", {
    id: "logz-io",
    name: "Logz.io",
    about: "Query logs, metrics and traces",
    url: "https://{region}/mcp",
    docs: "https://docs.logz.io/docs/open360/logzio-mcp/",
    blanks: region("Your Logz.io account's region.", [
      ["US East (N. Virginia)", "api.logz.io"],
      ["Europe (Frankfurt)", "api-eu.logz.io"],
      ["Europe (London)", "api-uk.logz.io"],
      ["Asia Pacific (Sydney)", "api-au.logz.io"],
      ["Asia Pacific (Tokyo)", "api-jp.logz.io"],
      ["Canada", "api-ca.logz.io"],
    ]),
  }),
  oauth("monitoring", {
    id: "new-relic",
    name: "New Relic",
    about: "Query telemetry, alerts and errors",
    url: "https://{region}/mcp/",
    docs: "https://docs.newrelic.com/docs/agentic-ai/mcp/setup/",
    blanks: region("Where your New Relic data is kept.", [
      ["United States", "mcp.newrelic.com"],
      ["Europe", "mcp.eu.newrelic.com"],
      ["Japan", "mcp.jp.newrelic.com"],
    ]),
  }),
  {
    id: "pagerduty",
    name: "PagerDuty",
    category: "monitoring",
    about: "Look into and manage incidents and on-call",
    url: "https://{region}/mcp",
    signIn: "oauth_app",
    blanks: region("Your PagerDuty account's service region.", [
      ["United States", "mcp.pagerduty.com"],
      ["Europe", "mcp.eu.pagerduty.com"],
    ]),
    scopes: [
      "incidents.read",
      "incidents.write",
      "services.read",
      "schedules.read",
      "oncalls.read",
      "users.read",
      "teams.read",
      "escalation_policies.read",
    ],
    steps: [
      {
        text: "In PagerDuty, open Integrations, then App Registration, and register an app that uses Scoped OAuth.",
      },
      { text: "Add this as its redirect URL.", copy: "callback" },
      {
        text: "Give it these scopes.",
        copy: [
          "incidents.read",
          "incidents.write",
          "services.read",
          "schedules.read",
          "oncalls.read",
          "users.read",
          "teams.read",
          "escalation_policies.read",
        ],
      },
      { text: "Paste its client ID and client secret here." },
    ],
    docs: "https://support.pagerduty.com/main/docs/pagerduty-mcp-server",
    checked,
  },
  oauth("monitoring", {
    id: "rootly",
    name: "Rootly",
    about: "Look into and manage incidents and on-call",
    url: "https://mcp.rootly.com/mcp",
    docs: "https://docs.rootly.com/integrations/mcp-server",
  }),
  oauth("monitoring", {
    id: "sentry",
    name: "Sentry",
    about: "Look into errors, issues and performance",
    url: "https://mcp.sentry.dev/mcp",
    docs: "https://docs.sentry.io/ai/mcp/",
  }),
  oauth("monitoring", {
    id: "uptimerobot",
    name: "UptimeRobot",
    about: "Manage monitors and look into downtime",
    url: "https://mcp.uptimerobot.com/mcp",
    docs: "https://help.uptimerobot.com/en/articles/12928342-uptimerobot-mcp-integration-guide",
  }),
  oauth("monitoring", {
    id: "vanta",
    name: "Vanta",
    about: "Look into compliance tests, controls and risks",
    url: "https://{region}/mcp",
    docs: "https://developer.vanta.com/docs/vanta-mcp",
    blanks: region("Where your Vanta account is.", [
      ["United States", "mcp.vanta.com"],
      ["Europe", "mcp.eu.vanta.com"],
      ["Australia", "mcp.aus.vanta.com"],
    ]),
  }),

  // Design
  oauth("design", {
    id: "cloudinary",
    name: "Cloudinary",
    about: "Find, upload and manage images and video",
    url: "https://asset-management.mcp.cloudinary.com/mcp",
    docs: "https://cloudinary.com/documentation/cloudinary_llm_mcp",
  }),
  open("design", {
    id: "excalidraw",
    name: "Excalidraw",
    about: "Draw diagrams",
    url: "https://mcp.excalidraw.com",
    docs: "https://github.com/excalidraw/excalidraw-mcp",
  }),
  oauth("design", {
    id: "framer",
    name: "Framer",
    about: "Read and edit sites",
    url: "https://mcp.framer.com/mcp",
    docs: "https://www.framer.com/mcp/",
  }),
  oauth("design", {
    id: "lottiefiles",
    name: "LottieFiles",
    about: "Find and create animations",
    url: "https://mcp.lottiefiles.com/mcp",
    docs: "https://docs.lottiefiles.com/en/platform/mcp",
  }),
  oauth("design", {
    id: "lucid",
    name: "Lucid",
    about: "Find, read and create diagrams",
    url: "https://mcp.lucid.app/mcp",
    docs: "https://help.lucid.co/hc/en-us/articles/42578801807508-Integrate-Lucid-with-AI-tools-using-the-Lucid-MCP-server",
    first:
      "On a Team or Enterprise account, a Lucid administrator must turn on MCP access first.",
  }),
  oauth("design", {
    id: "magic-patterns",
    name: "Magic Patterns",
    about: "Create and edit interface designs",
    url: "https://mcp.magicpatterns.com/mcp",
    docs: "https://www.magicpatterns.com/docs/documentation/features/mcp-server/overview",
  }),
  oauth("design", {
    id: "mermaid",
    name: "Mermaid",
    about: "Create, edit and render diagrams",
    url: "https://mcp.mermaid.ai/mcp",
    docs: "https://mermaid.ai/docs/ai/mcp-server",
  }),
  oauth("design", {
    id: "miro",
    name: "Miro",
    about: "Read and create content on boards",
    url: "https://mcp.miro.com/",
    docs: "https://developers.miro.com/docs/miro-mcp-get-started",
    first:
      "On an Enterprise plan, a Miro administrator may have to turn on access first.",
  }),
  oauth("design", {
    id: "sanity",
    name: "Sanity",
    about: "Query and edit content and schemas",
    url: "https://mcp.sanity.io",
    docs: "https://www.sanity.io/docs/compute-and-ai/mcp-server",
  }),
  oauth("design", {
    id: "spline",
    name: "Spline",
    about: "Create and edit 3D scenes",
    url: "https://mcp.spline.design/mcp",
    docs: "https://docs.spline.design/generate/spline-mcp-server",
  }),
  oauth("design", {
    id: "storyblok",
    name: "Storyblok",
    about: "Read and edit content and its structure",
    url: "https://mcp.storyblok.com/mcp",
    docs: "https://www.storyblok.com/docs/tooling/mcp-server",
  }),
  oauth("design", {
    id: "visme",
    name: "Visme",
    about: "Create presentations and documents",
    url: "https://mcp.visme.co/mcp",
    docs: "https://www.visme.co/mcp/",
  }),
  oauth("design", {
    id: "webflow",
    name: "Webflow",
    about: "Edit sites, pages and content",
    url: "https://{region}/mcp",
    docs: "https://developers.webflow.com/mcp/reference/getting-started",
    blanks: region("Where your Webflow workspace is.", [
      ["Global", "mcp.webflow.com"],
      ["Europe", "mcp.eu.webflow.com"],
    ]),
  }),
  oauth("design", {
    id: "wix",
    name: "Wix",
    about: "Build and manage sites",
    url: "https://mcp.wix.com/mcp",
    docs: "https://dev.wix.com/docs/sdk/articles/use-the-wix-mcp/about-the-wix-mcp",
  }),

  // Sales & CRM
  oauth("sales", {
    id: "apollo",
    name: "Apollo.io",
    about: "Find people and companies, and manage outreach",
    url: "https://mcp.apollo.io/mcp",
    docs: "https://knowledge.apollo.io/hc/en-us/articles/45119679436557-Use-Apollo-MCP-with-AI-Tools",
  }),
  oauth("sales", {
    id: "attio",
    name: "Attio",
    about: "Find and update records, notes and tasks",
    url: "https://mcp.attio.com/mcp",
    docs: "https://docs.attio.com/mcp/overview",
  }),
  oauth("sales", {
    id: "clarify",
    name: "Clarify",
    about: "Find and update people, companies and deals",
    url: "https://api.clarify.ai/mcp",
    docs: "https://docs.clarify.ai/en/articles/13367278-clarify-mcp",
  }),
  oauth("sales", {
    id: "clay",
    name: "Clay",
    about: "Find and enrich people and companies",
    url: "https://api.clay.com/v3/mcp",
    docs: "https://university.clay.com/docs/connect-to-clay-mcp",
  }),
  oauth("sales", {
    id: "close",
    name: "Close",
    about: "Find and update leads, contacts and activity",
    url: "https://mcp.close.com/mcp",
    docs: "https://help.close.com/docs/mcp-server",
  }),
  oauth("sales", {
    id: "common-room",
    name: "Common Room",
    about: "Find people and companies, and their buying signals",
    url: "https://mcp.commonroom.io/mcp",
    docs: "https://www.commonroom.io/docs/using-common-room/mcp-server/",
  }),
  oauth("sales", {
    id: "coresignal",
    name: "Coresignal",
    about: "Search company, employee and job data",
    url: "https://mcp.coresignal.com/mcp/v2",
    docs: "https://docs.coresignal.com/self-service/mcp",
  }),
  oauth("sales", {
    id: "folk",
    name: "folk",
    about: "Find and update contacts, companies and deals",
    url: "https://mcp.folk.app/mcp",
    docs: "https://help.folk.app/en/articles/15503108-mcp-how-to-connect-folk-to-claude",
  }),
  {
    id: "hubspot",
    name: "HubSpot",
    category: "sales",
    about: "Find and update contacts, companies and deals",
    url: "https://mcp.hubspot.com",
    signIn: "oauth_app",
    steps: [
      {
        text: "In HubSpot, open Development, then MCP Connectors, and create an MCP connector.",
        url: "https://app.hubspot.com/",
      },
      { text: "Add this as its redirect URL.", copy: "callback" },
      { text: "Paste its client ID and client secret here." },
    ],
    docs: "https://developers.hubspot.com/mcp",
    checked,
  },
  oauth("sales", {
    id: "hunter",
    name: "Hunter",
    about: "Find and verify professional email addresses",
    url: "https://mcp.hunter.io/mcp",
    docs: "https://hunter.io/api-documentation/v2",
  }),
  oauth("sales", {
    id: "instantly",
    name: "Instantly",
    about: "Manage email campaigns, leads and replies",
    url: "https://mcp.instantly.ai",
    docs: "https://developer.instantly.ai/mcp/quickstart",
    first:
      "You need to be an Owner, Admin or Editor of the Instantly workspace.",
  }),
  oauth("sales", {
    id: "onepagecrm",
    name: "OnePageCRM",
    about: "Find and update contacts, deals and actions",
    url: "https://app.onepagecrm.com/mcp",
    docs: "https://developer.onepagecrm.com/mcp/overview/",
  }),
  oauth("sales", {
    id: "snov-io",
    name: "Snov.io",
    about: "Find and verify emails, and manage campaigns",
    url: "https://mcp.snov.io/mcp",
    docs: "https://snov.io/mcp",
  }),
  oauth("sales", {
    id: "streak",
    name: "Streak",
    about: "Find and update pipelines, boxes and contacts",
    url: "https://api.streak.com/mcp",
    docs: "https://developer.streak.com/ai/mcp",
  }),
  oauth("sales", {
    id: "sybill",
    name: "Sybill",
    about: "Search sales calls and deals",
    url: "https://mcp.sybill.ai/mcp",
    docs: "https://help.sybill.ai/en/articles/16497554-use-ask-sybill-through-the-api-and-mcp",
  }),
  oauth("sales", {
    id: "tomba",
    name: "Tomba",
    about: "Find and verify professional email addresses",
    url: "https://mcp.tomba.io/mcp",
    docs: "https://tomba.io/mcp",
  }),
  oauth("sales", {
    id: "zoominfo",
    name: "ZoomInfo",
    about: "Find companies, contacts and buying signals",
    url: "https://mcp.zoominfo.com/mcp",
    docs: "https://docs.gtm.ai/docs/connect-to-zoominfo-mcp",
  }),

  // Marketing
  oauth("marketing", {
    id: "ahrefs",
    name: "Ahrefs",
    about: "Research keywords, backlinks and rankings",
    url: "https://api.ahrefs.com/mcp/mcp",
    docs: "https://docs.ahrefs.com/mcp/docs/introduction",
  }),
  oauth("marketing", {
    id: "bitly",
    name: "Bitly",
    about: "Shorten links, and see how they do",
    url: "https://api-ssl.bitly.com/v4/mcp",
    docs: "https://dev.bitly.com/bitly-mcp/",
  }),
  oauth("marketing", {
    id: "blotato",
    name: "Blotato",
    about: "Create and publish social media posts",
    url: "https://mcp.blotato.com/mcp",
    docs: "https://www.blotato.com/mcp",
    first: "Blotato needs a paid plan for this.",
  }),
  oauth("marketing", {
    id: "brevo",
    name: "Brevo",
    about: "Manage contacts and email campaigns",
    url: "https://mcp.brevo.com/v1/brevo/mcp",
    docs: "https://developers.brevo.com/docs/mcp-protocol",
  }),
  oauth("marketing", {
    id: "buffer",
    name: "Buffer",
    about: "Draft and schedule social posts",
    url: "https://mcp.buffer.com/mcp",
    docs: "https://developers.buffer.com/guides/mcp-setup.html",
  }),
  oauth("marketing", {
    id: "customer-io",
    name: "Customer.io",
    about: "Manage campaigns, segments and people",
    url: "https://mcp.customer.io/mcp",
    docs: "https://docs.customer.io/ai/mcp-server/",
  }),
  oauth("marketing", {
    id: "dub",
    name: "Dub",
    about: "Shorten links, and see how they do",
    url: "https://mcp.dub.co/mcp",
    docs: "https://dub.co/docs/mcp-server",
  }),
  oauth("marketing", {
    id: "getresponse",
    name: "GetResponse",
    about: "Manage contacts, newsletters and campaigns",
    url: "https://mcp.getresponse.com/",
    docs: "https://www.getresponse.com/features/mcp",
  }),
  oauth("marketing", {
    id: "jotform",
    name: "Jotform",
    about: "Create forms and read submissions",
    url: "https://mcp.jotform.com",
    docs: "https://www.jotform.com/developers/mcp/",
  }),
  oauth("marketing", {
    id: "klaviyo",
    name: "Klaviyo",
    about: "Manage campaigns, profiles and reports",
    url: "https://mcp.klaviyo.com/mcp",
    docs: "https://developers.klaviyo.com/en/docs/connect_to_the_klaviyo_mcp_server",
  }),
  oauth("marketing", {
    id: "listen-labs",
    name: "Listen Labs",
    about: "Run customer interviews and read their findings",
    url: "https://{region}/mcp",
    docs: "https://docs.listenlabs.com/mcp-docs/connect",
    blanks: region("Europe if you use Listen Labs at eu.listenlabs.com.", [
      ["United States", "mcp.listenlabs.ai"],
      ["Europe", "mcp.eu.listenlabs.com"],
    ]),
  }),
  oauth("marketing", {
    id: "local-falcon",
    name: "Local Falcon",
    about: "Track rankings in local and AI search",
    url: "https://mcp.localfalcon.com",
    docs: "https://docs.localfalcon.com/mcp",
  }),
  oauth("marketing", {
    id: "mailchimp",
    name: "Mailchimp",
    about: "Manage audiences and campaigns",
    url: "https://mcp.mailchimp.com/mcp",
    docs: "https://mailchimp.com/developer/mcp/guides/connect",
  }),
  oauth("marketing", {
    id: "mailerlite",
    name: "MailerLite",
    about: "Manage subscribers and campaigns",
    url: "https://mcp.mailerlite.com/mcp",
    docs: "https://developers.mailerlite.com/mcp/",
  }),
  oauth("marketing", {
    id: "peec-ai",
    name: "Peec AI",
    about: "Track how AI search mentions a brand",
    url: "https://api.peec.ai/mcp",
    docs: "https://docs.peec.ai/mcp",
  }),
  oauth("marketing", {
    id: "semrush",
    name: "Semrush",
    about: "Research keywords, traffic and competitors",
    url: "https://mcp.semrush.com/v2/mcp",
    docs: "https://www.semrush.com/kb/1619-getting-started-with-mcp",
  }),
  oauth("marketing", {
    id: "similarweb",
    name: "Similarweb",
    about: "Research website traffic and markets",
    url: "https://mcp.similarweb.com",
    docs: "https://docs.similarweb.com/api-v5/mcp/mcp-setup",
  }),
  oauth("marketing", {
    id: "sprig",
    name: "Sprig",
    about: "Create surveys and read their results",
    url: "https://mcp.sprig.com/mcp",
    docs: "https://docs.sprig.com/docs/native-ai/sprig-mcp",
    first: "A Sprig administrator must turn on its MCP server first.",
  }),
  oauth("marketing", {
    id: "supermetrics",
    name: "Supermetrics",
    about: "Query marketing data from many platforms",
    url: "https://mcp.supermetrics.com/mcp",
    docs: "https://docs.supermetrics.com/docs/supermetrics-mcp-server",
  }),
  oauth("marketing", {
    id: "tally",
    name: "Tally",
    about: "Create forms and read submissions",
    url: "https://api.tally.so/mcp",
    docs: "https://developers.tally.so/api-reference/mcp",
  }),
  oauth("marketing", {
    id: "typeform",
    name: "Typeform",
    about: "Create forms and read responses",
    url: "https://api.typeform.com/mcp",
    docs: "https://www.typeform.com/mcp",
  }),
  oauth("marketing", {
    id: "typefully",
    name: "Typefully",
    about: "Draft, schedule and publish social media posts",
    url: "https://mcp.typefully.com/mcp",
    docs: "https://support.typefully.com/en/articles/13128440-typefully-mcp-server",
  }),
  oauth("marketing", {
    id: "windsor-ai",
    name: "Windsor.ai",
    about: "Query marketing data from many platforms",
    url: "https://mcp.windsor.ai/",
    docs: "https://windsor.ai/documentation/mcp/",
  }),
  oauth("marketing", {
    id: "zernio",
    name: "Zernio",
    about: "Schedule and publish social media posts",
    url: "https://mcp.zernio.com/v2/mcp",
    docs: "https://docs.zernio.com/mcp",
  }),

  // Support
  oauth("support", {
    id: "chatbase",
    name: "Chatbase",
    about: "Manage support agents and read conversations",
    url: "https://mcp.chatbase.co/api/mcp",
    docs: "https://www.chatbase.com/docs/developer-guides/mcp",
  }),
  oauth("support", {
    id: "custify",
    name: "Custify",
    about: "Look into customers' health and tasks",
    url: "https://mcp.custify.com/mcp",
    docs: "https://www.custify.com/custify-mcp",
  }),
  {
    id: "front",
    name: "Front",
    category: "support",
    about: "Search and answer shared inboxes",
    url: "https://mcp.frontapp.com/mcp",
    signIn: "oauth_app",
    scopes: ["feature:mcp"],
    steps: [
      {
        text: "In Front, open Settings, then Developers, and create an app. In its Features tab, add Front MCP.",
        url: "https://app.frontapp.com/",
      },
      { text: "Add this as its redirect URL.", copy: "callback" },
      { text: "Paste its client ID and client secret here." },
    ],
    docs: "https://dev.frontapp.com/docs/mcp-server",
    checked,
  },
  oauth("support", {
    id: "plain",
    name: "Plain",
    about: "Search and answer support threads",
    url: "https://mcp.plain.com/mcp",
    docs: "https://www.plain.com/docs/integrations/mcp-server",
  }),
  oauth("support", {
    id: "pylon",
    name: "Pylon",
    about: "Search and update issues and accounts",
    url: "https://mcp.usepylon.com/",
    docs: "https://docs.usepylon.com/pylon-docs/integrations/pylon-mcp",
  }),
  oauth("support", {
    id: "respond-io",
    name: "respond.io",
    about: "Manage contacts and conversations",
    url: "https://mcp.respond.io/mcp",
    docs: "https://respond.io/help/integrations/model-context-protocol-mcp",
  }),

  // Finance & payments
  oauth("finance", {
    id: "alpha-vantage",
    name: "Alpha Vantage",
    about: "Look up stock, currency and economic data",
    url: "https://mcp.alphavantage.co/mcp",
    docs: "https://mcp.alphavantage.co/",
  }),
  oauth("finance", {
    id: "bitrefill",
    name: "Bitrefill",
    about: "Find and buy gift cards and top-ups",
    url: "https://api.bitrefill.com/mcp",
    docs: "https://docs.bitrefill.com/docs/ecommerce-mcp",
  }),
  oauth("finance", {
    id: "brex",
    name: "Brex",
    about: "Look into expenses, cards and accounts",
    url: "https://api.brex.com/mcp",
    docs: "https://developer.brex.com/docs/mcp/",
    first:
      "A Brex administrator must accept the Developer API agreement first, under Settings, Developer.",
  }),
  oauth("finance", {
    id: "chartmogul",
    name: "ChartMogul",
    about: "Query subscription revenue and customers",
    url: "https://mcp.chartmogul.com/",
    docs: "https://chartmogul.com/integrations/mcp/",
  }),
  open("finance", {
    id: "coingecko",
    name: "CoinGecko",
    about: "Look up cryptocurrency prices and markets",
    url: "https://mcp.api.coingecko.com/mcp",
    docs: "https://docs.coingecko.com/docs/mcp-server",
  }),
  oauth("finance", {
    id: "gocardless",
    name: "GoCardless",
    about: "Look into payments, mandates and customers",
    url: "https://mcp.gocardless.com",
    docs: "https://developer.gocardless.com/mcp",
  }),
  oauth("finance", {
    id: "mercury",
    name: "Mercury",
    about: "Look into accounts and transactions",
    url: "https://mcp.mercury.com/mcp",
    docs: "https://docs.mercury.com/docs/connecting-mercury-mcp",
  }),
  oauth("finance", {
    id: "mollie",
    name: "Mollie",
    about: "Look into payments, orders and balances",
    url: "https://mcp.mollie.com/mcp",
    docs: "https://docs.mollie.com/docs/mollie-mcp-server",
  }),
  oauth("finance", {
    id: "nominal",
    name: "Nominal",
    about: "Query accounts and financial reports",
    url: "https://api.nominal.so/mcp",
    docs: "https://support.nominal.so/articles/1361002688-connecting-nominal-to-your-ai-assistant-mcp",
  }),
  oauth("finance", {
    id: "orb",
    name: "Orb",
    about: "Look into customers, subscriptions and usage",
    url: "https://mcp.withorb.com/mcp",
    docs: "https://docs.withorb.com/api-reference/mcp-server",
  }),
  oauth("finance", {
    id: "paddle",
    name: "Paddle",
    about: "Manage products, prices and subscriptions",
    url: "https://mcp.paddle.com/mcp",
    docs: "https://developer.paddle.com/sdks/ai/paddle-mcp",
  }),
  oauth("finance", {
    id: "paypal",
    name: "PayPal",
    about: "Manage invoices, orders and transactions",
    url: "https://mcp.paypal.com/mcp",
    docs: "https://developer.paypal.com/tools/mcp-server/",
  }),
  oauth("finance", {
    id: "plaid",
    name: "Plaid",
    about: "Look into Link conversion, usage and items",
    url: "https://api.dashboard.plaid.com/mcp/",
    docs: "https://plaid.com/docs/resources/mcp/",
  }),
  oauth("finance", {
    id: "polar",
    name: "Polar",
    about: "Manage products, orders and subscriptions",
    url: "https://mcp.polar.sh/mcp/polar-mcp",
    docs: "https://polar.sh/docs/integrate/mcp",
  }),
  oauth("finance", {
    id: "razorpay",
    name: "Razorpay",
    about: "Look into payments, orders and refunds",
    url: "https://mcp.razorpay.com/mcp",
    docs: "https://razorpay.com/docs/mcp-server/remote",
  }),
  oauth("finance", {
    id: "revenuecat",
    name: "RevenueCat",
    about: "Manage in-app products and subscriptions",
    url: "https://mcp.revenuecat.ai/mcp",
    docs: "https://www.revenuecat.com/docs/tools/mcp",
  }),
  oauth("finance", {
    id: "stripe",
    name: "Stripe",
    about: "Manage customers, payments, invoices and refunds",
    url: "https://mcp.stripe.com",
    docs: "https://docs.stripe.com/mcp",
  }),

  // Automation
  oauth("automation", {
    id: "browse-ai",
    name: "Browse AI",
    about: "Run robots that read and watch websites",
    url: "https://mcp.browse.ai/mcp",
    docs: "https://help.browse.ai/en/articles/19106341-how-to-connect-browse-ai-to-your-ai-agent-mcp",
  }),
  oauth("automation", {
    id: "ifttt",
    name: "IFTTT",
    about: "Run and manage Applets",
    url: "https://ifttt.com/mcp",
    docs: "https://ifttt.com/mcp",
  }),
  oauth("automation", {
    id: "lindy",
    name: "Lindy",
    about: "Manage and run AI assistants",
    url: "https://api.lindy.ai/mcp",
    docs: "https://docs.lindy.ai/integrations/lindy-mcp-server",
  }),
  oauth("automation", {
    id: "make",
    name: "Make",
    about: "Run and manage scenarios",
    url: "https://mcp.make.com",
    docs: "https://developers.make.com/mcp-server",
  }),
  oauth("automation", {
    id: "n8n",
    name: "n8n Cloud",
    about: "Run and build workflows",
    url: "https://{instance}.app.n8n.cloud/mcp-server/http",
    docs: "https://docs.n8n.io/connect/connect-to-n8n-mcp-server",
    first:
      "In n8n, open Instance settings, then Instance-level MCP, and turn on MCP access. Add an n8n you host yourself as another server.",
    blanks: [
      {
        key: "instance",
        label: "Instance",
        hint: "The start of your n8n address, before .app.n8n.cloud.",
      },
    ],
  }),
  oauth("automation", {
    id: "relevance-ai",
    name: "Relevance AI",
    about: "Build and run AI agents and tools",
    url: "https://mcp.relevanceai.com/",
    docs: "https://relevanceai.com/docs/integrations/mcp/mcp-server",
  }),
  oauth("automation", {
    id: "stackone",
    name: "StackOne",
    about: "Use actions in connected business apps",
    url: "https://mcp.stackone.com/mcp",
    docs: "https://docs.stackone.com/embed/call-actions/mcp",
  }),
  oauth("automation", {
    id: "trigger-dev",
    name: "Trigger.dev",
    about: "Run and look into background tasks",
    url: "https://mcp.trigger.dev/mcp",
    docs: "https://trigger.dev/docs/mcp-introduction",
  }),
  oauth("automation", {
    id: "zapier",
    name: "Zapier",
    about: "Act in thousands of apps",
    url: "https://mcp.zapier.com/api/v1/connect",
    docs: "https://github.com/zapier/zapier-mcp",
  }),

  // Search & web
  oauth("search", {
    id: "apify",
    name: "Apify",
    about: "Run web scrapers and read their results",
    url: "https://mcp.apify.com",
    docs: "https://docs.apify.com/platform/integrations/mcp",
  }),
  oauth("search", {
    id: "bright-data",
    name: "Bright Data",
    about: "Search and read web pages",
    url: "https://mcp.brightdata.com/mcp",
    docs: "https://github.com/brightdata/brightdata-mcp",
  }),
  oauth("search", {
    id: "consensus",
    name: "Consensus",
    about: "Search scientific papers",
    url: "https://mcp.consensus.app/mcp",
    docs: "https://docs.consensus.app/core-features/mcp",
  }),
  open("search", {
    id: "exa",
    name: "Exa",
    about: "Search the web and read pages",
    url: "https://mcp.exa.ai/mcp",
    docs: "https://exa.ai/docs/reference/exa-mcp",
  }),
  open("search", {
    id: "firecrawl",
    name: "Firecrawl",
    about: "Search the web and read pages",
    url: "https://mcp.firecrawl.dev/v2/mcp",
    docs: "https://docs.firecrawl.dev/mcp-server",
  }),
  oauth("search", {
    id: "hyperbrowser",
    name: "Hyperbrowser",
    about: "Read, crawl and act on web pages",
    url: "https://mcp.hyperbrowser.ai/mcp",
    docs: "https://www.hyperbrowser.ai/docs/mcp/overview",
  }),
  open("search", {
    id: "jina",
    name: "Jina AI",
    about: "Read pages, and search the web and papers",
    url: "https://mcp.jina.ai/v1",
    docs: "https://github.com/jina-ai/MCP",
    first:
      "Reading pages needs no account. Some of its tools need a Jina API key: to use those, add it as another server, with the key as its token.",
  }),
  oauth("search", {
    id: "newsapi-ai",
    name: "NewsAPI.ai",
    about: "Search news articles and events",
    url: "https://mcp.newsapi.ai/mcp",
    docs: "https://newsapi.ai/documentation?tab=newsapi_mcp",
  }),
  oauth("search", {
    id: "octoparse",
    name: "Octoparse",
    about: "Run tasks that collect data from websites",
    url: "https://mcp.octoparse.com",
    docs: "https://docs.octoparse.com/en/mcp",
  }),
  open("search", {
    id: "parallel-search",
    name: "Parallel Search",
    about: "Search the web and read pages",
    url: "https://search.parallel.ai/mcp",
    docs: "https://docs.parallel.ai/integrations/mcp/search-mcp",
  }),
  oauth("search", {
    id: "perplexity",
    name: "Perplexity",
    about: "Search the web and research questions",
    url: "https://api.perplexity.ai/mcp",
    docs: "https://docs.perplexity.ai/docs/getting-started/integrations/mcp-server",
  }),
  oauth("search", {
    id: "scite",
    name: "Scite",
    about: "Search scientific papers and how they are cited",
    url: "https://api.scite.ai/mcp",
    docs: "https://docs.scite.ai/mcp/overview",
  }),
  oauth("search", {
    id: "scrapfly",
    name: "Scrapfly",
    about: "Read web pages and take screenshots",
    url: "https://mcp.scrapfly.io/mcp",
    docs: "https://scrapfly.io/docs/mcp/getting-started",
  }),
  oauth("search", {
    id: "simplescraper",
    name: "Simplescraper",
    about: "Collect data from web pages",
    url: "https://mcp.simplescraper.io/mcp",
    docs: "https://simplescraper.io/docs/mcp-server",
  }),
  oauth("search", {
    id: "supadata",
    name: "Supadata",
    about: "Read video transcripts and web pages",
    url: "https://api.supadata.ai/mcp",
    docs: "https://docs.supadata.ai/integrations/mcp",
  }),
  oauth("search", {
    id: "tavily",
    name: "Tavily",
    about: "Search, read and crawl the web",
    url: "https://mcp.tavily.com/mcp/",
    docs: "https://docs.tavily.com/documentation/mcp",
  }),
  oauth("search", {
    id: "tinyfish",
    name: "TinyFish",
    about: "Search, read and act on web pages",
    url: "https://agent.tinyfish.ai/mcp",
    docs: "https://docs.tinyfish.ai/mcp-integration",
  }),
  oauth("search", {
    id: "webscraping-ai",
    name: "WebScraping.AI",
    about: "Read web pages and ask about them",
    url: "https://mcp.webscraping.ai/mcp",
    docs: "https://webscraping.ai/integrations/mcp-server",
  }),
  oauth("search", {
    id: "you-com",
    name: "You.com",
    about: "Search the web and news, and read pages",
    url: "https://api.you.com/mcp",
    docs: "https://docs.you.com/developer-resources/mcp-server",
  }),

  // AI & media
  oauth("media", {
    id: "ai-studios",
    name: "AI Studios",
    about: "Create avatar videos",
    url: "https://mcp.aistudios.com/mcp",
    docs: "https://www.aistudios.com/mcp",
  }),
  oauth("media", {
    id: "aimlapi",
    name: "AI/ML API",
    about: "Find and run text, image, video and audio models",
    url: "https://mcp.aimlapi.com/mcp",
    docs: "https://docs.aimlapi.com/quickstart/mcp",
  }),
  oauth("media", {
    id: "arcade",
    name: "Arcade",
    about: "Create product demos and videos",
    url: "https://mcp.arcade.software/mcp",
    docs: "https://docs.arcade.software/kb/ai-video/mcp",
  }),
  oauth("media", {
    id: "arcads",
    name: "Arcads",
    about: "Create video adverts",
    url: "https://mcp.arcads.ai/",
    docs: "https://help.arcads.ai/en/articles/15655699-arcads-mcp",
  }),
  oauth("media", {
    id: "argil",
    name: "Argil",
    about: "Create avatar videos",
    url: "https://mcp.argil.ai/mcp",
    docs: "https://docs.argil.ai/v2/mcp/connect",
  }),
  oauth("media", {
    id: "assemblyai",
    name: "AssemblyAI",
    about: "Transcribe and understand audio",
    url: "https://mcp.assemblyai.com/mcp",
    docs: "https://www.assemblyai.com/docs/mcp-server",
  }),
  oauth("media", {
    id: "bannerbear",
    name: "Bannerbear",
    about: "Create images and videos from templates",
    url: "https://mcp.bannerbear.com/",
    docs: "https://www.bannerbear.com/v5/products/mcp/",
  }),
  oauth("media", {
    id: "cartesia",
    name: "Cartesia",
    about: "Create speech and manage voices",
    url: "https://mcp.cartesia.ai/mcp",
    docs: "https://docs.cartesia.ai/tools/ai/mcp",
  }),
  oauth("media", {
    id: "creatify",
    name: "Creatify",
    about: "Create video adverts",
    url: "https://api.creatify.ai/ad_agent/mcp",
    docs: "https://creatify.ai/features/mcp",
  }),
  oauth("media", {
    id: "creatomate",
    name: "Creatomate",
    about: "Create videos and images from templates",
    url: "https://api.creatomate.com/mcp",
    docs: "https://creatomate.com/docs/fundamentals/getting-started/mcp-integration",
  }),
  oauth("media", {
    id: "deepl",
    name: "DeepL",
    about: "Translate and improve text",
    url: "https://mcp.deepl.com/v1/mcp",
    docs: "https://developers.deepl.com/docs/mcp",
  }),
  oauth("media", {
    id: "descript",
    name: "Descript",
    about: "Edit video and audio by editing their text",
    url: "https://api.descript.com/v2/mcp",
    docs: "https://help.descript.com/developers/mcp/overview",
  }),
  oauth("media", {
    id: "eachlabs",
    name: "eachlabs",
    about: "Find and run image, video and audio models",
    url: "https://mcp.eachlabs.ai/mcp",
    docs: "https://docs.eachlabs.ai/mcp-server",
  }),
  oauth("media", {
    id: "epidemic-sound",
    name: "Epidemic Sound",
    about: "Find music and sound effects",
    url: "https://mcp.epidemicsound.com/mcp-service/mcp",
    docs: "https://developers.epidemicsound.com/docs/mcp/",
  }),
  oauth("media", {
    id: "fal",
    name: "fal",
    about: "Find and run image, video and audio models",
    url: "https://mcp.fal.ai/mcp",
    docs: "https://docs.fal.ai/model-apis/mcp",
  }),
  oauth("media", {
    id: "fish-audio",
    name: "Fish Audio",
    about: "Create speech and clone voices",
    url: "https://api.fish.audio/mcp",
    docs: "https://docs.fish.audio/overview/mcp",
  }),
  oauth("media", {
    id: "fotor",
    name: "Fotor",
    about: "Create and edit images and video",
    url: "https://mcp.fotor.com/mcp",
    docs: "https://www.fotor.com/mcp/",
  }),
  oauth("media", {
    id: "glif",
    name: "Glif",
    about: "Create images, video and audio",
    url: "https://glif.app/api/mcp",
    docs: "https://docs.glif.app/mcp",
  }),
  oauth("media", {
    id: "hedra",
    name: "Hedra",
    about: "Create video, images and speech",
    url: "https://mcp.hedra.com",
    docs: "https://www.hedra.com/docs/pages/developer/v3/mcp",
  }),
  oauth("media", {
    id: "heygen",
    name: "HeyGen",
    about: "Create avatar videos",
    url: "https://mcp.heygen.com/mcp/v1/",
    docs: "https://developers.heygen.com/mcp/overview",
  }),
  oauth("media", {
    id: "higgsfield",
    name: "Higgsfield",
    about: "Create images and video",
    url: "https://mcp.higgsfield.ai/mcp",
    docs: "https://higgsfield.ai/mcp",
  }),
  oauth("media", {
    id: "hugging-face",
    name: "Hugging Face",
    about: "Search models, datasets, Spaces and papers",
    url: "https://huggingface.co/mcp",
    docs: "https://huggingface.co/docs/hub/en/hf-mcp-server",
  }),
  oauth("media", {
    id: "ideogram",
    name: "Ideogram",
    about: "Create and edit images",
    url: "https://mcp.ideogram.ai/mcp",
    docs: "https://developer.ideogram.ai/ideogram-api/mcp-server",
  }),
  oauth("media", {
    id: "imagine-art",
    name: "ImagineArt",
    about: "Create images and video",
    url: "https://mcp.imagine.art",
    docs: "https://docs.imagine.art/integrations/imagine-mcp",
  }),
  oauth("media", {
    id: "invideo",
    name: "invideo AI",
    about: "Create videos",
    url: "https://mcp.invideo.io/mcp",
    docs: "https://docs.invideo.io/reference/mcp-tools",
  }),
  oauth("media", {
    id: "json2video",
    name: "JSON2Video",
    about: "Create videos from templates and data",
    url: "https://mcp.json2video.com/mcp",
    docs: "https://json2video.com/docs/v2/help-for-ai-agents/mcp-server",
  }),
  oauth("media", {
    id: "kapwing",
    name: "Kapwing",
    about: "Edit, caption, translate and dub videos",
    url: "https://www.kapwing.com/mcp",
    docs: "https://www.kapwing.com/help/about-the-kapwing-mcp/",
  }),
  oauth("media", {
    id: "klap",
    name: "Klap",
    about: "Turn long videos into short clips",
    url: "https://api.klap.app/mcp",
    docs: "https://klap.app/mcp",
  }),
  oauth("media", {
    id: "kling",
    name: "Kling AI",
    about: "Create video and images",
    url: "https://kling.ai/mcp",
    docs: "https://github.com/klingai-tech/claude-plugin",
  }),
  oauth("media", {
    id: "krea",
    name: "Krea",
    about: "Create images and video",
    url: "https://api.krea.ai/mcp",
    docs: "https://www.krea.ai/docs/developers/mcp",
  }),
  oauth("media", {
    id: "loudly",
    name: "Loudly",
    about: "Create music",
    url: "https://mcp.loudly.com/",
    docs: "https://www.loudly.com/mcp",
  }),
  oauth("media", {
    id: "luma",
    name: "Luma AI",
    about: "Create video and images",
    url: "https://agents.lumalabs.ai/mcp",
    docs: "https://docs.agents.lumalabs.ai/mcp/connect/",
  }),
  oauth("media", {
    id: "lumen5",
    name: "Lumen5",
    about: "Turn text into videos",
    url: "https://lumen5.com/mcp",
    docs: "https://help.lumen5.com/en/article/configure-lumen5-mcp-for-claude-ywfpoi/",
  }),
  oauth("media", {
    id: "magnific",
    name: "Magnific",
    about: "Create and upscale images and video",
    url: "https://mcp.magnific.com/",
    docs: "https://www.magnific.com/mcp",
    first: "Magnific needs a paid plan for this.",
  }),
  oauth("media", {
    id: "media-io",
    name: "Media.io",
    about: "Create and edit video, images and audio",
    url: "https://mcp.media.io/mcp",
    docs: "https://www.media.io/mcp/",
  }),
  oauth("media", {
    id: "mirelo",
    name: "Mirelo",
    about: "Create sound effects and music for video",
    url: "https://mcp.mirelo.ai/mcp",
    docs: "https://mirelo.ai/mcp",
  }),
  oauth("media", {
    id: "mubert",
    name: "Mubert",
    about: "Create music",
    url: "https://mcp.mubert.com/mcp",
    docs: "https://mcp.mubert.com",
  }),
  oauth("media", {
    id: "mureka",
    name: "Mureka",
    about: "Create songs and music",
    url: "https://mcp.mureka.ai/mcp",
    docs: "https://github.com/Mureka-ai/mcp",
  }),
  oauth("media", {
    id: "mux",
    name: "Mux",
    about: "Manage video and see how it plays",
    url: "https://mcp.mux.com",
    docs: "https://www.mux.com/docs/integrations/mcp-server",
  }),
  oauth("media", {
    id: "openart",
    name: "OpenArt",
    about: "Create images and video",
    url: "https://mcp.openart.ai/mcp",
    docs: "https://openart.ai/mcp/",
  }),
  oauth("media", {
    id: "openrouter",
    name: "OpenRouter",
    about: "Compare and try AI models",
    url: "https://mcp.openrouter.ai/mcp",
    docs: "https://openrouter.ai/docs/guides/overview/mcp-server",
  }),
  oauth("media", {
    id: "opusclip",
    name: "OpusClip",
    about: "Turn long videos into short clips",
    url: "https://mcp.opus.pro/mcp",
    docs: "https://www.opus.pro/mcp",
  }),
  oauth("media", {
    id: "photoroom",
    name: "Photoroom",
    about: "Edit product photos and their backgrounds",
    url: "https://mcp.photoroom.com/mcp",
    docs: "https://help.photoroom.com/en/articles/15277320-what-is-the-photoroom-mcp",
  }),
  oauth("media", {
    id: "picsart",
    name: "Picsart",
    about: "Create and edit images, video and audio",
    url: "https://api.picsart.com/gen-ai/mcp",
    docs: "https://picsart.github.io/picsart-mcp-cli-docs/guide/mcp-quickstart",
  }),
  oauth("media", {
    id: "pictory",
    name: "Pictory",
    about: "Turn text into videos",
    url: "https://mcp.pictory.ai/mcp",
    docs: "https://docs.pictory.ai/claude-mcp/overview",
  }),
  oauth("media", {
    id: "pixverse",
    name: "PixVerse",
    about: "Create video",
    url: "https://mcp.pixverse.ai/mcp",
    docs: "https://github.com/PixVerseAI/agent-plugin",
  }),
  oauth("media", {
    id: "podbean",
    name: "Podbean",
    about: "Publish podcasts and see how they do",
    url: "https://mcp.podbean.com",
    docs: "https://help.podbean.com/support/solutions/articles/25000035387-connect-podbean-to-cursor-or-other-ai-tools-mcp-",
  }),
  oauth("media", {
    id: "pollo-ai",
    name: "Pollo AI",
    about: "Create video and images",
    url: "https://mcp.pollo.ai/mcp",
    docs: "https://pollo.ai/mcp",
  }),
  oauth("media", {
    id: "powtoon",
    name: "Powtoon",
    about: "Create animated videos",
    url: "https://mcp.powtoon.com/mcp",
    docs: "https://support.powtoon.com/powtoon-mcp-create-powtoon-videos-from-your-ai-assistantwhat-question-is-your-article-answering",
  }),
  oauth("media", {
    id: "predis-ai",
    name: "Predis.ai",
    about: "Create social media videos and posts",
    url: "https://mcp.predis.ai/mcp",
    docs: "https://predis.ai/mcp/",
  }),
  oauth("media", {
    id: "qencode",
    name: "Qencode",
    about: "Convert and process video",
    url: "https://mcp.qencode.com/mcp",
    docs: "https://docs.qencode.com/tutorials/mcp/guide-mcp/",
  }),
  oauth("media", {
    id: "reap",
    name: "Reap",
    about: "Turn long videos into short clips",
    url: "https://mcp.reap.video/mcp",
    docs: "https://docs.reap.video/help-center/connect-reap-mcp-server",
  }),
  oauth("media", {
    id: "recraft",
    name: "Recraft",
    about: "Create and edit images and vector art",
    url: "https://mcp.recraft.ai/mcp",
    docs: "https://www.recraft.ai/docs/mcp-reference/getting-started",
  }),
  oauth("media", {
    id: "renderforest",
    name: "Renderforest",
    about: "Create videos",
    url: "https://mcp.renderforest.com/mcp",
    docs: "https://www.renderforest.com/mcp",
  }),
  oauth("media", {
    id: "replicate",
    name: "Replicate",
    about: "Find and run machine learning models",
    url: "https://mcp.replicate.com/mcp",
    docs: "https://replicate.com/docs/reference/mcp",
  }),
  oauth("media", {
    id: "restream",
    name: "Restream",
    about: "Manage live streams and their channels",
    url: "https://mcp.restream.io/mcp",
    docs: "https://restream.io/mcp/docs-connect",
  }),
  oauth("media", {
    id: "revid",
    name: "Revid",
    about: "Create, edit and publish short videos",
    url: "https://www.revid.ai/api/mcp",
    docs: "https://www.revid.ai/mcp",
  }),
  oauth("media", {
    id: "riverside",
    name: "Riverside",
    about: "Find, edit and publish recordings",
    url: "https://mcp.riverside.com/mcp",
    docs: "https://github.com/riversidefm/riverside-mcp-public",
  }),
  oauth("media", {
    id: "runway",
    name: "Runway",
    about: "Create images and video",
    url: "https://dev.runwayml.com/mcp",
    docs: "https://docs.dev.runwayml.com/guides/mcp",
  }),
  oauth("media", {
    id: "scenario",
    name: "Scenario",
    about: "Create images, video, 3D and audio",
    url: "https://mcp.scenario.com/mcp",
    docs: "https://help.scenario.com/articles/2664328768-getting-started-with-the-scenario-mcp-server",
  }),
  oauth("media", {
    id: "sendshort",
    name: "SendShort",
    about: "Create short videos and add captions",
    url: "https://app.sendshort.ai/api/mcp",
    docs: "https://sendshort.ai/mcp/",
  }),
  oauth("media", {
    id: "shotstack",
    name: "Shotstack",
    about: "Edit and render videos",
    url: "https://mcp.shotstack.io/",
    docs: "https://shotstack.io/docs/guide/agents/mcp-server/",
  }),
  oauth("media", {
    id: "splice",
    name: "Splice",
    about: "Find samples and build music from them",
    url: "https://mcp.splice.com/mcp",
    docs: "https://support.splice.com/en/articles/14442749-getting-started-with-the-splice-mcp-server-beta",
  }),
  oauth("media", {
    id: "ssemble",
    name: "Ssemble",
    about: "Turn long videos into short clips",
    url: "https://mcp.ssemble.com/mcp",
    docs: "https://www.ssemble.com/mcp",
  }),
  oauth("media", {
    id: "submagic",
    name: "Submagic",
    about: "Add captions to videos and edit them",
    url: "https://api.submagic.co/mcp",
    docs: "https://docs.submagic.co/mcp-server",
  }),
  oauth("media", {
    id: "suno",
    name: "Suno",
    about: "Create songs",
    url: "https://api.suno.com/mcp",
    docs: "https://suno.com/mcp",
    first: "Suno needs a paid plan for this.",
  }),
  oauth("media", {
    id: "syllaby",
    name: "Syllaby",
    about: "Create and schedule social media videos",
    url: "https://api.syllaby.io/mcp",
    docs: "https://syllaby.io/mcp/",
    first: "Syllaby needs a paid plan for this.",
  }),
  oauth("media", {
    id: "sync-so",
    name: "sync.",
    about: "Match lips in video to speech",
    url: "https://mcp.sync.so/mcp",
    docs: "https://sync.so/docs/plugins-and-extensions/mcp-server",
  }),
  oauth("media", {
    id: "synthesia",
    name: "Synthesia",
    about: "Create avatar videos",
    url: "https://mcp.synthesia.io/mcp",
    docs: "https://developers.synthesia.io/docs/synthesia-mcp",
  }),
  oauth("media", {
    id: "synthesys",
    name: "Synthesys",
    about: "Create video, images and speech",
    url: "https://mcp.synthesys.io/mcp",
    docs: "https://synthesys.io/mcp/docs/",
  }),
  oauth("media", {
    id: "tagshop",
    name: "Tagshop AI",
    about: "Create video adverts",
    url: "https://tagshop.ai/mcp",
    docs: "https://help.tagshop.ai/en/articles/19120876-how-to-use-tagshop-ai-mcp-in-claude-and-chatgpt",
  }),
  oauth("media", {
    id: "tavus",
    name: "Tavus",
    about: "Create and manage video agents",
    url: "https://mcp.tavus.io/mcp",
    docs: "https://docs.tavus.io/sections/agent-tools/mcp-server",
  }),
  oauth("media", {
    id: "tella",
    name: "Tella",
    about: "Find and edit screen recordings",
    url: "https://api.tella.com/mcp",
    docs: "https://docs.tella.com/docs/mcp-server",
  }),
  oauth("media", {
    id: "transistor",
    name: "Transistor",
    about: "Publish podcasts and see how they do",
    url: "https://mcp.transistor.fm",
    docs: "https://support.transistor.fm/en/article/does-transistor-have-an-mcp-server-1ou45uk/",
  }),
  oauth("media", {
    id: "vapi",
    name: "Vapi",
    about: "Build and manage voice agents",
    url: "https://mcp.vapi.ai/mcp",
    docs: "https://docs.vapi.ai/sdk/mcp-server",
  }),
  oauth("media", {
    id: "videodb",
    name: "VideoDB",
    about: "Search, edit and stream video",
    url: "https://mcp.videodb.io/mcp",
    docs: "https://docs.videodb.io/pages/mcp/connect",
  }),
  oauth("media", {
    id: "videogen",
    name: "VideoGen",
    about: "Create videos",
    url: "https://mcp.videogen.io/mcp",
    docs: "https://docs.videogen.io/libraries/mcp",
  }),
  oauth("media", {
    id: "vimeo",
    name: "Vimeo",
    about: "Upload, find and manage videos",
    url: "https://mcp.vimeo.com/mcp",
    docs: "https://help.vimeo.com/hc/en-us/articles/49442010684689-How-to-connect-your-Vimeo-account-to-Claude-MCP-Server",
  }),
  oauth("media", {
    id: "vizard",
    name: "Vizard",
    about: "Turn long videos into short clips",
    url: "https://mcp.vizard.ai/",
    docs: "https://help.vizard.ai/en/articles/18710722-how-to-use-vizard-mcp",
  }),
  oauth("media", {
    id: "vmake",
    name: "Vmake",
    about: "Create and improve product video and images",
    url: "https://mcp.vmake.ai/mcp",
    docs: "https://vmake.ai/mcp",
  }),
  oauth("media", {
    id: "wavespeed",
    name: "WaveSpeedAI",
    about: "Find and run image, video and audio models",
    url: "https://api.wavespeed.ai/mcp",
    docs: "https://github.com/wavespeedai/mcp-server",
  }),
  oauth("media", {
    id: "wondercraft",
    name: "Wondercraft",
    about: "Create podcasts, videos and adverts",
    url: "https://mcp.wondercraft.ai/mcp",
    docs: "https://docs.wondercraft.ai/mcp-server",
  }),
  oauth("media", {
    id: "zapcap",
    name: "ZapCap",
    about: "Add captions to videos and cut clips",
    url: "https://platform.zapcap.ai/mcp",
    docs: "https://zapcap.ai/api/mcp/",
  }),
  oauth("media", {
    id: "zebracat",
    name: "Zebracat",
    about: "Create videos",
    url: "https://mcp.zebracat.ai/mcp",
    docs: "https://www.zebracat.ai/mcp",
  }),
];

/** The entry a server was added from, if any. */
export const mcpCatalogueEntry = (
  service: McpServer["service"],
): McpCatalogueEntry | undefined =>
  mcpCatalogue.find(({ id }) => id === service);

/** One part of an address: no dot, slash or other mark that could leave it. */
const blankPattern = /^[A-Za-z0-9](?:[A-Za-z0-9_$-]{0,253}[A-Za-z0-9_$])?$/;
/** One label of a host name. */
const hostLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";

const hostOfTemplate = (url: string): string =>
  url.slice("https://".length).split("/", 1)[0] ?? "";

/** Whether a blank's value may go in the address (FR-340). */
export function mcpBlankProblem(
  entry: McpCatalogueEntry,
  blank: McpCatalogueBlank,
  value: string,
): string | undefined {
  const given = value.trim();
  if (given === "") {
    return `Fill in ${blank.label}.`;
  }
  if (blank.options !== undefined) {
    return blank.options.some((option) => option.value === given)
      ? undefined
      : `Choose one of the options for ${blank.label}.`;
  }
  const inHost = hostOfTemplate(entry.url).includes(`{${blank.key}}`);
  return (inHost ? new RegExp(`^${hostLabel}$`, "i") : blankPattern).test(given)
    ? undefined
    : `${blank.label} is only the part described: letters, numbers and dashes, with no dots or slashes.`;
}

/** An entry's address with its blanks filled in; the first option of each it is not given. */
export const mcpCatalogueUrl = (
  entry: McpCatalogueEntry,
  values: Readonly<Record<string, string>> = {},
): string =>
  (entry.blanks ?? []).reduce((url, { key, options }) => {
    const given = values[key]?.trim() ?? "";
    const value = given === "" ? options?.[0]?.value : given;
    return value === undefined ? url : url.replace(`{${key}}`, () => value);
  }, entry.url);

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether an address is at an entry's service: the same origin, or one its
 * blanks can make. A name and mark would otherwise vouch for another's
 * address.
 */
export function mcpCatalogueCovers(
  entry: McpCatalogueEntry,
  url: string,
): boolean {
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return false;
  }
  const pattern = hostOfTemplate(entry.url)
    .split(/(\{\w+\})/)
    .map((part) => {
      const blank = entry.blanks?.find(({ key }) => part === `{${key}}`);
      return blank === undefined
        ? escaped(part)
        : blank.options === undefined
          ? hostLabel
          : `(?:${blank.options.map(({ value }) => escaped(value)).join("|")})`;
    })
    .join("");
  return new RegExp(`^https://${pattern}$`).test(origin);
}

/**
 * Whether the catalogue names every host an entry can be at. Where a customer
 * gives part of the host, anyone could be the customer, so a sign-in on
 * another host is still asked about (FR-280).
 */
export const mcpCatalogueKnowsHost = (entry: McpCatalogueEntry): boolean =>
  (entry.blanks ?? []).every(
    ({ key, options }) =>
      options !== undefined || !hostOfTemplate(entry.url).includes(`{${key}}`),
  );
