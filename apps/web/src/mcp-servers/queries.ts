import {
  mcpCallListSchema,
  mcpLiveMessageSchema,
  mcpLivePath,
  mcpOverviewSchema,
  mcpServerDetailSchema,
  type ApiError,
  type McpCallerRef,
  type McpLiveMessage,
} from "@ai-office/shared";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { getJson } from "../api.ts";
import { eventSources, type EventSourceLike } from "../event-stream.ts";
import { sessionQuery } from "../session.ts";

// What the MCP Servers page reads, and how it stays true (MCP Servers PRD,
// FR-304): one live stream says when a real call starts and ends, and when
// anything the page shows has changed, which is then read again.

const root = ["mcp-servers"] as const;

export const mcpOverviewQuery = queryOptions({
  queryKey: [...root, "overview"],
  queryFn: () => getJson("/api/mcp-servers", mcpOverviewSchema),
  // A caller's own fault is shown for a while, then goes with no event.
  refetchInterval: 60_000,
});

export const mcpServerPath = (serverId: string): string =>
  `/api/mcp-servers/${encodeURIComponent(serverId)}`;

export const mcpDetailQuery = (serverId: string) =>
  queryOptions({
    queryKey: [...root, "detail", serverId],
    queryFn: () => getJson(mcpServerPath(serverId), mcpServerDetailSchema),
  });

/** A server's recent calls: every caller's, or one's. */
export const mcpCallsQuery = (serverId: string, caller?: McpCallerRef) =>
  queryOptions({
    queryKey: [
      ...root,
      "calls",
      serverId,
      caller?.kind ?? null,
      caller?.id ?? null,
    ],
    queryFn: async () => {
      const only =
        caller === undefined
          ? ""
          : `?${new URLSearchParams({ kind: caller.kind, id: caller.id }).toString()}`;
      return (
        await getJson(
          `${mcpServerPath(serverId)}/calls${only}`,
          mcpCallListSchema,
        )
      ).calls;
    },
  });

/** What an MCP Servers request was refused with: maybe the server's words. */
export interface McpApiError extends ApiError {
  readonly details?: string;
  /** The host to agree to sign in at, where it is not the server's own. */
  readonly signInAt?: string;
}

/** The refusal `response` carries, or a general one. */
export async function readMcpError(response: Response): Promise<McpApiError> {
  const body = (await response.json().catch(() => undefined)) as
    Partial<Record<keyof McpApiError, unknown>> | undefined;
  return {
    error: typeof body?.error === "string" ? body.error : "unexpected_response",
    message:
      typeof body?.message === "string"
        ? body.message
        : `The server answered ${String(response.status)}.`,
    ...(Array.isArray(body?.problems)
      ? { problems: body.problems.map(String) }
      : {}),
    ...(typeof body?.details === "string" ? { details: body.details } : {}),
    ...(typeof body?.signInAt === "string" ? { signInAt: body.signInAt } : {}),
  };
}

/** `EventSource.CLOSED`: the browser will not reconnect by itself. */
const closed = 2;
const maxBackoffMs = 30_000;
/** Several changes together are read once. */
const settleMs = 150;

/**
 * Follows the live stream while the page is open: `onCall` is told of each
 * real call, and what changed is read again.
 */
export function useMcpLive(
  onCall?: (call: Extract<McpLiveMessage, { type: "call" }>) => void,
): void {
  const queryClient = useQueryClient();
  const told = useRef(onCall);
  useEffect(() => {
    told.current = onCall;
  });
  useEffect(() => {
    let source: EventSourceLike | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let reading: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const readAgain = () => {
      reading ??= setTimeout(() => {
        reading = undefined;
        void queryClient.invalidateQueries({ queryKey: root });
      }, settleMs);
    };
    const open = () => {
      const current = eventSources.open(mcpLivePath);
      source = current;
      current.onopen = () => {
        // What changed while it was not connected was not told.
        if (failures > 0) {
          readAgain();
        }
        failures = 0;
      };
      current.onmessage = ({ data }) => {
        let body: unknown;
        try {
          body = JSON.parse(data);
        } catch {
          return;
        }
        const message = mcpLiveMessageSchema.safeParse(body);
        if (!message.success) {
          return;
        }
        if (message.data.type === "call") {
          told.current?.(message.data);
        } else {
          readAgain();
        }
      };
      current.onerror = () => {
        failures += 1;
        if (current.readyState !== closed) {
          return;
        }
        current.close();
        void queryClient.invalidateQueries({ queryKey: sessionQuery.queryKey });
        retry = setTimeout(
          open,
          Math.min(maxBackoffMs, 1000 * 2 ** (failures - 1)),
        );
      };
    };
    open();
    return () => {
      clearTimeout(retry);
      clearTimeout(reading);
      source?.close();
    };
  }, [queryClient]);
}
