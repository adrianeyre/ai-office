import {
  mcpAccessRequests,
  mcpCalls,
  mcpServerAccess,
  mcpServers,
  mcpServerTools,
  type Database,
} from "@ai-office/db";
import {
  mcpCallerKey,
  mcpToolDefinitionSchema,
  type McpAuthKind,
  type McpCallerKind,
  type McpCallerRef,
  type McpCallOutcome,
  type McpErrorKind,
  type McpFaultPlace,
  type McpRefusal,
  type McpServerState,
  type McpToolDefinition,
  type McpToolReview,
  type McpToolSetting,
} from "@ai-office/shared";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";

import { mcpOAuthSchema, type McpOAuth } from "./oauth.ts";

// Where MCP Servers live (MCP Servers PRD, FR-277): the `mcp_*` tables, or
// memory for tests. Every credential is kept sealed, as the service sealed
// it.

/** A server's own state; `paused` is kept apart, so Resume knows it. */
export type McpStoredState = Exclude<McpServerState, "paused">;

export interface McpServerRecord {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly service: string | null;
  readonly url: string;
  readonly auth: McpAuthKind;
  /** Sealed. */
  readonly token: string | null;
  readonly clientSecret: string | null;
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly tokenExpiresAt: Date | null;
  readonly oauth: McpOAuth | null;
  /** Sealed: its Advanced Configuration as JSON; null for none. */
  readonly advanced: string | null;
  readonly paused: boolean;
  readonly protocolVersion: string | null;
  readonly state: McpStoredState;
  readonly stateSince: Date;
  readonly failures: number;
  readonly errorKind: McpErrorKind | null;
  readonly errorDetails: string | null;
  readonly errorSince: Date | null;
  readonly lastCheckedAt: Date | null;
  readonly lastOkAt: Date | null;
  readonly latencyMs: number | null;
  readonly callsPerMinute: number;
  readonly maxResultBytes: number;
  readonly noticeId: string | null;
  /** The Notice that says its tools wait for a review; null for none. */
  readonly toolsNoticeId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
export type McpServerChanges = Partial<
  Omit<McpServerRecord, "id" | "createdAt">
>;

export interface McpToolRecord extends McpToolDefinition {
  readonly serverId: string;
  readonly name: string;
  readonly position: number;
  readonly setting: McpToolSetting;
  readonly suggestion: McpToolSetting;
  readonly review: McpToolReview | null;
  readonly previous: McpToolDefinition | null;
  readonly present: boolean;
  readonly updatedAt: Date;
}

export interface McpAccessRecord {
  readonly serverId: string;
  readonly caller: McpCallerRef;
  readonly createdAt: Date;
}

/** An Agent's request to use a server (MCP Servers PRD, §6.8). */
export interface McpAccessRequestRecord {
  readonly id: string;
  readonly serverId: string;
  readonly agentId: string;
  readonly reason: string;
  readonly status: "waiting" | "accepted" | "declined" | "withdrawn";
  readonly noticeId: string | null;
  readonly createdAt: Date;
  readonly answeredAt: Date | null;
  readonly answeredBy: string | null;
}

export interface McpCallRecord {
  readonly id: string;
  readonly serverId: string;
  readonly serverName: string;
  readonly caller: McpCallerRef;
  readonly callerName: string;
  readonly floorId: string | null;
  readonly issue: number | null;
  readonly tool: string;
  readonly outcome: McpCallOutcome;
  readonly place: McpFaultPlace | null;
  readonly errorKind: McpErrorKind | null;
  readonly refusal: McpRefusal | null;
  readonly inputs: string;
  readonly answer: "allowed" | "refused" | null;
  readonly answeredAt: Date | null;
  readonly answeredBy: string | null;
  readonly noticeId: string | null;
  readonly startedAt: Date;
  readonly durationMs: number | null;
}
export type McpCallChanges = Partial<
  Pick<
    McpCallRecord,
    | "outcome"
    | "place"
    | "errorKind"
    | "refusal"
    | "answer"
    | "answeredAt"
    | "answeredBy"
    | "noticeId"
    | "durationMs"
  >
>;

/** What a caller has done with a server: how much, and how it last went. */
export interface McpCallSummary {
  readonly serverId: string;
  readonly caller: McpCallerRef;
  readonly calls: number;
  readonly last: McpCallRecord;
}

export interface McpServerStore {
  /** Every server, by name. */
  list(): Promise<McpServerRecord[]>;
  get(id: string): Promise<McpServerRecord | undefined>;
  /** Adds a server with its tools, unless its name is in use. */
  add(
    server: McpServerRecord,
    tools: readonly McpToolRecord[],
  ): Promise<"added" | "name_taken">;
  /** Changes a server: undefined if it is gone, or its name is in use. */
  update(
    id: string,
    changes: McpServerChanges,
  ): Promise<McpServerRecord | "name_taken" | undefined>;
  /** Removes a server, its tools and its access; its calls stay. */
  remove(id: string): Promise<McpServerRecord | undefined>;
  /** A server's tools, or every server's, in the servers' own order. */
  tools(serverId?: string): Promise<McpToolRecord[]>;
  /** Writes these tools, new or changed; the others stay. */
  saveTools(tools: readonly McpToolRecord[]): Promise<void>;
  /** Forgets a server's tools of these names. */
  removeTools(serverId: string, names: readonly string[]): Promise<void>;
  /** Every access given, oldest first. */
  access(): Promise<McpAccessRecord[]>;
  /** The servers one caller may use. */
  serversOf(caller: McpCallerRef): Promise<string[]>;
  /** Gives or takes away access; whether that changed anything. */
  setAccess(
    serverId: string,
    caller: McpCallerRef,
    allowed: boolean,
    at: Date,
  ): Promise<boolean>;
  /** Adds a waiting request, unless the Agent has one for that server. */
  addAccessRequest(
    request: McpAccessRequestRecord,
  ): Promise<"added" | "waiting">;
  setAccessRequestNotice(id: string, noticeId: string): Promise<void>;
  /** Every request that waits for the Owner. */
  waitingAccessRequests(): Promise<McpAccessRequestRecord[]>;
  /** The Agent's last request for a server that the Owner declined. */
  lastDeclined(
    serverId: string,
    agentId: string,
  ): Promise<McpAccessRequestRecord | undefined>;
  /** Ends a waiting request; false when it no longer waited. */
  endAccessRequest(
    id: string,
    status: Exclude<McpAccessRequestRecord["status"], "waiting">,
    at: Date,
    by: string | null,
  ): Promise<boolean>;
  addCall(call: McpCallRecord): Promise<void>;
  updateCall(id: string, changes: McpCallChanges): Promise<void>;
  /** A server's calls, newest first; one caller's, if given. */
  calls(
    serverId: string,
    options: { readonly limit: number; readonly caller?: McpCallerRef },
  ): Promise<McpCallRecord[]>;
  /** Each caller's use of each server. */
  callSummaries(): Promise<McpCallSummary[]>;
  /** Calls still waiting for the Owner, as left when AI Office stopped. */
  waitingCalls(): Promise<McpCallRecord[]>;
  /**
   * Retention: deletes calls from before `before`, and requests for access
   * answered before it; how many.
   */
  deleteCallsBefore(before: Date): Promise<number>;
}

const byName = (a: McpServerRecord, b: McpServerRecord): number =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** Keeps MCP Servers in memory: for tests. */
export function memoryMcpServerStore(): McpServerStore {
  const servers = new Map<string, McpServerRecord>();
  const tools = new Map<string, McpToolRecord>();
  const access = new Map<string, McpAccessRecord>();
  const calls = new Map<string, McpCallRecord>();
  const requests = new Map<string, McpAccessRequestRecord>();
  const toolKey = (serverId: string, name: string) => `${serverId}\0${name}`;
  const accessKey = (serverId: string, caller: McpCallerRef) =>
    `${serverId}\0${mcpCallerKey(caller)}`;
  const copy = <Value>(value: Value): Value => structuredClone(value);
  const nameTaken = (id: string, name: string, slug: string) =>
    [...servers.values()].some(
      (each) =>
        each.id !== id &&
        (each.name.toLowerCase() === name.toLowerCase() || each.slug === slug),
    );
  const newest = () =>
    [...calls.values()]
      .reverse()
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  return {
    list: () => Promise.resolve([...servers.values()].sort(byName).map(copy)),
    get: (id) => Promise.resolve(copy(servers.get(id))),
    add(server, added) {
      if (nameTaken(server.id, server.name, server.slug)) {
        return Promise.resolve("name_taken");
      }
      servers.set(server.id, copy(server));
      for (const tool of added) {
        tools.set(toolKey(tool.serverId, tool.name), copy(tool));
      }
      return Promise.resolve("added");
    },
    update(id, changes) {
      const kept = servers.get(id);
      if (kept === undefined) {
        return Promise.resolve(undefined);
      }
      const updated = { ...kept, ...copy(changes) };
      if (nameTaken(id, updated.name, updated.slug)) {
        return Promise.resolve("name_taken");
      }
      servers.set(id, updated);
      return Promise.resolve(copy(updated));
    },
    remove(id) {
      const kept = servers.get(id);
      servers.delete(id);
      for (const [key, { serverId }] of tools) {
        if (serverId === id) {
          tools.delete(key);
        }
      }
      for (const [key, { serverId }] of access) {
        if (serverId === id) {
          access.delete(key);
        }
      }
      for (const [key, { serverId }] of requests) {
        if (serverId === id) {
          requests.delete(key);
        }
      }
      return Promise.resolve(copy(kept));
    },
    tools: (serverId) =>
      Promise.resolve(
        [...tools.values()]
          .filter(
            (tool) => serverId === undefined || tool.serverId === serverId,
          )
          .sort((a, b) => a.position - b.position)
          .map(copy),
      ),
    saveTools(saved) {
      for (const tool of saved) {
        if (servers.has(tool.serverId)) {
          tools.set(toolKey(tool.serverId, tool.name), copy(tool));
        }
      }
      return Promise.resolve();
    },
    removeTools(serverId, names) {
      for (const name of names) {
        tools.delete(toolKey(serverId, name));
      }
      return Promise.resolve();
    },
    access: () => Promise.resolve([...access.values()].map(copy)),
    serversOf: (caller) =>
      Promise.resolve(
        [...access.values()]
          .filter((each) => mcpCallerKey(each.caller) === mcpCallerKey(caller))
          .map(({ serverId }) => serverId),
      ),
    setAccess(serverId, caller, allowed, at) {
      const key = accessKey(serverId, caller);
      const had = access.has(key);
      if (allowed && !had) {
        access.set(key, { serverId, caller: copy(caller), createdAt: at });
      } else if (!allowed) {
        access.delete(key);
      }
      return Promise.resolve(had !== allowed);
    },
    addAccessRequest(request) {
      if (
        [...requests.values()].some(
          ({ serverId, agentId, status }) =>
            status === "waiting" &&
            serverId === request.serverId &&
            agentId === request.agentId,
        )
      ) {
        return Promise.resolve("waiting");
      }
      requests.set(request.id, copy(request));
      return Promise.resolve("added");
    },
    setAccessRequestNotice(id, noticeId) {
      const kept = requests.get(id);
      if (kept !== undefined) {
        requests.set(id, { ...kept, noticeId });
      }
      return Promise.resolve();
    },
    waitingAccessRequests: () =>
      Promise.resolve(
        [...requests.values()]
          .filter(({ status }) => status === "waiting")
          .map(copy),
      ),
    lastDeclined: (serverId, agentId) =>
      Promise.resolve(
        copy(
          [...requests.values()]
            .filter(
              (each) =>
                each.status === "declined" &&
                each.serverId === serverId &&
                each.agentId === agentId,
            )
            .at(-1),
        ),
      ),
    endAccessRequest(id, status, at, by) {
      const kept = requests.get(id);
      if (kept?.status !== "waiting") {
        return Promise.resolve(false);
      }
      requests.set(id, { ...kept, status, answeredAt: at, answeredBy: by });
      return Promise.resolve(true);
    },
    addCall(call) {
      calls.set(call.id, copy(call));
      return Promise.resolve();
    },
    updateCall(id, changes) {
      const kept = calls.get(id);
      if (kept !== undefined) {
        calls.set(id, { ...kept, ...copy(changes) });
      }
      return Promise.resolve();
    },
    calls: (serverId, { limit, caller }) =>
      Promise.resolve(
        newest()
          .filter(
            (call) =>
              call.serverId === serverId &&
              (caller === undefined ||
                mcpCallerKey(call.caller) === mcpCallerKey(caller)),
          )
          .slice(0, limit)
          .map(copy),
      ),
    callSummaries() {
      const summaries = new Map<string, McpCallSummary>();
      for (const call of newest()) {
        const key = accessKey(call.serverId, call.caller);
        const kept = summaries.get(key);
        summaries.set(
          key,
          kept === undefined
            ? {
                serverId: call.serverId,
                caller: call.caller,
                calls: 1,
                last: copy(call),
              }
            : { ...kept, calls: kept.calls + 1 },
        );
      }
      return Promise.resolve([...summaries.values()]);
    },
    waitingCalls: () =>
      Promise.resolve(
        [...calls.values()]
          .filter(({ outcome }) => outcome === "waiting")
          .map(copy),
      ),
    deleteCallsBefore(before) {
      let deleted = 0;
      for (const [id, { startedAt }] of calls) {
        if (startedAt < before) {
          calls.delete(id);
          deleted += 1;
        }
      }
      for (const [id, { answeredAt }] of requests) {
        if (answeredAt !== null && answeredAt < before) {
          requests.delete(id);
          deleted += 1;
        }
      }
      return Promise.resolve(deleted);
    },
  };
}

const toServer = (row: typeof mcpServers.$inferSelect): McpServerRecord => ({
  ...row,
  auth: row.auth as McpAuthKind,
  oauth: row.oauth === null ? null : mcpOAuthSchema.parse(row.oauth),
  state: row.state as McpStoredState,
  errorKind: row.errorKind as McpErrorKind | null,
});
const toTool = (row: typeof mcpServerTools.$inferSelect): McpToolRecord => ({
  ...row,
  setting: row.setting as McpToolSetting,
  suggestion: row.suggestion as McpToolSetting,
  review: row.review as McpToolReview | null,
  previous:
    row.previous === null ? null : mcpToolDefinitionSchema.parse(row.previous),
});
const toAccessRequest = (
  row: typeof mcpAccessRequests.$inferSelect,
): McpAccessRequestRecord => ({
  ...row,
  status: row.status as McpAccessRequestRecord["status"],
});
const toCall = ({
  callerKind,
  callerId,
  ...row
}: typeof mcpCalls.$inferSelect): McpCallRecord => ({
  ...row,
  caller: { kind: callerKind as McpCallerKind, id: callerId },
  outcome: row.outcome as McpCallOutcome,
  place: row.place as McpFaultPlace | null,
  errorKind: row.errorKind as McpErrorKind | null,
  refusal: row.refusal as McpRefusal | null,
  answer: row.answer as McpCallRecord["answer"],
});

/** Whether a write failed because a name or slug is in use. */
const isTaken = (error: unknown): boolean => {
  for (
    let at: unknown = error;
    at instanceof Error;
    at = (at as { cause?: unknown }).cause
  ) {
    if ((at as { code?: unknown }).code === "23505") {
      return true;
    }
  }
  return false;
};

/** Keeps MCP Servers in the `mcp_*` tables. */
export function databaseMcpServerStore(db: Database): McpServerStore {
  const calledBy = (caller: McpCallerRef) =>
    and(eq(mcpCalls.callerKind, caller.kind), eq(mcpCalls.callerId, caller.id));
  return {
    async list() {
      const rows = await db.select().from(mcpServers);
      return rows.map(toServer).sort(byName);
    },
    async get(id) {
      const [row] = await db
        .select()
        .from(mcpServers)
        .where(eq(mcpServers.id, id));
      return row === undefined ? undefined : toServer(row);
    },
    async add(server, tools) {
      try {
        await db.transaction(async (tx) => {
          await tx.insert(mcpServers).values(server);
          if (tools.length > 0) {
            await tx.insert(mcpServerTools).values([...tools]);
          }
        });
        return "added";
      } catch (error) {
        if (isTaken(error)) {
          return "name_taken";
        }
        throw error;
      }
    },
    async update(id, changes) {
      try {
        const [row] = await db
          .update(mcpServers)
          .set(changes)
          .where(eq(mcpServers.id, id))
          .returning();
        return row === undefined ? undefined : toServer(row);
      } catch (error) {
        if (isTaken(error)) {
          return "name_taken";
        }
        throw error;
      }
    },
    async remove(id) {
      const [row] = await db
        .delete(mcpServers)
        .where(eq(mcpServers.id, id))
        .returning();
      return row === undefined ? undefined : toServer(row);
    },
    async tools(serverId) {
      const rows = await db
        .select()
        .from(mcpServerTools)
        .where(
          serverId === undefined
            ? undefined
            : eq(mcpServerTools.serverId, serverId),
        )
        .orderBy(asc(mcpServerTools.position));
      return rows.map(toTool);
    },
    async saveTools(tools) {
      await db.transaction(async (tx) => {
        for (const tool of tools) {
          // Nothing to write to, if the server went while it was asked.
          const [server] = await tx
            .select({ id: mcpServers.id })
            .from(mcpServers)
            .where(eq(mcpServers.id, tool.serverId))
            .for("key share");
          if (server === undefined) {
            continue;
          }
          await tx
            .insert(mcpServerTools)
            .values(tool)
            .onConflictDoUpdate({
              target: [mcpServerTools.serverId, mcpServerTools.name],
              set: tool,
            });
        }
      });
    },
    async removeTools(serverId, names) {
      if (names.length > 0) {
        await db
          .delete(mcpServerTools)
          .where(
            and(
              eq(mcpServerTools.serverId, serverId),
              inArray(mcpServerTools.name, [...names]),
            ),
          );
      }
    },
    async access() {
      const rows = await db
        .select()
        .from(mcpServerAccess)
        .orderBy(asc(mcpServerAccess.createdAt));
      return rows.map(({ serverId, callerKind, callerId, createdAt }) => ({
        serverId,
        caller: { kind: callerKind as McpCallerKind, id: callerId },
        createdAt,
      }));
    },
    async serversOf(caller) {
      const rows = await db
        .select({ serverId: mcpServerAccess.serverId })
        .from(mcpServerAccess)
        .where(
          and(
            eq(mcpServerAccess.callerKind, caller.kind),
            eq(mcpServerAccess.callerId, caller.id),
          ),
        );
      return rows.map(({ serverId }) => serverId);
    },
    async setAccess(serverId, caller, allowed, at) {
      const row = {
        serverId,
        callerKind: caller.kind,
        callerId: caller.id,
      };
      const changed = allowed
        ? await db
            .insert(mcpServerAccess)
            .values({ ...row, createdAt: at })
            .onConflictDoNothing()
            .returning({ id: mcpServerAccess.serverId })
        : await db
            .delete(mcpServerAccess)
            .where(
              and(
                eq(mcpServerAccess.serverId, serverId),
                eq(mcpServerAccess.callerKind, caller.kind),
                eq(mcpServerAccess.callerId, caller.id),
              ),
            )
            .returning({ id: mcpServerAccess.serverId });
      return changed.length > 0;
    },
    async addAccessRequest(request) {
      const added = await db
        .insert(mcpAccessRequests)
        .values(request)
        .onConflictDoNothing()
        .returning({ id: mcpAccessRequests.id });
      return added.length > 0 ? "added" : "waiting";
    },
    async setAccessRequestNotice(id, noticeId) {
      await db
        .update(mcpAccessRequests)
        .set({ noticeId })
        .where(eq(mcpAccessRequests.id, id));
    },
    async waitingAccessRequests() {
      const rows = await db
        .select()
        .from(mcpAccessRequests)
        .where(eq(mcpAccessRequests.status, "waiting"));
      return rows.map(toAccessRequest);
    },
    async lastDeclined(serverId, agentId) {
      const [row] = await db
        .select()
        .from(mcpAccessRequests)
        .where(
          and(
            eq(mcpAccessRequests.status, "declined"),
            eq(mcpAccessRequests.serverId, serverId),
            eq(mcpAccessRequests.agentId, agentId),
          ),
        )
        .orderBy(desc(mcpAccessRequests.answeredAt))
        .limit(1);
      return row === undefined ? undefined : toAccessRequest(row);
    },
    async endAccessRequest(id, status, at, by) {
      const ended = await db
        .update(mcpAccessRequests)
        .set({ status, answeredAt: at, answeredBy: by })
        .where(
          and(
            eq(mcpAccessRequests.id, id),
            eq(mcpAccessRequests.status, "waiting"),
          ),
        )
        .returning({ id: mcpAccessRequests.id });
      return ended.length > 0;
    },
    async addCall({ caller, ...call }) {
      await db
        .insert(mcpCalls)
        .values({ ...call, callerKind: caller.kind, callerId: caller.id });
    },
    async updateCall(id, changes) {
      await db.update(mcpCalls).set(changes).where(eq(mcpCalls.id, id));
    },
    async calls(serverId, { limit, caller }) {
      const rows = await db
        .select()
        .from(mcpCalls)
        .where(
          and(
            eq(mcpCalls.serverId, serverId),
            caller === undefined ? undefined : calledBy(caller),
          ),
        )
        .orderBy(desc(mcpCalls.startedAt), desc(mcpCalls.id))
        .limit(limit);
      return rows.map(toCall);
    },
    async callSummaries() {
      const by = [mcpCalls.serverId, mcpCalls.callerKind, mcpCalls.callerId];
      const rows = await db
        .selectDistinctOn(by, {
          call: mcpCalls,
          calls:
            sql<string>`count(*) over (partition by ${mcpCalls.serverId}, ${mcpCalls.callerKind}, ${mcpCalls.callerId})`.as(
              "calls_count",
            ),
        })
        .from(mcpCalls)
        .orderBy(...by, desc(mcpCalls.startedAt), desc(mcpCalls.id));
      return rows.map(({ call, calls }) => {
        const last = toCall(call);
        return {
          serverId: last.serverId,
          caller: last.caller,
          calls: Number(calls),
          last,
        };
      });
    },
    async waitingCalls() {
      const rows = await db
        .select()
        .from(mcpCalls)
        .where(eq(mcpCalls.outcome, "waiting"));
      return rows.map(toCall);
    },
    async deleteCallsBefore(before) {
      const deleted = await db
        .delete(mcpCalls)
        .where(lt(mcpCalls.startedAt, before));
      const requests = await db
        .delete(mcpAccessRequests)
        .where(lt(mcpAccessRequests.answeredAt, before));
      return (deleted.rowCount ?? 0) + (requests.rowCount ?? 0);
    },
  };
}
