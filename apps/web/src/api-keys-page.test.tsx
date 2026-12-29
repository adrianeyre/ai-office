import {
  defaultKeyProfile,
  toolSearchLabel,
  type GatewayKey,
} from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { createAppRouter } from "./router.tsx";
import {
  createFakeMcpOffice,
  fakeKey,
  type FakeMcpOffice,
} from "./testing/fake-mcp-office.ts";
import { location } from "./totp-settings.tsx";
import { chooseOption } from "./testing/select.ts";

// API Key Management, against a stubbed server: the keys at a glance, each
// key's usage, its name, nickname, time zone and access, and enabling and
// disabling one of the Owner's tools' keys. A change after which a key
// signs in where it did not asks for a fresh proof of the Owner (A1-3).

const toolKey: GatewayKey = {
  id: "codex-key",
  kind: "owner_tool",
  name: "Codex",
  agentId: null,
  floorId: null,
  hint: "aio_gk_Cdx1",
  createdAt: "2026-10-09T12:00:00.000Z",
  lastUsedAt: new Date().toISOString(),
  revokedAt: null,
  profile: defaultKeyProfile,
  access: "proxy",
  enabled: true,
  tokenCaps: { daily: null, monthly: null },
  aiProviders: null,
  browserAccess: { mode: "off" },
  lookUpTools: false,
  transcription: false,
};

const agentKey: GatewayKey = {
  ...toolKey,
  id: "ada-key",
  kind: "agent",
  name: "Ada",
  agentId: "ada-id",
  floorId: "web-shop",
  hint: "aio_gk_Ada1",
  lastUsedAt: null,
};

const used = (tokens: number) => ({
  requests: 1,
  inputTokens: tokens,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  tokens,
  estimatedCostUsd: 0,
});

/** The office's caps, and what Codex used today and this month. */
const officeUsage = {
  caps: { daily: 5_000_000, monthly: 100_000_000 },
  usage: { daily: used(1_200), monthly: used(80_000) },
  busiestAgents: { daily: null, monthly: null },
  floors: [],
  ownerTools: [
    {
      ownerTool: "Codex",
      usage: { daily: used(1_200), monthly: used(80_000) },
    },
  ],
};

const session = {
  csrfToken: "csrf-token-1",
  expiresAt: "2026-10-15T12:00:00.000Z",
};

/** Two MCP Servers, and what Codex did with the one it may use. */
function mcpOffice() {
  const office = createFakeMcpOffice();
  const codex = { ...fakeKey("Codex"), id: "codex-key" };
  office.addCallers(codex);
  const slack = office.addServer("Slack", {
    service: "slack",
    access: [codex],
    tools: [{ name: "read", readOnly: true, setting: "allow" }],
  });
  office.addServer("Gmail", { service: "gmail" });
  return { office, codex, slack };
}

function stubServer({
  tool = toolKey,
  signedInWith = session,
  refuseChanging,
  mcp = createFakeMcpOffice(),
}: {
  tool?: GatewayKey;
  signedInWith?: object;
  /** The answer to a `PATCH`, instead of making the change. */
  refuseChanging?: () => Response;
  mcp?: FakeMcpOffice;
} = {}) {
  let keys = [tool, agentKey];
  const sent: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        const body: unknown = JSON.parse(init?.body as string);
        sent.push({ method, url, body });
        if (method === "PATCH" && refuseChanging !== undefined) {
          return Promise.resolve(refuseChanging());
        }
        const id = /^\/api\/gateway-keys\/([^/]+)/.exec(url)?.[1];
        // The proof is no part of the key.
        const changes = { ...(body as Record<string, unknown>) };
        delete changes["currentPassword"];
        delete changes["code"];
        keys = keys.map((key) =>
          key.id !== id
            ? key
            : url.endsWith("/profile")
              ? { ...key, profile: body as GatewayKey["profile"] }
              : { ...key, ...(changes as Partial<GatewayKey>) },
        );
        return Promise.resolve(
          Response.json(keys.find((key) => key.id === id)),
        );
      }
      switch (url) {
        case "/api/session":
          return Promise.resolve(Response.json(signedInWith));
        case "/api/totp":
          return Promise.resolve(
            Response.json({ enabled: false, recoveryCodesLeft: 0 }),
          );
        case "/api/gateway-keys":
          return Promise.resolve(Response.json({ keys }));
        case "/api/office/token-caps":
          return Promise.resolve(Response.json(officeUsage));
        case "/api/ai-providers":
          return Promise.resolve(
            Response.json({
              aiProviders: (
                [
                  ["Claude", "Claude Code", true],
                  ["ChatGPT", "Codex", false],
                  ["OpenRouter", "opencode", true],
                ] as const
              ).map(([aiProvider, agentTool, hasAccount]) => ({
                aiProvider,
                agentTool,
                defaultModel: null,
                models: [],
                catalogueFetchedAt: null,
                hasAccount,
              })),
            }),
          );
        case "/api/gateway-keys/usage":
          return Promise.resolve(
            Response.json({
              usage: [
                {
                  gatewayKeyId: "codex-key",
                  requests: 1234,
                  inputTokens: 50_000,
                  outputTokens: 7_000,
                  estimatedCostUsd: 3.5,
                  lastRequestAt: "2026-10-10T08:00:00.000Z",
                },
              ],
            }),
          );
        case "/api/mcp-servers":
          return Promise.resolve(Response.json(mcp.overview()));
        default:
          return Promise.resolve(Response.json({}, { status: 404 }));
      }
    }),
  );
  return { sent };
}

async function keyCard(name: string) {
  const heading = await screen.findByRole("heading", { level: 3, name });
  const card = heading.closest<HTMLElement>("[data-slot=card]");
  if (card === null) {
    throw new Error(`${name} is not in a card.`);
  }
  return within(card);
}

function renderPage() {
  render(
    <App
      router={createAppRouter(
        createMemoryHistory({ initialEntries: ["/api-keys"] }),
      )}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
}

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(location, "hostname").mockReturnValue("localhost");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("API Key Management", () => {
  it("shows which MCP Servers a key may use, its calls and the last (FR-286)", async () => {
    const { office, codex, slack } = mcpOffice();
    await office.call(codex, slack, { ms: 1 });
    stubServer({ mcp: office });
    renderPage();
    const user = userEvent.setup();
    const card = await keyCard("Codex");
    const servers = within(
      await card.findByRole("region", { name: "Codex's MCP Servers" }),
    );
    expect(servers.getByText(/^1 MCP call, last \d\d:\d\d$/)).toBeDefined();
    expect(
      servers.getByRole("switch", { name: "Codex may use Slack" }),
    ).toHaveProperty("checked", true);
    await user.click(
      servers.getByRole("switch", { name: "Codex may use Gmail" }),
    );
    expect(servers.getByText(/Whoever holds the key Codex/)).toBeDefined();
    expect(servers.getByLabelText("Your current password")).toBeDefined();
    expect(
      servers.getByRole("link", { name: "See it on the map" }),
    ).toHaveProperty(
      "href",
      expect.stringContaining("/mcp-servers?caller=key%3Acodex-key"),
    );
    // An Agent's switches are in its settings, not on its key.
    const ada = await keyCard("Ada");
    expect(ada.queryByRole("region", { name: /MCP Servers/ })).toBeNull();
  });

  it("shows the keys at a glance, and each key's usage", async () => {
    stubServer();
    renderPage();
    const glance = within(await screen.findByLabelText("API keys at a glance"));
    // Two keys, both enabled, one used in the last day.
    expect(
      glance.getAllByRole("definition").map((value) => value.textContent),
    ).toEqual(["2", "2", "1"]);
    const codex = await keyCard("Codex");
    const usage = within(codex.getByLabelText("Usage"));
    expect(usage.getByText("1,234")).toBeDefined();
    expect(usage.getByText("50,000")).toBeDefined();
    expect(usage.getByText("$3.50")).toBeDefined();
    expect(codex.getAllByText("AI proxy only").length).toBeGreaterThan(0);
  });

  it("saves a key's name, nickname, time zone and access", async () => {
    const { sent } = stubServer();
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    expect(form.getByLabelText<HTMLButtonElement>("Time zone").value).toBe(
      "Europe/London",
    );
    await userEvent.clear(form.getByLabelText("Name"));
    await userEvent.type(form.getByLabelText("Name"), "Codex CLI");
    await userEvent.type(form.getByLabelText("Nickname"), "Ade");
    await chooseOption(
      userEvent,
      form.getByLabelText("Time zone"),
      "Asia/Tokyo",
    );
    await chooseOption(
      userEvent,
      form.getByLabelText("Access"),
      "proxy_and_ui",
    );
    // With UI access the enabled key signs in, so that needs a proof.
    await userEvent.type(
      form.getByLabelText("Your current password"),
      "Tr0ub4dor&3x",
    );
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect(await form.findByRole("status")).toBeDefined();
    expect(sent).toEqual([
      {
        method: "PATCH",
        url: "/api/gateway-keys/codex-key",
        body: {
          name: "Codex CLI",
          access: "proxy_and_ui",
          currentPassword: "Tr0ub4dor&3x",
        },
      },
      {
        method: "PUT",
        url: "/api/gateway-keys/codex-key/profile",
        body: { nickname: "Ade", timeZone: "Asia/Tokyo" },
      },
    ]);
  });

  it("sets a tool's key's own daily limit and makes it unlimited monthly, but never an Agent's", async () => {
    const { sent } = stubServer();
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    // Held to the office's caps until set, against what it used.
    expect(
      await form.findByText(
        "Held to the office's Token Cap: 5,000,000 tokens a day. Used today: 1,200 tokens.",
      ),
    ).toBeDefined();
    await chooseOption(userEvent, form.getByLabelText("Daily limit"), "own");
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    // A limit of its own needs a number of tokens.
    expect(
      await form.findByText(
        'A key\'s Token Cap is a whole number of tokens, or "unlimited".',
      ),
    ).toBeDefined();
    expect(sent).toEqual([]);
    await userEvent.type(
      form.getByLabelText("Daily limit in tokens"),
      "250,000",
    );
    await chooseOption(
      userEvent,
      form.getByLabelText("Monthly limit"),
      "unlimited",
    );
    expect(
      form.getByText(/^Never refused at a Token Cap\. Used this month: 80,000/),
    ).toBeDefined();
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect(await form.findByRole("status")).toBeDefined();
    expect(sent).toEqual([
      {
        method: "PATCH",
        url: "/api/gateway-keys/codex-key",
        body: { tokenCaps: { daily: 250_000, monthly: "unlimited" } },
      },
    ]);
    const ada = await keyCard("Ada");
    expect(ada.queryByLabelText("Daily limit")).toBeNull();
  });

  it("lets a tool's key use every AI Provider, or only those ticked of those set up", async () => {
    const { sent } = stubServer();
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    expect(
      form.getByLabelText<HTMLInputElement>("All AI Providers").checked,
    ).toBe(true);
    await userEvent.click(form.getByLabelText("Only these"));
    const choices = within(
      await form.findByRole("group", { name: "AI Providers this key may use" }),
    );
    // Only those with an AI Account are offered.
    expect(await choices.findByLabelText("Claude")).toBeDefined();
    expect(choices.getByLabelText("OpenRouter")).toBeDefined();
    expect(choices.queryByLabelText("ChatGPT")).toBeNull();
    // At least one.
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect(
      await form.findByText("Allow the key at least one AI Provider."),
    ).toBeDefined();
    expect(sent).toEqual([]);
    await userEvent.click(choices.getByLabelText("OpenRouter"));
    await userEvent.click(choices.getByLabelText("Claude"));
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect(await form.findByRole("status")).toBeDefined();
    // Back to every AI Provider.
    await userEvent.click(form.getByLabelText("All AI Providers"));
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent.map(({ body }) => body)).toEqual([
      { aiProviders: ["Claude", "OpenRouter"] },
      { aiProviders: null },
    ]);
    const ada = await keyCard("Ada");
    expect(ada.queryByLabelText("All AI Providers")).toBeNull();
  });

  it("opens a tool's key to web pages on listed origins or on any, and closes it again, but never an Agent's", async () => {
    const { sent } = stubServer();
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    // Off until set.
    expect(form.getByLabelText<HTMLInputElement>("Off").checked).toBe(true);
    expect(
      form.getByText(/Web pages in a browser cannot use this key/),
    ).toBeDefined();
    await userEvent.click(form.getByLabelText("Only these origins"));
    const origins = await form.findByLabelText("Origins");
    // The key's exposure is spelled out.
    expect(form.getByText(/The page's scripts can read the key/)).toBeDefined();
    // An origin it cannot take is refused here, and nothing is sent.
    await userEvent.type(origins, "https://*.github.io");
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect(
      await form.findByText(
        "https://*.github.io: list each origin in full; a wildcard is not allowed.",
      ),
    ).toBeDefined();
    expect(sent).toEqual([]);
    await userEvent.clear(origins);
    await userEvent.type(
      origins,
      "http://localhost:4870{enter}HTTPS://CV.example.com",
    );
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect(await form.findByRole("status")).toBeDefined();
    await userEvent.click(form.getByLabelText("Any origin"));
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    await userEvent.click(form.getByLabelText("Off"));
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    await vi.waitFor(() => {
      expect(sent).toHaveLength(3);
    });
    expect(sent.map(({ body }) => body)).toEqual([
      {
        browserAccess: {
          mode: "origins",
          origins: ["http://localhost:4870", "https://cv.example.com"],
        },
      },
      { browserAccess: { mode: "any" } },
      { browserAccess: { mode: "off" } },
    ]);
    const ada = await keyCard("Ada");
    expect(ada.queryByLabelText("Any origin")).toBeNull();
  });

  it("has a tool's key look its MCP tools up only once it is turned on, and never an Agent's (FR-774)", async () => {
    const { sent } = stubServer();
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    const box = form.getByLabelText<HTMLInputElement>(toolSearchLabel);
    expect(box.checked).toBe(false);
    await userEvent.click(box);
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect(await form.findByRole("status")).toBeDefined();
    expect(sent.map(({ body }) => body)).toEqual([{ lookUpTools: true }]);
    expect((await keyCard("Ada")).queryByLabelText(toolSearchLabel)).toBeNull();
  });

  it("disables and enables a tool's key, but never an Agent's", async () => {
    const { sent } = stubServer();
    renderPage();
    const codex = await keyCard("Codex");
    await userEvent.click(codex.getByRole("button", { name: "Disable Codex" }));
    expect(await codex.findByText("Disabled")).toBeDefined();
    await userEvent.click(codex.getByRole("button", { name: "Enable Codex" }));
    expect(sent.map(({ body }) => body)).toEqual([
      { enabled: false },
      { enabled: true },
    ]);
    const ada = await keyCard("Ada");
    expect(
      ada.queryByRole("button", { name: /^(Disable|Revoke) Ada$/ }),
    ).toBeNull();
    expect(ada.getByLabelText<HTMLButtonElement>("Access").disabled).toBe(true);
  });

  it("asks for the current password before giving UI access", async () => {
    const { sent } = stubServer();
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    expect(form.queryByLabelText("Your current password")).toBeNull();
    await chooseOption(
      userEvent,
      form.getByLabelText("Access"),
      "proxy_and_ui",
    );
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect((await form.findByRole("alert")).textContent).toBe(
      "Enter your current password.",
    );
    expect(sent).toEqual([]);

    // Back to the AI proxy only, it asks for nothing.
    await chooseOption(userEvent, form.getByLabelText("Access"), "proxy");
    expect(form.queryByLabelText("Your current password")).toBeNull();
  });

  it("says when the current password is wrong", async () => {
    stubServer({
      refuseChanging: () =>
        Response.json(
          {
            error: "wrong_password",
            message: "That is not your current password.",
          },
          { status: 422 },
        ),
    });
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    await chooseOption(
      userEvent,
      form.getByLabelText("Access"),
      "proxy_and_ui",
    );
    await userEvent.type(form.getByLabelText("Your current password"), "nope");
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect((await form.findByRole("alert")).textContent).toBe(
      "That is not your current password.",
    );
    expect(form.queryByRole("status")).toBeNull();
  });

  it("asks for nothing to rename a key with UI access, take UI access away, or give it to a disabled key", async () => {
    const { sent } = stubServer({
      tool: { ...toolKey, access: "proxy_and_ui" },
    });
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    await userEvent.clear(form.getByLabelText("Name"));
    await userEvent.type(form.getByLabelText("Name"), "Codex CLI");
    await chooseOption(userEvent, form.getByLabelText("Access"), "proxy");
    expect(form.queryByLabelText("Your current password")).toBeNull();
    await userEvent.click(form.getByRole("button", { name: "Save Codex" }));
    expect(await form.findByRole("status")).toBeDefined();

    const renamed = await keyCard("Codex CLI");
    await userEvent.click(
      renamed.getByRole("button", { name: "Disable Codex CLI" }),
    );
    await renamed.findByText("Disabled");
    const settings = within(
      renamed.getByRole("form", { name: "Codex CLI's settings" }),
    );
    await chooseOption(
      userEvent,
      settings.getByLabelText("Access"),
      "proxy_and_ui",
    );
    expect(settings.queryByLabelText("Your current password")).toBeNull();
    await userEvent.click(
      settings.getByRole("button", { name: "Save Codex CLI" }),
    );
    expect(await settings.findByRole("status")).toBeDefined();
    expect(sent.map(({ body }) => body)).toEqual([
      { name: "Codex CLI", access: "proxy" },
      { enabled: false },
      { access: "proxy_and_ui" },
    ]);
  });

  it("asks for the current password before enabling a key with UI access", async () => {
    const { sent } = stubServer({
      tool: { ...toolKey, access: "proxy_and_ui", enabled: false },
    });
    renderPage();
    const codex = await keyCard("Codex");
    await userEvent.click(codex.getByRole("button", { name: "Enable Codex" }));
    const confirm = within(codex.getByRole("form", { name: "Enable Codex" }));
    expect(
      confirm.getByText("Enabled, Codex signs in to AI Office again."),
    ).toBeDefined();
    expect(sent).toEqual([]);

    await userEvent.type(
      confirm.getByLabelText("Your current password"),
      "Tr0ub4dor&3x",
    );
    await userEvent.click(
      confirm.getByRole("button", { name: "Yes, enable Codex" }),
    );
    expect(
      await codex.findByRole("button", { name: "Disable Codex" }),
    ).toBeDefined();
    expect(codex.queryByText("Disabled")).toBeNull();
    expect(sent).toEqual([
      {
        method: "PATCH",
        url: "/api/gateway-keys/codex-key",
        body: { enabled: true, currentPassword: "Tr0ub4dor&3x" },
      },
    ]);

    // Disabling it again asks for nothing.
    await userEvent.click(codex.getByRole("button", { name: "Disable Codex" }));
    await codex.findByText("Disabled");
    expect(sent.at(-1)?.body).toEqual({ enabled: false });
  });

  it("asks for the current password before a key may turn speech into text, and before enabling one that may", async () => {
    const { sent } = stubServer();
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    const allow = form.getByLabelText("May turn speech into text");
    await userEvent.click(allow);
    const save = form.getByRole("button", { name: "Save Codex" });
    await userEvent.click(save);
    expect((await form.findByRole("alert")).textContent).toBe(
      "Enter your current password.",
    );
    expect(sent).toEqual([]);
    await userEvent.type(
      form.getByLabelText("Your current password"),
      "Tr0ub4dor&3x",
    );
    await userEvent.click(save);
    expect(await form.findByRole("status")).toBeDefined();

    await userEvent.click(codex.getByRole("button", { name: "Disable Codex" }));
    await codex.findByText("Disabled");
    await userEvent.click(codex.getByRole("button", { name: "Enable Codex" }));
    const confirm = within(codex.getByRole("form", { name: "Enable Codex" }));
    expect(
      confirm.getByText("Enabled, Codex may turn speech into text again."),
    ).toBeDefined();
    await userEvent.type(
      confirm.getByLabelText("Your current password"),
      "Tr0ub4dor&3x",
    );
    await userEvent.click(
      confirm.getByRole("button", { name: "Yes, enable Codex" }),
    );
    await codex.findByRole("button", { name: "Disable Codex" });

    // Taking it away asks for nothing.
    await userEvent.click(allow);
    expect(form.queryByLabelText("Your current password")).toBeNull();
    await userEvent.click(save);
    await vi.waitFor(() => {
      expect(sent.map(({ body }) => body)).toEqual([
        { transcription: true, currentPassword: "Tr0ub4dor&3x" },
        { enabled: false },
        { enabled: true, currentPassword: "Tr0ub4dor&3x" },
        { transcription: false },
      ]);
    });
  });

  it("tells a session begun with an API key it cannot let a key sign in", async () => {
    const { sent } = stubServer({
      signedInWith: { ...session, gatewayKeyId: "laptop-key" },
    });
    renderPage();
    const codex = await keyCard("Codex");
    const form = within(codex.getByRole("form", { name: "Codex's settings" }));
    await chooseOption(
      userEvent,
      form.getByLabelText("Access"),
      "proxy_and_ui",
    );
    expect((await form.findByRole("note")).textContent).toContain(
      "You signed in with an API key, so you cannot do this here",
    );
    expect(form.queryByLabelText("Your current password")).toBeNull();
    expect(
      form.getByRole<HTMLButtonElement>("button", { name: "Save Codex" })
        .disabled,
    ).toBe(true);
    expect(sent).toEqual([]);
  });
});
