import {
  aboutToolTokens,
  defaultMcpCallsPerMinute,
  defaultMcpMaxResultBytes,
  loosensMcpTool,
  mergedMcpAdvanced,
  noMcpAdvanced,
  shownMcpAdvanced,
  mcpCallerKey,
  mcpCatalogueEntry,
  mcpCatalogueUrl,
  mcpServerSlug,
  mcpToolActs,
  mcpToolReads,
  suggestedMcpSetting,
  toolsGiven,
  type AddMcpServerRequest,
  type McpAdvanced,
  type McpAdvancedInput,
  type McpCall,
  type McpCaller,
  type McpErrorKind,
  type McpFaultPlace,
  type McpLiveMessage,
  type McpOverview,
  type McpRefusal,
  type McpServer,
  type McpServerState,
  type McpTool,
  type McpToolSetting,
  type Notice,
  type SetMcpAccessRequest,
  type SetMcpToolsRequest,
} from "@ai-office/shared";

import type { EventSourceLike } from "../event-stream.ts";

// An office with MCP Servers that is all made up: it answers the page's
// requests and sends its live stream, in the browser, with no server. The
// prototype (apps/web/prototypes/mcp-servers) and the page's tests use it;
// the app never does. Any password but "wrong" proves the Owner.

export interface FakeTool {
  readonly name: string;
  readonly description?: string;
  readonly readOnly?: boolean | null;
  readonly setting?: McpToolSetting;
  readonly review?: McpTool["review"];
  readonly previous?: McpTool["previous"];
  readonly suggestion?: McpToolSetting;
}

interface Kept {
  server: McpServer;
  tools: McpTool[];
  advanced: McpAdvanced;
}

const iso = (at: number = Date.now()): string => new Date(at).toISOString();
const minute = 60_000;

export const fakeAgent = (
  name: string,
  role: string,
  floorName: string,
  more: Partial<McpCaller> = {},
): McpCaller => ({
  kind: "agent",
  id: `${name}-${floorName}`.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-"),
  name,
  floorId: floorName.toLowerCase().replaceAll(" ", "-"),
  floorName,
  role,
  contractor: false,
  unable: /review/i.test(role)
    ? "a reviewer reads other Agents' work, so it is given no outside tools."
    : null,
  disabled: false,
  ...more,
});

export const fakeKey = (name: string): McpCaller => ({
  kind: "key",
  id: `key-${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`,
  name,
  floorId: null,
  floorName: null,
  role: null,
  contractor: false,
  unable: null,
  disabled: false,
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const refused = (status: number, error: string, message: string): Response =>
  json({ error, message }, status);

export type FakeMcpOffice = ReturnType<typeof createFakeMcpOffice>;

export function createFakeMcpOffice() {
  const servers: Kept[] = [];
  const callers: McpCaller[] = [];
  const calls: McpCall[] = [];
  const notices: Notice[] = [];
  const answers = new Map<string, (allowed: boolean) => void>();
  const streams = new Set<EventSourceLike>();
  /** What was asked of it, for tests: everything but reads. */
  const requests: { method: string; path: string; body: unknown }[] = [];
  let next = 1;
  const id = (what: string) => `${what}-${String(next++)}`;

  const tell = (message: McpLiveMessage) => {
    for (const stream of streams) {
      stream.onmessage?.(
        new MessageEvent("message", { data: JSON.stringify(message) }),
      );
    }
  };
  const changed = (serverId: string | null = null) => {
    tell({ type: "changed", serverId });
  };
  const kept = (serverId: string): Kept | undefined =>
    servers.find(({ server }) => server.id === serverId);
  const change = (serverId: string, to: Partial<McpServer>) => {
    const found = kept(serverId);
    if (found !== undefined) {
      found.server = { ...found.server, ...to };
      changed(serverId);
    }
  };
  /** Its counts and warnings, from its tools. */
  const count = (found: Kept) => {
    const { tools } = found;
    const of = (setting: McpToolSetting) =>
      tools.filter((tool) => tool.setting === setting).length;
    found.server = {
      ...found.server,
      toolCounts: {
        allow: of("allow"),
        ask: of("ask"),
        off: of("off"),
        review: tools.filter(({ review }) => review !== null).length,
      },
      toolTokens: tools
        .filter(({ setting }) => setting !== "off")
        .reduce(
          (sum, tool) =>
            sum +
            aboutToolTokens({ ...tool, description: tool.description ?? "" }),
          0,
        ),
      reads: tools.some(mcpToolReads),
      actsWithoutAsking: tools.some(mcpToolActs),
    };
  };
  const changeAccess = (
    serverId: string,
    callerKey: string,
    to: Partial<McpServer["access"][number]>,
  ) => {
    const found = kept(serverId);
    if (found !== undefined) {
      change(serverId, {
        access: found.server.access.map((given) =>
          mcpCallerKey(given.caller) === callerKey
            ? { ...given, ...to }
            : given,
        ),
      });
    }
  };

  const office = {
    servers,
    callers,
    calls,
    notices,
    requests,
    tell,

    addCallers(...added: McpCaller[]) {
      callers.push(...added);
      return added;
    },

    addServer(
      name: string,
      given: {
        readonly service?: string | null;
        readonly url?: string;
        readonly auth?: McpServer["auth"];
        readonly state?: McpServerState;
        readonly tools?: readonly FakeTool[];
        readonly access?: readonly McpCaller[];
      } = {},
    ): string {
      const serverId = id("server");
      const entry = mcpCatalogueEntry(given.service ?? null);
      const found: Kept = {
        advanced: noMcpAdvanced,
        server: {
          id: serverId,
          name,
          slug: mcpServerSlug(name),
          service: given.service ?? null,
          url:
            given.url ??
            (entry === undefined ? undefined : mcpCatalogueUrl(entry)) ??
            `https://${mcpServerSlug(name)}.example.com/mcp`,
          auth: given.auth ?? (entry?.signIn === "token" ? "token" : "oauth"),
          signedIn: true,
          clientId: entry?.signIn === "oauth_app" ? "example-client-id" : null,
          state: given.state ?? "working",
          stateSince: iso(Date.now() - 95 * minute),
          error: null,
          lastCheckedAt: iso(Date.now() - 2 * minute),
          latencyMs: 180 + ((servers.length * 137) % 700),
          callsPerMinute: defaultMcpCallsPerMinute,
          maxResultBytes: defaultMcpMaxResultBytes,
          toolCounts: { allow: 0, ask: 0, off: 0, review: 0 },
          toolTokens: 0,
          reads: false,
          actsWithoutAsking: false,
          access: (given.access ?? []).map(({ kind, id: callerId }) => ({
            caller: { kind, id: callerId },
            since: iso(Date.now() - 24 * 60 * minute),
            calls: 0,
            lastCallAt: null,
            fault: null,
            waitingNoticeId: null,
          })),
          createdAt: iso(Date.now() - 48 * 60 * minute),
        },
        tools: (given.tools ?? []).map((tool) => ({
          name: tool.name,
          title: null,
          description: tool.description ?? null,
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
          },
          readOnly: tool.readOnly ?? null,
          setting: tool.setting ?? "off",
          suggestion:
            tool.suggestion ?? suggestedMcpSetting(tool.readOnly ?? null),
          review: tool.review ?? null,
          previous: tool.previous ?? null,
          version: "1",
        })),
      };
      count(found);
      servers.push(found);
      return serverId;
    },

    /** Puts a server in a state, with an error where it has one. */
    setState(
      serverId: string,
      state: McpServerState,
      error?: { readonly kind: McpErrorKind; readonly details?: string },
    ) {
      change(serverId, {
        state,
        stateSince: iso(Date.now() - (error === undefined ? 0 : 4 * minute)),
        signedIn: state !== "sign_in_needed",
        latencyMs: state === "slow" ? 6400 : 240,
        lastCheckedAt: iso(),
        error:
          error === undefined
            ? null
            : {
                kind: error.kind,
                details: error.details ?? null,
                since: iso(Date.now() - 4 * minute),
              },
      });
    },

    /**
     * Plays a call: its pulse goes out, then it works, breaks at a place,
     * or waits for the Owner first.
     */
    async call(
      caller: McpCaller,
      serverId: string,
      given: {
        readonly tool?: string;
        readonly place?: McpFaultPlace;
        readonly errorKind?: McpErrorKind;
        readonly refusal?: McpRefusal;
        readonly ask?: boolean;
        readonly inputs?: unknown;
        readonly ms?: number;
      } = {},
    ): Promise<void> {
      const found = kept(serverId);
      const access = found?.server.access.find(
        (each) => mcpCallerKey(each.caller) === mcpCallerKey(caller),
      );
      if (found === undefined || access === undefined) {
        return;
      }
      const key = mcpCallerKey(caller);
      const callId = id("call");
      const ref = { kind: caller.kind, id: caller.id };
      const tool = given.tool ?? found.tools[0]?.name ?? "search";
      const at = Date.now();
      const record: McpCall = {
        id: callId,
        serverId,
        serverName: found.server.name,
        caller: ref,
        callerName: caller.name,
        tool,
        outcome: "ok",
        place: null,
        errorKind: null,
        refusal: null,
        inputs: JSON.stringify(given.inputs ?? { text: "launch" }),
        answer: null,
        answeredAt: null,
        answeredBy: null,
        noticeId: null,
        startedAt: iso(at),
        durationMs: null,
      };
      calls.unshift(record);
      tell({
        type: "call",
        phase: "started",
        callId,
        serverId,
        caller: ref,
        outcome: null,
        place: null,
      });
      let refusal = given.refusal ?? null;
      if (given.ask === true) {
        const noticeId = id("notice");
        const { floorId } = caller;
        notices.unshift({
          id: noticeId,
          kind: "action",
          title: `${caller.name} wants to use ${tool} with ${found.server.name}`,
          floorId,
          agentId: caller.kind === "agent" ? caller.id : null,
          issue: null,
          pullRequest: null,
          ciRunUrl: null,
          links: [],
          positions: [],
          details: JSON.stringify(given.inputs ?? { text: "launch" }, null, 2),
          actions: [
            { id: "mcp_allow_once", label: "Allow once" },
            { id: "mcp_refuse", label: "Refuse" },
          ],
          createdAt: iso(),
          dismissedAt: null,
          actedAt: null,
          actedOn: null,
        });
        Object.assign(record, { outcome: "waiting", noticeId });
        changeAccess(serverId, key, { waitingNoticeId: noticeId });
        const allowed = await new Promise<boolean>((resolve) => {
          answers.set(noticeId, resolve);
        });
        changeAccess(serverId, key, { waitingNoticeId: null });
        Object.assign(record, {
          answer: allowed ? "allowed" : "refused",
          answeredAt: iso(),
          answeredBy: "First password",
        });
        refusal = allowed ? null : "owner_refused";
      } else {
        await new Promise((resolve) => setTimeout(resolve, given.ms ?? 1100));
      }
      const place = given.place ?? null;
      const outcome =
        refusal === "owner_refused" || refusal === "too_many_calls"
          ? "refused"
          : place === null
            ? "ok"
            : "failed";
      Object.assign(record, {
        outcome,
        place,
        refusal,
        errorKind: place === null || refusal !== null ? null : given.errorKind,
        durationMs: Math.max(1, Date.now() - at),
      });
      tell({
        type: "call",
        phase: "finished",
        callId,
        serverId,
        caller: ref,
        outcome,
        place,
      });
      changeAccess(serverId, key, {
        calls: calls.filter(
          (each) =>
            each.serverId === serverId && mcpCallerKey(each.caller) === key,
        ).length,
        lastCallAt: iso(at),
        fault:
          place === null
            ? null
            : {
                place,
                errorKind: refusal === null ? (given.errorKind ?? null) : null,
                refusal,
                tool,
                at: iso(),
                until: null,
              },
      });
      if (place === null && refusal === null) {
        // One that works mends the server's own line for everyone.
        const now = kept(serverId);
        if (now !== undefined) {
          change(serverId, {
            access: now.server.access.map((each) =>
              each.fault?.place === "server" ? { ...each, fault: null } : each,
            ),
          });
        }
      }
    },

    overview: (): McpOverview => ({
      servers: servers
        .map(({ server }) => server)
        .toSorted((a, b) => a.name.localeCompare(b.name)),
      callers,
      given: callers.flatMap(({ kind, id: callerId }) => {
        const caller = { kind, id: callerId };
        const allowed = servers.filter(({ server }) =>
          server.access.some(
            (given) => mcpCallerKey(given.caller) === mcpCallerKey(caller),
          ),
        );
        const tokens = allowed.reduce(
          (sum, { server }) => sum + server.toolTokens,
          0,
        );
        return allowed.length === 0
          ? []
          : [
              {
                caller,
                tools: allowed.reduce(
                  (sum, { server }) =>
                    sum + server.toolCounts.allow + server.toolCounts.ask,
                  0,
                ),
                tokens,
                given: toolsGiven(tokens),
              },
            ];
      }),
      callbackUrl: "https://office.example/mcp-servers/callback",
    }),

    /** The live stream, and an event stream that says nothing. */
    openStream(url: string): EventSourceLike {
      const stream: EventSourceLike = {
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        close: () => {
          streams.delete(stream);
        },
      };
      if (url.includes("/api/mcp-servers/live")) {
        streams.add(stream);
      }
      setTimeout(() => stream.onopen?.(new Event("open")), 0);
      return stream;
    },

    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "https://office.example",
      );
      const method = init?.method ?? "GET";
      const body = (
        typeof init?.body === "string" ? JSON.parse(init.body) : {}
      ) as Record<string, unknown>;
      if (method !== "GET") {
        requests.push({ method, path: url.pathname, body });
      }
      return Promise.resolve(answer(method, url, body));
    },
  };

  const proved = (body: Record<string, unknown>): Response | undefined =>
    body["currentPassword"] === undefined
      ? refused(403, "proof_required", "This change needs your password.")
      : body["currentPassword"] === "wrong"
        ? refused(422, "wrong_password", "That is not your current password.")
        : undefined;

  const detailOf = (found: Kept) => ({
    ...found,
    advanced: shownMcpAdvanced(found.advanced),
  });
  const answer = (
    method: string,
    url: URL,
    body: Record<string, unknown>,
  ): Response => {
    const path = url.pathname;
    if (path === "/api/session") {
      return json({
        csrfToken: "csrf",
        expiresAt: iso(Date.now() + 24 * 60 * minute),
        gatewayKeyId: null,
        passwordId: null,
        allowedInternalHosts: [],
      });
    }
    if (path === "/api/totp") {
      return json({ enabled: false, recoveryCodesLeft: 0 });
    }
    if (path === "/health") {
      return json({ status: "ok", database: "up" });
    }
    if (path === "/api/notices") {
      return json({
        notices: notices.filter(({ actedAt }) => actedAt === null),
      });
    }
    if (path === "/api/floors") {
      return json({ floors: [] });
    }
    const acting = /^\/api\/notices\/([^/]+)\/(act|dismiss)$/.exec(path);
    if (acting !== null) {
      const at = notices.findIndex((each) => each.id === acting[1]);
      const notice = notices[at];
      if (notice === undefined) {
        return refused(404, "notice_not_found", "There is no such Notice.");
      }
      const done = {
        ...notice,
        actedAt: iso(),
        actedOn: String(body["action"]),
      };
      notices.splice(at, 1, done);
      answers.get(notice.id)?.(body["action"] === "mcp_allow_once");
      return json(done);
    }
    if (path === "/api/mcp-servers" && method === "GET") {
      return json(office.overview());
    }
    if (path === "/api/mcp-servers" && method === "POST") {
      const no = proved(body);
      if (no !== undefined) {
        return no;
      }
      const request = body as unknown as AddMcpServerRequest;
      if (
        servers.some(
          ({ server }) =>
            server.name.toLowerCase() === request.name.toLowerCase(),
        )
      ) {
        return refused(
          409,
          "mcp_server_name_taken",
          `There is already an MCP Server called ${request.name}.`,
        );
      }
      const added = office.addServer(request.name, {
        service: request.service ?? null,
        url: request.url,
        auth: request.auth.kind,
        tools: [
          {
            name: "search_messages",
            description: "Searches messages and files.",
            readOnly: true,
          },
          {
            name: "send_message",
            description: "Sends a message to a channel or person.",
            readOnly: false,
          },
        ],
      });
      changed(added);
      return json({ server: kept(added)?.server, signInUrl: null }, 201);
    }
    if (path === "/api/mcp-servers/access" && method === "PUT") {
      const { changes } = body as unknown as SetMcpAccessRequest;
      const no = changes.some(({ allowed }) => allowed)
        ? proved(body)
        : undefined;
      if (no !== undefined) {
        return no;
      }
      for (const { serverId, caller, allowed } of changes) {
        const access = (kept(serverId)?.server.access ?? []).filter(
          (each) => mcpCallerKey(each.caller) !== mcpCallerKey(caller),
        );
        change(serverId, {
          access: allowed
            ? [
                ...access,
                {
                  caller,
                  since: iso(),
                  calls: 0,
                  lastCallAt: null,
                  fault: null,
                  waitingNoticeId: null,
                },
              ]
            : access,
        });
      }
      return json(office.overview());
    }
    const [, serverId = "", rest] =
      /^\/api\/mcp-servers\/([^/]+)(?:\/([a-z-]+))?$/.exec(path) ?? [];
    const found = kept(decodeURIComponent(serverId));
    if (found === undefined) {
      return refused(404, "not_found", "There is no such thing here.");
    }
    if (rest === "calls") {
      const caller = url.searchParams.get("id");
      return json({
        calls: calls.filter(
          (call) =>
            call.serverId === found.server.id &&
            (caller === null || call.caller.id === caller),
        ),
      });
    }
    if (rest === "test") {
      office.setState(found.server.id, "working");
      return json(found.server);
    }
    if (rest === "sign-in") {
      const no = proved(body);
      if (no !== undefined) {
        return no;
      }
      return json({ url: "https://service.example/sign-in" });
    }
    if (rest === "tools") {
      const { tools } = body as unknown as SetMcpToolsRequest;
      const loosens = tools.some(({ name, setting }) => {
        const tool = found.tools.find((each) => each.name === name);
        return tool !== undefined && loosensMcpTool(tool.setting, setting);
      });
      const no = loosens ? proved(body) : undefined;
      if (no !== undefined) {
        return no;
      }
      found.tools = found.tools.map((tool) => {
        const to = tools.find(({ name }) => name === tool.name);
        return to === undefined
          ? tool
          : { ...tool, setting: to.setting, review: null, previous: null };
      });
      count(found);
      changed(found.server.id);
      return json(detailOf(found));
    }
    if (method === "DELETE") {
      servers.splice(servers.indexOf(found), 1);
      changed();
      return json({
        signIn:
          found.server.auth === "none"
            ? "none"
            : found.server.auth === "token"
              ? "withdraw_there"
              : "withdrawn",
      });
    }
    if (method === "PATCH") {
      const { paused, name, callsPerMinute, maxResultBytes, token, advanced } =
        body as {
          advanced?: McpAdvancedInput;
          paused?: boolean;
          name?: string;
          callsPerMinute?: number;
          maxResultBytes?: number;
          token?: string;
        };
      const { server } = found;
      const loosens =
        token !== undefined ||
        advanced !== undefined ||
        (paused === false && server.state === "paused") ||
        (callsPerMinute ?? 0) > server.callsPerMinute ||
        (maxResultBytes ?? 0) > server.maxResultBytes;
      const no = loosens ? proved(body) : undefined;
      if (no !== undefined) {
        return no;
      }
      if (advanced !== undefined) {
        const merged = mergedMcpAdvanced(advanced, found.advanced, () =>
          id("row"),
        );
        if ("missing" in merged) {
          return refused(
            422,
            "mcp_advanced_invalid",
            `Give ${merged.missing} a value: none is saved for it.`,
          );
        }
        found.advanced = merged.advanced;
      }
      change(found.server.id, {
        ...(name === undefined ? {} : { name, slug: mcpServerSlug(name) }),
        ...(callsPerMinute === undefined ? {} : { callsPerMinute }),
        ...(maxResultBytes === undefined ? {} : { maxResultBytes }),
      });
      if (paused !== undefined || token !== undefined) {
        office.setState(
          found.server.id,
          paused === true ? "paused" : "working",
        );
      }
      return json(kept(found.server.id)?.server);
    }
    return json(detailOf(found));
  };
  return office;
}
