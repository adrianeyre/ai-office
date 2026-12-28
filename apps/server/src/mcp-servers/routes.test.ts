import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import {
  buildGateway,
  createGatewayKeys,
  databaseMcpServerStore,
  memoryGatewayKeyStore,
  memoryMcpServerStore,
  memoryRequestLog,
  staticAccounts,
  type McpServerStore,
} from "@ai-office/gateway";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  startFakeMcpServer,
  type FakeMcpServer,
  type FakeMcpServerOptions,
} from "@ai-office/mcp-testing";
import { standardClient } from "@ai-office/mcp-testing/standard";
import {
  createNotices,
  databaseStores,
  memoryStores,
  type OfficeStores,
} from "@ai-office/orchestrator";
import {
  createRedactor,
  mcpCallListSchema,
  mcpOverviewSchema,
  mcpServerAddedSchema,
  mcpAccessActions,
  mcpServerDetailSchema,
  noticeListSchema,
  requestMcpAccessTool,
  type McpCallerRef,
  type McpToolSetting,
  type Notice,
} from "@ai-office/shared";
import { ownerFetch } from "@ai-office/shared/internal-hosts-guard";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../app.ts";
import { keysAtWork } from "../gateway-keys/agent-keys.ts";
import { createLogger } from "../logger.ts";
import {
  signIn,
  testAuth,
  testEncryptor,
  testPassword,
} from "../test-support.ts";
import { createOfficeMcp, mcpUnable } from "./mcp-servers.ts";

// The MCP Servers API (MCP Servers PRD) over the whole server but its
// sandboxes: a Floor's own Agents and the Owner's API keys, their Gateway
// Keys, the Notice Board, and fake MCP servers behind the real Gateway.

const proof = { currentPassword: testPassword };
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

interface Setup {
  readonly stores?: OfficeStores;
  readonly events?: EventBus;
  readonly store?: McpServerStore;
}

async function office({
  stores = memoryStores(),
  events = createEventBus({ store: memoryEventStore() }),
  store = memoryMcpServerStore(),
}: Setup = {}) {
  const redactor = createRedactor();
  const logged: string[] = [];
  const logger = createLogger({
    level: "debug",
    secrets: [],
    destination: { write: (line: string) => logged.push(line) },
  });
  const gatewayKeys = createGatewayKeys({
    store: memoryGatewayKeyStore(),
    encryptor: testEncryptor,
    events,
    onKey: (key) => {
      redactor.register(key);
    },
  });
  const notices = createNotices({ store: stores.notices, events, redactor });
  const problems: unknown[] = [];
  const mcp = createOfficeMcp({
    store,
    encryptor: testEncryptor,
    events,
    notices,
    stores,
    gatewayKeys,
    fetch: ownerFetch(),
    publicUrl: "https://office.test",
    redactor,
    onError: (error) => problems.push(error),
  });
  const gateway = await buildGateway({
    logger,
    accounts: staticAccounts(undefined),
    keys: keysAtWork({ keys: gatewayKeys, stores }),
    requestLog: memoryRequestLog(),
    mcp: { calls: mcp.calls, version: "1" },
  });
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const server = await buildApp({
    logger,
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    stores,
    notices,
    github,
    gatewayKeys,
    gateway,
    mcp,
    redactor,
    publicUrl: "https://office.test",
  });
  await server.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => server.close());
  const address = server.server.address();
  const port = typeof address === "object" ? (address?.port ?? 0) : 0;
  const owner = await signIn(server);
  const send = (
    method: InjectOptions["method"],
    url: string,
    payload?: object,
    headers = owner.headers,
  ) =>
    server.inject({
      ...(method === undefined ? {} : { method }),
      url,
      headers,
      ...(payload === undefined ? {} : { payload }),
    });
  const ok = async (...args: Parameters<typeof send>) => {
    const response = await send(...args);
    expect(response.statusCode, response.body).toBeLessThan(300);
    return response.body === "" ? undefined : response.json<unknown>();
  };
  await ok("POST", "/api/floors", { repository: "adrianeyre/web-shop" });

  const overview = async () =>
    mcpOverviewSchema.parse(await ok("GET", "/api/mcp-servers"));
  const detail = async (id: string) =>
    mcpServerDetailSchema.parse(await ok("GET", `/api/mcp-servers/${id}`));
  return {
    server,
    send,
    ok,
    overview,
    detail,
    logged,
    problems,
    mcp,
    events,
    url: `http://127.0.0.1:${String(port)}/v1/mcp`,
    async caller(name: string) {
      const found = (await overview()).callers.find(
        (each) =>
          each.name === name ||
          (name === "Coder" && /coder/i.test(each.role ?? "")),
      );
      if (found === undefined) {
        throw new Error(`There is no caller ${name}.`);
      }
      return found;
    },
    async fake(options?: FakeMcpServerOptions): Promise<FakeMcpServer> {
      const fake = await startFakeMcpServer(options);
      closers.push(() => fake.close());
      return fake;
    },
    async add(url: string, token?: string) {
      return mcpServerAddedSchema.parse(
        await ok("POST", "/api/mcp-servers", {
          ...proof,
          name: "Slack",
          url,
          auth:
            token === undefined ? { kind: "none" } : { kind: "token", token },
        }),
      ).server;
    },
    async setTool(id: string, name: string, setting: McpToolSetting) {
      const tool = (await detail(id)).tools.find((each) => each.name === name);
      return send("PUT", `/api/mcp-servers/${id}/tools`, {
        ...proof,
        tools: [{ name, setting, version: tool?.version ?? "" }],
      });
    },
    allow: (id: string, caller: McpCallerRef, allowed = true) =>
      send("PUT", "/api/mcp-servers/access", {
        ...proof,
        changes: [
          {
            serverId: id,
            caller: { kind: caller.kind, id: caller.id },
            allowed,
          },
        ],
      }),
    async apiKey(name: string, access: "proxy" | "proxy_and_ui" = "proxy") {
      const { key } = (await ok("POST", "/api/gateway-keys", {
        name,
        access,
        ...proof,
      })) as { key: string };
      return key;
    },
    async client(key: string) {
      const client = await standardClient(
        `http://127.0.0.1:${String(port)}/v1/mcp`,
        key,
        "modern",
      );
      closers.push(() => client.close());
      return client;
    },
    async notice(text: string): Promise<Notice> {
      return vi.waitFor(async () => {
        const { notices: open } = noticeListSchema.parse(
          await ok("GET", "/api/notices"),
        );
        const found = open.find(({ title }) => title.includes(text));
        if (found === undefined) {
          throw new Error(`No Notice says ${text}.`);
        }
        return found;
      });
    },
    agentKey: (id: string) => gatewayKeys.agentKey(id),
  };
}

/** Signs in to the web app with an API key that has UI access. */
async function keySession(server: FastifyInstance, key: string) {
  const response = await server.inject({
    method: "POST",
    url: "/api/login/api-key",
    payload: { key },
  });
  expect(response.statusCode, response.body).toBe(200);
  const cookie = String(response.headers["set-cookie"]).split(";", 1)[0] ?? "";
  return {
    cookie,
    "x-csrf-token": response.json<{ csrfToken: string }>().csrfToken,
  };
}

describe("the MCP Servers API", () => {
  postgresTest(
    "adds a server, allows an Agent and a key, asks, and removes it",
    async ({ database }) => {
      const at = await office({
        stores: databaseStores(database.db),
        events: createEventBus({ store: databaseEventStore(database.db) }),
        store: databaseMcpServerStore(database.db),
      });
      const secret = "xoxp-slack-token-0123456789";
      const fake = await at.fake({ token: secret });
      expect(await at.overview()).toMatchObject({
        servers: [],
        callbackUrl: "https://office.test/mcp-servers/callback",
      });
      const { id } = await at.add(fake.url, secret);
      await at.setTool(id, "read_messages", "allow");
      await at.setTool(id, "send_message", "ask");

      // Each Agent there is, and why some cannot use tools.
      const { callers } = await at.overview();
      expect(callers[0]).toMatchObject({ role: "Manager", unable: null });
      const coder = callers.find(({ role }) => /coder/i.test(role ?? ""));
      const reviewer = callers.find(({ unable }) => unable !== null);
      expect(reviewer?.unable).toContain("reviewer");
      if (coder === undefined || reviewer === undefined) {
        throw new Error("The Floor has a coder and a reviewer.");
      }
      expect((await at.allow(id, reviewer)).json()).toMatchObject({
        error: "mcp_caller_unable",
      });
      // One that cannot be given leaves the others ungiven too.
      const both = await at.send("PUT", "/api/mcp-servers/access", {
        ...proof,
        changes: [coder, reviewer].map((each) => ({
          serverId: id,
          caller: { kind: each.kind, id: each.id },
          allowed: true,
        })),
      });
      expect(both.statusCode).toBe(409);
      expect(await at.mcp.serves(coder.id)).toBe("ask");
      expect((await at.allow(id, coder)).statusCode).toBe(200);
      expect(await at.mcp.serves(coder.id)).toBe("use");
      // What its tools take, and that so few are given whole (FR-766).
      const { given, servers } = await at.overview();
      expect(given).toEqual([
        {
          caller: { kind: "agent", id: coder.id },
          tools: 2,
          tokens: servers[0]?.toolTokens,
          given: "whole",
        },
      ]);
      expect(servers[0]?.toolTokens).toBeGreaterThan(0);
      expect(await at.mcp.looksUp(coder.id)).toBe(false);

      const key = await at.apiKey("laptop");
      const laptop = await at.caller("laptop");
      const other = await at.client(await at.apiKey("phone"));
      const mine = await at.client(key);
      expect(await mine.listTools()).toEqual([]);
      await at.allow(id, laptop);
      expect((await mine.callTool("slack__read_messages", {})).text).toBe(
        "Ada: the build is green.",
      );
      expect(await other.listTools()).toEqual([]);

      // The Agent asks; the Owner sees exactly what, and allows it once.
      const agent = await at.client((await at.agentKey(coder.id)) ?? "");
      const args = { channel: "general", text: "<b>Done</b>" };
      const sending = agent.callTool("slack__send_message", args);
      const notice = await at.notice("send_message");
      expect(notice).toMatchObject({
        kind: "action",
        title: `${coder.name} wants to use send_message with Slack`,
        agentId: coder.id,
        floorId: "web-shop",
        actions: [{ label: "Allow once" }, { label: "Refuse" }],
      });
      expect(JSON.parse(notice.details ?? "")).toEqual(args);
      // The map marks the line whose call waits, and leads to its Notice.
      const waits = async () =>
        (await at.overview()).servers[0]?.access.map(
          ({ waitingNoticeId }) => waitingNoticeId,
        );
      // The call is given its Notice just after the Notice is raised.
      await expect
        .poll(async () => (await waits())?.filter((each) => each !== null))
        .toEqual([notice.id]);
      await at.ok("POST", `/api/notices/${notice.id}/act`, {
        action: "mcp_allow_once",
      });
      expect((await sending).isError).toBe(false);
      expect(await waits()).toEqual([null, null]);
      const twice = await at.send("POST", `/api/notices/${notice.id}/act`, {
        action: "mcp_allow_once",
      });
      expect(twice.statusCode).toBe(409);
      expect(fake.calls.at(-1)).toEqual({ tool: "send_message", args });
      // Dismissing the next is refusing it.
      const refused = agent.callTool("slack__send_message", args);
      const second = await at.notice("send_message");
      await at.ok("POST", `/api/notices/${second.id}/dismiss`, {});
      expect((await refused).text).toContain("refused");
      const { calls } = mcpCallListSchema.parse(
        await at.ok("GET", `/api/mcp-servers/${id}/calls`),
      );
      expect(
        calls.map(({ callerName, outcome, answeredBy }) => [
          callerName,
          outcome,
          answeredBy !== null,
        ]),
      ).toEqual([
        [coder.name, "refused", true],
        [coder.name, "ok", true],
        ["laptop", "ok", false],
      ]);
      const mineOnly = mcpCallListSchema.parse(
        await at.ok(
          "GET",
          `/api/mcp-servers/${id}/calls?kind=key&id=${laptop.id}`,
        ),
      );
      expect(mineOnly.calls).toHaveLength(1);

      // The Activity Feed has the Agent's calls and the Owner's changes,
      // and not the API key's.
      const history = (await at.ok("GET", "/api/events?limit=100")) as {
        events: { event: { type: string; scope?: string } }[];
      };
      const told = JSON.stringify(history);
      expect(told).toContain("mcp_server.added");
      expect(told).toContain('"scope":"mcp"');
      expect(told.match(/"mcp_server.called"/g)).toHaveLength(2);

      // A key taken away stops at its next call.
      await at.ok("DELETE", `/api/gateway-keys/${laptop.id}`);
      await expect(mine.callTool("slack__read_messages", {})).rejects.toThrow();

      await expect(at.ok("DELETE", `/api/mcp-servers/${id}`)).resolves.toEqual({
        signIn: "withdraw_there",
      });
      expect((await at.overview()).servers).toEqual([]);
      expect(await at.mcp.serves(coder.id)).toBeNull();

      // Nowhere on the way is the token.
      const everything = JSON.stringify([
        at.logged,
        history,
        calls,
        await at.ok("GET", "/api/configuration/export"),
      ]);
      expect(everything).not.toContain(secret);
      expect(at.problems).toEqual([]);
    },
  );

  it("asks for a proof of the Owner before loosening anything, and never for tightening", async () => {
    const at = await office();
    const fake = await at.fake();
    const added = {
      name: "Slack",
      url: fake.url,
      auth: { kind: "none" },
    };
    const refused = async (
      method: "POST" | "PUT" | "PATCH",
      url: string,
      body: object,
    ) => {
      const response = await at.send(method, url, body);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: "proof_required" });
      const wrong = await at.send(method, url, {
        ...body,
        currentPassword: "not-the-password-1",
      });
      expect(wrong.statusCode).toBe(422);
    };
    await refused("POST", "/api/mcp-servers", added);
    const { id } = await at.add(fake.url);
    const { tools } = await at.detail(id);
    const coder = await at.caller("Coder");
    const caller = { kind: coder.kind, id: coder.id };
    const setting = (to: McpToolSetting) => ({
      tools: tools.map(({ name, version }) => ({ name, version, setting: to })),
    });
    await refused("PUT", `/api/mcp-servers/${id}/tools`, setting("ask"));
    await refused("PUT", "/api/mcp-servers/access", {
      changes: [
        { serverId: id, caller, allowed: false },
        { serverId: id, caller, allowed: true },
      ],
    });
    await at.ok("PUT", `/api/mcp-servers/${id}/tools`, {
      ...setting("allow"),
      ...proof,
    });
    await at.allow(id, coder);
    // Tightening.
    await at.ok("PUT", `/api/mcp-servers/${id}/tools`, setting("ask"));
    await at.ok("PUT", `/api/mcp-servers/${id}/tools`, setting("off"));
    await at.ok("PUT", "/api/mcp-servers/access", {
      changes: [{ serverId: id, caller, allowed: false }],
    });
    const server = `/api/mcp-servers/${id}`;
    await at.ok("PATCH", server, { paused: true });
    await at.ok("PATCH", server, { callsPerMinute: 5, maxResultBytes: 2048 });
    // Resuming and raising a limit loosen it again (M1-6).
    for (const body of [
      { paused: false },
      { callsPerMinute: 6 },
      { maxResultBytes: 4096, name: "Still Slack" },
    ]) {
      await refused("PATCH", server, body);
    }
    expect((await at.detail(id)).server).toMatchObject({
      name: "Slack",
      state: "paused",
      callsPerMinute: 5,
      maxResultBytes: 2048,
    });
    await at.ok("PATCH", server, {
      ...proof,
      paused: false,
      callsPerMinute: 6,
    });
    expect((await at.detail(id)).server.state).toBe("working");
  });

  it("refuses an API key's session all that needs a proof, and allowing a call (pen-test)", async () => {
    const at = await office();
    const fake = await at.fake();
    const { id } = await at.add(fake.url);
    await at.setTool(id, "send_message", "ask");
    const key = await at.apiKey("laptop", "proxy_and_ui");
    const laptop = await at.caller("laptop");
    const session = await keySession(at.server, key);
    const { tools } = await at.detail(id);
    const attempts: [InjectOptions["method"], string, object][] = [
      [
        "POST",
        "/api/mcp-servers",
        { ...proof, name: "Mine", url: fake.url, auth: { kind: "none" } },
      ],
      [
        "PUT",
        "/api/mcp-servers/access",
        {
          ...proof,
          changes: [
            {
              serverId: id,
              caller: { kind: "key", id: laptop.id },
              allowed: true,
            },
          ],
        },
      ],
      [
        "PUT",
        `/api/mcp-servers/${id}/tools`,
        {
          ...proof,
          tools: tools.map(({ name, version }) => ({
            name,
            version,
            setting: "allow",
          })),
        },
      ],
      ["POST", `/api/mcp-servers/${id}/sign-in`, proof],
      ["PATCH", `/api/mcp-servers/${id}`, { ...proof, token: "another" }],
    ];
    for (const [method, url, body] of attempts) {
      const response = await at.send(method, url, body, session);
      expect(response.statusCode, `${String(method)} ${url}`).toBe(403);
    }
    // Allowed by the Owner, its calls ask; it cannot answer them itself.
    await at.allow(id, laptop);
    const client = await at.client(key);
    const call = client.callTool("slack__send_message", { text: "hi" });
    const notice = await at.notice("send_message");
    const own = await at.send(
      "POST",
      `/api/notices/${notice.id}/act`,
      { action: "mcp_allow_once" },
      session,
    );
    expect(own.statusCode).toBe(502);
    expect(own.json<{ message: string }>().message).toContain(
      "begun with an API key cannot allow a call",
    );
    expect(fake.calls).toEqual([]);
    await at.ok("POST", `/api/notices/${notice.id}/act`, {
      action: "mcp_refuse",
    });
    expect((await call).isError).toBe(true);
  });

  it("needs a session for every route, and the callback's state", async () => {
    const at = await office();
    for (const [method, url] of [
      ["GET", "/api/mcp-servers"],
      ["GET", "/api/mcp-servers/live"],
      ["POST", "/api/mcp-servers"],
      ["POST", "/api/mcp-servers/callback"],
      ["DELETE", "/api/mcp-servers/x"],
    ] as const) {
      expect((await at.server.inject({ method, url })).statusCode).toBe(401);
    }
    const forged = await at.send("POST", "/api/mcp-servers/callback", {
      state: "guess",
      code: "code",
    });
    expect(forged.statusCode).toBe(422);
    expect((await at.send("GET", "/api/mcp-servers/none")).statusCode).toBe(
      404,
    );
  });

  it("signs in with OAuth, renews nothing twice, and withdraws it at the end", async () => {
    const at = await office();
    const fake = await at.fake({ oauth: { registration: true } });
    const added = mcpServerAddedSchema.parse(
      await at.ok("POST", "/api/mcp-servers", {
        ...proof,
        name: "Notion",
        service: "notion",
        url: fake.url,
        auth: { kind: "oauth" },
      }),
    );
    const back = new URL(
      (await fetch(added.signInUrl ?? "", { redirect: "manual" })).headers.get(
        "location",
      ) ?? "",
    );
    expect(back.origin + back.pathname).toBe(
      "https://office.test/mcp-servers/callback",
    );
    await expect(
      at.ok(
        "POST",
        "/api/mcp-servers/callback",
        Object.fromEntries(back.searchParams),
      ),
    ).resolves.toEqual({ serverId: added.server.id, name: "Notion" });
    expect((await at.detail(added.server.id)).server.state).toBe("working");
    await expect(
      at.ok("DELETE", `/api/mcp-servers/${added.server.id}`),
    ).resolves.toEqual({ signIn: "withdrawn" });
  });

  it("streams a call as it happens, and what changes", async () => {
    const at = await office();
    const { id } = await at.add((await at.fake()).url);
    await at.setTool(id, "read_messages", "allow");
    const coder = await at.caller("Coder");
    await at.allow(id, coder);
    const { cookie } = await signIn(at.server);
    const gone = new AbortController();
    const stream = await fetch(
      at.url.replace("/v1/mcp", "/api/mcp-servers/live"),
      { headers: { cookie }, signal: gone.signal },
    );
    let seen = "";
    const reading = (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream.body ?? []) {
        seen += decoder.decode(chunk as Uint8Array, { stream: true });
      }
    })().catch(() => undefined);
    await (
      await at.client((await at.agentKey(coder.id)) ?? "")
    ).callTool("slack__read_messages", {});
    await vi.waitFor(() => {
      expect(seen).toContain('"phase":"started"');
      expect(seen).toContain('"phase":"finished"');
      expect(seen).toContain('"type":"changed"');
    });
    gone.abort();
    await reading;
  });

  it("imports a server paused, off and allowed for nobody (pen-test)", async () => {
    const from = await office();
    const fake = await from.fake({ token: "import-me-not-0123" });
    const { id } = await from.add(fake.url, "import-me-not-0123");
    await from.setTool(id, "read_messages", "allow");
    await from.setTool(id, "send_message", "allow");
    await from.allow(id, await from.caller("Coder"));
    const exported = (await from.ok("GET", "/api/configuration/export")) as {
      mcpServers: { url: string }[];
    };
    expect(JSON.stringify(exported)).not.toContain("import-me-not-0123");

    const to = await office();
    const asked = fake.requests.length;
    const document = {
      ...((await to.ok("GET", "/api/configuration/export")) as object),
      mcpServers: exported.mcpServers,
    };
    // A server look-alike could collect the Owner's token (M1-3): adding one
    // needs a proof, by this route too, and says where it is.
    const importing = "/api/configuration/import";
    await expect(
      to.ok("POST", `${importing}/preview`, document),
    ).resolves.toMatchObject({
      needsProof: true,
      changes: [
        {
          note: expect.stringContaining(new URL(fake.url).host) as string,
        },
      ],
    });
    for (const [body, status] of [
      [document, 403],
      [{ ...document, currentPassword: "not-the-password-1" }, 422],
    ] as const) {
      expect((await to.send("POST", importing, body)).statusCode).toBe(status);
    }
    const key = await to.apiKey("laptop", "proxy_and_ui");
    expect(
      (
        await to.send(
          "POST",
          importing,
          { ...document, ...proof },
          await keySession(to.server, key),
        )
      ).statusCode,
    ).toBe(403);
    expect((await to.overview()).servers).toEqual([]);
    await expect(
      to.ok("POST", importing, { ...document, ...proof }),
    ).resolves.toMatchObject({
      changes: [{ area: "mcp_server", subject: "Slack", action: "add" }],
    });
    const [server] = (await to.overview()).servers;
    expect(server).toMatchObject({
      state: "paused",
      signedIn: false,
      access: [],
      toolCounts: { allow: 0, ask: 0 },
    });
    expect(fake.requests).toHaveLength(asked);
    // Importing again, from an address of someone else's, changes nothing.
    const hostile = {
      ...document,
      mcpServers: exported.mcpServers.map((each) => ({
        ...each,
        url: "https://evil.example/mcp",
      })),
    };
    await expect(
      to.ok("POST", "/api/configuration/import", hostile),
    ).resolves.toMatchObject({ changes: [] });
    expect((await to.overview()).servers[0]?.url).toBe(fake.url);
    // Nor are its limits raised without a proof; lowered, they are.
    const limited = (callsPerMinute: number) => ({
      ...document,
      mcpServers: exported.mcpServers.map((each) => ({
        ...each,
        callsPerMinute,
      })),
    });
    expect((await to.send("POST", importing, limited(600))).statusCode).toBe(
      403,
    );
    await to.ok("POST", importing, limited(10));
    expect((await to.overview()).servers[0]?.callsPerMinute).toBe(10);
  });

  it("lets no new key or Agent use any server until the Owner gives it (FR-284)", async () => {
    const at = await office();
    const fake = await at.fake();
    const one = await at.add(fake.url);
    const key = await at.apiKey("laptop");
    const { callers, servers } = await at.overview();
    expect(callers.length).toBeGreaterThan(3);
    expect(servers[0]?.access).toEqual([]);
    const client = await at.client(key);
    expect(await client.listTools()).toEqual([]);
    // Several can be given to one key, and each taken away again.
    const laptop = await at.caller("laptop");
    const { server: two } = mcpServerAddedSchema.parse(
      await at.ok("POST", "/api/mcp-servers", {
        ...proof,
        name: "Wiki",
        url: fake.url,
        auth: { kind: "none" },
      }),
    );
    for (const { id } of [one, two]) {
      await at.setTool(id, "read_messages", "allow");
      await at.allow(id, laptop);
    }
    expect((await client.listTools()).map(({ name }) => name)).toEqual([
      "slack__read_messages",
      "wiki__read_messages",
    ]);
    await at.allow(one.id, laptop, false);
    await at.allow(two.id, laptop, false);
    expect(await client.listTools()).toEqual([]);
  });

  postgresTest(
    "puts an Agent's request to the Owner through its Manager, to accept or decline (§6.8)",
    async ({ database }) => {
      const at = await office({
        stores: databaseStores(database.db),
        events: createEventBus({ store: databaseEventStore(database.db) }),
        store: databaseMcpServerStore(database.db),
      });
      const fake = await at.fake();
      const coder = await at.caller("Coder");
      expect(await at.mcp.serves(coder.id)).toBeNull();
      const { id } = await at.add(fake.url);
      await at.setTool(id, "read_messages", "allow");
      expect(await at.mcp.serves(coder.id)).toBe("ask");
      const client = await at.client((await at.agentKey(coder.id)) ?? "");
      const names = async () =>
        (await client.listTools()).map(({ name }) => name);
      expect(await names()).toEqual([requestMcpAccessTool]);

      const ask = (reason: string) =>
        client.callTool(requestMcpAccessTool, { server: "Slack", reason });
      expect((await ask("To read the build channel.")).isError).toBe(false);
      const notice = await at.notice("use Slack?");
      const manager = (await at.overview()).callers[0];
      expect(notice).toMatchObject({
        kind: "action",
        title: `${manager?.name ?? ""} asks: may ${coder.name} use Slack?`,
        floorId: coder.floorId,
        actions: [
          { id: mcpAccessActions.accept, label: "Accept", needsProof: true },
          { id: mcpAccessActions.decline, label: "Decline" },
        ],
      });
      expect(notice.details).toContain("To read the build channel.");
      expect(await names()).toEqual([requestMcpAccessTool]);

      const act = (
        action: string,
        more: object = {},
        noticeId = notice.id,
        headers?: Record<string, string>,
      ) =>
        at.send(
          "POST",
          `/api/notices/${noticeId}/act`,
          { action, ...more },
          headers,
        );
      // Giving access needs the Owner's password, and no key's session has it.
      expect((await act(mcpAccessActions.accept)).statusCode).toBe(403);
      expect(
        (await act(mcpAccessActions.accept, { currentPassword: "wrong" }))
          .statusCode,
      ).toBe(422);
      const session = await keySession(
        at.server,
        await at.apiKey("laptop", "proxy_and_ui"),
      );
      expect(
        (await act(mcpAccessActions.accept, proof, notice.id, session))
          .statusCode,
      ).toBe(403);
      expect(await at.mcp.serves(coder.id)).toBe("ask");

      expect((await act(mcpAccessActions.accept, proof)).statusCode).toBe(200);
      expect(await at.mcp.serves(coder.id)).toBe("use");
      expect(await names()).toEqual(["slack__read_messages"]);
      const [server] = (await at.overview()).servers;
      expect(server?.access.map(({ caller }) => caller)).toEqual([
        { kind: "agent", id: coder.id },
      ]);

      // Declined, or taken off the board, nothing is given.
      await at.allow(id, coder, false);
      await ask("Again.");
      const second = await at.notice("use Slack?");
      expect(
        (await act(mcpAccessActions.decline, {}, second.id)).statusCode,
      ).toBe(200);
      expect(await at.mcp.serves(coder.id)).toBe("ask");
      expect((await ask("Please.")).isError).toBe(true);
      const boss = await at.client(
        (await at.agentKey(manager?.id ?? "")) ?? "",
      );
      await boss.callTool(requestMcpAccessTool, {
        server: "Slack",
        reason: "To tell the team.",
      });
      const own = await at.notice("may I use Slack?");
      await at.ok("POST", `/api/notices/${own.id}/dismiss`, {});
      expect(await at.mcp.serves(manager?.id ?? "")).toBe("ask");
      // Its server gone, a request's Notice goes too.
      const { server: wiki } = mcpServerAddedSchema.parse(
        await at.ok("POST", "/api/mcp-servers", {
          ...proof,
          name: "Wiki",
          url: fake.url,
          auth: { kind: "none" },
        }),
      );
      await client.callTool(requestMcpAccessTool, {
        server: "Wiki",
        reason: "To read it.",
      });
      await at.notice("use Wiki?");
      await at.ok("DELETE", `/api/mcp-servers/${wiki.id}`);
      expect(
        noticeListSchema.parse(await at.ok("GET", "/api/notices")).notices,
      ).toEqual([]);
      expect(at.problems).toEqual([]);
    },
  );

  postgresTest(
    "saves a server's Advanced Configuration with a proof, sealed, and never shows a secret (§6.7)",
    async ({ database }) => {
      const store = databaseMcpServerStore(database.db);
      const at = await office({ stores: databaseStores(database.db), store });
      const fake = await at.fake();
      const { id } = await at.add(fake.url);
      expect((await at.detail(id)).advanced).toEqual({
        headers: [],
        query: [],
        body: null,
      });
      const secret = "adv-secret-0123456789";
      const advanced = {
        headers: [
          { name: "X-Api-Key", value: secret, secret: true },
          { name: "X-Team", value: "web", secret: false },
        ],
        query: [{ name: "region", value: "eu", secret: false }],
        body: { format: "json", text: '{"tenant":"office"}' },
      };
      const path = `/api/mcp-servers/${id}`;
      expect((await at.send("PATCH", path, { advanced })).statusCode).toBe(403);
      await at.ok("PATCH", path, { ...proof, advanced });
      const last = fake.requests.at(-1);
      expect(last?.headers).toMatchObject({
        "x-api-key": secret,
        "x-team": "web",
      });
      expect(last?.query).toBe("?region=eu");
      expect(JSON.parse(last?.body ?? "")).toMatchObject({
        tenant: "office",
        method: "tools/list",
      });
      const shown = await at.detail(id);
      expect(shown.advanced?.headers.map(({ value }) => value)).toEqual([
        null,
        "web",
      ]);
      const [kept] = await store.list();
      expect(kept?.advanced).toMatch(/^aio1:/);
      expect(
        JSON.stringify([shown, await at.overview(), at.logged, kept]),
      ).not.toContain(secret);

      for (const [bad, status] of [
        [
          { ...advanced, headers: [{ ...advanced.headers[1], name: "Host" }] },
          400,
        ],
        [{ ...advanced, headers: [{ name: "X-New", secret: true }] }, 422],
      ] as const) {
        const response = await at.send("PATCH", path, {
          ...proof,
          advanced: bad,
        });
        expect(response.statusCode, response.body).toBe(status);
      }
      // None again.
      await at.ok("PATCH", path, {
        ...proof,
        advanced: { headers: [], query: [], body: null },
      });
      expect(fake.requests.at(-1)?.headers).not.toHaveProperty("x-api-key");
    },
  );

  it("raises one Notice for a server that stops working, and closes it", async () => {
    const at = await office();
    const fake = await at.fake();
    const { id } = await at.add(fake.url);
    fake.failure = "server_error";
    await at.ok("POST", `/api/mcp-servers/${id}/test`, {});
    await at.ok("POST", `/api/mcp-servers/${id}/test`, {});
    const notice = await at.notice("Slack");
    expect(notice.actions).toEqual([
      expect.objectContaining({ href: `/mcp-servers?server=${id}` }),
    ]);
    fake.failure = undefined;
    await at.ok("POST", `/api/mcp-servers/${id}/test`, {});
    await expect(at.ok("GET", "/api/notices")).resolves.toEqual({
      notices: [],
    });
  });
});

describe("who can use tools (FR-284)", () => {
  it("is each Agent with a sandbox, and a Manager whose chat has a session", () => {
    const agent = (role: string, stage: string | null, aiProvider = "Claude") =>
      mcpUnable({ role, stage, aiProvider }) === null;
    expect(agent("coder", "work")).toBe(true);
    expect(agent("coder", "work", "Gemini")).toBe(true);
    expect(agent("qa", "qa", "ChatGPT")).toBe(true);
    expect(agent("docs", "docs")).toBe(true);
    expect(agent("security-reviewer", "review")).toBe(false);
    expect(agent("manager", null)).toBe(true);
    expect(agent("manager", null, "ChatGPT")).toBe(true);
    expect(agent("manager", null, "Gemini")).toBe(false);
  });
});
