import { createHash, randomUUID } from "node:crypto";

import {
  configChanged,
  hiddenChange,
  settingChange,
  type ConfigChange,
  type EventBus,
} from "@ai-office/events";
import {
  createRedactor,
  loosensMcpTool,
  mcpCallerKey,
  mcpCheckIntervalMs,
  mcpErrorWords,
  mcpFaultShownMs,
  mcpCatalogueCovers,
  mcpCatalogueEntry,
  mcpServerErrorCodes,
  mcpServerSlug,
  mcpSlowMs,
  mcpToolActs,
  mcpToolReads,
  mergedMcpAdvanced,
  noMcpAdvanced,
  shownMcpAdvanced,
  suggestedMcpSetting,
  defaultMcpCallsPerMinute,
  defaultMcpMaxResultBytes,
  type AddMcpServerRequest,
  type ConfigurationMcpServer,
  type McpAccess,
  type McpAdvanced,
  type McpAdvancedInput,
  type McpAuthKind,
  type McpCall,
  type McpCaller,
  type McpCallerRef,
  type McpCallbackRequest,
  type McpErrorKind,
  type McpLiveMessage,
  type McpOverview,
  type McpServer,
  type McpServerDetail,
  type McpServerRemoved,
  type McpTool,
  type McpToolDefinition,
  type McpToolSetting,
  type Redactor,
  type SetMcpAccessRequest,
  type SetMcpToolsRequest,
  type UpdateMcpServerRequest,
} from "@ai-office/shared";

import type { McpClient, McpListedTool } from "./client.ts";
import {
  McpServerError,
  type McpConnections,
  type McpOwnClient,
} from "./connections.ts";
import { McpError, fetchError, shownDetails } from "./errors.ts";
import { offeredOnce, usableToolTokens } from "./offered.ts";
import type {
  McpCallRecord,
  McpCallSummary,
  McpServerChanges,
  McpServerRecord,
  McpServerStore,
  McpToolRecord,
} from "./store.ts";
import { givenTo, type McpToolSearcher } from "./tool-search.ts";

// MCP Servers (MCP Servers PRD; ADR 0027): the servers the Owner added,
// their tools' settings, who may use them, and whether each works. What a
// caller may do with them is `./calls.ts`; here is what the Owner does, and
// what AI Office finds out: a list of its tools every five minutes, and
// how each real call went.

/** Where the Owner is told a server or its tools need them (FR-289, FR-302). */
export interface McpNotices {
  /** Raises an action Notice that leads to the page; its id. */
  raise(notice: {
    readonly title: string;
    /** What its button says, and the page it opens. */
    readonly action: string;
    readonly href: string;
  }): Promise<string>;
  /** Takes a Notice off the Notice Board, if it is still there. */
  close(id: string): Promise<void>;
  /** Whether it is still there. */
  isOpen(id: string): Promise<boolean>;
}

export interface McpServers {
  /** Everything the map and the table show. */
  overview(): Promise<McpOverview>;
  detail(id: string): Promise<McpServerDetail>;
  calls(id: string, caller?: McpCallerRef): Promise<McpCall[]>;
  /** Adds a server, once it answers, or once there is a way to sign in. */
  add(
    request: Omit<AddMcpServerRequest, "currentPassword" | "code">,
  ): Promise<{ readonly server: McpServer; readonly signInUrl: string | null }>;
  /**
   * Changes a server's name, limits, token, Advanced Configuration, or
   * whether it is paused.
   */
  update(
    id: string,
    changes: Omit<UpdateMcpServerRequest, "currentPassword" | "code">,
    options?: { readonly proved: boolean },
  ): Promise<McpServer>;
  /**
   * Whether these changes let callers do more, or AI Office sign in as
   * another, which needs the Owner's proof: `update` refuses them without.
   */
  needsProof(
    id: string,
    changes: Omit<UpdateMcpServerRequest, "currentPassword" | "code">,
  ): Promise<boolean>;
  remove(id: string): Promise<McpServerRemoved>;
  /** Begins signing in again: where the Owner's browser goes. */
  signIn(id: string, own: McpOwnClient): Promise<string>;
  /** Finishes a sign-in, and checks the server. */
  completeSignIn(
    request: McpCallbackRequest,
  ): Promise<{ readonly serverId: string; readonly name: string }>;
  /** Checks a server now, as Test now does. */
  test(id: string): Promise<McpServer>;
  /** Whether these settings loosen any tool, which needs the Owner's proof. */
  loosens(id: string, tools: SetMcpToolsRequest["tools"]): Promise<boolean>;
  /** Sets tools' settings; refuses to loosen one unless `proved`. */
  setTools(
    id: string,
    tools: SetMcpToolsRequest["tools"],
    options: { readonly proved: boolean },
  ): Promise<McpServerDetail>;
  /**
   * Gives and takes away access. All of it is checked first, so a change
   * that cannot be made leaves the others unmade too.
   */
  setAccess(changes: SetMcpAccessRequest["changes"]): Promise<void>;
  /** The caller as it is now; undefined when there is none such. */
  caller(ref: McpCallerRef): Promise<McpCaller | undefined>;
  /** Told how a real call to a server went (FR-300). */
  answered(
    used: McpServerRecord,
    outcome:
      | { readonly ok: true; readonly latencyMs: number }
      | { readonly ok: false; readonly error: McpError },
  ): Promise<void>;
  /** Checks every server that is due one; the regular check calls it. */
  checkDue(): Promise<void>;
  /** Starts the regular check; stops it when the function is called. */
  start(): () => void;
  /** Follows what the page shows, live (FR-304). */
  watch(listener: (message: McpLiveMessage) => void): () => void;
  /** Tells whoever watches. */
  tell(message: McpLiveMessage): void;
  /** Told when a server's access, tools or state may refuse a waiting call. */
  onRestricted(listener: (serverId: string) => void): () => void;
  /** What a configuration export holds of them (FR-308). */
  exported(): Promise<ConfigurationMcpServer[]>;
  /** Adds an exported server: paused, every tool off. */
  addImported(server: ConfigurationMcpServer): Promise<void>;
  /** Changes a kept server's limits to an exported one's. */
  setLimits(
    name: string,
    limits: Pick<ConfigurationMcpServer, "callsPerMinute" | "maxResultBytes">,
  ): Promise<void>;
}

export interface McpServersOptions {
  readonly store: McpServerStore;
  readonly connections: McpConnections;
  readonly client: McpClient;
  readonly events: Pick<EventBus, "publish">;
  readonly notices: McpNotices;
  /** Every Agent and API key, able or not, in the order to show them. */
  readonly callers: () => Promise<readonly McpCaller[]>;
  /**
   * How each caller's tools may be looked up (Tool search PRD), read once
   * for them all; without it, every tool is given whole.
   */
  readonly searchers?: () => Promise<
    (caller: McpCallerRef) => McpToolSearcher | undefined
  >;
  /** The scopes a catalogue entry signs in with; undefined for the server's own. */
  readonly scopesFor?: (
    service: string | null,
  ) => readonly string[] | undefined;
  readonly redactor?: Redactor;
  readonly onError?: (error: unknown, message: string) => void;
  readonly now?: () => Date;
  readonly newId?: () => string;
  /** How soon a server that failed once is asked again; 30 seconds. */
  readonly recheckMs?: number;
  readonly checkIntervalMs?: number;
  readonly slowMs?: number;
}

/** JSON with every object's keys in order, so equal values read the same. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, each: unknown) =>
    typeof each === "object" && each !== null && !Array.isArray(each)
      ? Object.fromEntries(
          Object.entries(each).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : each,
  );

const definitionOf = (tool: McpToolDefinition): McpToolDefinition => ({
  title: tool.title,
  description: tool.description,
  inputSchema: tool.inputSchema,
  readOnly: tool.readOnly,
});

/** Stands for a tool's definition, so a setting is for the one seen. */
export const mcpToolVersion = (tool: McpToolDefinition): string =>
  createHash("sha256")
    .update(stable(definitionOf(tool)))
    .digest("base64url")
    .slice(0, 22);

/** Errors that mean the sign-in, not the server, needs the Owner. */
const signInKinds: ReadonlySet<McpErrorKind> = new Set([
  "sign_in_rejected",
  "sign_in_missing",
  "sealed",
]);
/** Errors that are one call's own, and say nothing of the server. */
const callKinds: ReadonlySet<McpErrorKind> = new Set([
  "too_large",
  "unsupported",
]);

/** The most Notices one server raises in an hour, of those it can cause. */
const maxNoticesAnHour = 4;

/**
 * The catalogue entry a server is of: none, unless it is at that service.
 * Its name and mark would otherwise vouch for another's address.
 */
const serviceAt = (service: string | null, url: string): string | null => {
  const entry = mcpCatalogueEntry(service);
  return entry !== undefined && mcpCatalogueCovers(entry, url)
    ? entry.id
    : null;
};

const iso = (date: Date): string => date.toISOString();
const isoOrNull = (date: Date | null): string | null =>
  date === null ? null : date.toISOString();

/** A call as the API sends it. */
export const mcpCallInfo = (call: McpCallRecord): McpCall => ({
  id: call.id,
  serverId: call.serverId,
  serverName: call.serverName,
  caller: call.caller,
  callerName: call.callerName,
  tool: call.tool,
  outcome: call.outcome,
  place: call.place,
  errorKind: call.errorKind,
  refusal: call.refusal,
  inputs: call.inputs,
  answer: call.answer,
  answeredAt: isoOrNull(call.answeredAt),
  answeredBy: call.answeredBy,
  noticeId: call.noticeId,
  startedAt: iso(call.startedAt),
  durationMs: call.durationMs,
});

export function createMcpServers(options: McpServersOptions): McpServers {
  const { store, connections, client, events, notices } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => `mcp-${randomUUID()}`);
  const slowMs = options.slowMs ?? mcpSlowMs;
  const recheckMs = options.recheckMs ?? 30_000;
  const checkIntervalMs = options.checkIntervalMs ?? mcpCheckIntervalMs;
  const watchers = new Set<(message: McpLiveMessage) => void>();
  const restricted = new Set<(serverId: string) => void>();
  /** Servers the Owner is waiting on a check of: shown as Checking. */
  const checking = new Map<string, number>();
  /** Checks under way, so a server is asked once at a time. */
  const running = new Map<string, Promise<void>>();

  const tell = (message: McpLiveMessage): void => {
    for (const listener of watchers) {
      listener(message);
    }
  };
  const changed = (serverId: string | null): void => {
    tell({ type: "changed", serverId });
  };
  const restrict = (serverId: string): void => {
    for (const listener of restricted) {
      listener(serverId);
    }
  };

  /** What a server is told of, one at a time, so its state never races. */
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <Result>(
    id: string,
    work: () => Promise<Result>,
  ): Promise<Result> => {
    const before = turns.get(id) ?? Promise.resolve();
    const turn = before.then(work, work);
    const settled = turn.catch(() => undefined);
    turns.set(id, settled);
    void settled.then(() => {
      if (turns.get(id) === settled) {
        turns.delete(id);
      }
    });
    return turn;
  };

  const found = async (id: string): Promise<McpServerRecord> => {
    const server = await store.get(id);
    if (server === undefined) {
      throw new McpServerError(
        mcpServerErrorCodes.notFound,
        "There is no such MCP Server.",
      );
    }
    return server;
  };

  const record = (
    changes: readonly ConfigChange[],
    subject: { readonly floorId?: string; readonly agentId?: string } = {},
  ) => events.publish(configChanged({ scope: "mcp", ...subject }, changes));

  const pageOf = (id: string): string =>
    `/mcp-servers?server=${encodeURIComponent(id)}`;

  /** When each server's last few Notices were raised. */
  const raisedAt = new Map<string, number[]>();
  /**
   * Whether a server may raise another Notice: one that keeps failing and
   * working again, or changing its tools, says so only so often.
   */
  const mayRaise = (id: string): boolean => {
    const at = now().getTime();
    const times = (raisedAt.get(id) ?? []).filter(
      (time) => at - time < 60 * 60_000,
    );
    const may = times.length < maxNoticesAnHour;
    raisedAt.set(id, may ? [...times, at] : times);
    return may;
  };

  const closeNotice = async (id: string | null): Promise<void> => {
    if (id !== null) {
      await notices.close(id).catch((error: unknown) => {
        options.onError?.(error, "An MCP Server's Notice was not closed.");
      });
    }
  };

  /**
   * The server as shown, from what is stored of it. `summaries` are its
   * callers' calls, by `mcpCallerKey`.
   */
  const toServer = (
    server: McpServerRecord,
    tools: readonly McpToolRecord[],
    access: readonly { caller: McpCallerRef; createdAt: Date }[],
    summaries: ReadonlyMap<string, McpCallSummary>,
    waiting: ReadonlyMap<string, string | null>,
  ): McpServer => {
    const offered = tools.filter(({ present }) => present);
    const count = (setting: McpToolSetting) =>
      offered.filter((tool) => tool.setting === setting).length;
    const faultOf = (
      summary: McpCallSummary | undefined,
    ): McpAccess["fault"] => {
      if (summary === undefined) {
        return null;
      }
      const { last } = summary;
      const place =
        last.refusal === "too_many_calls"
          ? "caller"
          : last.outcome === "failed"
            ? last.place
            : null;
      if (place === null) {
        return null;
      }
      const at = new Date(last.startedAt.getTime() + (last.durationMs ?? 0));
      const until =
        place === "server" ? null : new Date(at.getTime() + mcpFaultShownMs);
      const over =
        until === null
          ? server.lastOkAt !== null && server.lastOkAt > at
          : until <= now();
      return over
        ? null
        : {
            place,
            errorKind: last.errorKind,
            refusal: last.refusal,
            tool: last.tool,
            at: iso(at),
            until: isoOrNull(until),
          };
    };
    return {
      id: server.id,
      name: server.name,
      slug: server.slug,
      service: server.service,
      url: server.url,
      auth: server.auth,
      signedIn: connections.signedIn(server),
      clientId:
        server.oauth?.clientFrom === "owner" ? server.oauth.clientId : null,
      state: checking.has(server.id)
        ? "checking"
        : server.paused
          ? "paused"
          : server.state,
      stateSince: iso(server.stateSince),
      error:
        server.errorKind === null || server.errorSince === null
          ? null
          : {
              kind: server.errorKind,
              details: server.errorDetails,
              since: iso(server.errorSince),
            },
      lastCheckedAt: isoOrNull(server.lastCheckedAt),
      latencyMs: server.latencyMs,
      callsPerMinute: server.callsPerMinute,
      maxResultBytes: server.maxResultBytes,
      toolCounts: {
        allow: count("allow"),
        ask: count("ask"),
        off: count("off"),
        review: offered.filter(({ review }) => review !== null).length,
      },
      toolTokens: usableToolTokens(server, tools),
      reads: offered.some(mcpToolReads),
      actsWithoutAsking: offered.some(mcpToolActs),
      access: access.map(({ caller, createdAt }) => {
        const summary = summaries.get(mcpCallerKey(caller));
        return {
          caller,
          since: iso(createdAt),
          calls: summary?.calls ?? 0,
          lastCallAt:
            summary === undefined ? null : iso(summary.last.startedAt),
          fault: faultOf(summary),
          waitingNoticeId: waiting.get(mcpCallerKey(caller)) ?? null,
        };
      }),
      createdAt: iso(server.createdAt),
    };
  };

  /** Every server as shown, with only the callers there still are. */
  const shown = async (
    only?: string,
  ): Promise<{ servers: McpServer[]; callers: readonly McpCaller[] }> => {
    const [all, tools, access, summaries, waiting, callers] = await Promise.all(
      [
        store.list(),
        store.tools(only),
        store.access(),
        store.callSummaries(),
        store.waitingCalls(),
        options.callers(),
      ],
    );
    const known = new Set(callers.map(mcpCallerKey));
    return {
      callers,
      servers: all
        .filter(({ id }) => only === undefined || id === only)
        .map((server) =>
          toServer(
            server,
            tools.filter(({ serverId }) => serverId === server.id),
            access.filter(
              ({ serverId, caller }) =>
                serverId === server.id && known.has(mcpCallerKey(caller)),
            ),
            new Map(
              summaries
                .filter(({ serverId }) => serverId === server.id)
                .map((summary) => [mcpCallerKey(summary.caller), summary]),
            ),
            new Map(
              waiting
                .filter(({ serverId }) => serverId === server.id)
                .map(({ caller, noticeId }) => [
                  mcpCallerKey(caller),
                  noticeId,
                ]),
            ),
          ),
        ),
    };
  };
  const one = async (id: string): Promise<McpServer> => {
    const [server] = (await shown(id)).servers;
    return server ?? found(id).then(() => one(id));
  };

  /** What is kept of a server's; null when it cannot be opened. */
  const keptAdvanced = (server: McpServerRecord): McpAdvanced | null => {
    try {
      return connections.advancedOf(server);
    } catch (error) {
      if (error instanceof McpError) {
        return null;
      }
      throw error;
    }
  };
  const shownAdvanced = (
    server: McpServerRecord,
  ): McpServerDetail["advanced"] => {
    const kept = keptAdvanced(server);
    return kept === null ? null : shownMcpAdvanced(kept);
  };
  /** AI Office's own sign-in goes in the header a row would set. */
  const checkAuthorization = (
    { headers }: Pick<McpAdvanced, "headers">,
    auth: McpAuthKind,
  ): void => {
    if (
      auth !== "none" &&
      headers.some(({ name }) => name.toLowerCase() === "authorization")
    ) {
      throw new McpServerError(
        mcpServerErrorCodes.advancedInvalid,
        "AI Office signs in with the Authorization header here, so leave it out of Advanced Configuration.",
      );
    }
  };
  /** `input` over what was `kept`, ready to seal. */
  const newAdvanced = (
    input: McpAdvancedInput,
    kept: McpAdvanced,
    auth: McpAuthKind,
  ): McpAdvanced => {
    const merged = mergedMcpAdvanced(input, kept, randomUUID);
    if ("missing" in merged) {
      throw new McpServerError(
        mcpServerErrorCodes.advancedInvalid,
        `Give ${merged.missing} a value: none is saved for it.`,
      );
    }
    checkAuthorization(merged.advanced, auth);
    return merged.advanced;
  };

  const toolInfo = (tool: McpToolRecord): McpTool => ({
    name: tool.name,
    ...definitionOf(tool),
    setting: tool.setting,
    suggestion: tool.suggestion,
    review: tool.review,
    previous: tool.previous,
    version: mcpToolVersion(tool),
  });
  const detail = async (id: string): Promise<McpServerDetail> => {
    const [server, tools] = await Promise.all([one(id), store.tools(id)]);
    return {
      server,
      tools: tools.filter(({ present }) => present).map(toolInfo),
      advanced: shownAdvanced(await found(id)),
    };
  };

  // Tools -------------------------------------------------------------

  const newTool = (
    serverId: string,
    tool: McpListedTool,
    position: number,
  ): McpToolRecord => ({
    serverId,
    name: tool.name,
    position,
    ...definitionOf(tool),
    // Off, whatever it says of itself, until the Owner confirms (FR-287).
    setting: "off",
    suggestion: suggestedMcpSetting(tool.readOnly),
    review: "new",
    previous: null,
    present: true,
    updatedAt: now(),
  });

  /**
   * Takes in the tools a server lists now (FR-289): one it did not have is
   * off and new; one that says something else than when the Owner set it is
   * off until they review it; one no longer listed is kept, not offered.
   */
  const syncTools = async (
    server: McpServerRecord,
    listed: readonly McpListedTool[],
  ): Promise<void> => {
    const kept = await store.tools(server.id);
    const byName = new Map(kept.map((tool) => [tool.name, tool]));
    const names = new Set(listed.map(({ name }) => name));
    const saved: McpToolRecord[] = [];
    const gone: string[] = [];
    const added: string[] = [];
    const turnedOff: string[] = [];
    listed.forEach((tool, position) => {
      const known = byName.get(tool.name);
      if (known === undefined) {
        saved.push(newTool(server.id, tool, position));
        added.push(tool.name);
        return;
      }
      const same = mcpToolVersion(known) === mcpToolVersion(tool);
      if (same && known.present && known.position === position) {
        return;
      }
      if (same || known.review === "new") {
        saved.push({
          ...known,
          ...definitionOf(tool),
          position,
          // An import's suggestion stands; it has no definition of its own.
          suggestion:
            same || !known.present
              ? known.suggestion
              : suggestedMcpSetting(tool.readOnly),
          present: true,
          updatedAt: now(),
        });
        return;
      }
      if (known.setting !== "off") {
        turnedOff.push(tool.name);
      }
      saved.push({
        ...known,
        ...definitionOf(tool),
        position,
        setting: "off",
        suggestion: suggestedMcpSetting(tool.readOnly),
        review: "changed",
        // What the Owner last agreed to, however often it changed since.
        previous: known.previous ?? definitionOf(known),
        present: true,
        updatedAt: now(),
      });
    });
    for (const tool of kept) {
      if (tool.present && !names.has(tool.name)) {
        // One the Owner never set has nothing to be remembered by.
        if (tool.review === "new") {
          gone.push(tool.name);
        } else {
          saved.push({ ...tool, present: false, updatedAt: now() });
        }
      }
    }
    if (saved.length === 0 && gone.length === 0) {
      return;
    }
    await store.removeTools(server.id, gone);
    await store.saveTools(saved);
    restrict(server.id);
    const some = (tools: readonly string[]) =>
      tools.length === 1 ? "a tool" : `${String(tools.length)} tools`;
    // The first list is what the Owner is about to look at, not news.
    const hadTools = kept.some(({ present }) => present);
    const title =
      turnedOff.length > 0
        ? `${server.name} has changed ${some(turnedOff)}: off until you review what changed`
        : hadTools && added.length > 0
          ? `${server.name} has added ${some(added)}: off until you review ${added.length === 1 ? "it" : "them"}`
          : undefined;
    if (title === undefined) {
      return;
    }
    // One at a time: it leads to all that wait. Only a tool callers had, and
    // have no longer, is worth another in its place.
    const before = (await store.get(server.id))?.toolsNoticeId ?? null;
    const open = before !== null && (await notices.isOpen(before));
    if ((open && turnedOff.length === 0) || !mayRaise(server.id)) {
      return;
    }
    await closeNotice(before);
    await store.update(server.id, {
      toolsNoticeId: await notices.raise({
        title,
        action: "Review its tools",
        href: pageOf(server.id),
      }),
    });
  };

  // Health ------------------------------------------------------------

  const succeeded = async (
    id: string,
    latencyMs: number,
    extra: McpServerChanges = {},
  ): Promise<void> => {
    const server = await store.get(id);
    if (server === undefined) {
      return;
    }
    const at = now();
    const state = latencyMs > slowMs ? "slow" : "working";
    const differs = server.state !== state || server.errorKind !== null;
    await store.update(id, {
      ...extra,
      state,
      ...(server.state === state ? {} : { stateSince: at }),
      failures: 0,
      errorKind: null,
      errorDetails: null,
      errorSince: null,
      noticeId: null,
      lastOkAt: at,
      latencyMs: Math.round(latencyMs),
    });
    await closeNotice(server.noticeId);
    // Its lines may have been broken by a call that failed since.
    if (differs || server.failures > 0) {
      changed(id);
    }
  };

  const failed = async (
    used: McpServerRecord,
    error: McpError,
    extra: McpServerChanges = {},
  ): Promise<void> => {
    const server = await store.get(used.id);
    if (server === undefined) {
      return;
    }
    const needsSignIn = signInKinds.has(error.kind);
    // A late answer about a sign-in there has been another of since.
    if (
      error.refused !== null &&
      error.refused !== server.token &&
      error.refused !== server.accessToken
    ) {
      return;
    }
    const at = now();
    const failures = server.failures + 1;
    // One failure may be a hiccup; a refused sign-in never is (FR-300).
    const state = needsSignIn
      ? "sign_in_needed"
      : failures >= 2
        ? "not_working"
        : server.state;
    const entered = state !== server.state;
    const bad = state === "sign_in_needed" || state === "not_working";
    const details =
      error.details === undefined
        ? null
        : shownDetails(redactor, error.details);
    let { noticeId } = server;
    if (bad && !server.paused && (entered || noticeId === null)) {
      await closeNotice(noticeId);
      noticeId = null;
      // Signed out, it says no more by itself; else a later check will say
      // what this one may not.
      if (!connections.signedIn(server) || mayRaise(server.id)) {
        const { what } = mcpErrorWords(error.kind, server.name);
        noticeId = await notices.raise({
          title:
            state === "sign_in_needed"
              ? `${server.name} needs you to sign in again`
              : `MCP Server not working: ${what}`,
          action:
            state === "sign_in_needed" ? "Sign in again" : "See what to do",
          href: pageOf(server.id),
        });
      }
    }
    await store.update(server.id, {
      ...extra,
      state,
      ...(entered ? { stateSince: at } : {}),
      failures,
      errorKind: error.kind,
      errorDetails: details,
      errorSince: server.errorSince ?? at,
      noticeId,
    });
    changed(server.id);
  };

  /**
   * Asks a server for its tools and takes in what it says: its state, its
   * version, its tools. It never runs one (FR-300).
   */
  const check = (id: string): Promise<void> => {
    const under = running.get(id);
    if (under !== undefined) {
      return under;
    }
    const work = (async () => {
      const server = await store.get(id);
      if (server === undefined) {
        return;
      }
      const start = performance.now();
      try {
        const { tools, protocolVersion } = await connections.listTools(server);
        const latencyMs = performance.now() - start;
        await inTurn(id, async () => {
          await syncTools(server, offeredOnce(server.slug, tools));
          await succeeded(id, latencyMs, {
            protocolVersion,
            lastCheckedAt: now(),
          });
        });
      } catch (error) {
        const failure = error instanceof McpError ? error : internal(error);
        await inTurn(id, () =>
          failed(server, failure, { lastCheckedAt: now() }),
        );
      }
    })().finally(() => {
      running.delete(id);
    });
    running.set(id, work);
    return work;
  };
  const internal = (error: unknown): McpError => {
    options.onError?.(error, "An MCP Server could not be checked.");
    return new McpError("internal", { cause: error });
  };

  /** A check the Owner waits on: the page says Checking meanwhile. */
  const checkNow = async (id: string): Promise<void> => {
    checking.set(id, (checking.get(id) ?? 0) + 1);
    changed(id);
    try {
      // One already under way may have begun before what changed.
      await running.get(id);
      await check(id);
    } finally {
      const left = (checking.get(id) ?? 1) - 1;
      if (left === 0) {
        checking.delete(id);
      } else {
        checking.set(id, left);
      }
      changed(id);
    }
  };

  const checkDue = async (): Promise<void> => {
    const at = now().getTime();
    const due = (await store.list()).filter((server) => {
      if (server.paused || !connections.signedIn(server)) {
        return false;
      }
      const wait =
        server.failures === 1 && server.state !== "sign_in_needed"
          ? recheckMs
          : checkIntervalMs;
      return (
        server.lastCheckedAt === null ||
        at - server.lastCheckedAt.getTime() >= wait
      );
    });
    await Promise.all(due.map(({ id }) => check(id)));
  };

  // Adding and changing -------------------------------------------------

  /** A slug no other server has. */
  const slugFor = async (name: string, id: string): Promise<string> => {
    const base = mcpServerSlug(name);
    const taken = new Set(
      (await store.list())
        .filter((server) => server.id !== id)
        .map(({ slug }) => slug),
    );
    let slug = base;
    for (let count = 2; taken.has(slug); count += 1) {
      slug = `${base}_${String(count)}`;
    }
    return slug;
  };

  const nameTaken = (name: string) =>
    new McpServerError(
      mcpServerErrorCodes.nameTaken,
      `There is already an MCP Server called ${name}. Give this one another name.`,
    );
  const checkName = async (name: string, id: string): Promise<void> => {
    if (
      (await store.list()).some(
        (server) =>
          server.id !== id && server.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw nameTaken(name);
    }
  };

  const fresh = (
    fields: Pick<
      McpServerRecord,
      "id" | "name" | "slug" | "service" | "url" | "auth"
    > &
      Partial<McpServerRecord>,
  ): McpServerRecord => {
    const at = now();
    return {
      token: null,
      clientSecret: null,
      accessToken: null,
      refreshToken: null,
      tokenExpiresAt: null,
      oauth: null,
      advanced: null,
      paused: false,
      protocolVersion: null,
      state: "checking",
      stateSince: at,
      failures: 0,
      errorKind: null,
      errorDetails: null,
      errorSince: null,
      lastCheckedAt: null,
      lastOkAt: null,
      latencyMs: null,
      callsPerMinute: defaultMcpCallsPerMinute,
      maxResultBytes: defaultMcpMaxResultBytes,
      noticeId: null,
      toolsNoticeId: null,
      createdAt: at,
      updatedAt: at,
      ...fields,
    };
  };

  /** Why a server cannot be used, for the form that asked. */
  const notUsable = (error: unknown, name: string): unknown => {
    if (!(error instanceof McpError)) {
      return error;
    }
    const details =
      error.details === undefined
        ? undefined
        : shownDetails(redactor, error.details);
    if (error.kind === "sign_in_rejected") {
      return new McpServerError(
        mcpServerErrorCodes.notUsable,
        `${name} refused that way of signing in. Check the token, or choose another way to sign in.`,
        details,
      );
    }
    const words = mcpErrorWords(error.kind, name);
    return new McpServerError(
      mcpServerErrorCodes.notUsable,
      `${words.what} ${words.advice}`,
      details,
    );
  };

  const saveNew = async (
    server: McpServerRecord,
    tools: readonly McpToolRecord[],
  ): Promise<void> => {
    if ((await store.add(server, tools)) === "name_taken") {
      throw nameTaken(server.name);
    }
    await events.publish({
      type: "mcp_server.added",
      version: 1,
      serverId: server.id,
      serverName: server.name,
    });
    changed(server.id);
  };

  /** Saves changes to a server there is, whose name is free. */
  const save = async (
    server: McpServerRecord,
    changes: McpServerChanges,
  ): Promise<McpServerRecord> => {
    const updated = await store.update(server.id, {
      ...changes,
      updatedAt: now(),
    });
    if (updated === "name_taken") {
      throw nameTaken(changes.name ?? server.name);
    }
    return updated ?? found(server.id);
  };

  const versioned = async (
    id: string,
    asked: SetMcpToolsRequest["tools"],
  ): Promise<{ tool: McpToolRecord; setting: McpToolSetting }[]> => {
    await found(id);
    const tools = new Map(
      (await store.tools(id)).map((tool) => [tool.name, tool]),
    );
    return asked.map(({ name, setting, version }) => {
      const tool = tools.get(name);
      if (tool?.present !== true || mcpToolVersion(tool) !== version) {
        throw new McpServerError(
          mcpServerErrorCodes.toolChanged,
          "The server changed a tool while you were looking at it, so nothing was set. Look at it again.",
        );
      }
      return { tool, setting };
    });
  };
  const loosened = (
    asked: readonly { tool: McpToolRecord; setting: McpToolSetting }[],
  ): boolean =>
    asked.some(({ tool, setting }) => loosensMcpTool(tool.setting, setting));

  /** Whether changes to a server need the Owner's proof (FR-290). */
  const loosensServer = (
    server: McpServerRecord,
    changes: Pick<
      UpdateMcpServerRequest,
      "paused" | "token" | "callsPerMinute" | "maxResultBytes" | "advanced"
    >,
  ): boolean =>
    changes.token !== undefined ||
    // It can hold credentials, and says what the server is sent.
    changes.advanced !== undefined ||
    (changes.paused === false && server.paused) ||
    (changes.callsPerMinute ?? 0) > server.callsPerMinute ||
    (changes.maxResultBytes ?? 0) > server.maxResultBytes;

  const callerNow = async (ref: McpCallerRef): Promise<McpCaller | undefined> =>
    (await options.callers()).find(
      (caller) => mcpCallerKey(caller) === mcpCallerKey(ref),
    );

  return {
    async overview() {
      const [{ servers, callers }, searcherOf] = await Promise.all([
        shown(),
        options.searchers?.() ?? Promise.resolve(() => undefined),
      ]);
      return {
        servers,
        callers: [...callers],
        given: callers.flatMap((caller) => {
          const mine = servers.filter(({ access }) =>
            access.some(
              (each) => mcpCallerKey(each.caller) === mcpCallerKey(caller),
            ),
          );
          if (mine.length === 0 || caller.unable !== null) {
            return [];
          }
          const { kind, id } = caller;
          // A paused server's are not given at all.
          const open = mine.filter(({ state }) => state !== "paused");
          const tokens = open.reduce((sum, each) => sum + each.toolTokens, 0);
          return [
            {
              caller: { kind, id },
              tools: open.reduce(
                (sum, { toolCounts }) =>
                  sum + toolCounts.allow + toolCounts.ask,
                0,
              ),
              tokens,
              given: givenTo(searcherOf({ kind, id }), tokens),
            },
          ];
        }),
        callbackUrl: connections.callbackUrl,
      };
    },
    detail,
    async calls(id, caller) {
      const calls = await store.calls(id, {
        limit: 50,
        ...(caller === undefined ? {} : { caller }),
      });
      return calls.map(mcpCallInfo);
    },

    async add(request) {
      const id = newId();
      const { name, url, auth } = request;
      const service = serviceAt(request.service ?? null, url);
      await checkName(name, id);
      const base = fresh({
        id,
        name,
        slug: await slugFor(name, id),
        service,
        url: new URL(url).href,
        auth: auth.kind,
        advanced:
          request.advanced === undefined
            ? null
            : connections.sealAdvanced(
                id,
                newAdvanced(request.advanced, noMcpAdvanced, auth.kind),
              ),
      });
      if (auth.kind === "oauth") {
        let prepared;
        try {
          prepared = await connections.prepare(
            base,
            auth,
            options.scopesFor?.(service),
          );
        } catch (error) {
          connections.forget(id);
          throw notUsable(error, name);
        }
        const { clientSecret } = prepared;
        const server: McpServerRecord = {
          ...base,
          oauth: prepared.oauth,
          clientSecret:
            clientSecret === null
              ? null
              : connections.seal(id, "client_secret", clientSecret),
          state: "sign_in_needed",
          errorKind: "sign_in_missing",
          errorSince: now(),
        };
        await saveNew(server, []);
        const signInUrl = connections.begin(id, prepared);
        return { server: await one(id), signInUrl };
      }
      const server: McpServerRecord = {
        ...base,
        token:
          auth.kind === "token"
            ? connections.seal(id, "token", auth.token)
            : null,
      };
      const start = performance.now();
      let listed;
      try {
        listed = await connections.listTools(server);
      } catch (error) {
        connections.forget(id);
        throw notUsable(error, name);
      }
      const latencyMs = performance.now() - start;
      await saveNew(
        {
          ...server,
          protocolVersion: listed.protocolVersion,
          state: latencyMs > slowMs ? "slow" : "working",
          lastCheckedAt: now(),
          lastOkAt: now(),
          latencyMs: Math.round(latencyMs),
        },
        offeredOnce(server.slug, listed.tools).map((tool, position) =>
          newTool(id, tool, position),
        ),
      );
      return { server: await one(id), signInUrl: null };
    },

    needsProof: async (id, changes) => loosensServer(await found(id), changes),

    async update(id, request, { proved } = { proved: false }) {
      const server = await found(id);
      if (!proved && loosensServer(server, request)) {
        throw new Error("An MCP Server was loosened without a proof.");
      }
      const { name, paused, callsPerMinute, maxResultBytes, token, advanced } =
        request;
      const changes: ConfigChange[] = [];
      const saved: {
        -readonly [Key in keyof McpServerChanges]: McpServerChanges[Key];
      } = {};
      const set = <Key extends "name" | "callsPerMinute" | "maxResultBytes">(
        key: Key,
        value: McpServerRecord[Key] | undefined,
      ) => {
        if (value !== undefined && value !== server[key]) {
          Object.assign(saved, { [key]: value });
          changes.push(
            settingChange(`${server.name}.${key}`, server[key], value),
          );
        }
      };
      set("name", name);
      if (saved.name !== undefined) {
        await checkName(saved.name, id);
        saved.slug = await slugFor(saved.name, id);
      }
      set("callsPerMinute", callsPerMinute);
      set("maxResultBytes", maxResultBytes);
      if (token !== undefined) {
        if (server.auth === "oauth") {
          throw new McpServerError(
            mcpServerErrorCodes.wrongAuth,
            `${server.name} signs in at the service, not with a token.`,
          );
        }
        saved.auth = "token";
        saved.token = connections.seal(id, "token", token);
        saved.failures = 0;
        client.forget(id);
        changes.push(hiddenChange(`${server.name}.token`));
      }
      if (advanced !== undefined) {
        saved.advanced = connections.sealAdvanced(
          id,
          newAdvanced(
            advanced,
            keptAdvanced(server) ?? noMcpAdvanced,
            saved.auth ?? server.auth,
          ),
        );
        saved.failures = 0;
        client.forget(id);
        // Its rows may each be a credential, so none is recorded.
        changes.push(hiddenChange(`${server.name}.advanced.credentials`));
      } else if (saved.auth !== undefined) {
        checkAuthorization(keptAdvanced(server) ?? noMcpAdvanced, saved.auth);
      }
      if (paused !== undefined && paused !== server.paused) {
        saved.paused = paused;
        saved.stateSince = now();
        saved.failures = 0;
        if (paused) {
          // The Owner knows: it needs nothing more of them until resumed.
          saved.noticeId = null;
        } else if (connections.signedIn(server)) {
          saved.state = "checking";
        }
        changes.push(settingChange(`${server.name}.paused`, !paused, paused));
      }
      if (changes.length === 0) {
        return one(id);
      }
      await inTurn(id, async () => {
        const before = await found(id);
        await save(before, saved);
        if (saved.paused === true) {
          await closeNotice(before.noticeId);
        }
      });
      if (saved.paused === true) {
        client.forget(id);
        restrict(id);
      }
      await record(changes);
      changed(id);
      // Resume checks the server first (FR-282), as a new token does, and a
      // new Advanced Configuration.
      if (
        (saved.paused === false ||
          token !== undefined ||
          advanced !== undefined) &&
        connections.signedIn(await found(id))
      ) {
        await checkNow(id);
      }
      return one(id);
    },

    async remove(id) {
      // They go with it, so their Notices are found first.
      const asked = (await store.waitingAccessRequests()).filter(
        ({ serverId }) => serverId === id,
      );
      const server = await inTurn(id, async () => {
        await found(id);
        return store.remove(id);
      });
      if (server === undefined) {
        throw new McpServerError(
          mcpServerErrorCodes.notFound,
          "There is no such MCP Server.",
        );
      }
      restrict(id);
      raisedAt.delete(id);
      await closeNotice(server.noticeId);
      await closeNotice(server.toolsNoticeId);
      for (const { noticeId } of asked) {
        await closeNotice(noticeId);
      }
      await events.publish({
        type: "mcp_server.removed",
        version: 1,
        serverId: id,
        serverName: server.name,
      });
      changed(null);
      const signIn = await connections.withdraw(server);
      connections.forget(id);
      return { signIn };
    },

    async signIn(id, own) {
      const server = await found(id);
      if (server.auth !== "oauth") {
        throw new McpServerError(
          mcpServerErrorCodes.wrongAuth,
          `${server.name} has no sign-in of this kind. Give it a new token instead.`,
        );
      }
      let prepared;
      try {
        prepared = await connections.prepare(
          server,
          own,
          options.scopesFor?.(server.service),
        );
      } catch (error) {
        throw notUsable(error, server.name);
      }
      // Until it has a sign-in, what was entered is kept for the next try;
      // one that has keeps its own until the new one is finished.
      if (!connections.signedIn(server)) {
        await save(server, {
          oauth: prepared.oauth,
          clientSecret:
            prepared.clientSecret === null
              ? null
              : connections.seal(id, "client_secret", prepared.clientSecret),
        });
      }
      return connections.begin(id, prepared);
    },

    async completeSignIn(request) {
      const server = await connections.complete(request);
      await record([hiddenChange(`${server.name}.sign-in.token`)]);
      await checkNow(server.id);
      return { serverId: server.id, name: server.name };
    },

    async test(id) {
      const server = await found(id);
      if (!connections.signedIn(server)) {
        throw new McpServerError(
          mcpServerErrorCodes.signInFailed,
          `Sign in to ${server.name} first.`,
        );
      }
      await checkNow(id);
      return one(id);
    },

    loosens: async (id, tools) => loosened(await versioned(id, tools)),

    async setTools(id, tools, { proved }) {
      const server = await found(id);
      const changes = await inTurn(id, async () => {
        const asked = await versioned(id, tools);
        if (!proved && loosened(asked)) {
          throw new Error("A tool was loosened without the Owner's proof.");
        }
        await store.saveTools(
          asked.map(({ tool, setting }) => ({
            ...tool,
            setting,
            // Set, so seen: what it says now is what the Owner agreed to.
            review: null,
            previous: null,
            updatedAt: now(),
          })),
        );
        // Nothing waits any longer, so neither does its Notice.
        const { toolsNoticeId } = await found(id);
        if (
          toolsNoticeId !== null &&
          (await store.tools(id)).every(
            ({ present, review }) => !present || review === null,
          )
        ) {
          await closeNotice(toolsNoticeId);
          await store.update(id, { toolsNoticeId: null });
        }
        return asked
          .filter(({ tool, setting }) => tool.setting !== setting)
          .map(({ tool, setting }) =>
            settingChange(
              `${server.name}.tools.${tool.name.slice(0, 200)}.setting`,
              tool.setting,
              setting,
            ),
          );
      });
      restrict(id);
      for (let from = 0; from < changes.length; from += 200) {
        await record(changes.slice(from, from + 200));
      }
      changed(id);
      return detail(id);
    },

    async setAccess(changes) {
      const checked = [];
      for (const { serverId, caller: ref, allowed } of changes) {
        const server = await found(serverId);
        const caller = await callerNow(ref);
        if (caller === undefined && allowed) {
          throw new McpServerError(
            mcpServerErrorCodes.callerNotFound,
            "There is no such Agent or API key.",
          );
        }
        if (allowed && caller !== undefined && caller.unable !== null) {
          throw new McpServerError(
            mcpServerErrorCodes.callerUnable,
            `${caller.name} cannot use tools: ${caller.unable}`,
          );
        }
        checked.push({ server, caller, ref, allowed });
      }
      for (const { server, caller, ref, allowed } of checked) {
        if (!(await store.setAccess(server.id, ref, allowed, now()))) {
          continue;
        }
        if (!allowed) {
          restrict(server.id);
        }
        if (allowed && ref.kind === "agent") {
          // Given here, it need not be asked for any more.
          for (const request of await store.waitingAccessRequests()) {
            if (
              request.serverId === server.id &&
              request.agentId === ref.id &&
              (await store.endAccessRequest(
                request.id,
                "accepted",
                now(),
                null,
              ))
            ) {
              await closeNotice(request.noticeId);
            }
          }
        }
        await record(
          [
            settingChange(
              `${server.name}.access.${caller?.name ?? ref.id}.allowed`,
              !allowed,
              allowed,
            ),
          ],
          caller?.kind === "agent" && caller.floorId !== null
            ? { agentId: caller.id, floorId: caller.floorId }
            : {},
        );
        changed(server.id);
      }
    },

    caller: callerNow,

    answered: (used, outcome) =>
      inTurn(used.id, async () => {
        if (outcome.ok) {
          await succeeded(used.id, outcome.latencyMs);
        } else if (
          !callKinds.has(outcome.error.kind) &&
          outcome.error.kind !== "internal"
        ) {
          await failed(used, outcome.error);
        }
      }),

    checkDue,

    start() {
      let stopped = false;
      const tick = () => {
        if (!stopped) {
          checkDue().catch((error: unknown) => {
            options.onError?.(error, "The MCP Servers could not be checked.");
          });
        }
      };
      tick();
      const timer = setInterval(tick, Math.min(15_000, checkIntervalMs));
      timer.unref();
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },

    watch(listener) {
      watchers.add(listener);
      return () => {
        watchers.delete(listener);
      };
    },
    tell,
    onRestricted(listener) {
      restricted.add(listener);
      return () => {
        restricted.delete(listener);
      };
    },

    async exported() {
      const [servers, tools] = await Promise.all([store.list(), store.tools()]);
      return servers.map((server) => ({
        name: server.name,
        service: server.service,
        url: server.url,
        auth: server.auth,
        callsPerMinute: server.callsPerMinute,
        maxResultBytes: server.maxResultBytes,
        tools: tools
          .filter(
            ({ serverId, review }) => serverId === server.id && review === null,
          )
          .map(({ name, setting }) => ({ name, setting })),
      }));
    },

    async addImported(imported) {
      const id = newId();
      const at = now();
      await saveNew(
        fresh({
          id,
          name: imported.name,
          slug: await slugFor(imported.name, id),
          service: serviceAt(imported.service, imported.url),
          url: imported.url,
          auth: imported.auth,
          callsPerMinute: imported.callsPerMinute,
          maxResultBytes: imported.maxResultBytes,
          paused: true,
          ...(imported.auth === "none"
            ? {}
            : {
                state: "sign_in_needed",
                errorKind: "sign_in_missing",
                errorSince: at,
              }),
        }),
        // Off, and shown once the server lists them (FR-308).
        imported.tools.map(({ name, setting }, position) => ({
          serverId: id,
          name,
          position,
          title: null,
          description: null,
          inputSchema: {},
          readOnly: null,
          setting: "off",
          suggestion: setting,
          review: "new",
          previous: null,
          present: false,
          updatedAt: at,
        })),
      );
    },

    async setLimits(name, { callsPerMinute, maxResultBytes }) {
      const server = (await store.list()).find(
        (each) => each.name.toLowerCase() === name.toLowerCase(),
      );
      if (server !== undefined) {
        await save(server, { callsPerMinute, maxResultBytes });
        await record([
          settingChange(
            `${server.name}.callsPerMinute`,
            server.callsPerMinute,
            callsPerMinute,
          ),
          settingChange(
            `${server.name}.maxResultBytes`,
            server.maxResultBytes,
            maxResultBytes,
          ),
        ]);
        changed(server.id);
      }
    },
  };
}

/** Any failure as an `McpError`, for a call's record. */
export const asMcpError = (error: unknown): McpError =>
  error instanceof McpError
    ? error
    : error instanceof TypeError
      ? fetchError(error)
      : new McpError("internal", { cause: error });
