import { subjectOf, type EventType } from "@ai-office/events/schema";
import {
  apiErrorSchema,
  managerChatFileListSchema,
  managerScreenSchema,
  openDecisionDetailSchema,
  openDecisionListSchema,
  progressSchema,
  startableIssueListSchema,
  startSummarySchema,
  type StartSummary,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { z } from "zod";

import { getJson, sendDelete, sendJson } from "../api.ts";
import { useEventStream } from "../event-stream.ts";
import { noticesKey } from "../notices.ts";
import { sessionQuery } from "../session.ts";

// The Manager Screen's queries and what it sends (its PRD, FR-477 to
// FR-511). What waits for the Owner, the work under way and the Next Steps
// are read together, and again whenever an event may have changed them.

const floorUrl = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}`;

const screenKey = (floorId: string) =>
  ["floors", floorId, "manager-screen"] as const;

/** `GET /api/floors/:floorId/manager-screen`. */
export const managerScreenQuery = (floorId: string) =>
  queryOptions({
    queryKey: [...screenKey(floorId), "state"],
    queryFn: () =>
      getJson(`${floorUrl(floorId)}/manager-screen`, managerScreenSchema),
  });

/** `GET /api/floors/:floorId/startable-issues`. */
export const startableIssuesQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "startable-issues"],
    queryFn: () =>
      getJson(
        `${floorUrl(floorId)}/startable-issues`,
        startableIssueListSchema,
      ),
  });

/** `GET /api/floors/:floorId/progress`. */
export const progressQuery = (floorId: string) =>
  queryOptions({
    queryKey: [...screenKey(floorId), "progress"],
    queryFn: () => getJson(`${floorUrl(floorId)}/progress`, progressSchema),
  });

const openDecisionsKey = ["open-decisions"] as const;

/** `GET /api/open-decisions`: every Floor's. */
export const openDecisionsQuery = queryOptions({
  queryKey: openDecisionsKey,
  queryFn: () => getJson("/api/open-decisions", openDecisionListSchema),
});

/** `GET /api/floors/:floorId/open-decisions/:id`: one alone. */
export const openDecisionQuery = (floorId: string, id: string) =>
  queryOptions({
    queryKey: [...screenKey(floorId), "decision", id],
    queryFn: () =>
      getJson(
        `${floorUrl(floorId)}/open-decisions/${encodeURIComponent(id)}`,
        openDecisionDetailSchema,
      ),
  });

const documentDirectories = [
  "docs/product-requirements-document",
  "docs/architectural-decision-record",
] as const;

/** The PRDs and ADRs on the Floor's default branch, for making issues. */
export const planDocumentsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "manager-chat-files", "documents"],
    queryFn: async () => {
      const lists = await Promise.all(
        documentDirectories.map((directory) =>
          getJson(
            `${floorUrl(floorId)}/manager-chat/files?query=${encodeURIComponent(`${directory}/`)}`,
            managerChatFileListSchema,
          ),
        ),
      );
      return lists.flatMap(({ files }, index) =>
        files.filter(
          (path) =>
            path.startsWith(`${documentDirectories[index] ?? ""}/`) &&
            path.endsWith(".md"),
        ),
      );
    },
    staleTime: 30_000,
  });

/** The events after which something on the screen may read otherwise. */
const screenEventTypes: readonly EventType[] = [
  "notice.raised",
  "notice.dismissed",
  "notice.acted_on",
  "batch.planned",
  "batch.approved",
  "batch.started",
  "batch.finished",
  "issue.picked_up",
  "issue.assigned",
  "issue.label_changed",
  "grilling.session_changed",
  "grilling.issue_filed",
  "pull_request.opened",
  "pull_request.merged",
  "new_product.started",
  "new_product.step_reached",
  "new_product.removed",
  "config.changed",
  "floor.stopped",
  "floor.continued",
];

/** Events often come several at once: the screen is read once for them. */
const settleMs = 300;

/**
 * Keeps the screen's queries current while mounted, one Floor's or, for
 * the list of every Floor's Open Decisions, all of them: read again when
 * an event may have changed them, and whenever the stream (re)opens.
 * Answers with a way to read them again now.
 */
export function useLiveScreen(floorId?: string): () => void {
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: openDecisionsKey });
    if (floorId !== undefined) {
      void queryClient.invalidateQueries({ queryKey: screenKey(floorId) });
    }
  }, [queryClient, floorId]);
  const { status } = useEventStream(
    { types: screenEventTypes },
    {
      maxEvents: 1,
      onEvent: ({ event }) => {
        const about = subjectOf(event).floorId;
        if (
          floorId === undefined ||
          about === null ||
          about === floorId ||
          event.type.startsWith("new_product.")
        ) {
          clearTimeout(timer.current);
          timer.current = setTimeout(refresh, settleMs);
        }
      },
    },
  );
  useEffect(() => {
    if (status === "open") {
      refresh();
    }
  }, [status, refresh]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return refresh;
}

/** What a request gave, or why it was refused. */
export type Sent<Body> =
  | { readonly ok: true; readonly body: Body }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      /** The summary as it is now, when that is why. */
      readonly summary?: StartSummary | undefined;
    };

const refusedSchema = apiErrorSchema.extend({
  summary: startSummarySchema.optional().catch(undefined),
});

/** Sends the screen's requests as the signed-in Owner; `ready` once it can. */
export function useScreenSender(floorId?: string) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const csrf = session?.csrfToken;

  const send = async <Body>(
    method: "POST" | "DELETE",
    url: string,
    body: unknown,
    schema: { parse(data: unknown): Body },
  ): Promise<Sent<Body>> => {
    try {
      const response = await (method === "DELETE"
        ? sendDelete(url, csrf)
        : sendJson("POST", url, body, csrf));
      const text = await response.text();
      const data: unknown = text === "" ? null : JSON.parse(text);
      if (response.ok) {
        return { ok: true, body: schema.parse(data) };
      }
      const refused = refusedSchema.safeParse(data).data;
      return {
        ok: false,
        code: refused?.error ?? "unexpected_response",
        message:
          refused?.message ??
          refused?.problems?.join(" ") ??
          `The server answered ${String(response.status)}.`,
        summary: refused?.summary,
      };
    } catch {
      return {
        ok: false,
        code: "unreachable",
        message:
          "AI Office could not be reached. Your answers are kept: try again.",
      };
    } finally {
      void queryClient.invalidateQueries({ queryKey: noticesKey });
      void queryClient.invalidateQueries({ queryKey: openDecisionsKey });
      if (floorId !== undefined) {
        void queryClient.invalidateQueries({ queryKey: screenKey(floorId) });
      }
    }
  };

  return {
    ready: session !== undefined,
    post: <Body>(
      url: string,
      body: unknown,
      schema: { parse(data: unknown): Body },
    ) => send("POST", url, body, schema),
    remove: <Body>(url: string, schema: { parse(data: unknown): Body }) =>
      send("DELETE", url, undefined, schema),
  };
}

/** For an answer whose body is not used. */
export const anyBody = z.unknown();

export { floorUrl };
