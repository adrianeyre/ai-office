import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApiFormat } from "./gateway.ts";
import { memoryRequestLog } from "./request-log.ts";
import {
  gatewayKey,
  startFakeUpstream,
  startGateway,
  type FakeUpstream,
  type ReceivedRequest,
  type RunningGateway,
} from "./test-support.ts";
import {
  startScriptedModel,
  type ScriptedAct,
  type ScriptedCall,
  type ScriptedModel,
} from "./testing/scripted-model.ts";
import {
  mayTakeToolSearch,
  refusesToolSearch,
  toolSearchIn,
  withoutSearchBetas,
  withToolsWhole,
} from "./tool-search.ts";
import { readSse } from "./translate/sse.ts";

// An agent tool's tool search, carried through the Gateway (Tool search
// PRD, FR-769). The requests are cut from what Claude Code 2.1.287 and
// Codex 0.162.1 send in their sandbox images.

let upstream: FakeUpstream | undefined;
let model: ScriptedModel | undefined;
let gateway: RunningGateway | undefined;

afterEach(async () => {
  await gateway?.close();
  await upstream?.close();
  await model?.close();
  gateway = undefined;
  upstream = undefined;
  model = undefined;
});

const doThing = {
  description: "Linear: Does a thing.",
  schema: { type: "object", properties: { title: { type: "string" } } },
};

/** Claude Code's next request once its search has found a tool. */
const claudeCode = {
  model: "claude-opus-5-5",
  max_tokens: 100,
  stream: true,
  context_management: { edits: [{ type: "clear_thinking_20251015" }] },
  thinking: { type: "adaptive", display: "updates" },
  tools: [
    { name: "Bash", description: "Runs.", input_schema: { type: "object" } },
    {
      name: "ToolSearch",
      description: "Looks tools up.",
      input_schema: { type: "object" },
    },
    {
      name: "DeferredToolPlaceholder",
      description: "Never call this tool.",
      input_schema: { type: "object", properties: {} },
      defer_loading: true,
    },
    {
      name: "mcp__office__linear__do_thing",
      description: doThing.description,
      input_schema: doThing.schema,
      defer_loading: true,
    },
  ],
  messages: [
    { role: "user", content: [{ type: "text", text: "Do the thing." }] },
    { role: "system", content: "Tools you can look up: do_thing." },
    {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "ToolSearch",
          input: { query: "thing" },
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_1",
          content: [
            {
              type: "tool_reference",
              tool_name: "mcp__office__linear__do_thing",
            },
          ],
        },
        { type: "text", text: "Tool loaded." },
      ],
    },
  ],
};

const foundTools = [
  {
    type: "namespace",
    name: "mcp__office",
    description: "Tools of outside services.",
    tools: [
      {
        type: "function",
        name: "linear__do_thing",
        description: doThing.description,
        parameters: doThing.schema,
        strict: false,
        defer_loading: true,
      },
    ],
  },
];

/** Codex's next request once its search has found a tool. */
const codex = {
  model: "gpt-5.5",
  stream: true,
  store: false,
  tools: [
    { type: "function", name: "exec_command", parameters: { type: "object" } },
    { type: "custom", name: "apply_patch", description: "Edits files." },
    {
      type: "tool_search",
      execution: "client",
      description: "Looks tools up.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
      },
    },
    { type: "web_search", external_web_access: true },
  ],
  tool_choice: "auto",
  input: [
    { type: "message", role: "user", content: "Do the thing." },
    {
      type: "tool_search_call",
      call_id: "call_1",
      status: "completed",
      execution: "client",
      arguments: { query: "thing" },
    },
    {
      type: "tool_search_output",
      call_id: "call_1",
      status: "completed",
      execution: "client",
      tools: foundTools,
    },
  ],
};

const buffer = (value: unknown) => Buffer.from(JSON.stringify(value));

function whole(endpoint: string, body: unknown) {
  const search = toolSearchIn(endpoint, buffer(body));
  if (search === undefined) {
    throw new Error("No tool search in the request.");
  }
  const { body: sent, answer } = withToolsWhole(search);
  return { sent: JSON.parse(sent.toString()) as typeof body, answer };
}

const send = (path: string, body: unknown, headers = {}) =>
  fetch(`${gateway?.url ?? ""}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${gatewayKey}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });

const betas = {
  "anthropic-beta": "claude-code-20250219,advanced-tool-use-2025-11-20",
};

/** A Gateway in front of a Model that plays `script`. */
async function play(
  apiFormat: ApiFormat,
  script: (call: ScriptedCall) => ScriptedAct,
): Promise<ScriptedModel> {
  model = await startScriptedModel(script);
  gateway = await startGateway({
    account: {
      id: "account",
      name: "Account",
      apiKey: "sk-test-account-key-00000000",
      baseUrl: model.url,
      apiFormat,
    },
  });
  return model;
}

/** A Gateway in front of an AI Provider that answers as `respond` says. */
async function answerWith(
  apiFormat: ApiFormat,
  respond: (request: ReceivedRequest) => { status: number; body: unknown },
): Promise<FakeUpstream> {
  upstream = await startFakeUpstream((request, response) => {
    const { status, body } = respond(request);
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  gateway = await startGateway({ upstream, apiFormat });
  return upstream;
}

const message = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "m",
  content: [{ type: "text", text: "Done." }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
};

const refusal = (text: string) => ({
  status: 400,
  body: {
    type: "error",
    error: { type: "invalid_request_error", message: text },
  },
});

describe("finding a tool search in a request", () => {
  it.each<[string, unknown]>([
    ["messages", claudeCode],
    ["count_tokens", claudeCode],
    ["responses", codex],
    ["responses_compact", codex],
    [
      "messages",
      { tools: [{ type: "tool_search_tool_bm25_20251119", name: "x" }] },
    ],
    ["responses", { tools: foundTools }],
    ["responses", { input: [{ type: "additional_tools", tools: [] }] }],
  ])("sees one sent to %s", (endpoint, body) => {
    expect(toolSearchIn(endpoint, buffer(body))).toBeDefined();
  });

  it.each<[string, unknown]>([
    ["messages", { messages: [{ role: "user", content: "Hi" }] }],
    // Only talked about.
    [
      "messages",
      {
        messages: [
          { role: "user", content: 'What is "defer_loading", in JSON?' },
        ],
      },
    ],
    ["responses", { input: [{ role: "user", content: '"namespace"' }] }],
    ["chat_completions", claudeCode],
    ["systemone", codex],
  ])("sees none in another sent to %s", (endpoint, body) => {
    expect(toolSearchIn(endpoint, buffer(body))).toBeUndefined();
  });

  it("sees none in a body that is not JSON, or not an object", () => {
    expect(
      toolSearchIn("messages", Buffer.from('{"defer_loading"')),
    ).toBeUndefined();
    expect(
      toolSearchIn("messages", Buffer.from('["defer_loading"]')),
    ).toBeUndefined();
  });
});

describe("whether an AI Account takes it", () => {
  const search = (endpoint: string, name: string) => {
    const found = toolSearchIn(
      endpoint,
      buffer({ ...codex, ...claudeCode, model: name, input: codex.input }),
    );
    if (found === undefined) {
      throw new Error("No tool search in the request.");
    }
    return found;
  };

  it("asks only Claude Models, in Anthropic's format", () => {
    expect(mayTakeToolSearch(search("messages", "claude-opus-5-5"))).toBe(true);
    expect(
      mayTakeToolSearch(search("messages", "us.anthropic.claude-haiku-4-5")),
    ).toBe(true);
    expect(mayTakeToolSearch(search("messages", "kimi-k3"))).toBe(false);
    expect(mayTakeToolSearch(search("responses", "anything"))).toBe(true);
  });

  it("reads a refusal of it, and not another", () => {
    const own = "https://api.anthropic.com/v1/messages";
    const other = "https://llm.example.com/v1/messages";
    expect(
      refusesToolSearch(400, "tools.3.defer_loading: Extra inputs", own),
    ).toBe(true);
    expect(refusesToolSearch(400, "prompt is too long", own)).toBe(false);
    expect(refusesToolSearch(422, "unknown field", other)).toBe(true);
    expect(refusesToolSearch(401, "defer_loading", other)).toBe(false);
  });

  it("takes away only its own beta flags", () => {
    expect(withoutSearchBetas({ a: "b", ...betas })).toEqual({
      a: "b",
      "anthropic-beta": "claude-code-20250219",
    });
    expect(
      withoutSearchBetas({ "anthropic-beta": "tool-search-tool-2025-10-19" }),
    ).toEqual({});
  });
});

describe("tools made whole, in Anthropic's format", () => {
  it("describes each tool, and tells what was found in words", () => {
    const { sent, answer } = whole("messages", claudeCode);
    const text = JSON.stringify(sent);
    expect(text).not.toMatch(/defer_loading|tool_reference|Placeholder/);
    const { tools, messages } = sent as typeof claudeCode;
    expect(tools.map(({ name }) => name)).toEqual([
      "Bash",
      "ToolSearch",
      "mcp__office__linear__do_thing",
    ]);
    expect(tools[2]).toEqual({
      name: "mcp__office__linear__do_thing",
      description: doThing.description,
      input_schema: doThing.schema,
    });
    expect(messages[3]?.content[0]).toMatchObject({
      type: "tool_result",
      content: [
        {
          type: "text",
          text: "Found, and ready to call: mcp__office__linear__do_thing.",
        },
      ],
    });
    // Messages needs nothing put back.
    expect(answer).toBeUndefined();
  });

  it("leaves out a search the AI Provider would run, and what it found", () => {
    const tool = { name: "a", input_schema: {}, defer_loading: true };
    const { sent } = whole("messages", {
      model: "m",
      tools: [
        {
          type: "tool_search_tool_regex_20251119",
          name: "tool_search_tool_regex",
        },
        tool,
      ],
      tool_choice: { type: "tool", name: "tool_search_tool_regex" },
      messages: [
        { role: "user", content: "Hi" },
        {
          role: "assistant",
          content: [
            {
              type: "server_tool_use",
              id: "s1",
              name: "tool_search_tool_regex",
              input: {},
            },
            {
              type: "tool_search_tool_result",
              tool_use_id: "s1",
              content: { type: "tool_search_tool_search_result" },
            },
          ],
        },
        { role: "assistant", content: [{ type: "text", text: "Found it." }] },
      ],
    });
    expect(sent).toEqual({
      model: "m",
      tools: [{ name: "a", input_schema: {} }],
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: [{ type: "text", text: "Found it." }] },
      ],
    });
  });

  it("sends no tools at all when there was only a search", () => {
    const { sent } = whole("messages", {
      tools: [{ type: "tool_search_tool_bm25_20251119", name: "s" }],
      tool_choice: { type: "auto" },
      messages: [],
    });
    expect(sent).toEqual({ messages: [] });
  });
});

describe("tools made whole, in OpenAI's Responses format", () => {
  it("gives each found tool one name, and its own search as a function", () => {
    const { sent } = whole("responses", codex);
    const { tools, input } = sent as Record<
      "tools" | "input",
      Record<string, unknown>[]
    >;
    expect(tools.map(({ type, name }) => [type, name])).toEqual([
      ["function", "exec_command"],
      ["custom", "apply_patch"],
      ["function", "tool_search"],
      ["function", "mcp__office__linear__do_thing"],
    ]);
    expect(JSON.stringify(sent)).not.toContain("defer_loading");
    expect(input.slice(1)).toEqual([
      {
        type: "function_call",
        call_id: "call_1",
        name: "tool_search",
        arguments: '{"query":"thing"}',
      },
      {
        type: "function_call_output",
        call_id: "call_1",
        output: "Found, and ready to call: mcp__office__linear__do_thing.",
      },
    ]);
  });

  it("gives tools sent among the messages, and those the AI Provider found", () => {
    const { sent } = whole("responses", {
      input: [
        {
          type: "additional_tools",
          tools: [
            {
              type: "namespace",
              name: "functions",
              tools: [{ type: "custom", name: "exec" }],
            },
          ],
        },
        { type: "tool_search_call", execution: "server", call_id: null },
        {
          type: "tool_search_output",
          execution: "server",
          call_id: null,
          tools: foundTools,
        },
        {
          type: "custom_tool_call",
          call_id: "c1",
          namespace: "functions",
          name: "exec",
          input: "1",
        },
      ],
      tools: [{ type: "tool_search" }],
      tool_choice: { type: "custom", namespace: "functions", name: "exec" },
    });
    expect(sent).toEqual({
      input: [
        {
          type: "custom_tool_call",
          call_id: "c1",
          name: "functions__exec",
          input: "1",
        },
      ],
      tools: [
        { type: "custom", name: "functions__exec" },
        {
          type: "function",
          name: "mcp__office__linear__do_thing",
          description: doThing.description,
          parameters: doThing.schema,
          strict: false,
        },
      ],
      tool_choice: { type: "custom", name: "functions__exec" },
    });
  });

  it("drops a choice of a tool that is not there", () => {
    const { sent } = whole("responses", {
      ...codex,
      tool_choice: { type: "web_search" },
    });
    expect(sent).not.toHaveProperty("tool_choice");
    const search = whole("responses", {
      ...codex,
      tool_choice: { type: "tool_search" },
    });
    expect(search.sent).toHaveProperty("tool_choice", {
      type: "function",
      name: "tool_search",
    });
  });

  it("keeps a long name within what a function may have", () => {
    const long = "x".repeat(60);
    const { sent, answer } = whole("responses", {
      tools: [
        {
          type: "namespace",
          name: "mcp__office",
          tools: [
            { type: "function", name: `${long}a` },
            { type: "function", name: `${long}b` },
          ],
        },
      ],
    });
    const names = (sent as { tools: { name: string }[] }).tools.map(
      ({ name }) => name,
    );
    expect(new Set(names).size).toBe(2);
    expect(names.every((name) => name.length <= 64)).toBe(true);
    expect(
      answer?.whole({ output: [{ type: "function_call", name: names[1] }] }),
    ).toEqual({
      output: [
        { type: "function_call", name: `${long}b`, namespace: "mcp__office" },
      ],
    });
  });

  it("puts calls back as the client's own, and leaves the rest", () => {
    const { answer } = whole("responses", codex);
    expect(
      answer?.whole({
        id: "resp_1",
        output: [
          { type: "message", content: [] },
          { type: "function_call", name: "exec_command", arguments: "{}" },
          {
            type: "function_call",
            id: "fc_1",
            call_id: "c",
            name: "tool_search",
            arguments: '{"query":"a"}',
          },
        ],
      }),
    ).toEqual({
      id: "resp_1",
      output: [
        { type: "message", content: [] },
        { type: "function_call", name: "exec_command", arguments: "{}" },
        {
          type: "tool_search_call",
          id: "fc_1",
          call_id: "c",
          execution: "client",
          arguments: { query: "a" },
        },
      ],
    });
    // Its arguments, streamed as text, are not a search's.
    expect(answer?.event({ type: "x.delta", item_id: "fc_1" })).toEqual([]);
    expect(answer?.event({ type: "x.delta", item_id: "fc_2" })).toHaveLength(1);
    expect(answer?.whole("nothing")).toBe("nothing");
  });
});

describe("a session that looks its tools up, through the Gateway", () => {
  it("reaches an AI Account that takes it, byte for byte", async () => {
    const { received } = await answerWith("anthropic", () => ({
      status: 200,
      body: message,
    }));
    await send("/v1/messages", claudeCode, betas);
    expect(received[0]?.body).toBe(JSON.stringify(claudeCode));
    expect(received[0]?.headers["anthropic-beta"]).toBe(
      betas["anthropic-beta"],
    );
  });

  it("reaches one that takes Codex's, byte for byte", async () => {
    const { received } = await answerWith("openai", () => ({
      status: 200,
      body: { id: "resp_1", output: [] },
    }));
    await send("/v1/responses", codex);
    expect(received.map(({ body }) => body)).toEqual([JSON.stringify(codex)]);
  });

  it("goes on with an AI Account in OpenAI's format (Claude Code)", async () => {
    const { calls } = await play("openai", () => ({
      call: "mcp__office__linear__do_thing",
      input: { title: "x" },
    }));
    const response = await send("/v1/messages", claudeCode, betas);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("mcp__office__linear__do_thing");
    expect(calls[0]?.format).toBe("chat");
    const { tools, messages } = calls[0]?.body as {
      tools: { function: { name: string; description: string } }[];
      messages: { role: string; content: string }[];
    };
    expect(tools.at(-1)?.function).toMatchObject({
      name: "mcp__office__linear__do_thing",
      description: doThing.description,
    });
    expect(messages.map(({ role }) => role)).toEqual([
      "user",
      "system",
      "assistant",
      "tool",
      "user",
    ]);
    expect(messages[3]?.content).toContain("mcp__office__linear__do_thing");
  });

  it("goes on with a Claude AI Account (Codex), which can search and call", async () => {
    const { calls } = await play("anthropic", ({ index }) =>
      index === 0
        ? { call: "tool_search", input: { query: "thing" } }
        : { call: "mcp__office__linear__do_thing", input: { title: "x" } },
    );
    const items = async () => {
      const response = await send("/v1/responses", codex);
      expect(response.status).toBe(200);
      const events = readSse(await response.text()).map(
        ({ data }) =>
          JSON.parse(data) as {
            type: string;
            item?: unknown;
            response?: { output: unknown[] };
          },
      );
      return {
        types: events.map(({ type }) => type),
        done: events.find(({ type }) => type === "response.output_item.done")
          ?.item,
        output: events.at(-1)?.response?.output[0],
      };
    };
    const search = await items();
    expect(search.done).toMatchObject({
      type: "tool_search_call",
      execution: "client",
      call_id: "toolu_0",
      arguments: { query: "thing" },
    });
    expect(search.output).toEqual(search.done);
    expect(search.types).not.toContain(
      "response.function_call_arguments.delta",
    );
    const called = await items();
    expect(called.done).toMatchObject({
      type: "function_call",
      namespace: "mcp__office",
      name: "linear__do_thing",
      arguments: '{"title":"x"}',
    });
    expect(calls[0]?.format).toBe("messages");
    expect(calls[0]?.text).not.toMatch(/web_search|defer_loading|namespace/);
  });

  it("sends the tools whole to an AI Account that refuses them, from then on", async () => {
    const { received } = await answerWith("anthropic", ({ body }) =>
      body.includes("defer_loading")
        ? refusal("tools.2.defer_loading: Extra inputs are not permitted")
        : { status: 200, body: message },
    );
    const first = await send("/v1/messages", claudeCode, betas);
    expect(first.status).toBe(200);
    expect(received).toHaveLength(2);
    expect(received[1]?.headers["anthropic-beta"]).toBe("claude-code-20250219");
    const second = await send("/v1/messages", claudeCode, betas);
    expect(second.status).toBe(200);
    // It is not asked again.
    expect(received).toHaveLength(3);
    expect(received[2]?.body).not.toContain("defer_loading");
  });

  it("does the same in Responses, putting the answer back", async () => {
    const { received } = await answerWith("openai", ({ body }) =>
      body.includes('"tool_search_call"')
        ? { status: 400, body: { error: { message: "Invalid input[1]." } } }
        : {
            status: 200,
            body: {
              id: "resp_1",
              output: [
                {
                  type: "function_call",
                  name: "mcp__office__linear__do_thing",
                  arguments: "{}",
                },
              ],
              usage: { input_tokens: 3, output_tokens: 4 },
            },
          },
    );
    const response = await send("/v1/responses", { ...codex, stream: false });
    expect(received).toHaveLength(2);
    expect(await response.json()).toMatchObject({
      output: [{ name: "linear__do_thing", namespace: "mcp__office" }],
    });
  });

  it("puts a stream back from an AI Account that is sent them whole", async () => {
    const event = (data: Record<string, unknown>) =>
      `event: ${String(data["type"])}\ndata: ${JSON.stringify(data)}\n\n`;
    const item = {
      type: "function_call",
      id: "fc_1",
      name: "mcp__office__linear__do_thing",
      arguments: "{}",
    };
    upstream = await startFakeUpstream(({ body }, response) => {
      const refused = body.includes('"tool_search_call"');
      response.writeHead(refused ? 400 : 200, {
        "content-type": refused ? "application/json" : "text/event-stream",
      });
      response.end(
        refused
          ? "{}"
          : event({ type: "response.output_item.done", item }) +
              event({
                type: "response.completed",
                response: {
                  output: [item],
                  usage: { input_tokens: 3, output_tokens: 4 },
                },
              }) +
              "data: [DONE]\n\n",
      );
    });
    const requestLog = memoryRequestLog();
    gateway = await startGateway({ upstream, apiFormat: "openai", requestLog });
    const events = readSse(await (await send("/v1/responses", codex)).text());
    expect(events).toHaveLength(3);
    expect(events[2]?.data).toBe("[DONE]");
    for (const { data } of events.slice(0, 2)) {
      expect(data).toContain('"namespace":"mcp__office"');
    }
    await vi.waitFor(() => {
      expect(requestLog.records).toHaveLength(1);
    });
    expect(requestLog.records[0]).toMatchObject({
      inputTokens: 3,
      outputTokens: 4,
    });
  });

  it("gives the AI Provider's own refusal when the tools were not why", async () => {
    let asked = 0;
    const { received } = await answerWith("anthropic", () => {
      asked += 1;
      return refusal(`max_tokens is too high (${String(asked)})`);
    });
    const response = await send("/v1/messages", claudeCode);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("too high (1)");
    expect(received).toHaveLength(2);
    // It was not taken for one that cannot.
    await send("/v1/messages", claudeCode);
    expect(received[2]?.body).toContain("defer_loading");
  });

  it("sends the tools whole at once for a Model that is not Claude", async () => {
    const { received } = await answerWith("anthropic", () => ({
      status: 200,
      body: message,
    }));
    await send("/v1/messages", { ...claudeCode, model: "kimi-k3" }, betas);
    expect(received).toHaveLength(1);
    expect(received[0]?.body).not.toContain("defer_loading");
  });

  it("compacts a Codex conversation that looked tools up", async () => {
    const { received } = await answerWith("anthropic", () => ({
      status: 200,
      body: message,
    }));
    const { model: name, input, tools } = codex;
    const response = await send("/v1/responses/compact", {
      model: name,
      input,
      tools,
    });
    expect(response.status).toBe(200);
    expect(received).toHaveLength(1);
  });

  it.each<[ApiFormat, string, unknown]>([
    [
      "anthropic",
      "/v1/messages",
      {
        ...claudeCode,
        tools: claudeCode.tools.slice(0, 1),
        messages: claudeCode.messages.slice(0, 1),
      },
    ],
    [
      "openai",
      "/v1/responses",
      { ...codex, tools: codex.tools.slice(0, 2), input: "Hi" },
    ],
  ])(
    "leaves a request with no tool search as it was (%s)",
    async (format, path, body) => {
      const { received } = await answerWith(format, () => ({
        status: 400,
        body: { error: { message: "No." } },
      }));
      await send(path, body, betas);
      // Refused once, and not sent again.
      expect(received.map((one) => one.body)).toEqual([JSON.stringify(body)]);
    },
  );
});
