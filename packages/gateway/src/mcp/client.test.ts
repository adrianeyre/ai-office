import {
  startFakeMcpServer,
  type FakeFailure,
  type FakeMcpServer,
  type FakeMcpServerOptions,
} from "@ai-office/mcp-testing";
import { standardServer } from "@ai-office/mcp-testing/standard";
import { allowInternalHosts, type McpErrorKind } from "@ai-office/shared";
import { ownerFetch } from "@ai-office/shared/internal-hosts-guard";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMcpClient, type McpTarget } from "./client.ts";
import { McpError } from "./errors.ts";

const open: { close(): Promise<void> }[] = [];
beforeEach(() => {
  allowInternalHosts(["127.0.0.1"]);
});
afterEach(async () => {
  allowInternalHosts([]);
  await Promise.all(open.splice(0).map((each) => each.close()));
});

const start = async (options?: FakeMcpServerOptions) => {
  const server = await startFakeMcpServer(options);
  open.push(server);
  return server;
};
const target = (
  { url }: Pick<FakeMcpServer, "url">,
  over: Partial<McpTarget> = {},
): McpTarget => ({
  id: "server-1",
  url,
  token: undefined,
  protocolVersion: null,
  ...over,
});
const client = (
  over: { listTimeoutMs?: number; callTimeoutMs?: number } = {},
) => createMcpClient({ fetch: ownerFetch(), version: "9.9.9", ...over });

const failureKind = async (work: Promise<unknown>): Promise<McpError> => {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(McpError);
  return error as McpError;
};

describe("AI Office's MCP client", () => {
  for (const era of ["modern", "legacy"] as const) {
    it(`lists and calls a standard ${era} server's tools`, async () => {
      const server = await standardServer(era);
      open.push(server);
      const mcp = client();

      const listed = await mcp.listTools(target(server));
      expect(listed.protocolVersion).toBe(
        era === "modern" ? "2026-07-28" : "2025-11-25",
      );
      expect(listed.tools).toMatchObject([
        { name: "greet", description: "Greets someone.", readOnly: true },
      ]);
      const result = await mcp.callTool(
        target(server, { protocolVersion: listed.protocolVersion }),
        {
          name: "greet",
          args: { name: "Ada" },
          inputSchema: listed.tools[0]?.inputSchema,
          maxResultBytes: 10_000,
        },
      );
      expect(result).toMatchObject({
        content: [{ type: "text", text: "Hello, Ada." }],
        isError: false,
      });
    });

    for (const stream of [false, true]) {
      it(`reads a ${era} server's answers sent ${stream ? "in a stream" : "whole"}`, async () => {
        const server = await start({ version: era, stream });
        const { tools } = await client().listTools(target(server));
        expect(tools.map(({ name, readOnly }) => [name, readOnly])).toEqual([
          ["read_messages", true],
          ["send_message", false],
        ]);
      });
    }

    it(`marks a ${era} server's tool that says it failed, and one it does not know`, async () => {
      const server = await start({
        version: era,
        tools: [
          {
            name: "bad",
            run: () => ({ text: "No such page.", isError: true }),
          },
        ],
      });
      const mcp = client();
      const { protocolVersion } = await mcp.listTools(target(server));
      const call = (name: string) =>
        mcp.callTool(target(server, { protocolVersion }), {
          name,
          args: {},
          inputSchema: {},
          maxResultBytes: 10_000,
        });
      await expect(call("bad")).resolves.toMatchObject({ isError: true });
      await expect(call("gone")).resolves.toMatchObject({
        isError: true,
        content: [{ text: "Unknown tool: gone" }],
      });
    });
  }

  it("keeps an earlier server's session, and begins another when it ends", async () => {
    const server = await start({ version: "legacy" });
    const mcp = client();
    const { protocolVersion } = await mcp.listTools(target(server));
    expect(protocolVersion).toBe("2025-06-18");
    const begun = () =>
      server.requests.filter(({ body }) => body.includes('"initialize"'))
        .length;
    const known = target(server, { protocolVersion });
    const call = () =>
      mcp.callTool(known, {
        name: "read_messages",
        args: {},
        inputSchema: {},
        maxResultBytes: 10_000,
      });
    await call();
    expect(begun()).toBe(1);
    server.endSessions();
    await call();
    expect(begun()).toBe(2);
    expect(server.calls).toHaveLength(2);
  });

  it("finds a server's new version when it moves on", async () => {
    const server = await start({ version: "modern" });
    const listed = await client().listTools(
      target(server, { protocolVersion: "2025-06-18" }),
    );
    expect(listed.protocolVersion).toBe("2026-07-28");
  });

  const failures: readonly [FakeFailure, McpErrorKind][] = [
    ["server_error", "server_error"],
    ["rate_limited", "rate_limited"],
    ["rejected", "sign_in_rejected"],
    ["garbage", "unreadable"],
    ["reset", "unreachable"],
    ["hang", "timed_out"],
    [{ redirectTo: "https://elsewhere.example/mcp" }, "redirected"],
    [{ redirectTo: "http://169.254.169.254/latest" }, "redirected"],
    [{ status: 418, body: "teapot" }, "unreadable"],
  ];
  for (const [failure, kind] of failures) {
    it(`says ${kind} for ${JSON.stringify(failure)}`, async () => {
      const server = await start();
      server.failure = failure;
      const mcp = client({ listTimeoutMs: 300, callTimeoutMs: 300 });
      await expect(
        failureKind(mcp.listTools(target(server))),
      ).resolves.toMatchObject({ kind });
      await expect(
        failureKind(
          mcp.callTool(target(server, { protocolVersion: "2026-07-28" }), {
            name: "read_messages",
            args: {},
            inputSchema: {},
            maxResultBytes: 1000,
          }),
        ),
      ).resolves.toMatchObject({ kind });
    });
  }

  it("says unreachable when nothing answers, and keeps the server's own words", async () => {
    const server = await start();
    await server.close();
    await expect(
      failureKind(client().listTools(target(server))),
    ).resolves.toMatchObject({ kind: "unreachable" });
    const failing = await start();
    failing.failure = "server_error";
    const error = await failureKind(client().listTools(target(failing)));
    expect(error.details).toContain("The database is down.");
  });

  it("says certificate for one it cannot trust", async () => {
    const mcp = createMcpClient({
      fetch: () =>
        Promise.reject(
          new TypeError("fetch failed", {
            cause: Object.assign(new Error("expired"), {
              code: "CERT_HAS_EXPIRED",
            }),
          }),
        ),
    });
    await expect(
      failureKind(mcp.listTools(target({ url: "https://mcp.example/" }))),
    ).resolves.toMatchObject({ kind: "certificate" });
  });

  it("does not connect to an internal address, by form or by name (ADR 0007)", async () => {
    allowInternalHosts([]);
    const server = await start();
    await expect(
      failureKind(client().listTools(target(server))),
    ).resolves.toMatchObject({ kind: "blocked_address" });
    expect(server.requests).toEqual([]);
    const mcp = createMcpClient({
      fetch: ownerFetch({
        resolve: () => Promise.resolve([{ address: "10.0.0.7", family: 4 }]),
      }),
    });
    await expect(
      failureKind(mcp.listTools(target({ url: "https://mcp.example.com/" }))),
    ).resolves.toMatchObject({ kind: "blocked_address" });
  });

  it("follows a redirect within the server's own origin, with its token", async () => {
    const server = await start({ token: "the-token" });
    const mcp = createMcpClient({
      fetch: async (input, init) => {
        const url = new URL(input as string);
        if (url.pathname === "/old") {
          return new Response(null, {
            status: 308,
            headers: { location: "/mcp" },
          });
        }
        return ownerFetch()(input, init);
      },
    });
    const listed = await mcp.listTools(
      target({ url: `${server.origin}/old` }, { token: "the-token" }),
    );
    expect(listed.tools).toHaveLength(2);
  });

  it("reads no more of a result than its limit", async () => {
    const server = await start({
      tools: [{ name: "big", run: () => ({ text: "x".repeat(5000) }) }],
    });
    await expect(
      failureKind(
        client().callTool(target(server, { protocolVersion: "2026-07-28" }), {
          name: "big",
          args: {},
          inputSchema: {},
          maxResultBytes: 2000,
        }),
      ),
    ).resolves.toMatchObject({ kind: "too_large" });
  });

  it("answers no question a server asks", async () => {
    const server = await start();
    server.failure = "question";
    await expect(
      failureKind(
        client().callTool(target(server, { protocolVersion: "2026-07-28" }), {
          name: "read_messages",
          args: {},
          inputSchema: {},
          maxResultBytes: 2000,
        }),
      ),
    ).resolves.toMatchObject({ kind: "unsupported" });
  });

  it("repeats the parameters a tool asks for as headers, and leaves out a tool that asks wrongly", async () => {
    const server = await start({
      tools: [
        {
          name: "query",
          inputSchema: {
            type: "object",
            properties: {
              region: { type: "string", "x-mcp-header": "Region" },
              place: {
                type: "object",
                properties: {
                  city: { type: "string", "x-mcp-header": "City" },
                },
              },
              text: { type: "string" },
            },
          },
        },
        {
          name: "wrong",
          inputSchema: {
            type: "object",
            properties: {
              rate: { type: "number", "x-mcp-header": "Rate" },
            },
          },
        },
      ],
    });
    const mcp = client();
    const { tools } = await mcp.listTools(target(server));
    expect(tools.map(({ name }) => name)).toEqual(["query"]);
    await mcp.callTool(target(server, { protocolVersion: "2026-07-28" }), {
      name: "query",
      args: { region: "eu-west", place: { city: "Zürich\r\nx: y" }, text: "a" },
      inputSchema: tools[0]?.inputSchema,
      maxResultBytes: 1000,
    });
    const headers = server.requests.at(-1)?.headers;
    expect(headers?.["mcp-param-region"]).toBe("eu-west");
    expect(headers?.["mcp-param-city"]).toMatch(/^=\?base64\?.+\?=$/);
    expect(headers?.["x"]).toBeUndefined();
  });
});
