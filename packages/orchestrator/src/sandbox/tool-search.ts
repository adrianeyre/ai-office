import {
  aiProviderAgentTools,
  useToolTool,
  type AgentTool,
} from "@ai-office/shared";

import { officeMcpServer } from "./mcp.ts";

// Tool search in an agent tool (Tool search PRD, FR-767, FR-768, FR-771):
// which agent tools look tools up by themselves, and a call through the AI
// Gateway's own search shown as the call it is.

/**
 * The Models Codex (0.162) looks tools up for: those it knows can, by its
 * own catalogue (`codex debug models`). Any other it gives every tool
 * whole, whatever it is told, so for those the Gateway's search stands in.
 */
const codexSearches =
  /^(?:gpt-(?:5\.(?:[5-9]|\d\d)|[6-9]|\d\d|daybreak)(?![0-9])|codex-auto-review)/;

/**
 * What looks tools up for an Agent on `aiProvider` with `model`: its agent
 * tool's `own` search, or the `gateway`'s. opencode has none of its own.
 */
export function toolSearchOf(
  aiProvider: string,
  model: string,
): "own" | "gateway" {
  const tool = (aiProviderAgentTools as Partial<Record<string, AgentTool>>)[
    aiProvider
  ];
  return tool === "Claude Code" ||
    (tool === "Codex" && codexSearches.test(model))
    ? "own"
    : "gateway";
}

/** The Gateway's tools' names, before each agent tool's own for them. */
const prefixes = [`mcp__${officeMcpServer}__`, `${officeMcpServer}_`];

/**
 * A tool call as an agent tool streams it. One made through the Gateway's
 * `use_tool` is the tool it names with that tool's inputs, so whoever
 * reads or screens the stream sees the real call (FR-772).
 */
export function calledTool(call: {
  readonly name: string;
  readonly args: string;
}): { readonly name: string; readonly args: string } {
  const prefix = prefixes.find((each) => call.name === `${each}${useToolTool}`);
  if (prefix === undefined) {
    return call;
  }
  let given: unknown;
  try {
    given = JSON.parse(call.args);
  } catch {
    return call;
  }
  const { name, inputs } = (given ?? {}) as Record<string, unknown>;
  return typeof name === "string" && name !== ""
    ? { name: `${prefix}${name}`, args: JSON.stringify(inputs ?? {}) }
    : call;
}
