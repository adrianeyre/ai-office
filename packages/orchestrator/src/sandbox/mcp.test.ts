import { mcpAskTimeoutMs } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import {
  claudeSessionArgs,
  codexSessionArgs,
  readSessionTurn,
} from "../models/agent-tool-session.ts";
import { agentToolSetup } from "./agent-tools.ts";
import { claudeToolSearchKey, sandboxEnvironmentKeys } from "./environment.ts";
import { mcpToolTimeoutMs } from "./mcp.ts";
import { createToolCallScreens } from "./tool-call-screens.ts";

// MCP Servers in a sandbox and a Manager's chat (MCP Servers PRD, FR-294):
// an allowed Agent is told of the Gateway's MCP address, with the Gateway
// Key it already holds, and nothing else; any other is told nothing.

const key = "aio_gk_agentkeyforthesandbox0000000000000000000";
const gateway = { url: "http://app:4000", key };
const agents = [
  { aiProvider: "Claude", model: "claude-opus-5-5", effort: null },
  { aiProvider: "ChatGPT", model: "gpt-5.5-codex", effort: null },
  { aiProvider: "Gemini", model: "gemini-3-pro", effort: null },
] as const;

const started = (agent: (typeof agents)[number], mcp?: "use" | "ask") => {
  const { environment, provider, tool } = agentToolSetup(
    agent,
    { ...gateway, ...(mcp === undefined ? {} : { mcp }) },
    { issue: 4, session: "sbx-1" },
    { beforeCalls: true },
  );
  const { command } = provider.buildPrintCommand({
    prompt: "Work the issue.",
    dangerouslySkipPermissions: true,
  });
  return { tool, environment, command };
};

describe("an Agent's agent tool and MCP Servers", () => {
  it.each(agents)(
    "tells $aiProvider's nothing of them while there is none to use or ask for",
    (agent) => {
      const { command, environment } = started(agent);
      expect(`${command}${JSON.stringify(environment)}`).not.toContain(
        "/v1/mcp",
      );
    },
  );

  it.each(agents)(
    "gives $aiProvider's the Gateway's address and its own key, and nothing else new",
    (agent) => {
      const without = started(agent);
      const { command, environment } = started(agent, "use");
      expect(`${command}${JSON.stringify(environment)}`).toContain(
        "http://app:4000/v1/mcp",
      );
      // The key is never in the command, where a process list shows it.
      expect(command).not.toContain(key);
      const added = Object.entries(environment).filter(
        ([name, value]) => without.environment[name] !== value,
      );
      for (const [name, value] of added) {
        expect(sandboxEnvironmentKeys).toContain(name);
        if (name === claudeToolSearchKey) {
          expect(["true", "false"]).toContain(value);
        } else {
          expect(value).toContain(key);
        }
      }
    },
  );

  it("waits longer than the Owner may take to answer", () => {
    expect(mcpToolTimeoutMs).toBeGreaterThan(mcpAskTimeoutMs);
    const [claude, codex, opencode] = agents.map((agent) =>
      started(agent, "use"),
    );
    expect(claude?.command).toContain(`"timeout":${String(mcpToolTimeoutMs)}`);
    expect(codex?.command).toContain(
      `mcp_servers.office.tool_timeout_sec=${String(mcpToolTimeoutMs / 1000)}`,
    );
    expect(
      JSON.parse(opencode?.environment["OPENCODE_CONFIG_CONTENT"] ?? "{}"),
    ).toMatchObject({
      mcp: { office: { timeout: mcpToolTimeoutMs, oauth: false } },
    });
  });

  it("still reads no MCP server the repository names (P1-9)", () => {
    const [claude, , opencode] = agents.map((agent) => started(agent, "use"));
    expect(claude?.command).toContain("'--strict-mcp-config'");
    expect(claude?.command).toContain("'--setting-sources' 'user'");
    expect(opencode?.environment["OPENCODE_DISABLE_PROJECT_CONFIG"]).toBe(
      "true",
    );
  });

  it("leaves screening their calls to the Gateway, and no other tool's", async () => {
    const screens = createToolCallScreens();
    const judged: string[] = [];
    screens.open("sbx-1", "ada", ({ name }) => {
      judged.push(name);
      return Promise.resolve(undefined);
    });
    const ask = (tool: string, session: string | null = "sbx-1") =>
      screens.answer({
        agentId: "ada",
        session,
        body: { tool_name: tool, tool_input: {} },
      });
    expect(await ask("mcp__office__slack__send_message")).toEqual({});
    await ask("mcp__officer__x");
    await ask("Bash");
    expect(judged).toEqual(["mcp__officer__x", "Bash"]);
    // From no running session, not even that.
    expect(await ask("mcp__office__slack__send_message", null)).toHaveProperty(
      "hookSpecificOutput",
    );
  });
});

describe("an Agent's agent tool and looking tools up (FR-767, FR-768)", () => {
  const setUp = (agent: (typeof agents)[number], lookUpTools?: boolean) => {
    const { environment, provider } = agentToolSetup(
      agent,
      {
        ...gateway,
        mcp: "use",
        ...(lookUpTools === undefined ? {} : { lookUpTools }),
      },
      { issue: 4, session: "sbx-1" },
      { beforeCalls: true },
    );
    const { command } = provider.buildPrintCommand({
      prompt: "Work the issue.",
      dangerouslySkipPermissions: true,
    });
    return { environment, command };
  };
  const [claude, codex, opencode] = agents;

  it("has Claude Code look them up only when AI Office says to", () => {
    expect(setUp(claude, true).environment[claudeToolSearchKey]).toBe("true");
    for (const off of [false, undefined]) {
      expect(setUp(claude, off).environment[claudeToolSearchKey]).toBe("false");
    }
  });

  it("has Codex given them whole unless AI Office says to look them up", () => {
    const whole = "omit_tools_from";
    expect(setUp(codex, true).command).not.toContain(whole);
    expect(setUp(codex, false).command).toContain(whole);
    expect(setUp(codex).command).toContain(whole);
  });

  it("tells opencode nothing: the Gateway decides what it lists", () => {
    expect(setUp(opencode, true)).toEqual(setUp(opencode, false));
  });

  it("has a Manager's sessions do the same", () => {
    const command = {
      model: "claude-opus-5-5",
      aiProvider: "Claude",
      effort: null,
      system: "You are the Manager.",
      session: { resume: false, id: null },
      mcpGatewayUrl: gateway.url,
    } as const;
    expect(
      claudeSessionArgs({ ...command, lookUpTools: true }).join(" "),
    ).toContain("ToolSearch");
    expect(claudeSessionArgs(command).join(" ")).not.toContain("ToolSearch");
    const asCodex = { ...command, aiProvider: "ChatGPT", model: "gpt-5.5" };
    const args = (lookUpTools: boolean) =>
      codexSessionArgs({ ...asCodex, lookUpTools }, "http://app:4000/v1").join(
        " ",
      );
    expect(args(true)).not.toContain("omit_tools_from");
    expect(args(false)).toContain("omit_tools_from");
  });
});

describe("a Manager's chat session and MCP Servers", () => {
  const command = {
    model: "claude-opus-5-5",
    aiProvider: "Claude",
    effort: null,
    system: "You are the Manager.",
    session: { resume: false, id: null },
  } as const;

  it("gives Claude Code the Gateway's tools beside the repository's, only when allowed", () => {
    const without = claudeSessionArgs(command).join(" ");
    expect(without).not.toContain("mcp__office");
    expect(without).not.toContain('"office"');
    const args = claudeSessionArgs({ ...command, mcpGatewayUrl: gateway.url });
    const config = JSON.parse(args[args.indexOf("--mcp-config") + 1] ?? "") as {
      mcpServers: object;
    };
    expect(Object.keys(config.mcpServers)).toEqual(["repository", "office"]);
    expect(args.slice(0, args.indexOf("--disallowedTools"))).toContain(
      "mcp__office",
    );
    expect(args).toContain("dontAsk");
  });

  it("gives Codex them too, still read-only and with no shell", () => {
    const codex = { ...command, aiProvider: "ChatGPT", model: "gpt-5.5-codex" };
    expect(
      codexSessionArgs(codex, "http://app:4000/v1").join(" "),
    ).not.toContain("mcp_servers.office");
    const args = codexSessionArgs(
      { ...codex, mcpGatewayUrl: gateway.url },
      "http://app:4000/v1",
    );
    expect(args).toContain('mcp_servers.office.url="http://app:4000/v1/mcp"');
    expect(args).toContain('approval_policy="never"');
    expect(args).toContain('sandbox_mode="read-only"');
  });

  it("shows which tool was used with which server, and not with what", async () => {
    const used: unknown[] = [];
    const listeners = {
      onText: () => undefined,
      onTool: (tool: unknown) => used.push(tool),
      onSession: () => undefined,
    };
    const input = { text: "secret plans" };
    async function* lines(...all: object[]) {
      for (const each of all) {
        yield await Promise.resolve(JSON.stringify(each));
      }
    }
    await readSessionTurn(
      "Claude Code",
      lines(
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                name: "mcp__office__slack__send_message",
                input,
              },
            ],
          },
        },
        { type: "result", subtype: "success", result: "Sent." },
      ),
      listeners,
    );
    await readSessionTurn(
      "Codex",
      lines(
        {
          type: "item.completed",
          item: {
            type: "mcp_tool_call",
            server: "office",
            tool: "slack__send_message",
            arguments: input,
          },
        },
        {
          type: "item.completed",
          item: { type: "agent_message", text: "Sent." },
        },
        { type: "turn.completed" },
      ),
      listeners,
    );
    expect(used).toEqual([
      { name: "send_message", summary: "with slack" },
      { name: "send_message", summary: "with slack" },
    ]);
  });
});
