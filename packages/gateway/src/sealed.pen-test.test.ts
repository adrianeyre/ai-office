import { mcpPath } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { staticKeys } from "./keys/keys.ts";
import { memoryRequestLog } from "./request-log.ts";
import { createSealedKeys, sealedBody, type SealedKeys } from "./sealed.ts";
import {
  gatewayKey,
  startFakeUpstream,
  startGateway,
  testCaller,
  type FakeUpstream,
  type RunningGateway,
} from "./test-support.ts";

// Pen-test cases for a Coder Trial's Gateway Key (Coder Trials PRD, FR-467;
// ADR 0033): with it, the AI Gateway looks nothing up. Every value is fake.

const sealed = (request: object): Record<string, unknown> => {
  const made = sealedBody(Buffer.from(JSON.stringify(request)));
  if ("refused" in made) {
    throw new Error(made.refused);
  }
  return JSON.parse(made.body.toString("utf8")) as Record<string, unknown>;
};
const refused = (request: object): string | undefined => {
  const made = sealedBody(Buffer.from(JSON.stringify(request)));
  return "refused" in made ? made.refused : undefined;
};

describe("a sealed request", () => {
  it("keeps the agent tool's own tools, and drops every one an AI Provider runs", () => {
    const own = [
      { name: "Bash", input_schema: { type: "object" } },
      { type: "custom", name: "Edit", input_schema: {} },
      { type: "bash_20250124", name: "bash" },
      { type: "function", name: "shell", parameters: {} },
      { type: "local_shell" },
    ];
    expect(
      sealed({
        model: "claude-opus-5-6",
        tool_choice: { type: "tool", name: "web_search" },
        tools: [
          ...own,
          { type: "web_search_20260209", name: "web_search" },
          { type: "web_fetch_20250910", name: "web_fetch" },
          { type: "code_execution_20250825", name: "code_execution" },
          { type: "mcp_toolset", mcp_server_name: "github" },
          { type: "web_search" },
          { type: "web_search_preview" },
          { type: "mcp", server_url: "https://api.githubcopilot.com/mcp" },
          { type: "file_search", vector_store_ids: ["vs_1"] },
          { type: "code_interpreter", container: { type: "auto" } },
          { type: "some_tool_yet_to_come" },
          { type: null, name: "odd" },
          "odd",
        ],
      }),
    ).toEqual({ model: "claude-opus-5-6", tools: own });
    expect(sealed({ tools: [{ type: "web_search" }] })).toEqual({});
  });

  it("drops whatever else gives an AI Provider something to look up", () => {
    expect(
      sealed({
        model: "gpt-5.5",
        mcp_servers: [{ type: "url", url: "https://mcp.example" }],
        container: "c1",
        web_search_options: {},
        plugins: [{ id: "web" }],
        max_tokens: 10,
      }),
    ).toEqual({ model: "gpt-5.5", max_tokens: 10 });
  });

  it("refuses a page named as a document or image, and a Model that searches, without a word of why", () => {
    const github = "https://github.com/adrianeyre/web-shop/pull/2.diff";
    const words = [
      refused({
        messages: [
          {
            role: "user",
            content: [
              { type: "document", source: { type: "url", url: github } },
            ],
          },
        ],
      }),
      refused({
        messages: [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: github } }],
          },
        ],
      }),
      refused({
        input: [
          {
            role: "user",
            content: [{ type: "input_file", file_url: github }],
          },
        ],
      }),
      refused({
        input: [
          {
            role: "user",
            content: [{ type: "input_image", image_url: github }],
          },
        ],
      }),
      refused({ model: "gpt-5-search-api" }),
      refused({ model: "x-ai/grok:online" }),
    ];
    for (const word of words) {
      expect(word).toBeDefined();
      expect(word).not.toMatch(/trial|sealed|test/i);
    }
  });

  it("leaves alone data, words that name an address, and a tool call's own input", () => {
    const request = {
      model: "claude-opus-5-6",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "See https://github.com" },
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "aa" },
            },
          ],
        },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "1",
              name: "Bash",
              input: { source: { type: "url" }, file_url: "https://x" },
            },
          ],
        },
      ],
    };
    expect(sealed(request)).toEqual(request);
  });
});

describe("a sealed key at the AI Gateway", () => {
  let gateway: RunningGateway | undefined;
  let upstream: FakeUpstream | undefined;
  afterEach(async () => {
    await gateway?.close();
    await upstream?.close();
    gateway = undefined;
    upstream = undefined;
  });

  const start = async () => {
    const keys: SealedKeys = createSealedKeys();
    let refusal: string | undefined;
    const spent: number[] = [];
    const { key, close } = keys.issue({
      agentId: "ada",
      floorId: "web-shop",
      name: "Ada",
      aiProvider: "Claude",
      keyId: "ada-key",
      seal: {
        refusal: () => refusal,
        record: (tokens) => {
          spent.push(tokens);
        },
      },
    });
    upstream = await startFakeUpstream((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          id: "m",
          type: "message",
          role: "assistant",
          content: [],
          usage: {
            input_tokens: 40,
            output_tokens: 2,
            cache_read_input_tokens: 900,
          },
        }),
      );
      return Promise.resolve();
    });
    const { received } = upstream;
    gateway = await startGateway({
      upstream,
      mcp: { calls: {} as never, version: "1" },
      keys: keys.over(staticKeys({ [gatewayKey]: testCaller })),
    });
    const { url, requestLog } = gateway;
    const send = (path: string, body: object, headers = {}) =>
      fetch(`${url}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
          ...headers,
        },
        body: JSON.stringify(body),
      });
    return {
      key,
      close,
      send,
      spent,
      received,
      records: (requestLog as ReturnType<typeof memoryRequestLog>).records,
      refuse: (why: string) => {
        refusal = why;
      },
    };
  };
  const call = {
    model: "claude-opus-5-6",
    max_tokens: 10,
    messages: [{ role: "user", content: "Hello" }],
  };

  it("has no MCP Servers", async () => {
    const { send } = await start();
    const response = await send(mcpPath, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toMatch(/trial|sealed/i);
  });

  it("counts against no issue, whatever it says, and stops at its limit and when closed", async () => {
    const { send, records, refuse, close, spent, received } = await start();
    const answered = await send(
      "/v1/messages",
      { ...call, tools: [{ type: "web_search_20260209", name: "web_search" }] },
      { "x-ai-office-issue": "7" },
    );
    expect(answered.status).toBe(200);
    await answered.text();
    expect(received).toHaveLength(1);
    expect(received[0]?.body).not.toContain("web_search");
    expect(records.at(-1)).toMatchObject({ agentId: "ada", issue: null });
    // As Token Caps count them: without what a prompt cache held.
    expect(spent).toEqual([42]);
    refuse("The token limit is reached.");
    const over = await send("/v1/messages", call);
    expect(over.status).toBe(403);
    expect(await over.text()).toContain("The token limit is reached.");
    expect(received).toHaveLength(1);
    close();
    expect((await send("/v1/messages", call)).status).toBe(401);
  });
});
