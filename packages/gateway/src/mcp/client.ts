import type { McpAdvanced, McpToolDefinition } from "@ai-office/shared";
import { z } from "zod";

import { requestAs } from "./advanced.ts";
import { McpError, fetchError } from "./errors.ts";
import { readDetails, readEvents, readText, send } from "./http.ts";
import { headerText, paramHeaders, paramHeadersOf } from "./param-headers.ts";

// AI Office's MCP client (MCP Servers PRD, FR-279): lists an MCP Server's
// tools and calls one, over Streamable HTTP. It speaks the 2026-07-28
// version, in which each request stands alone, and the earlier ones that
// begin with `initialize` and may keep a session, whichever the server
// does; which it was is given back, to be asked for first the next time.
// It offers the server nothing in return: no sampling, no questions to a
// user (ADR 0027), so a server that asks gets `unsupported`.

/** The version each request names for itself. */
export const modernMcpVersion = "2026-07-28";
/** The versions that begin with `initialize`, newest first. */
export const legacyMcpVersions = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
const [newestLegacy] = legacyMcpVersions;

/** A server to call, with the credential to send it and only it. */
export interface McpTarget {
  /** Its row, which its session (if it keeps one) is kept by. */
  readonly id: string;
  readonly url: string;
  /** A bearer token; undefined for a server that asks for none. */
  readonly token: string | undefined;
  /** The version it last answered in; null when not known. */
  readonly protocolVersion: string | null;
  /** What the Owner has sent with every request; none, if absent. */
  readonly advanced?: McpAdvanced;
}

/** A tool as a server lists it. */
export interface McpListedTool extends McpToolDefinition {
  readonly name: string;
}

/** What a tool call gave back. */
export interface McpToolResult {
  readonly content: readonly Readonly<Record<string, unknown>>[];
  readonly structuredContent?: unknown;
  /** The tool's own word that it failed. */
  readonly isError: boolean;
}

export interface McpClient {
  /** Every tool the server lists, and the version it answered in. */
  listTools(
    target: McpTarget,
    options?: { readonly signal?: AbortSignal },
  ): Promise<{
    readonly tools: readonly McpListedTool[];
    readonly protocolVersion: string;
  }>;
  /** Calls one tool, once. */
  callTool(
    target: McpTarget,
    call: {
      readonly name: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly inputSchema: unknown;
      readonly maxResultBytes: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<McpToolResult>;
  /** Forgets a server's session, as when it is removed or its sign-in changes. */
  forget(id: string): void;
}

export interface McpClientOptions {
  /** The Gateway's guarded `fetch` (ADR 0007; the outbound proxy). */
  readonly fetch: typeof fetch;
  /** AI Office's version, told to servers. */
  readonly version?: string;
  /** How long a list may take; 15 seconds by default. */
  readonly listTimeoutMs?: number;
  /** How long a call may take; 2 minutes by default. */
  readonly callTimeoutMs?: number;
}

/** The most of a list of tools read, over all its pages. */
const maxListBytes = 8 * 1024 * 1024;
const maxPages = 20;
/** The most tools one server may have: beyond it, the rest are left out. */
export const maxToolsPerServer = 500;
/** A tool whose definition is longer than this, as JSON, is left out. */
const maxToolDefinition = 100_000;

const errorSchema = z.object({
  code: z.number(),
  message: z.string().catch(""),
  data: z.unknown().optional(),
});
type RpcError = z.infer<typeof errorSchema>;

/** The server's JSON-RPC error, apart from one of HTTP's. */
class RpcFailure extends Error {
  readonly status: number;
  readonly error: RpcError;
  constructor(status: number, error: RpcError) {
    super(error.message);
    this.name = "RpcFailure";
    this.status = status;
    this.error = error;
  }
}

/** Errors only a 2026-07-28 server gives, so not a sign of an earlier one. */
const modernErrors = new Set([-32020, -32021, -32022]);
const unsupportedVersion = -32022;

/** An answer that is an HTTP error with no JSON-RPC in it. */
class HttpFailure extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string) {
    super(`HTTP ${String(status)}`);
    this.name = "HttpFailure";
    this.status = status;
    this.body = body;
  }
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const messageSchema = z.object({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: errorSchema.optional(),
});

const listedToolSchema = z.object({
  name: z.string().min(1).max(500),
  title: z.string().optional().catch(undefined),
  description: z.string().optional().catch(undefined),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z
    .object({
      title: z.string().optional().catch(undefined),
      readOnlyHint: z.boolean().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});

/** How deep a tool's definition may nest. */
const maxToolDepth = 64;

/**
 * Whether a value can be kept and shown: no deeper than `maxToolDepth`, and
 * with no text the database refuses. A tool that is not is left out by
 * itself, so one cannot keep the others from being listed.
 */
function isPlain(value: unknown): boolean {
  const queue: [unknown, number][] = [[value, 0]];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const [each, depth] = next;
    if (typeof each === "string") {
      if (each.includes("\0") || !each.isWellFormed()) {
        return false;
      }
    } else if (typeof each === "object" && each !== null) {
      if (depth >= maxToolDepth) {
        return false;
      }
      for (const [key, inner] of Object.entries(each)) {
        queue.push([key, depth + 1], [inner, depth + 1]);
      }
    }
  }
  return true;
}

/** The tools in a page of a list that AI Office can offer. */
function toolsOf(result: Readonly<Record<string, unknown>>): McpListedTool[] {
  const { tools } = result;
  if (!Array.isArray(tools)) {
    throw new McpError("unreadable", {
      details: "Its answer has no list of tools.",
    });
  }
  return tools.flatMap((each: unknown) => {
    if (!isPlain(each)) {
      return [];
    }
    const parsed = listedToolSchema.safeParse(each);
    if (
      !parsed.success ||
      JSON.stringify(each).length > maxToolDefinition ||
      paramHeadersOf(parsed.data.inputSchema) === undefined
    ) {
      return [];
    }
    const { name, title, description, inputSchema, annotations } = parsed.data;
    return [
      {
        name,
        title: title ?? annotations?.title ?? null,
        description: description ?? null,
        inputSchema,
        readOnly: annotations?.readOnlyHint ?? null,
      },
    ];
  });
}

/** What went wrong, for the page: an HTTP or JSON-RPC error's. */
function failureOf(error: unknown): McpError {
  if (error instanceof RpcFailure) {
    return new McpError("server_error", { details: error.error.message });
  }
  if (error instanceof HttpFailure) {
    return new McpError(error.status >= 500 ? "server_error" : "unreadable", {
      details: `HTTP ${String(error.status)}\n${error.body}`,
    });
  }
  return fetchError(error);
}

interface Session {
  readonly token: string | undefined;
  readonly version: string;
  /** The server's `Mcp-Session-Id`; undefined when it keeps none. */
  readonly sessionId: string | undefined;
}

export function createMcpClient(options: McpClientOptions): McpClient {
  const listTimeoutMs = options.listTimeoutMs ?? 15_000;
  const callTimeoutMs = options.callTimeoutMs ?? 120_000;
  const clientInfo = { name: "ai-office", version: options.version ?? "0" };
  const sessions = new Map<string, Session>();
  let lastId = 0;

  /**
   * POSTs one JSON-RPC message and gives its result; undefined for a
   * notification. Throws `RpcFailure` for a JSON-RPC error, `HttpFailure`
   * for an HTTP one, and `McpError` for what is the same in every version.
   */
  const post = async (
    target: McpTarget,
    message: {
      readonly method: string;
      readonly params?: Readonly<Record<string, unknown>>;
      readonly notification?: boolean;
    },
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal,
    maxBytes: number,
    /** Told how much was read of an answer that was. */
    onRead?: (bytes: number) => void,
  ): Promise<{ result: Record<string, unknown>; response: Response }> => {
    lastId += 1;
    const id = lastId;
    const sent = await requestAs(target.url, target.advanced, {
      jsonrpc: "2.0",
      ...(message.notification === true ? {} : { id }),
      method: message.method,
      ...(message.params === undefined ? {} : { params: message.params }),
    });
    const response = await send(options.fetch, sent.url, {
      method: "POST",
      headers: {
        "user-agent": `ai-office/${clientInfo.version}`,
        // The Owner's own come before what MCP and the sign-in need.
        ...sent.headers,
        "content-type": sent.contentType,
        accept: "application/json, text/event-stream",
        ...headers,
        ...(target.token === undefined
          ? {}
          : { authorization: `Bearer ${target.token}` }),
      },
      body: sent.body,
      signal,
    });
    const { status } = response;
    if (status === 401 || status === 403) {
      const challenge = response.headers.get("www-authenticate") ?? undefined;
      throw new McpError("sign_in_rejected", {
        details: await readDetails(response),
        challenge,
      });
    }
    if (status === 429) {
      throw new McpError("rate_limited", {
        details: await readDetails(response),
      });
    }
    if (!response.ok) {
      const body = await readDetails(response);
      const parsed = messageSchema.safeParse(parseJson(body));
      throw parsed.success && parsed.data.error !== undefined
        ? new RpcFailure(status, parsed.data.error)
        : new HttpFailure(status, body);
    }
    if (message.notification === true) {
      await response.body?.cancel().catch(() => undefined);
      return { result: {}, response };
    }
    const answer = (value: unknown): Record<string, unknown> | undefined => {
      const parsed = messageSchema.safeParse(value);
      if (!parsed.success) {
        return undefined;
      }
      if (parsed.data.method !== undefined) {
        // An earlier server may ask its client something in the stream. AI
        // Office answers nothing, so waiting on would only time out.
        if (parsed.data.id !== undefined && parsed.data.method !== "ping") {
          throw new McpError("unsupported", {
            details: `It asked for ${parsed.data.method}.`,
          });
        }
        return undefined;
      }
      if (parsed.data.error !== undefined) {
        throw new RpcFailure(status, parsed.data.error);
      }
      return parsed.data.id === id ? parsed.data.result : undefined;
    };
    const type = response.headers.get("content-type") ?? "";
    if (/^text\/event-stream\b/i.test(type)) {
      for await (const data of readEvents(response, maxBytes)) {
        onRead?.(Buffer.byteLength(data));
        const result = answer(parseJson(data));
        if (result !== undefined) {
          return { result, response };
        }
      }
      throw new McpError("unreadable", {
        details: "Its stream ended with no answer.",
      });
    }
    const text = await readText(response, maxBytes);
    onRead?.(Buffer.byteLength(text));
    const result = answer(parseJson(text));
    if (result === undefined) {
      throw new McpError("unreadable", { details: text });
    }
    return { result, response };
  };

  /** One request as a 2026-07-28 client sends it. */
  const modern = async (
    target: McpTarget,
    method: string,
    params: Readonly<Record<string, unknown>>,
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal,
    maxBytes: number,
    onRead?: (bytes: number) => void,
  ) => {
    const { result } = await post(
      target,
      {
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": modernMcpVersion,
            "io.modelcontextprotocol/clientInfo": clientInfo,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      },
      {
        "mcp-protocol-version": modernMcpVersion,
        "mcp-method": method,
        ...headers,
      },
      signal,
      maxBytes,
      onRead,
    );
    if (result["resultType"] === "input_required") {
      throw new McpError("unsupported", {
        details: "It asked its user a question.",
      });
    }
    return result;
  };

  const sessionHeaders = (session: Session): Record<string, string> => ({
    "mcp-protocol-version": session.version,
    ...(session.sessionId === undefined
      ? {}
      : { "mcp-session-id": session.sessionId }),
  });

  /** Begins with a server of an earlier version, or takes up its session. */
  const initialized = async (
    target: McpTarget,
    signal: AbortSignal,
  ): Promise<Session> => {
    const kept = sessions.get(target.id);
    if (kept !== undefined && kept.token === target.token) {
      return kept;
    }
    const { result, response } = await post(
      target,
      {
        method: "initialize",
        params: {
          protocolVersion: newestLegacy,
          capabilities: {},
          clientInfo,
        },
      },
      {},
      signal,
      maxListBytes,
    );
    const version = result["protocolVersion"];
    if (!(legacyMcpVersions as readonly unknown[]).includes(version)) {
      throw new McpError("unsupported", {
        details: `It speaks MCP version ${String(version)}.`,
      });
    }
    const session: Session = {
      token: target.token,
      version: version as string,
      sessionId: response.headers.get("mcp-session-id") ?? undefined,
    };
    await post(
      target,
      { method: "notifications/initialized", notification: true },
      sessionHeaders(session),
      signal,
      maxListBytes,
    );
    sessions.set(target.id, session);
    return session;
  };

  /**
   * One request as an earlier version's client sends it, beginning again
   * once if the server has ended the session: it did nothing with it then.
   */
  const legacy = async (
    target: McpTarget,
    method: string,
    params: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    maxBytes: number,
    onRead?: (bytes: number) => void,
  ): Promise<{ result: Record<string, unknown>; version: string }> => {
    for (let attempt = 0; ; attempt += 1) {
      const reused = sessions.has(target.id);
      const session = await initialized(target, signal);
      try {
        const { result } = await post(
          target,
          { method, params },
          sessionHeaders(session),
          signal,
          maxBytes,
          onRead,
        );
        return { result, version: session.version };
      } catch (error) {
        const ended =
          (error instanceof HttpFailure || error instanceof RpcFailure) &&
          (error.status === 404 || error.status === 400) &&
          session.sessionId !== undefined;
        if (ended) {
          sessions.delete(target.id);
        }
        if (!ended || !reused || attempt > 0) {
          throw error;
        }
      }
    }
  };

  /** Every page of the list, by `page`, which reads up to `maxBytes`. */
  const allTools = async (
    page: (
      params: Readonly<Record<string, unknown>>,
      maxBytes: number,
      onRead: (bytes: number) => void,
    ) => Promise<Readonly<Record<string, unknown>>>,
  ): Promise<McpListedTool[]> => {
    const tools = new Map<string, McpListedTool>();
    let cursor: string | undefined;
    let left = maxListBytes;
    for (let count = 0; count < maxPages && left > 0; count += 1) {
      const result = await page(
        cursor === undefined ? {} : { cursor },
        left,
        (bytes) => {
          left -= bytes;
        },
      );
      for (const tool of toolsOf(result)) {
        if (!tools.has(tool.name) && tools.size < maxToolsPerServer) {
          tools.set(tool.name, tool);
        }
      }
      const next = result["nextCursor"];
      if (typeof next !== "string" || next === "" || next === cursor) {
        break;
      }
      cursor = next;
    }
    return [...tools.values()];
  };

  const listModern = async (target: McpTarget, signal: AbortSignal) => {
    const answers = { modern: true };
    const tools = await allTools(async (params, maxBytes, onRead) => {
      const result = await modern(
        target,
        "tools/list",
        params,
        {},
        signal,
        maxBytes,
        onRead,
      );
      // An earlier server may answer without `initialize`, knowing nothing
      // of the version asked for; every 2026-07-28 answer says its kind.
      answers.modern &&= typeof result["resultType"] === "string";
      return result;
    });
    return answers.modern
      ? { tools, protocolVersion: modernMcpVersion }
      : undefined;
  };

  const listLegacy = async (target: McpTarget, signal: AbortSignal) => {
    let version: string = newestLegacy;
    const tools = await allTools(async (params, maxBytes, onRead) => {
      const answer = await legacy(
        target,
        "tools/list",
        params,
        signal,
        maxBytes,
        onRead,
      );
      version = answer.version;
      return answer.result;
    });
    return { tools, protocolVersion: version };
  };

  const within = (timeoutMs: number, signal: AbortSignal | undefined) =>
    AbortSignal.any([
      AbortSignal.timeout(timeoutMs),
      ...(signal === undefined ? [] : [signal]),
    ]);

  return {
    async listTools(target, { signal } = {}) {
      const limit = within(listTimeoutMs, signal);
      const known = target.protocolVersion;
      try {
        if (known !== null && known !== modernMcpVersion) {
          try {
            return await listLegacy(target, limit);
          } catch (error) {
            // It may have moved on since: only its own refusal says so.
            if (!(
              error instanceof RpcFailure || error instanceof HttpFailure
            )) {
              throw error;
            }
          }
        }
        try {
          const listed = await listModern(target, limit);
          if (listed !== undefined) {
            return listed;
          }
        } catch (error) {
          const earlier =
            error instanceof HttpFailure ||
            (error instanceof RpcFailure &&
              (!modernErrors.has(error.error.code) ||
                error.error.code === unsupportedVersion));
          if (!earlier) {
            throw error;
          }
          if (known !== null && known !== modernMcpVersion) {
            // Both ways were tried already.
            throw error;
          }
          try {
            return await listLegacy(target, limit);
          } catch (second) {
            // The first refusal says more, when neither way is understood.
            throw second instanceof HttpFailure && second.status < 500
              ? error
              : second;
          }
        }
        return await listLegacy(target, limit);
      } catch (error) {
        throw failureOf(error);
      }
    },

    async callTool(
      target,
      { name, args, inputSchema, maxResultBytes, signal },
    ) {
      const limit = within(callTimeoutMs, signal);
      const params = { name, arguments: args };
      let result: Record<string, unknown>;
      try {
        result =
          target.protocolVersion === modernMcpVersion
            ? await modern(
                target,
                "tools/call",
                params,
                {
                  "mcp-name": headerText(name),
                  ...paramHeaders(inputSchema, args),
                },
                limit,
                maxResultBytes,
              )
            : (
                await legacy(
                  target,
                  "tools/call",
                  params,
                  limit,
                  maxResultBytes,
                )
              ).result;
      } catch (error) {
        // The server answered, and the tool was refused: its own error, as
        // when its inputs are wrong. The server is well (FR-300).
        if (error instanceof RpcFailure && error.status === 200) {
          return {
            content: [{ type: "text", text: error.error.message }],
            isError: true,
          };
        }
        throw failureOf(error);
      }
      const { content, structuredContent, isError } = result;
      if (
        (content !== undefined && !Array.isArray(content)) ||
        (content === undefined && structuredContent === undefined)
      ) {
        throw new McpError("unreadable", {
          details: "Its answer has no content.",
        });
      }
      return {
        content: ((content ?? []) as unknown[]).filter(
          (part): part is Readonly<Record<string, unknown>> =>
            typeof part === "object" && part !== null && !Array.isArray(part),
        ),
        ...(structuredContent === undefined ? {} : { structuredContent }),
        isError: isError === true,
      };
    },

    forget(id) {
      sessions.delete(id);
    },
  };
}
