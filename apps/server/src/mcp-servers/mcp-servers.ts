import { currentChangedBy, type EventBus } from "@ai-office/events";
import {
  createMcpAccessRequests,
  createMcpCalls,
  createMcpClient,
  createMcpConnections,
  createMcpServers,
  createMcpToolSearch,
  withAccessRequests,
  type GatewayKeys,
  type McpAccessQuestion,
  type McpAskingAgent,
  type McpCalls,
  type McpCallsOptions,
  type McpServers,
  type McpServerStore,
  type McpToolSearcher,
} from "@ai-office/gateway";
import {
  NoticeError,
  NoticeOutdatedError,
  type DefaultModels,
  modelOf,
  toolSearchOf,
  type Notices,
  type OfficeStores,
} from "@ai-office/orchestrator";
import {
  aiProviderAgentTools,
  managerRole,
  mcpAccessActions,
  mcpCallerKey,
  mcpCatalogueEntry,
  mcpRiskOf,
  noticeErrorCodes,
  sandboxStages,
  visibleText,
  type AgentTool,
  type McpCaller,
  type McpCallerRef,
  type McpServer,
  type Redactor,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";

// MCP Servers (MCP Servers PRD; ADR 0027), as the server runs them: the
// Gateway's own parts, joined to the Office's. Its Agents and the Owner's
// API keys are the callers; the Notice Board is where the Owner is asked
// about a call (FR-295) and told of a server that needs them (FR-302).

const allowOnce = "mcp_allow_once";
const refuse = "mcp_refuse";
const openPage = "mcp_open";

export interface OfficeMcpOptions {
  readonly store: McpServerStore;
  readonly encryptor: Encryptor;
  readonly events: EventBus;
  readonly notices: Notices;
  readonly stores: Pick<OfficeStores, "floors" | "agents" | "roles">;
  readonly gatewayKeys: Pick<GatewayKeys, "list">;
  /** The Gateway's guarded `fetch`, held to ADR 0007. */
  readonly fetch: typeof fetch;
  /** Where AI Office is reached (PUBLIC_URL). */
  readonly publicUrl: string;
  readonly screen?: McpCallsOptions["screen"];
  /**
   * Whether Agents look tools up when there are many (Tool search PRD,
   * FR-774), and in how large a context window; without it, none does.
   */
  readonly toolSearch?: {
    readonly on: () => Promise<boolean>;
    /** The Agents as they work now: each with its AI Provider and Model. */
    readonly agents: Pick<OfficeStores["agents"], "list">;
    readonly defaultModels: () => Promise<DefaultModels>;
    readonly contextWindow: (
      aiProvider: string,
      model: string,
    ) => Promise<number | null>;
  };
  readonly redactor?: Redactor;
  readonly version?: string;
  readonly now?: () => Date;
  readonly askTimeoutMs?: number;
  readonly checkIntervalMs?: number;
  readonly onError?: (error: unknown, message: string) => void;
}

export interface OfficeMcp {
  readonly servers: McpServers;
  readonly calls: McpCalls;
  /**
   * What an Agent is given the Gateway's MCP address for (FR-294): to `use`
   * a server it is allowed, or only to `ask` its Manager for one; null when
   * it can do neither, as while there is no server.
   */
  serves(agentId: string): Promise<"use" | "ask" | null>;
  /**
   * Whether an Agent's session starting now is to look its tools up with
   * its agent tool's own search (Tool search PRD, FR-767, FR-768).
   */
  looksUp(agentId: string): Promise<boolean>;
  /**
   * Refuses the calls a stop left waiting (FR-295), then checks the servers
   * regularly, until the function it gives is called.
   */
  start(): Promise<() => void>;
}

/** `text` on one line, short enough for a Notice's title. */
const short = (text: string, length: number): string => {
  const line = visibleText(text).replaceAll(/\s+/g, " ").trim();
  return line.length <= length ? line : `${line.slice(0, length - 1)}…`;
};

/**
 * FR-291's warning, as it would be once an Agent may use one more server:
 * what the Owner should know before they accept.
 */
function riskAfter(
  servers: readonly McpServer[],
  { agent, server }: McpAccessQuestion,
): string | undefined {
  const caller = { kind: agent.kind, id: agent.id };
  const risk = mcpRiskOf(
    servers.map((each) =>
      each.id === server.id
        ? {
            ...each,
            access: [
              {
                caller,
                since: each.createdAt,
                calls: 0,
                lastCallAt: null,
                fault: null,
                waitingNoticeId: null,
              },
            ],
          }
        : each,
    ),
    caller,
  );
  return risk === undefined
    ? undefined
    : `Take care: ${agent.name} could then read outside content (${risk.reads.join(", ")}) and also change things without asking you (${risk.acts.join(", ")}). A message or page it reads could try to make it act.`;
}

/** Why an Agent cannot use tools (FR-284); null when it can. */
export function mcpUnable(agent: {
  readonly role: string;
  readonly stage: string | null;
  readonly aiProvider: string;
}): string | null {
  if (agent.role === managerRole) {
    const tool = (aiProviderAgentTools as Partial<Record<string, AgentTool>>)[
      agent.aiProvider
    ];
    return tool === "opencode"
      ? "A Manager uses tools in its chat only on Claude or ChatGPT."
      : null;
  }
  return sandboxStages.some((stage) => stage === agent.stage)
    ? null
    : "A reviewer works without a sandbox, so it has no tools. Its verdict rests on the code.";
}

export function createOfficeMcp(options: OfficeMcpOptions): OfficeMcp {
  const { store, events, notices, stores } = options;
  const onError = options.onError ?? (() => undefined);
  const shared = {
    onError,
    ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
    ...(options.now === undefined ? {} : { now: options.now }),
  };
  const { redactor } = options;

  /** Every Agent, by Floor with its Manager first. */
  const agents = async (): Promise<McpAskingAgent[]> => {
    const [floors, roles] = await Promise.all([
      stores.floors.list(),
      stores.roles.list(),
    ]);
    const teams = await Promise.all(
      floors.map(async (floor) => {
        const [team, oneOffs] = await Promise.all([
          stores.agents.list(floor.id),
          stores.roles.oneOffs(floor.id),
        ]);
        const roleName = (id: string) =>
          id === managerRole
            ? "Manager"
            : ([...roles, ...oneOffs].find((role) => role.id === id)?.name ??
              id);
        return team
          .toSorted(
            (a, b) =>
              Number(b.role === managerRole) - Number(a.role === managerRole),
          )
          .map((agent): McpAskingAgent => ({
            manages: agent.role === managerRole,
            agent: {
              kind: "agent",
              id: agent.id,
              name: agent.name,
              floorId: floor.id,
              floorName: floor.name,
              role: roleName(agent.role),
              contractor: agent.contractor !== null,
              unable: mcpUnable(agent),
              disabled: !agent.enabled,
            },
          }));
      }),
    );
    return teams.flat();
  };
  /** Every Agent, then the Owner's keys. */
  const callers = async (): Promise<McpCaller[]> => {
    const [known, keys] = await Promise.all([
      agents(),
      options.gatewayKeys.list(),
    ]);
    return [
      ...known.map(({ agent }) => agent),
      ...keys
        .filter(({ kind, revokedAt }) => kind === "owner_tool" && !revokedAt)
        .map((key): McpCaller => ({
          kind: "key",
          id: key.id,
          name: key.name,
          floorId: null,
          floorName: null,
          role: null,
          contractor: false,
          unable: null,
          disabled: key.enabled === false,
        })),
    ];
  };

  /** How each caller's tools may be looked up, read once for them all. */
  const searchers = async (): Promise<
    (caller: McpCallerRef) => McpToolSearcher | undefined
  > => {
    const { toolSearch } = options;
    const [keys, on, floors] = await Promise.all([
      options.gatewayKeys.list(),
      toolSearch?.on() ?? false,
      toolSearch === undefined ? [] : stores.floors.list(),
    ]);
    const known = new Map<string, McpToolSearcher>(
      keys.map(({ id, lookUpTools }) => [
        mcpCallerKey({ kind: "key", id }),
        // Its client's Model is not known until it calls one.
        { search: "gateway", on: lookUpTools === true },
      ]),
    );
    if (toolSearch !== undefined) {
      const [defaults, ...teams] = await Promise.all([
        toolSearch.defaultModels(),
        ...floors.map(({ id }) => toolSearch.agents.list(id)),
      ]);
      await Promise.all(
        teams.flat().map(async (agent) => {
          const { id, aiProvider } = agent;
          const model = modelOf(agent, defaults) ?? "";
          known.set(mcpCallerKey({ kind: "agent", id }), {
            search: toolSearchOf(aiProvider, model),
            on,
            contextWindow:
              (await toolSearch.contextWindow(aiProvider, model)) ?? undefined,
          });
        }),
      );
    }
    return (caller) => known.get(mcpCallerKey(caller));
  };

  /** Takes a Notice off the board; one already gone is gone. */
  const close = async (id: string): Promise<void> => {
    try {
      await notices.dismiss(id);
    } catch (error) {
      if (!(error instanceof NoticeError)) {
        throw error;
      }
    }
  };

  const client = createMcpClient({
    fetch: options.fetch,
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  const connections = createMcpConnections({
    store,
    client,
    encryptor: options.encryptor,
    fetch: options.fetch,
    publicUrl: options.publicUrl,
    ...(redactor === undefined
      ? {}
      : {
          onSecret: (secret: string) => {
            redactor.register(secret);
          },
          onSecretGone: (secret: string) => {
            redactor.unregister(secret);
          },
        }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const isOpen = async (id: string): Promise<boolean> => {
    try {
      const { dismissedAt, actedAt } = await notices.get(id);
      return dismissedAt === null && actedAt === null;
    } catch (error) {
      if (error instanceof NoticeError) {
        return false;
      }
      throw error;
    }
  };
  const servers = createMcpServers({
    store,
    connections,
    client,
    events,
    callers,
    searchers,
    notices: {
      async raise({ title, action, href }) {
        const notice = await notices.raise({
          kind: "action",
          title: short(title, 200),
          actions: [{ id: openPage, label: action, href }],
        });
        return notice.id;
      },
      close,
      isOpen,
    },
    scopesFor: (service) => mcpCatalogueEntry(service)?.scopes,
    ...(options.checkIntervalMs === undefined
      ? {}
      : { checkIntervalMs: options.checkIntervalMs }),
    ...shared,
  });
  // An Agent asks its Floor's Manager, who asks the Owner (§6.8).
  const requests = createMcpAccessRequests({
    store,
    servers,
    agents,
    notices: {
      async ask(question) {
        const { agent, manager, server, reason } = question;
        const risk = riskAfter((await servers.overview()).servers, question);
        const own = agent.id === manager.id;
        const notice = await notices.raise({
          kind: "action",
          title: `${short(manager.name, 50)} asks: may ${own ? "I" : short(agent.name, 50)} use ${short(server.name, 60)}?`,
          ...(agent.floorId === null ? {} : { floorId: agent.floorId }),
          agentId: agent.id,
          details: [
            `Why ${agent.name}, ${agent.role ?? "an Agent"}, needs it:`,
            reason,
            ...(risk === undefined ? [] : [risk]),
          ].join("\n\n"),
          actions: [
            { id: mcpAccessActions.accept, label: "Accept", needsProof: true },
            { id: mcpAccessActions.decline, label: "Decline" },
          ],
        });
        return notice.id;
      },
      close,
      isOpen,
    },
    ...(redactor === undefined ? {} : { redactor }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const serverCalls = createMcpCalls({
    store,
    servers,
    connections,
    events,
    asks: {
      async ask({ caller, server, tool, inputs }) {
        const notice = await notices.raise({
          kind: "action",
          title: `${short(caller.name, 60)} wants to use ${short(tool, 60)} with ${short(server, 60)}`,
          ...(caller.floorId === null ? {} : { floorId: caller.floorId }),
          ...(caller.ref.kind === "agent" ? { agentId: caller.ref.id } : {}),
          details: inputs,
          actions: [
            { id: allowOnce, label: "Allow once" },
            { id: refuse, label: "Refuse" },
          ],
        });
        return notice.id;
      },
      close,
    },
    ...(options.screen === undefined ? {} : { screen: options.screen }),
    ...(options.askTimeoutMs === undefined
      ? {}
      : { askTimeoutMs: options.askTimeoutMs }),
    ...shared,
  });

  // For a caller whose agent tool has no search of its own, the Gateway's.
  const toolSearch = createMcpToolSearch({
    calls: serverCalls,
    searcher: async (caller) => (await searchers())(caller),
  });
  const calls = withAccessRequests(toolSearch.calls, requests);

  /** Who is answering, as a call's record keeps it. */
  const whoOf = (
    by: Awaited<ReturnType<ReturnType<typeof currentChangedBy>>>,
  ) =>
    by.kind === "password"
      ? by.name
      : by.kind === "api_key"
        ? `API key ${by.name}`
        : null;
  const answer = (
    id: string,
    given: "allowed" | "refused",
    by: string | null,
  ) => {
    if (!calls.answer(id, given, by)) {
      throw new NoticeOutdatedError(
        "the call is no longer waiting, so nothing was run.",
      );
    }
  };
  notices.registerAction(allowOnce, async (notice) => {
    const by = await currentChangedBy()();
    if (by.kind !== "password") {
      // An API key could otherwise allow its own calls (FR-290).
      throw new NoticeError(
        noticeErrorCodes.actionFailed,
        "a session begun with an API key cannot allow a call. Sign in with your password.",
      );
    }
    answer(notice.id, "allowed", whoOf(by));
  });
  notices.registerAction(
    refuse,
    async (notice) => {
      answer(notice.id, "refused", whoOf(await currentChangedBy()()));
    },
    {
      // Dismissed is not allowed: the caller is told at once.
      onDismiss: async (notice) => {
        calls.answer(notice.id, "refused", whoOf(await currentChangedBy()()));
      },
    },
  );
  notices.registerAction(mcpAccessActions.accept, async (notice) => {
    const by = await currentChangedBy()();
    if (by.kind !== "password") {
      // The Notice Board asked for a proof, which no API key can give; this
      // holds whatever way the action is taken (FR-290).
      throw new NoticeError(
        noticeErrorCodes.actionFailed,
        "a session begun with an API key cannot give access. Sign in with your password.",
      );
    }
    const { outdated } = await requests.answer(notice.id, "allowed", whoOf(by));
    if (outdated !== null) {
      throw new NoticeOutdatedError(outdated);
    }
  });
  notices.registerAction(
    mcpAccessActions.decline,
    async (notice) => {
      const by = whoOf(await currentChangedBy()());
      const { outdated } = await requests.answer(notice.id, "refused", by);
      if (outdated !== null) {
        throw new NoticeOutdatedError(outdated);
      }
    },
    {
      // Dismissed is declined, too: nothing is given.
      onDismiss: async (notice) => {
        const by = whoOf(await currentChangedBy()());
        await requests.answer(notice.id, "refused", by);
      },
    },
  );
  events.subscribe(
    ({ event }) => {
      if (event.type === "agent.removed") {
        requests.forgetAgent(event.agentId).catch((error: unknown) => {
          onError(error, "A removed Agent's requests were not withdrawn.");
        });
      }
    },
    { types: ["agent.removed"] },
  );
  // Done on the page: the Notice closes itself once it is.
  notices.registerAction(openPage, () => Promise.resolve());

  // The page shows Agents, Floors and API keys too.
  events.subscribe(
    ({ event }) => {
      if (event.type !== "config.changed" || event.scope !== "mcp") {
        servers.tell({ type: "changed", serverId: null });
      }
    },
    {
      types: [
        "agent.created",
        "agent.removed",
        "floor.created",
        "floor.archived",
        "floor.renamed",
        "config.changed",
      ],
    },
  );

  return {
    servers,
    calls,
    async serves(agentId) {
      const ref: McpCallerRef = { kind: "agent", id: agentId };
      const [allowed, all, caller] = await Promise.all([
        store.serversOf(ref),
        store.list(),
        callers().then((known) =>
          known.find((each) => mcpCallerKey(each) === mcpCallerKey(ref)),
        ),
      ]);
      const open = all.filter(({ paused }) => !paused);
      return caller?.unable !== null || open.length === 0
        ? null
        : open.some(({ id }) => allowed.includes(id))
          ? "use"
          : "ask";
    },
    async looksUp(agentId) {
      const ref: McpCallerRef = { kind: "agent", id: agentId };
      const [searcherOf, { given }] = await Promise.all([
        searchers(),
        toolSearch.given(ref),
      ]);
      return searcherOf(ref)?.search === "own" && given === "looked_up";
    },
    async start() {
      await calls.recover().catch((error: unknown) => {
        onError(error, "Calls waiting for the Owner were not closed.");
      });
      await requests.recover().catch((error: unknown) => {
        onError(error, "Requests for access were not looked over.");
      });
      return servers.start();
    },
  };
}
