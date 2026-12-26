import { randomUUID } from "node:crypto";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

import {
  Client as ModernClient,
  StreamableHTTPClientTransport as ModernClientTransport,
} from "@modelcontextprotocol/client";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { Client as EarlierClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as EarlierClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer as EarlierServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

// The protocol's own SDKs, both the version for 2026-07-28 and the one for
// the versions before it, as servers and as clients: so AI Office's client
// and its Gateway's MCP address are tested against code it did not write.

/** What a standard client gives back, whichever SDK it is. */
export interface StandardClient {
  listTools(): Promise<{ name: string; description?: string | undefined }[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<{ text: string; isError: boolean }>;
  /** The MCP version it and the server settled on. */
  readonly version: string | undefined;
  close(): Promise<void>;
}

const textOf = (result: unknown) => {
  const { content, isError } = result as {
    content?: { type: string; text?: string }[];
    isError?: boolean;
  };
  return {
    text: (content ?? []).map(({ text }) => text ?? "").join("\n"),
    isError: isError ?? false,
  };
};

/** Connects a standard MCP client, with a bearer token. */
export async function standardClient(
  url: string,
  token: string,
  era: "modern" | "legacy",
): Promise<StandardClient> {
  const info = { name: "standard-client", version: "1.0.0" };
  const requestInit = { headers: { authorization: `Bearer ${token}` } };
  if (era === "modern") {
    const client = new ModernClient(info, {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    });
    await client.connect(
      new ModernClientTransport(new URL(url), { requestInit }),
    );
    return {
      listTools: async () => (await client.listTools()).tools,
      callTool: async (name, args, options = {}) =>
        textOf(
          await client.callTool(
            { name, arguments: args },
            options.timeoutMs === undefined
              ? undefined
              : { timeout: options.timeoutMs },
          ),
        ),
      version: "2026-07-28",
      close: () => client.close(),
    };
  }
  const client = new EarlierClient(info);
  const transport = new EarlierClientTransport(new URL(url), { requestInit });
  await client.connect(transport);
  return {
    listTools: async () => (await client.listTools()).tools,
    callTool: async (name, args, options = {}) =>
      textOf(
        await client.callTool(
          { name, arguments: args },
          undefined,
          options.timeoutMs === undefined
            ? undefined
            : { timeout: options.timeoutMs },
        ),
      ),
    version: transport.protocolVersion,
    close: () => client.close(),
  };
}

const greet = {
  description: "Greets someone.",
  inputSchema: z.object({ name: z.string() }),
  annotations: { readOnlyHint: true },
};
const greeting = ({ name }: { name: string }) => ({
  content: [{ type: "text" as const, text: `Hello, ${name}.` }],
});

/** Starts a standard MCP server with one tool, `greet`. */
export async function standardServer(
  era: "modern" | "legacy",
): Promise<{ readonly url: string; close(): Promise<void> }> {
  let listener: RequestListener;
  if (era === "modern") {
    const handler = toNodeHandler(
      createMcpHandler(
        () => {
          const server = new McpServer({ name: "standard", version: "1.0.0" });
          server.registerTool("greet", greet, greeting);
          return server;
        },
        { legacy: "reject" },
      ),
    );
    listener = (request, response) => {
      void handler(request as Parameters<typeof handler>[0], response);
    };
  } else {
    const transports = new Map<string, StreamableHTTPServerTransport>();
    listener = (request, response) => {
      const id = request.headers["mcp-session-id"];
      const kept = typeof id === "string" ? transports.get(id) : undefined;
      const serve = async () => {
        if (kept !== undefined) {
          await kept.handleRequest(request, response);
          return;
        }
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: (session) => {
            transports.set(session, transport);
          },
        });
        const server = new EarlierServer({ name: "standard", version: "1" });
        server.registerTool(
          "greet",
          { ...greet, inputSchema: { name: z.string() } },
          greeting,
        );
        await server.connect(transport);
        await transport.handleRequest(request, response);
      };
      void serve();
    };
  }
  const http = createServer(listener);
  await new Promise<void>((resolve) => {
    http.listen(0, "127.0.0.1", resolve);
  });
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/mcp`,
    close: () =>
      new Promise((resolve) => {
        http.close(() => {
          resolve();
        });
        http.closeAllConnections();
      }),
  };
}
