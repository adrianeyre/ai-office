import type { McpServer } from "./mcp-servers.ts";

// The gallery MCP Servers are added from (MCP Servers PRD, FR-278): for
// each service, its server's address, how to sign in to it, and the steps
// that takes, with links to the service's own documentation. Data only: a
// server added from it is like any other, and any address can be added
// without it.

/** One thing to do before signing in. */
export interface McpGalleryStep {
  readonly text: string;
  /** Where at the service it is done. */
  readonly url?: string;
  /** Something to copy there: scopes, or `callback` for AI Office's address. */
  readonly copy?: readonly string[] | "callback";
}

export interface McpGalleryEntry {
  /** Kept as the server's `service`. */
  readonly id: string;
  readonly name: string;
  /** What it lets a caller do, in a few words. */
  readonly about: string;
  readonly url: string;
  /**
   * `oauth` where the service registers AI Office by itself, `oauth_app`
   * where the Owner registers an app there first, `token` for one pasted.
   */
  readonly signIn: "oauth" | "oauth_app" | "token";
  /** What an `oauth_app` asks for; the server's own list when absent. */
  readonly scopes?: readonly string[];
  readonly steps: readonly McpGalleryStep[];
  /** The service's own documentation. */
  readonly docs: string;
  /** When the steps and address were last checked against it. */
  readonly checked: string;
}

const checked = "2026-12-26";
const googleScope = (name: string) => `https://www.googleapis.com/auth/${name}`;

/** What each Google service's steps share: one OAuth app serves them all. */
const google = (given: {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  /** Its MCP API, as Google Cloud names it. */
  readonly api: string;
  readonly host: string;
  readonly apis: readonly string[];
  readonly scopes: readonly string[];
  readonly docs: string;
}): McpGalleryEntry => ({
  id: given.id,
  name: given.name,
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

export const mcpGallery: readonly McpGalleryEntry[] = [
  {
    id: "slack",
    name: "Slack",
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
  google({
    id: "gmail",
    name: "Gmail",
    about: "Search and read mail, and draft, send and label it",
    api: "Gmail MCP API",
    host: "gmailmcp.googleapis.com",
    apis: ["gmail.googleapis.com", "gmailmcp.googleapis.com"],
    scopes: ["gmail.readonly", "gmail.compose", "gmail.modify"],
    docs: "https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server",
  }),
  google({
    id: "google-drive",
    name: "Google Drive",
    about: "Find and read files, and create them",
    api: "Drive MCP API",
    host: "drivemcp.googleapis.com",
    apis: ["drive.googleapis.com", "drivemcp.googleapis.com"],
    scopes: ["drive.readonly", "drive.file"],
    docs: "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server",
  }),
  google({
    id: "google-calendar",
    name: "Google Calendar",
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
  {
    id: "github",
    name: "GitHub",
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
  {
    id: "notion",
    name: "Notion",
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
    id: "linear",
    name: "Linear",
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
];

/** The gallery entry a server was added from, if any. */
export const mcpGalleryEntry = (
  service: McpServer["service"],
): McpGalleryEntry | undefined => mcpGallery.find(({ id }) => id === service);
