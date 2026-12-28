import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

// A stand-in AI Provider that plays a Model by a script, in each API format
// an agent tool speaks, so a real agent tool in its real image can be run
// through the real AI Gateway with no AI Account. It remembers every
// request, and answers each by what the script makes of it.

type Json = Record<string, unknown>;

export type ScriptedFormat = "messages" | "responses" | "chat";

/** One Model call, as the script sees it. */
export interface ScriptedCall {
  readonly format: ScriptedFormat;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: Json;
  /** Its text, whole: to look for what must or must not be in it. */
  readonly text: string;
  /** Which call it is, from 0. */
  readonly index: number;
}

/** What the Model does with it. */
export type ScriptedAct =
  | { readonly say: string }
  | {
      readonly call: string;
      readonly input: Json;
      /** The namespace of a Responses tool. */
      readonly namespace?: string;
    }
  /** The Responses API's own tool search, run by the client. */
  | { readonly search: Json };

export interface ScriptedModel {
  readonly url: string;
  readonly calls: ScriptedCall[];
  close(): Promise<void>;
}

/** About how many tokens a text is: a token is about four characters. */
const about = (text: string): number => Math.ceil(text.length / 4);

const event = (type: string, data: Json): string =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

function messagesAnswer(act: ScriptedAct, id: string, input: number): string {
  const usage = { input_tokens: input, output_tokens: 10 };
  const block =
    "say" in act
      ? { type: "text", text: "" }
      : {
          type: "tool_use",
          id: `toolu_${id}`,
          name: "call" in act ? act.call : "tool_search",
          input: {},
        };
  const delta =
    "say" in act
      ? { type: "text_delta", text: act.say }
      : {
          type: "input_json_delta",
          partial_json: JSON.stringify("call" in act ? act.input : act.search),
        };
  return [
    event("message_start", {
      message: {
        id: `msg_${id}`,
        type: "message",
        role: "assistant",
        model: "scripted",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    }),
    event("content_block_start", { index: 0, content_block: block }),
    event("content_block_delta", { index: 0, delta }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", {
      delta: {
        stop_reason: "say" in act ? "end_turn" : "tool_use",
        stop_sequence: null,
      },
      usage: { output_tokens: 10 },
    }),
    event("message_stop", {}),
  ].join("");
}

function responsesAnswer(act: ScriptedAct, id: string, input: number): string {
  const item: Json =
    "say" in act
      ? {
          type: "message",
          id: `msg_${id}`,
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: act.say, annotations: [] }],
        }
      : "call" in act
        ? {
            type: "function_call",
            id: `fc_${id}`,
            call_id: `call_${id}`,
            status: "completed",
            name: act.call,
            ...(act.namespace === undefined
              ? {}
              : { namespace: act.namespace }),
            arguments: JSON.stringify(act.input),
          }
        : {
            type: "tool_search_call",
            id: `tsc_${id}`,
            call_id: `call_${id}`,
            status: "completed",
            execution: "client",
            arguments: act.search,
          };
  const response = {
    id: `resp_${id}`,
    object: "response",
    created_at: 0,
    model: "scripted",
    status: "completed",
    output: [item],
    usage: {
      input_tokens: input,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 10,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: input + 10,
    },
  };
  return [
    event("response.created", {
      response: { ...response, status: "in_progress", output: [] },
    }),
    event("response.output_item.added", {
      output_index: 0,
      item: { ...item, status: "in_progress" },
    }),
    event("response.output_item.done", { output_index: 0, item }),
    event("response.completed", { response }),
  ].join("");
}

function chatAnswer(act: ScriptedAct, id: string, input: number): string {
  const chunk = (delta: Json, finish: string | null, usage?: Json) =>
    `data: ${JSON.stringify({
      id: `chatcmpl-${id}`,
      object: "chat.completion.chunk",
      created: 0,
      model: "scripted",
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage === undefined ? {} : { usage }),
    })}\n\n`;
  return [
    "say" in act
      ? chunk({ role: "assistant", content: act.say }, null)
      : chunk(
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: `call_${id}`,
                type: "function",
                function: {
                  name: "call" in act ? act.call : "tool_search",
                  arguments: JSON.stringify(
                    "call" in act ? act.input : act.search,
                  ),
                },
              },
            ],
          },
          null,
        ),
    chunk({}, "say" in act ? "stop" : "tool_calls", {
      prompt_tokens: input,
      completion_tokens: 10,
      total_tokens: input + 10,
    }),
    "data: [DONE]\n\n",
  ].join("");
}

const formats: readonly (readonly [RegExp, ScriptedFormat])[] = [
  [/\/messages(?:\?|$)/, "messages"],
  [/\/responses(?:\?|$)/, "responses"],
  [/\/chat\/completions(?:\?|$)/, "chat"],
];

/** Starts one, on this machine, answering each call as `script` says. */
export async function startScriptedModel(
  script: (call: ScriptedCall) => ScriptedAct | Promise<ScriptedAct>,
): Promise<ScriptedModel> {
  const calls: ScriptedCall[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const format = formats.find(([path]) =>
        path.test(request.url ?? ""),
      )?.[1];
      if (format === undefined) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "No such route." } }));
        return;
      }
      const call: ScriptedCall = {
        format,
        headers: request.headers,
        body: JSON.parse(text) as Json,
        text,
        index: calls.length,
      };
      calls.push(call);
      const id = String(call.index);
      const answer = {
        messages: messagesAnswer,
        responses: responsesAnswer,
        chat: chatAnswer,
      }[format];
      void Promise.resolve(script(call)).then((act) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(answer(act, id, about(text)));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    calls,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
