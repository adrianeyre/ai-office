import { createHash, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

// A stand-in MCP Server for tests (MCP Servers PRD, §7): it speaks the
// 2026-07-28 version or an earlier one that keeps a session, asks for a
// token or an OAuth sign-in it runs itself, and can be told to be slow, to
// fail in each of the ways a service does, and to change its tools. It
// remembers every request, so a test can look for what must not be there.

export interface FakeTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly readOnly?: boolean;
  /** What it answers; its arguments as text by default. */
  readonly run?: (
    args: Readonly<Record<string, unknown>>,
  ) => FakeToolResult | Promise<FakeToolResult>;
}
export interface FakeToolResult {
  readonly text: string;
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
}

/** A way the server goes wrong, until it is told not to. */
export type FakeFailure =
  | "server_error"
  | "rate_limited"
  | "rejected"
  | "garbage"
  | "hang"
  | "reset"
  | "question"
  | { readonly redirectTo: string }
  | { readonly status: number; readonly body: string };

export interface FakeOAuth {
  /** Whether a client may register itself. */
  readonly registration: boolean;
  /** The Owner's own app, where one is needed. */
  readonly client?: { readonly id: string; readonly secret?: string };
  /** How long an access token lasts, in seconds; an hour by default. */
  readonly expiresIn?: number;
  /** Whether it can revoke; true by default. */
  readonly revocation?: boolean;
  /** Whether it names itself (`iss`) in what it sends back; true by default. */
  readonly names?: boolean;
  /**
   * Whether the browser sees a page with an Allow link rather than being
   * sent straight back.
   */
  readonly page?: boolean;
}

export interface FakeMcpServerOptions {
  readonly version?: "modern" | "legacy";
  readonly tools?: readonly FakeTool[];
  /** A bearer token it asks for. */
  readonly token?: string;
  readonly oauth?: FakeOAuth;
  /** Whether it answers in a stream. */
  readonly stream?: boolean;
  /** Finds the MCP message in a body that is more than the message. */
  readonly unwrap?: (request: FakeRequest) => string;
  readonly port?: number;
}

export interface FakeRequest {
  readonly method: string;
  readonly path: string;
  /** The query of its address, from its `?`; empty without one. */
  readonly query: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

export interface FakeMcpServer {
  /** Its MCP address. */
  readonly url: string;
  readonly origin: string;
  /** Every HTTP request it had, oldest first. */
  readonly requests: FakeRequest[];
  /** Every tool it ran, oldest first. */
  readonly calls: { tool: string; args: Readonly<Record<string, unknown>> }[];
  /** Tokens it has given and not revoked: access tokens, then refresh. */
  readonly accessTokens: Set<string>;
  readonly refreshTokens: Set<string>;
  tools: readonly FakeTool[];
  /** How it goes wrong now; undefined when it does not. */
  failure: FakeFailure | undefined;
  /** What `failure` spoils: every request, or tool calls alone. */
  failing: "everything" | "calls";
  /** How long it waits before each answer. */
  delayMs: number;
  /** How many times it renewed a sign-in. */
  readonly renewals: number;
  /** Refuses every renewal from now on, as when a sign-in is withdrawn. */
  withdrawSignIn(): void;
  /** Ends every session of an earlier version. */
  endSessions(): void;
  close(): Promise<void>;
}

const defaultTools: readonly FakeTool[] = [
  {
    name: "read_messages",
    title: "Read messages",
    description: "Reads the messages in a channel.",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: { channel: { type: "string" } },
    },
    run: () => ({ text: "Ada: the build is green." }),
  },
  {
    name: "send_message",
    title: "Send a message",
    description: "Posts a message to a channel.",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: { channel: { type: "string" }, text: { type: "string" } },
      required: ["channel", "text"],
    },
    run: () => ({ text: "Sent." }),
  },
];

const modernVersion = "2026-07-28";

interface Code {
  readonly client: string;
  readonly redirect: string;
  readonly challenge: string;
  readonly resource: string | null;
}

export async function startFakeMcpServer(
  options: FakeMcpServerOptions = {},
): Promise<FakeMcpServer> {
  const version = options.version ?? "modern";
  const { oauth } = options;
  const requests: FakeRequest[] = [];
  const calls: FakeMcpServer["calls"] = [];
  const sessions = new Set<string>();
  const clients = new Map<string, { secret: string | undefined }>();
  if (oauth?.client !== undefined) {
    clients.set(oauth.client.id, { secret: oauth.client.secret });
  }
  const codes = new Map<string, Code>();
  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();
  let withdrawn = false;
  let renewals = 0;
  let origin = "";
  const state: Pick<
    FakeMcpServer,
    "tools" | "failure" | "failing" | "delayMs"
  > = {
    tools: options.tools ?? defaultTools,
    failure: undefined,
    failing: "everything",
    delayMs: 0,
  };

  const json = (
    response: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ): void => {
    response
      .writeHead(status, { "content-type": "application/json", ...headers })
      .end(JSON.stringify(body));
  };

  const signIn = (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    body: string,
  ): boolean => {
    if (oauth === undefined) {
      return false;
    }
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      json(response, 200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: ["read", "write"],
      });
      return true;
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      json(response, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        ...(oauth.registration
          ? { registration_endpoint: `${origin}/register` }
          : {}),
        ...(oauth.revocation === false
          ? {}
          : { revocation_endpoint: `${origin}/revoke` }),
        authorization_response_iss_parameter_supported: oauth.names !== false,
      });
      return true;
    }
    if (url.pathname === "/register" && oauth.registration) {
      const id = `client-${randomUUID()}`;
      clients.set(id, { secret: undefined });
      json(response, 201, {
        ...(JSON.parse(body) as object),
        client_id: id,
        token_endpoint_auth_method: "none",
      });
      return true;
    }
    if (url.pathname === "/authorize") {
      const query = url.searchParams;
      const client = query.get("client_id") ?? "";
      if (
        !clients.has(client) ||
        query.get("code_challenge_method") !== "S256"
      ) {
        json(response, 400, { error: "invalid_request" });
        return true;
      }
      const code = `code-${randomUUID()}`;
      codes.set(code, {
        client,
        redirect: query.get("redirect_uri") ?? "",
        challenge: query.get("code_challenge") ?? "",
        resource: query.get("resource"),
      });
      const back = new URL(query.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", query.get("state") ?? "");
      if (oauth.names !== false) {
        back.searchParams.set("iss", origin);
      }
      if (oauth.page === true) {
        response
          .writeHead(200, { "content-type": "text/html" })
          .end(
            `<!doctype html><title>Sign in</title><a href="${back.href.replaceAll("&", "&amp;")}">Allow AI Office</a>`,
          );
      } else {
        response.writeHead(302, { location: back.href }).end();
      }
      return true;
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body);
      const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? "");
      const [basicId, basicSecret] =
        basic?.[1] === undefined
          ? []
          : Buffer.from(basic[1], "base64")
              .toString("utf8")
              .split(":")
              .map(decodeURIComponent);
      const id = basicId ?? form.get("client_id") ?? "";
      const client = clients.get(id);
      if (
        client === undefined ||
        client.secret !==
          (basicSecret ?? form.get("client_secret") ?? undefined)
      ) {
        json(response, 401, { error: "invalid_client" });
        return true;
      }
      const give = () => {
        const access = `access-${randomUUID()}`;
        const refresh = `refresh-${randomUUID()}`;
        accessTokens.add(access);
        refreshTokens.add(refresh);
        json(response, 200, {
          access_token: access,
          refresh_token: refresh,
          token_type: "Bearer",
          expires_in: oauth.expiresIn ?? 3600,
          scope: "read write",
        });
      };
      if (form.get("grant_type") === "refresh_token") {
        const refresh = form.get("refresh_token") ?? "";
        if (withdrawn || !refreshTokens.delete(refresh)) {
          json(response, 400, {
            error: "invalid_grant",
            error_description: "The sign-in was withdrawn.",
          });
          return true;
        }
        renewals += 1;
        accessTokens.clear();
        give();
        return true;
      }
      const code = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        code?.client !== id ||
        code.challenge !== challenge ||
        code.redirect !== form.get("redirect_uri") ||
        code.resource !== `${origin}/mcp`
      ) {
        json(response, 400, { error: "invalid_grant" });
        return true;
      }
      withdrawn = false;
      give();
      return true;
    }
    if (url.pathname === "/revoke" && oauth.revocation !== false) {
      const token = new URLSearchParams(body).get("token") ?? "";
      accessTokens.delete(token);
      refreshTokens.delete(token);
      json(response, 200, {});
      return true;
    }
    return false;
  };

  const fail = (response: ServerResponse, failure: FakeFailure): boolean => {
    if (typeof failure === "object") {
      if ("redirectTo" in failure) {
        response.writeHead(307, { location: failure.redirectTo }).end();
      } else {
        response.writeHead(failure.status).end(failure.body);
      }
      return true;
    }
    switch (failure) {
      case "server_error":
        response.writeHead(500).end("The database is down.");
        return true;
      case "rate_limited":
        response.writeHead(429, { "retry-after": "30" }).end("Slow down.");
        return true;
      case "rejected":
        response.writeHead(401).end("The token was revoked.");
        return true;
      case "garbage":
        response
          .writeHead(200, { "content-type": "application/json" })
          .end("<html>not MCP</html>");
        return true;
      case "reset":
        response.destroy();
        return true;
      case "hang":
        return true;
      case "question":
        return false;
    }
  };

  const mcp = async (
    request: IncomingMessage,
    response: ServerResponse,
    body: string,
  ): Promise<void> => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    const message = JSON.parse(body) as {
      readonly id?: number;
      readonly method: string;
      readonly params?: Readonly<Record<string, unknown>>;
    };
    const isCall = message.method === "tools/call";
    if (state.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    }
    if (
      state.failure !== undefined &&
      (state.failing === "everything" || isCall) &&
      fail(response, state.failure)
    ) {
      return;
    }
    const bearer = /^Bearer (.+)$/.exec(
      request.headers.authorization ?? "",
    )?.[1];
    const signedIn =
      oauth !== undefined
        ? bearer !== undefined && accessTokens.has(bearer)
        : options.token === undefined || bearer === options.token;
    if (!signedIn) {
      json(
        response,
        401,
        { error: "invalid_token" },
        oauth === undefined
          ? {}
          : {
              "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
            },
      );
      return;
    }
    const answer = (
      result: Readonly<Record<string, unknown>>,
      headers: Record<string, string> = {},
    ) => {
      const sent = {
        jsonrpc: "2.0",
        id: message.id,
        result:
          version === "modern" ? { resultType: "complete", ...result } : result,
      };
      if (options.stream === true) {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          ...headers,
        });
        response.write(": hello\n\n");
        response.write(
          `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\n\n`,
        );
        response.end(`event: message\ndata: ${JSON.stringify(sent)}\n\n`);
      } else {
        json(response, 200, sent, headers);
      }
    };
    const error = (status: number, code: number, text: string) => {
      json(response, status, {
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: { code, message: text },
      });
    };
    if (version === "modern") {
      const meta = message.params?.["_meta"] as
        Readonly<Record<string, unknown>> | undefined;
      const named =
        !isCall || request.headers["mcp-name"] === message.params?.["name"];
      if (
        request.headers["mcp-protocol-version"] !== modernVersion ||
        meta?.["io.modelcontextprotocol/protocolVersion"] !== modernVersion ||
        request.headers["mcp-method"] !== message.method ||
        !named
      ) {
        error(400, -32020, "The headers do not match the body.");
        return;
      }
    } else if (message.method === "initialize") {
      const id = randomUUID();
      sessions.add(id);
      answer(
        {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "fake", version: "1" },
        },
        { "mcp-session-id": id },
      );
      return;
    } else {
      const session = request.headers["mcp-session-id"];
      if (typeof session !== "string") {
        error(400, -32000, "Bad Request: No valid session ID provided");
        return;
      }
      if (!sessions.has(session)) {
        error(404, -32001, "Session not found");
        return;
      }
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
    }
    switch (message.method) {
      case "tools/list":
        answer({
          tools: state.tools.map((tool) => ({
            name: tool.name,
            ...(tool.title === undefined ? {} : { title: tool.title }),
            ...(tool.description === undefined
              ? {}
              : { description: tool.description }),
            inputSchema: tool.inputSchema ?? { type: "object" },
            ...(tool.readOnly === undefined
              ? {}
              : { annotations: { readOnlyHint: tool.readOnly } }),
          })),
        });
        return;
      case "tools/call": {
        const name = String(message.params?.["name"]);
        const args = (message.params?.["arguments"] ?? {}) as Readonly<
          Record<string, unknown>
        >;
        if (state.failure === "question") {
          json(response, 200, {
            jsonrpc: "2.0",
            id: message.id,
            result: { resultType: "input_required", inputRequests: {} },
          });
          return;
        }
        const tool = state.tools.find((each) => each.name === name);
        if (tool === undefined) {
          error(200, -32602, `Unknown tool: ${name}`);
          return;
        }
        calls.push({ tool: name, args });
        const result = (await tool.run?.(args)) ?? {
          text: JSON.stringify(args),
        };
        answer({
          content: [{ type: "text", text: result.text }],
          isError: result.isError ?? false,
          ...(result.structuredContent === undefined
            ? {}
            : { structuredContent: result.structuredContent }),
        });
        return;
      }
      default:
        error(404, -32601, "Method not found");
    }
  };

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const url = new URL(request.url ?? "/", origin);
      const had: FakeRequest = {
        method: request.method ?? "",
        path: url.pathname,
        query: url.search,
        headers: request.headers,
        body,
      };
      requests.push(had);
      if (url.pathname === "/mcp") {
        const message =
          request.method === "POST" ? (options.unwrap?.(had) ?? body) : body;
        mcp(request, response, message).catch(() => response.destroy());
      } else if (!signIn(request, response, url, body)) {
        response.writeHead(404).end();
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  return Object.defineProperties(state, {
    renewals: { get: () => renewals, enumerable: true },
    url: { value: `${origin}/mcp` },
    origin: { value: origin },
    requests: { value: requests },
    calls: { value: calls },
    accessTokens: { value: accessTokens },
    refreshTokens: { value: refreshTokens },
    withdrawSignIn: {
      value: () => {
        withdrawn = true;
        accessTokens.clear();
        refreshTokens.clear();
      },
    },
    endSessions: {
      value: () => {
        sessions.clear();
      },
    },
    close: {
      value: () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
          server.closeAllConnections();
        }),
    },
  }) as FakeMcpServer;
}
