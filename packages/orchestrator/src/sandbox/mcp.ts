import { mcpAskTimeoutMs, mcpPath } from "@ai-office/shared";

import type { GatewayAccess } from "./environment.ts";

// MCP Servers in an Agent's sandbox and a Manager's chat session (MCP
// Servers PRD, FR-294; ADR 0027): one MCP server, `office`, which is the AI
// Gateway's MCP address, reached with the Gateway Key the sandbox already
// holds. So it is given no server's address or credential, and nothing new
// to reach. It is named only for an Agent allowed an MCP Server, and which
// tools it then lists, and whether a call is made, the Gateway decides at
// each call.

/** The Gateway's MCP address, as each agent tool names it. */
export const officeMcpServer = "office";

/**
 * How long an agent tool waits for a call: the Owner's 10 minutes to answer
 * a tool set to ask (FR-295), and time then to make it.
 */
export const mcpToolTimeoutMs = mcpAskTimeoutMs + 2 * 60_000;

/** How long it waits for the Gateway to list tools. */
const mcpListTimeoutMs = 30_000;

/** The Gateway's MCP address, under its URL as the sandbox reaches it. */
const mcpUrl = (gatewayUrl: string): string =>
  `${gatewayUrl.replace(/\/+$/, "")}${mcpPath}`;

/**
 * Claude Code's configuration for it (`mcpServers`), with the Gateway Key
 * named by a variable, never written in the command. Claude Code leaves
 * its own `ANTHROPIC_AUTH_TOKEN` out of an MCP server's headers, so the same
 * key is given it as `AI_OFFICE_GATEWAY_KEY` too (`gatewayModelEnvironment`).
 */
export const claudeOfficeMcp = (gatewayUrl: string) => ({
  [officeMcpServer]: {
    type: "http",
    url: mcpUrl(gatewayUrl),
    headers: { Authorization: "Bearer ${AI_OFFICE_GATEWAY_KEY}" },
    timeout: mcpToolTimeoutMs,
  },
});

/**
 * Codex's configuration overrides for it (`-c`). Its calls are approved
 * here because the Gateway decides them: a tool that needs the Owner asks
 * the Owner. Codex looks every MCP tool up, however few there are, unless
 * told to leave none for later: so it is, but for `lookUpTools` (Tool
 * search PRD, FR-768).
 */
export const codexOfficeMcp = (
  gatewayUrl: string,
  lookUpTools: boolean,
): string[] => {
  const server = `mcp_servers.${officeMcpServer}`;
  return [
    `${server}.url="${mcpUrl(gatewayUrl)}"`,
    `${server}.bearer_token_env_var="AI_OFFICE_GATEWAY_KEY"`,
    `${server}.default_tools_approval_mode="approve"`,
    `${server}.startup_timeout_sec=${String(mcpListTimeoutMs / 1000)}`,
    `${server}.tool_timeout_sec=${String(mcpToolTimeoutMs / 1000)}`,
    ...(lookUpTools ? [] : [`${server}.omit_tools_from=["deferred"]`]),
  ];
};

/** opencode's configuration for it (`mcp`), beside its model provider's. */
export const opencodeOfficeMcp = (access: GatewayAccess) => ({
  [officeMcpServer]: {
    type: "remote",
    url: mcpUrl(access.url),
    enabled: true,
    // The Gateway Key is all it signs in with.
    oauth: false,
    headers: { Authorization: `Bearer ${access.key}` },
    timeout: mcpToolTimeoutMs,
  },
});
