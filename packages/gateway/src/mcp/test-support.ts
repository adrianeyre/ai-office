import type { AddressInfo } from "node:net";

import {
  startFakeMcpServer,
  type FakeMcpServer,
  type FakeMcpServerOptions,
} from "@ai-office/mcp-testing";
import {
  standardClient,
  type StandardClient,
} from "@ai-office/mcp-testing/standard";
import type { OfficeEvent } from "@ai-office/events";
import {
  allowInternalHosts,
  createRedactor,
  mcpServerDetailSchema,
  type McpCaller,
  type McpCallerRef,
  type McpLiveMessage,
  type McpToolSetting,
} from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { ownerFetch } from "@ai-office/shared/internal-hosts-guard";
import pino from "pino";

import {
  buildGateway,
  staticAccounts,
  type AccountSource,
} from "../gateway.ts";
import type { GatewayCaller } from "../keys/keys.ts";
import { createMcpToolSearch, type McpToolSearcher } from "./tool-search.ts";
import { memoryRequestLog } from "../request-log.ts";
import { createMcpCalls, type McpCallsOptions } from "./calls.ts";
import { createMcpClient } from "./client.ts";
import { createMcpConnections } from "./connections.ts";
import { createMcpServers, type McpServersOptions } from "./servers.ts";
import { memoryMcpServerStore, type McpServerStore } from "./store.ts";

// A Gateway with MCP Servers, for tests: two Agents, a reviewer and two API
// keys, notices kept in a list, and fake MCP servers.

export const ada: McpCaller = {
  kind: "agent",
  id: "ada",
  name: "Ada",
  floorId: "web-shop",
  floorName: "Web shop",
  role: "coder",
  contractor: false,
  unable: null,
  disabled: false,
};
export const grace: McpCaller = { ...ada, id: "grace", name: "Grace" };
export const reviewer: McpCaller = {
  ...ada,
  id: "rex",
  name: "Rex",
  role: "reviewer",
  unable: "A reviewer has no sandbox.",
};
export const laptop: McpCaller = {
  kind: "key",
  id: "key-laptop",
  name: "laptop",
  floorId: null,
  floorName: null,
  role: null,
  contractor: false,
  unable: null,
  disabled: false,
};
export const phone: McpCaller = { ...laptop, id: "key-phone", name: "phone" };

const agentKey = (caller: McpCaller): GatewayCaller => ({
  kind: "agent",
  keyId: `key-${caller.id}`,
  agentId: caller.id,
  floorId: caller.floorId ?? "",
  name: caller.name,
});

/** What each caller's Gateway Key is, in tests. */
export const keyOf = ({ id }: Pick<McpCallerRef, "id">): string =>
  `aio_gk_${id.padEnd(24, "0")}`;

export interface NoticeUp {
  readonly id: string;
  readonly title: string;
  readonly inputs?: string;
  open: boolean;
}

export async function mcpOffice(
  options: {
    readonly store?: McpServerStore;
    readonly screen?: McpCallsOptions["screen"];
    readonly askTimeoutMs?: number;
    readonly now?: () => Date;
    readonly servers?: Partial<McpServersOptions>;
    readonly listTimeoutMs?: number;
    readonly callTimeoutMs?: number;
    /** Where Model calls are served from; nowhere by default. */
    readonly accounts?: AccountSource;
    /** How each caller's tools may be looked up; none are by default. */
    readonly searcher?: (caller: McpCallerRef) => McpToolSearcher | undefined;
    /** The address the Gateway listens at, for a container to reach. */
    readonly host?: string;
  } = {},
) {
  allowInternalHosts(["127.0.0.1"]);
  const store = options.store ?? memoryMcpServerStore();
  const redactor = createRedactor();
  const events: OfficeEvent[] = [];
  const bus = {
    publish: (event: OfficeEvent) => {
      events.push(event);
      return Promise.resolve({
        id: events.length,
        occurredAt: new Date(),
        event,
      });
    },
  };
  const notices: NoticeUp[] = [];
  const raise = (title: string, inputs?: string) => {
    const id = `notice-${String(notices.length + 1)}`;
    notices.push({
      id,
      title,
      open: true,
      ...(inputs === undefined ? {} : { inputs }),
    });
    return Promise.resolve(id);
  };
  const close = (id: string) => {
    for (const notice of notices) {
      if (notice.id === id) {
        notice.open = false;
      }
    }
    return Promise.resolve();
  };
  const callers: McpCaller[] = [ada, grace, reviewer, laptop, phone];
  const errors: unknown[] = [];
  const logged: string[] = [];
  const now = options.now === undefined ? {} : { now: options.now };
  const searcher = options.searcher ?? (() => undefined);
  const build = () => {
    const fetchTo = ownerFetch();
    const client = createMcpClient({
      fetch: fetchTo,
      listTimeoutMs: options.listTimeoutMs ?? 2000,
      callTimeoutMs: options.callTimeoutMs ?? 5000,
    });
    const connections = createMcpConnections({
      store,
      client,
      encryptor: encryptorFromKey(Buffer.alloc(32, 7)),
      fetch: fetchTo,
      publicUrl: "http://office.test",
      onSecret: (secret) => {
        redactor.register(secret);
      },
      onSecretGone: (secret) => {
        redactor.unregister(secret);
      },
      ...now,
    });
    const servers = createMcpServers({
      store,
      connections,
      client,
      events: bus,
      redactor,
      notices: {
        raise: ({ title }) => raise(title),
        close,
        isOpen: (id) =>
          Promise.resolve(
            notices.some((notice) => notice.id === id && notice.open),
          ),
      },
      callers: () => Promise.resolve(callers),
      onError: (error) => errors.push(error),
      searchers: () => Promise.resolve(searcher),
      ...now,
      ...options.servers,
    });
    const serverCalls = createMcpCalls({
      store,
      servers,
      connections,
      events: bus,
      redactor,
      asks: {
        async ask({ caller, server, tool, inputs }) {
          // As long as the database takes, so what is raced here is there.
          await new Promise((resolve) => setTimeout(resolve, 20));
          return raise(
            `${caller.name} wants to use ${server}: ${tool}`,
            inputs,
          );
        },
        close,
      },
      ...(options.screen === undefined ? {} : { screen: options.screen }),
      ...(options.askTimeoutMs === undefined
        ? {}
        : { askTimeoutMs: options.askTimeoutMs }),
      onError: (error) => errors.push(error),
      ...now,
    });
    const toolSearch = createMcpToolSearch({
      calls: serverCalls,
      searcher: (caller) => Promise.resolve(searcher(caller)),
    });
    return { servers, calls: toolSearch.calls, toolSearch, connections };
  };
  const { servers, calls, toolSearch, connections } = build();
  const live: McpLiveMessage[] = [];
  servers.watch((message) => live.push(message));

  const revoked = new Set<string>();
  const keys = new Map<string, GatewayCaller>([
    ...[ada, grace, reviewer].map(
      (caller) => [keyOf(caller), agentKey(caller)] as const,
    ),
    ...[laptop, phone].map(
      (caller) =>
        [
          keyOf(caller),
          {
            kind: "owner_tool",
            keyId: caller.id,
            name: caller.name,
            browserAccess: { mode: "any" },
          },
        ] as const,
    ),
  ]);
  const gateway = await buildGateway({
    logger: pino({ level: "debug" }, { write: (line) => logged.push(line) }),
    accounts: options.accounts ?? staticAccounts(undefined),
    keys: {
      authenticate: (key) =>
        Promise.resolve(revoked.has(key) ? undefined : keys.get(key)),
      allowsBrowserOrigin: () => Promise.resolve(true),
    },
    requestLog: memoryRequestLog(),
    mcp: { calls, version: "1.2.3" },
  });
  await gateway.listen({ port: 0, host: options.host ?? "127.0.0.1" });
  const { port } = gateway.server.address() as AddressInfo;
  const url = `http://127.0.0.1:${String(port)}/v1/mcp`;

  const closers: (() => Promise<unknown>)[] = [() => gateway.close()];

  const settingsOf = async (id: string) =>
    mcpServerDetailSchema.parse(await servers.detail(id)).tools;

  return {
    store,
    servers,
    calls,
    toolSearch,
    connections,
    events,
    notices,
    callers,
    errors,
    logged,
    live,
    revoked,
    url,
    gateway,
    redactor,
    build,

    async fake(fakeOptions?: FakeMcpServerOptions): Promise<FakeMcpServer> {
      const server = await startFakeMcpServer(fakeOptions);
      closers.unshift(() => server.close());
      return server;
    },

    /** A fake server, added with its tools as set and callers allowed. */
    async add(
      given: {
        readonly name?: string;
        readonly fake?: FakeMcpServerOptions;
        readonly tools?: Readonly<Record<string, McpToolSetting>>;
        readonly allow?: readonly McpCaller[];
      } = {},
    ) {
      const fake = await startFakeMcpServer(given.fake);
      closers.unshift(() => fake.close());
      const token = given.fake?.token;
      const { server } = await servers.add({
        name: given.name ?? "Slack",
        service: null,
        url: fake.url,
        auth: token === undefined ? { kind: "none" } : { kind: "token", token },
      });
      const chosen = given.tools ?? {
        read_messages: "allow",
        send_message: "ask",
      };
      const tools = await settingsOf(server.id);
      const asked = tools.flatMap(({ name, version }) => {
        const setting = chosen[name];
        return setting === undefined ? [] : [{ name, version, setting }];
      });
      if (asked.length > 0) {
        await servers.setTools(server.id, asked, { proved: true });
      }
      await servers.setAccess(
        (given.allow ?? [ada]).map(({ kind, id }) => ({
          serverId: server.id,
          caller: { kind, id },
          allowed: true,
        })),
      );
      return { fake, id: server.id };
    },

    async client(
      caller: Pick<McpCaller, "id">,
      era: "modern" | "legacy" = "modern",
    ): Promise<StandardClient> {
      const client = await standardClient(url, keyOf(caller), era);
      closers.unshift(() => client.close());
      return client;
    },

    /** Sets one tool, as the Owner looking at it now would. */
    async set(
      id: string,
      name: string,
      setting: McpToolSetting,
      proved = true,
    ) {
      const tool = (await settingsOf(id)).find((each) => each.name === name);
      await servers.setTools(
        id,
        [{ name, setting, version: tool?.version ?? "" }],
        { proved },
      );
    },

    /** The open Notice whose title has `text`, once there is one. */
    async notice(text: string): Promise<NoticeUp> {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const notice = notices.find(
          (each) => each.open && each.title.includes(text),
        );
        if (notice !== undefined) {
          return notice;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(
        `No open Notice says “${text}”: ${JSON.stringify(notices)}`,
      );
    },

    async close() {
      for (const closer of closers) {
        await closer().catch(() => undefined);
      }
      allowInternalHosts([]);
    },
  };
}
export type McpTestOffice = Awaited<ReturnType<typeof mcpOffice>>;
