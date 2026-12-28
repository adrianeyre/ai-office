import { createHash } from "node:crypto";

import { eventData, type StreamTranslator } from "./translate/chat.ts";
import { usageFromResponses } from "./translate/openai-usage.ts";
import { readSse, sseEvent, type SseEvent } from "./translate/sse.ts";
import { noUsage, type Usage } from "./usage.ts";

// An agent tool's tool search, carried through the AI Gateway (Tool search
// PRD, FR-769). An agent tool that looks its tools up sends them put off
// (`defer_loading`), and what it found as items of its own. An AI Account
// that takes these gets them unchanged. One that does not, or that speaks
// another format, gets the same request with those tools whole: each tool
// described as any other, and what was looked up told in words. The agent
// tool's own search stays an ordinary tool, which it still answers, so a
// session begun with one AI Account goes on with another.
//
// In OpenAI's Responses format the answer has to be put back too: a tool in
// a namespace is given under one name, and the search as a function.

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const fieldsOf = (value: unknown): Fields[] =>
  Array.isArray(value) ? value.filter(isFields) : [];

/** The endpoints whose requests may carry a tool search, by their format. */
const formats: Readonly<Record<string, "messages" | "responses">> = {
  messages: "messages",
  count_tokens: "messages",
  responses: "responses",
  responses_compact: "responses",
};

/** What a body with a tool search always has in it: read before its JSON. */
const marks = {
  messages: /"defer_loading"|"tool_reference"|tool_search_tool_/,
  responses: /"defer_loading"|"tool_search|"namespace"|"additional_tools"/,
};

/** A search an AI Provider runs itself, in Anthropic's format. */
const isServerSearch = (name: unknown): boolean =>
  typeof name === "string" && name.startsWith("tool_search_tool_");

const holdsSearch = {
  messages: (request: Fields): boolean =>
    fieldsOf(request["tools"]).some(
      (tool) => "defer_loading" in tool || isServerSearch(tool["type"]),
    ) ||
    fieldsOf(request["messages"]).some((message) =>
      fieldsOf(message["content"]).some(
        (block) =>
          isServerSearch(block["name"]) ||
          block["type"] === "tool_search_tool_result" ||
          fieldsOf(block["content"]).some(
            ({ type }) => type === "tool_reference",
          ),
      ),
    ),
  responses: (request: Fields): boolean =>
    fieldsOf(request["tools"]).some(
      (tool) =>
        "defer_loading" in tool ||
        tool["type"] === "tool_search" ||
        tool["type"] === "namespace",
    ) ||
    fieldsOf(request["input"]).some(
      ({ type, namespace }) =>
        type === "tool_search_call" ||
        type === "tool_search_output" ||
        type === "additional_tools" ||
        namespace !== undefined,
    ),
};

/** A request that carries a tool search, read from its body. */
export interface ToolSearchRequest {
  readonly format: "messages" | "responses";
  readonly request: Fields;
}

/**
 * The tool search in a request to `endpoint`, or undefined for one that
 * has none, which is not touched.
 */
export function toolSearchIn(
  endpoint: string,
  body: Buffer,
): ToolSearchRequest | undefined {
  const format = formats[endpoint];
  if (format === undefined) {
    return undefined;
  }
  const text = body.toString("utf8");
  if (!marks[format].test(text)) {
    return undefined;
  }
  let request: unknown;
  try {
    request = JSON.parse(text);
  } catch {
    return undefined;
  }
  return isFields(request) && holdsSearch[format](request)
    ? { format, request }
    : undefined;
}

/**
 * Whether an AI Account that speaks the request's own format is worth
 * sending it to unchanged. In Anthropic's format only Claude Models look
 * tools up. An account that then refuses it is sent the tools whole.
 */
export const mayTakeToolSearch = ({
  format,
  request,
}: ToolSearchRequest): boolean =>
  format === "responses" || /claude/i.test(String(request["model"]));

/** The AI Providers' own APIs, which take what their agent tools send. */
const ownApis = new Set(["api.anthropic.com", "api.openai.com", "chatgpt.com"]);

/**
 * Whether a refusal is of the tool search, so the request is worth sending
 * again with its tools whole. An AI Provider's own API must name it; any
 * other API's 400 or 422 may be about anything it does not know.
 */
export function refusesToolSearch(
  status: number,
  body: string,
  url: string,
): boolean {
  if (status !== 400 && status !== 422) {
    return false;
  }
  return (
    /defer_loading|tool_reference|tool[ _-]?search|advanced-tool-use|namespace|additional_tools/i.test(
      body,
    ) || !ownApis.has(new URL(url).hostname)
  );
}

/** The `anthropic-beta` flags that are for tool search alone. */
const searchBetas = new Set([
  "advanced-tool-use-2025-11-20",
  "tool-search-tool-2025-10-19",
]);

/** `headers` without the flags a request with whole tools has no use for. */
export function withoutSearchBetas(
  headers: Record<string, string>,
): Record<string, string> {
  const { "anthropic-beta": sent, ...rest } = headers;
  const kept = (sent ?? "")
    .split(",")
    .map((flag) => flag.trim())
    .filter((flag) => flag !== "" && !searchBetas.has(flag));
  return kept.length === 0
    ? rest
    : { ...rest, "anthropic-beta": kept.join(",") };
}

/** A request with its tools whole, and how its answer is put back. */
export interface WholeTools {
  readonly body: Buffer;
  /** Only for a Responses request: its answer's items, as the client's. */
  readonly answer?: ResponsesAnswer;
}

export function withToolsWhole({
  format,
  request,
}: ToolSearchRequest): WholeTools {
  if (format === "messages") {
    return { body: json(messagesWhole(request)) };
  }
  const names = new Map<string, ToolName>();
  const body = json(responsesWhole(request, names));
  return { body, answer: responsesAnswer(names) };
}

const json = (value: unknown): Buffer =>
  Buffer.from(JSON.stringify(value), "utf8");

const without = (fields: Fields, ...names: string[]): Fields =>
  Object.fromEntries(
    Object.entries(fields).filter(([name]) => !names.includes(name)),
  );

const found = (names: readonly string[]): string =>
  names.length === 0
    ? "No tools were found."
    : `Found, and ready to call: ${names.join(", ")}.`;

// ---- Anthropic's Messages ----

/** Claude Code's tool that only keeps its search on, never to be called. */
const placeholder = "DeferredToolPlaceholder";

function messagesWhole(request: Fields): Fields {
  const tools = fieldsOf(request["tools"])
    .filter(
      (tool) =>
        !isServerSearch(tool["type"]) &&
        !(tool["name"] === placeholder && tool["defer_loading"] === true),
    )
    .map((tool) => without(tool, "defer_loading"));
  const messages = fieldsOf(request["messages"]).flatMap((message) => {
    if (!Array.isArray(message["content"])) {
      return [message];
    }
    const content = fieldsOf(message["content"])
      // The AI Provider's own search, and what it found: the tools are here.
      .filter(
        (block) =>
          !isServerSearch(block["name"]) &&
          block["type"] !== "tool_search_tool_result",
      )
      .map(referencesTold);
    return content.length === 0 && message["content"].length > 0
      ? []
      : [{ ...message, content }];
  });
  const choice = request["tool_choice"];
  const chosenIsGone =
    isFields(choice) &&
    choice["type"] === "tool" &&
    !tools.some(({ name }) => name === choice["name"]);
  return {
    ...without(
      request,
      ...(tools.length === 0 ? ["tools", "tool_choice"] : []),
      ...(chosenIsGone ? ["tool_choice"] : []),
    ),
    ...(tools.length === 0 ? {} : { tools }),
    messages,
  };
}

/** A tool result that names the tools found, naming them in words. */
function referencesTold(block: Fields): Fields {
  const content = fieldsOf(block["content"]);
  const references = content.filter(({ type }) => type === "tool_reference");
  return references.length === 0
    ? block
    : {
        ...block,
        content: [
          ...content.filter(({ type }) => type !== "tool_reference"),
          {
            type: "text",
            text: found(references.map((one) => String(one["tool_name"]))),
          },
        ],
      };
}

// ---- OpenAI's Responses ----

/** A tool as the client names it: in a namespace, or its own search. */
type ToolName =
  | { readonly search: true }
  | { readonly search?: false; readonly name: string; readonly in: string };

/** The name the client's own search is given as a function. */
const searchName = "tool_search";

/** The longest name a function may have. */
const maxNameLength = 64;

/** One name for a tool in a namespace, no longer than a function's may be. */
function flatName(namespace: string, name: string): string {
  const flat = namespace === "" ? name : `${namespace}__${name}`;
  return flat.length <= maxNameLength
    ? flat
    : `${flat.slice(0, maxNameLength - 9)}_${createHash("sha256").update(flat).digest("hex").slice(0, 8)}`;
}

function responsesWhole(request: Fields, names: Map<string, ToolName>): Fields {
  const tools = new Map<string, Fields>();
  const add = (given: unknown, namespace?: string): string[] =>
    fieldsOf(given).flatMap((tool) => {
      const whole = without(tool, "defer_loading");
      if (tool["type"] === "namespace") {
        return add(tool["tools"], String(tool["name"]));
      }
      if (tool["type"] === "tool_search") {
        // A search the AI Provider would run has nothing left to find.
        if (tool["execution"] === "client") {
          names.set(searchName, { search: true });
          tools.set(searchName, {
            type: "function",
            name: searchName,
            description: tool["description"] ?? "Looks up more tools.",
            parameters: tool["parameters"] ?? { type: "object" },
          });
        }
        return [];
      }
      if (typeof tool["name"] !== "string") {
        // One the AI Provider runs itself (a web search), which another
        // may not have: the session goes on without it.
        return [];
      }
      const { name } = tool;
      const flat = namespace === undefined ? name : flatName(namespace, name);
      if (namespace !== undefined) {
        names.set(flat, { name, in: namespace });
      }
      tools.set(flat, { ...whole, name: flat });
      return [flat];
    });

  add(request["tools"]);
  const items = Array.isArray(request["input"])
    ? (request["input"] as unknown[]).flatMap((item) => {
        if (!isFields(item)) {
          return [item];
        }
        const { type, call_id: callId } = item;
        if (type === "additional_tools") {
          add(item["tools"]);
          return [];
        }
        if (type === "tool_search_call" || type === "tool_search_output") {
          const given = type === "tool_search_output" ? add(item["tools"]) : [];
          if (typeof callId !== "string") {
            // The AI Provider's own search: its tools are given, and there
            // is no call to answer. A client's names its call.
            return item["execution"] === "client" ? [item] : [];
          }
          return type === "tool_search_call"
            ? [
                {
                  type: "function_call",
                  call_id: callId,
                  name: searchName,
                  arguments:
                    typeof item["arguments"] === "string"
                      ? item["arguments"]
                      : JSON.stringify(item["arguments"] ?? {}),
                },
              ]
            : [
                {
                  type: "function_call_output",
                  call_id: callId,
                  output: found(given),
                },
              ];
        }
        return typeof item["namespace"] === "string" &&
          typeof item["name"] === "string"
          ? [
              {
                ...without(item, "namespace"),
                name: flatName(item["namespace"], item["name"]),
              },
            ]
          : [item];
      })
    : request["input"];

  return {
    ...without(request, "tools", "tool_choice"),
    ...(items === undefined ? {} : { input: items }),
    ...(tools.size === 0 ? {} : { tools: [...tools.values()] }),
    ...toolChoiceWhole(request["tool_choice"], tools),
  };
}

/** The client's choice of tool, by the name the tool is given under. */
function toolChoiceWhole(
  choice: unknown,
  tools: ReadonlyMap<string, Fields>,
): Fields {
  if (choice === undefined || tools.size === 0) {
    return {};
  }
  if (!isFields(choice)) {
    return { tool_choice: choice };
  }
  const name =
    choice["type"] === "tool_search"
      ? searchName
      : typeof choice["namespace"] === "string"
        ? flatName(choice["namespace"], String(choice["name"]))
        : choice["name"];
  return typeof name === "string" && tools.has(name)
    ? {
        tool_choice: {
          type: tools.get(name)?.["type"] === "custom" ? "custom" : "function",
          name,
        },
      }
    : {};
}

/** Puts a Responses answer back as the client's own calls. */
export interface ResponsesAnswer {
  /** A whole Response. */
  whole(body: unknown): unknown;
  /** The events one event of a Response's stream becomes. */
  event(data: Fields): Fields[];
}

function responsesAnswer(names: ReadonlyMap<string, ToolName>) {
  /** The ids of the searches being streamed, whose pieces are not sent. */
  const searches = new Set<string>();
  const item = (value: unknown): unknown => {
    if (
      !isFields(value) ||
      (value["type"] !== "function_call" &&
        value["type"] !== "custom_tool_call")
    ) {
      return value;
    }
    const named = names.get(String(value["name"]));
    if (named === undefined) {
      return value;
    }
    if (named.search !== true) {
      return { ...value, name: named.name, namespace: named.in };
    }
    if (typeof value["id"] === "string") {
      searches.add(value["id"]);
    }
    return {
      ...without(value, "name", "arguments"),
      type: "tool_search_call",
      execution: "client",
      arguments: argumentsOf(value["arguments"]),
    };
  };
  const whole = (body: unknown): unknown =>
    isFields(body) && Array.isArray(body["output"])
      ? { ...body, output: (body["output"] as unknown[]).map(item) }
      : body;
  return {
    whole,
    event: (data: Fields): Fields[] =>
      searches.has(String(data["item_id"]))
        ? []
        : [
            {
              ...data,
              ...("item" in data ? { item: item(data["item"]) } : {}),
              ...("response" in data
                ? { response: whole(data["response"]) }
                : {}),
            },
          ],
  };
}

/** A search's arguments, which its call carries as JSON, not as text. */
function argumentsOf(text: unknown): unknown {
  try {
    return typeof text === "string" && text !== "" ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

/**
 * A Responses stream put back as the client's: `inner` first, if the
 * account speaks another format, whose events are Responses' own.
 */
export function restoredStream(
  answer: ResponsesAnswer,
  inner: StreamTranslator | undefined,
): StreamTranslator {
  let usage: Usage = noUsage;
  const restored = (events: readonly SseEvent[]): string[] =>
    events.flatMap((event) => {
      const data = eventData(event);
      if (data === undefined) {
        return [sseEvent(event.event, event.data)];
      }
      if (isFields(data["response"]) && isFields(data["response"]["usage"])) {
        usage = usageFromResponses(data["response"]["usage"]);
      }
      return answer.event(data).map((one) => sseEvent(event.event, one));
    });
  return {
    push: (event) =>
      restored(
        inner === undefined ? [event] : readSse(inner.push(event).join("")),
      ),
    end: () =>
      inner === undefined ? [] : restored(readSse(inner.end().join(""))),
    get usage() {
      return inner?.usage ?? usage;
    },
  };
}
