import { z } from "zod";

// Tool search (Tool search PRD): a caller allowed many MCP tools looks up
// the ones it needs, instead of being given each one's description with
// every Model call. The server and the web app share these.

/** What the switch is called, in AI Settings and in the guide (FR-774). */
export const toolSearchLabel = "Look tools up when there are many";

/** The body of `GET` and `PUT /api/office/tool-search` (FR-774). */
export const toolSearchSettingsSchema = z.strictObject({
  lookUpTools: z.boolean({ error: "Turn looking tools up on or off." }),
});
export type ToolSearchSettings = z.infer<typeof toolSearchSettingsSchema>;

/** On until the Owner turns it off (FR-774). */
export const defaultToolSearchSettings: ToolSearchSettings = {
  lookUpTools: true,
};

/** The tools the Gateway lists in place of the rest (FR-771). */
export const findToolsTool = "find_tools";
export const useToolTool = "use_tool";
/** The most tools one search gives (FR-771). */
export const maxFoundTools = 8;

/** The context window taken for a Model whose own is not known. */
export const assumedContextWindow = 200_000;

/** Of the context window: tools are looked up from this share of it. */
const lookUpFrom = 1 / 10;

/** About how many characters a token is. */
const charactersPerToken = 4;

/** About how many tokens a tool's description takes (FR-766). */
export const aboutToolTokens = (tool: {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}): number =>
  Math.ceil(
    (tool.name.length +
      tool.description.length +
      JSON.stringify(tool.inputSchema ?? {}).length) /
      charactersPerToken,
  );

/** How a caller has its tools: each described, or looked up (FR-766). */
export const toolsGivenAs = ["whole", "looked_up"] as const;
export type ToolsGivenAs = (typeof toolsGivenAs)[number];

/** Whether tools of `tokens` are looked up in a Model's context window. */
export const toolsGiven = (
  tokens: number,
  contextWindow: number = assumedContextWindow,
): ToolsGivenAs =>
  tokens >= contextWindow * lookUpFrom ? "looked_up" : "whole";
