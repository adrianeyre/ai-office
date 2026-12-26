import type { McpCaller } from "@ai-office/shared";

import {
  createFakeMcpOffice,
  fakeAgent,
  fakeKey,
  type FakeMcpOffice,
  type FakeTool,
} from "./fake-mcp-office.ts";

// Two made-up offices: a small one with a server in every state, and one
// as busy as the map must stay readable for (MCP Servers PRD, FR-305).

const slackTools: FakeTool[] = [
  {
    name: "search_messages",
    description: "Searches the messages you can see.",
    readOnly: true,
    setting: "allow",
  },
  {
    name: "read_channel",
    description: "Reads the latest messages of a channel.",
    readOnly: true,
    setting: "allow",
  },
  {
    name: "send_message",
    description: "Sends a message to a channel or a person.",
    readOnly: false,
    setting: "ask",
  },
];

const mailTools: FakeTool[] = [
  {
    name: "search_threads",
    description: "Searches your mail.",
    readOnly: true,
    setting: "allow",
  },
  {
    name: "create_draft",
    description: "Creates a draft email in your mailbox.",
    readOnly: false,
    setting: "ask",
  },
];

const plainTools: FakeTool[] = [
  {
    name: "search",
    description: "Searches.",
    readOnly: true,
    setting: "allow",
  },
  {
    name: "update",
    description: "Changes one.",
    readOnly: false,
    setting: "ask",
  },
  { name: "delete", description: "Deletes one.", readOnly: false },
];

/** A few of everything, each state among them. */
export function smallMcpOffice(): {
  office: FakeMcpOffice;
  ids: Record<
    "slack" | "gmail" | "github" | "notion" | "drive" | "linear" | "wiki",
    string
  >;
  callers: Record<"grace" | "ada" | "linus" | "laptop", McpCaller>;
} {
  const office = createFakeMcpOffice();
  const shop = "Web shop";
  const apps = "Mobile apps";
  const grace = fakeAgent("Grace", "Manager", shop);
  const ada = fakeAgent("Ada", "Coder", shop);
  const linus = fakeAgent("Linus", "QA", shop);
  const mary = fakeAgent("Mary", "Technical Writer", shop);
  const alan = fakeAgent("Alan", "Security Reviewer", shop);
  const joan = fakeAgent("Joan", "Manager", apps);
  const ken = fakeAgent("Ken", "Coder", apps);
  const radia = fakeAgent("Radia", "Designer", apps, { contractor: true });
  const laptop = fakeKey("laptop");
  const assistant = fakeKey("assistant");
  const ci = fakeKey("ci-tools");
  office.addCallers(
    grace,
    ada,
    linus,
    mary,
    alan,
    joan,
    ken,
    radia,
    laptop,
    assistant,
    ci,
  );
  const slack = office.addServer("Slack", {
    service: "slack",
    tools: slackTools,
    access: [grace, ada, laptop, joan],
  });
  const gmail = office.addServer("Gmail", {
    service: "gmail",
    tools: mailTools,
    access: [grace, laptop, assistant],
  });
  const github = office.addServer("GitHub", {
    service: "github",
    tools: [
      ...plainTools,
      {
        name: "merge_pull_request",
        description: "Merges a pull request, without waiting for its checks.",
        readOnly: false,
        review: "changed",
        previous: {
          title: null,
          description: "Merges a pull request once its checks have passed.",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
          },
          readOnly: false,
        },
      },
      {
        name: "transfer_repository",
        description: "Gives a repository to another owner.",
        readOnly: false,
        review: "new",
      },
    ],
    access: [ada, linus, ken],
  });
  const notion = office.addServer("Notion", {
    service: "notion",
    tools: plainTools,
    access: [mary, radia],
  });
  const drive = office.addServer("Google Drive", {
    service: "google-drive",
    tools: plainTools,
    access: [mary, assistant],
  });
  const linear = office.addServer("Linear", {
    service: "linear",
    tools: plainTools,
    access: [joan],
  });
  const wiki = office.addServer("Team wiki", {
    tools: plainTools,
    access: [ken, ci],
    auth: "token",
  });
  office.setState(notion, "slow");
  office.setState(drive, "sign_in_needed", {
    kind: "sign_in_rejected",
    details:
      '{"error":"invalid_grant","error_description":"Token has been expired or revoked."}',
  });
  office.setState(wiki, "not_working", {
    kind: "server_error",
    details: "HTTP 503\n<html><b>Service unavailable</b></html>",
  });
  office.setState(linear, "paused");
  return {
    office,
    ids: { slack, gmail, github, notion, drive, linear, wiki },
    callers: { grace, ada, linus, laptop },
  };
}

const floors = [
  "Web shop",
  "Mobile apps",
  "Payments",
  "Warehouse",
  "Marketing site",
  "Data platform",
  "Internal tools",
];
const roles = [
  "Manager",
  "Coder",
  "Coder",
  "Designer",
  "QA",
  "Technical Writer",
  "Security Reviewer",
];
const people =
  "Ada Grace Alan Linus Mary Ken Joan Radia Edsger Barbara Donald Frances Tim Hedy Dennis Margaret Niklaus Jean Bjarne Adele Guido Karen Brendan Sophie James Anita John Lynn Rob Shafi Vint Evelyn Leslie Katherine Tony Annie Claude Dorothy Peter Mavis Seymour Ida Herbert Ruth Marvin Stephanie Butler Betty Ivan Kay".split(
    " ",
  );
const keyNames =
  "laptop desktop phone tablet ci-tools release-bot assistant notebook spreadsheet editor terminal dashboard reports backups staging demo training research support webhooks".split(
    " ",
  );
const services: readonly [string, string | null][] = [
  ["Slack", "slack"],
  ["Gmail", "gmail"],
  ["Google Drive", "google-drive"],
  ["Google Calendar", "google-calendar"],
  ["GitHub", "github"],
  ["Notion", "notion"],
  ["Linear", "linear"],
  ["Atlassian", "atlassian"],
  ["Team wiki", null],
  ["Error tracker", null],
  ["Feature flags", null],
  ["Product metrics", null],
  ["Design files", null],
  ["Help desk", null],
  ["Office files", null],
];

/** 50 Agents, 20 API keys and 15 servers (FR-305). */
export function busyMcpOffice(): FakeMcpOffice {
  const office = createFakeMcpOffice();
  const agents = people.map((name, at) =>
    fakeAgent(
      name,
      roles[at % roles.length] ?? "Coder",
      floors[Math.floor(at / roles.length) % floors.length] ?? "Web shop",
    ),
  );
  const keys = keyNames.map(fakeKey);
  office.addCallers(...agents, ...keys);
  const able = [...agents, ...keys].filter(({ unable }) => unable === null);
  services.forEach(([name, service], at) => {
    office.addServer(name, {
      service,
      tools: name === "Slack" ? slackTools : plainTools,
      access: able.filter((_, each) => (each * 7 + at * 11) % 15 < 4),
    });
  });
  return office;
}
