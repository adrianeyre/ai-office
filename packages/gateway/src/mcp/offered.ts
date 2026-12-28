import { createHash } from "node:crypto";

import { aboutToolTokens } from "@ai-office/shared";

import type { McpOfferedTool } from "./calls.ts";
import { withoutParamHeaders } from "./param-headers.ts";
import type { McpServerRecord, McpToolRecord } from "./store.ts";

// The names callers see an MCP Server's tools under (MCP Servers PRD,
// FR-292). They are what AI Office calls a tool in its own words too: the
// server's own name for it may say anything.

/** The longest name a tool is offered under: agent tools add their own. */
const maxOfferedName = 50;

/**
 * The name a tool is offered under: `slack__send_message`. One that would
 * be too long, or has characters agent tools refuse, is shortened and told
 * apart by a hash of its own name.
 */
export function mcpOfferedName(slug: string, tool: string): string {
  const cleaned = tool.replaceAll(/[^A-Za-z0-9_-]/g, "_");
  const name = `${slug}__${cleaned}`;
  if (cleaned === tool && name.length <= maxOfferedName) {
    return name;
  }
  const hash = createHash("sha256").update(tool).digest("hex").slice(0, 8);
  return `${name.slice(0, maxOfferedName - 9)}_${hash}`;
}

/**
 * Tools without any whose offered name an earlier one has: a server could
 * otherwise name one tool so that it is taken for another.
 */
export function offeredOnce<Tool extends { readonly name: string }>(
  slug: string,
  tools: readonly Tool[],
): Tool[] {
  const names = new Set<string>();
  return tools.filter(({ name }) => {
    const offered = mcpOfferedName(slug, name);
    const first = !names.has(offered);
    names.add(offered);
    return first;
  });
}

/**
 * A server's tools that are not off, as a caller allowed it sees them.
 * `tools` are all the server's own.
 */
export const usableTools = (
  server: Pick<McpServerRecord, "name" | "slug">,
  tools: readonly McpToolRecord[],
): McpOfferedTool[] =>
  offeredOnce(
    server.slug,
    tools.filter(({ present }) => present),
  )
    .filter((tool) => tool.setting !== "off")
    .map((tool) => ({
      name: mcpOfferedName(server.slug, tool.name),
      ...(tool.title === null ? {} : { title: tool.title }),
      description: [
        `${server.name}: ${tool.description ?? tool.title ?? tool.name}`,
        ...(tool.setting === "ask"
          ? [
              "The Owner is asked before each use, so it may take up to 10 minutes to answer.",
            ]
          : []),
      ].join("\n\n"),
      inputSchema: withoutParamHeaders(tool.inputSchema),
      readOnly: tool.readOnly,
      server: server.name,
    }));

/** About how many tokens describing a server's usable tools takes. */
export const usableToolTokens = (
  server: Pick<McpServerRecord, "name" | "slug">,
  tools: readonly McpToolRecord[],
): number =>
  usableTools(server, tools).reduce(
    (sum, tool) => sum + aboutToolTokens(tool),
    0,
  );
