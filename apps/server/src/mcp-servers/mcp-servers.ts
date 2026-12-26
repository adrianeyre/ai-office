import { currentChangedBy, type EventBus } from "@ai-office/events";
import {
  createMcpCalls,
  createMcpClient,
  createMcpConnections,
  createMcpServers,
  type GatewayKeys,
  type McpCalls,
  type McpCallsOptions,
  type McpServers,
  type McpServerStore,
} from "@ai-office/gateway";
import {
  NoticeError,
  NoticeOutdatedError,
  type Notices,
  type OfficeStores,
} from "@ai-office/orchestrator";
import {
  aiProviderAgentTools,
  managerRole,
  mcpCallerKey,
  mcpCatalogueEntry,
  noticeErrorCodes,
  sandboxStages,
  visibleText,
  type AgentTool,
  type McpCaller,
  type McpCallerRef,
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
  /** Whether an Agent may use any MCP Server now (FR-294). */
  serves(agentId: string): Promise<boolean>;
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

  /** Every Agent, by Floor with its Manager first, then the Owner's keys. */
  const callers = async (): Promise<McpCaller[]> => {
    const [floors, keys, roles] = await Promise.all([
      stores.floors.list(),
      options.gatewayKeys.list(),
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
          .map((agent): McpCaller => ({
            kind: "agent",
            id: agent.id,
            name: agent.name,
            floorId: floor.id,
            floorName: floor.name,
            role: roleName(agent.role),
            contractor: agent.contractor !== null,
            unable: mcpUnable(agent),
            disabled: !agent.enabled,
          }));
      }),
    );
    return [
      ...teams.flat(),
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
  const servers = createMcpServers({
    store,
    connections,
    client,
    events,
    callers,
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
      async isOpen(id) {
        try {
          const { dismissedAt, actedAt } = await notices.get(id);
          return dismissedAt === null && actedAt === null;
        } catch (error) {
          if (error instanceof NoticeError) {
            return false;
          }
          throw error;
        }
      },
    },
    scopesFor: (service) => mcpCatalogueEntry(service)?.scopes,
    ...(options.checkIntervalMs === undefined
      ? {}
      : { checkIntervalMs: options.checkIntervalMs }),
    ...shared,
  });
  const calls = createMcpCalls({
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
      return (
        caller?.unable === null &&
        all.some(({ id, paused }) => !paused && allowed.includes(id))
      );
    },
    async start() {
      await calls.recover().catch((error: unknown) => {
        onError(error, "Calls waiting for the Owner were not closed.");
      });
      return servers.start();
    },
  };
}
