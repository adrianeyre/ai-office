import { describe, expect, it } from "vitest";

import { calledTool, toolSearchOf } from "./tool-search.ts";

// Which agent tools look tools up by themselves, and a call through the
// AI Gateway's own search read as the call it is (Tool search PRD).

describe("what looks an Agent's tools up", () => {
  it.each([
    ["Claude", "claude-haiku-4-5", "own"],
    ["ChatGPT", "gpt-5.5", "own"],
    ["ChatGPT", "gpt-5.6-sol", "own"],
    // Models Codex gives every tool whole, whatever it is told.
    ["ChatGPT", "gpt-5.1-codex", "gateway"],
    ["ChatGPT", "gpt-5", "gateway"],
    ["ChatGPT", "my-gpt-5.5", "gateway"],
    ["Gemini", "gemini-3-pro", "gateway"],
    ["Ollama", "qwen3", "gateway"],
    ["Nobody", "x", "gateway"],
  ] as const)("is, for %s with %s, its %s", (aiProvider, model, search) => {
    expect(toolSearchOf(aiProvider, model)).toBe(search);
  });
});

describe("a call in an agent tool's stream", () => {
  const args = JSON.stringify({
    name: "slack__send_message",
    inputs: { text: "Hi" },
  });

  it.each(["mcp__office__", "office_"])(
    "is the tool that %suse_tool names, with its inputs",
    (prefix) => {
      expect(calledTool({ name: `${prefix}use_tool`, args })).toEqual({
        name: `${prefix}slack__send_message`,
        args: '{"text":"Hi"}',
      });
    },
  );

  it("is left alone when it is any other, or is not one the Gateway takes", () => {
    for (const call of [
      { name: "Bash", args },
      { name: "mcp__other__use_tool", args },
      { name: "mcp__office__find_tools", args: '{"words":"x"}' },
      { name: "mcp__office__use_tool", args: "{" },
      { name: "mcp__office__use_tool", args: "null" },
      { name: "mcp__office__use_tool", args: '{"name":["x"]}' },
    ]) {
      expect(calledTool(call)).toBe(call);
    }
  });
});
