import { createHash } from "node:crypto";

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
