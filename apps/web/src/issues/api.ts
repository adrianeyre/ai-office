import { subjectOf, type EventType } from "@ai-office/events/schema";
import {
  agentChoicesSchema,
  csrfHeader,
  issueDetailSchema,
  issueErrorCodes,
  issueListSchema,
  type IssueListRequest,
} from "@ai-office/shared";
import {
  keepPreviousData,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";

import { ApiRequestError, getJson, readApiError, sendJson } from "../api.ts";
import { useEventStream } from "../event-stream.ts";
import { noticesKey } from "../notices.ts";
import { sessionQuery } from "../session.ts";

// What the Issues page (its PRD) reads and sends: the list, one issue's
// panel, and the Agents to choose from, each read again as AI Office's
// events say that something changed.

/** Every reading of the page's starts with this, so all go stale together. */
export const issuesKey = ["issues"] as const;

/** How often the list is read again whatever happens, in milliseconds. */
export const issuesRefreshMs = 30_000;

/** How long the page waits after an event for more before reading again. */
export const issueEventDebounceMs = 500;

/**
 * The list. A POST, so that what is searched for is in no log; read quietly,
 * as it is read again and again (the Activity indicator is for what the
 * Owner asked for).
 */
export const issueListQuery = (request: IssueListRequest, csrf?: string) =>
  queryOptions({
    queryKey: [...issuesKey, "list", request],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/issues/list", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(csrf === undefined ? {} : { [csrfHeader]: csrf }),
        },
        body: JSON.stringify(request),
        signal,
      });
      if (!response.ok) {
        throw new ApiRequestError(
          response.status,
          await readApiError(response),
        );
      }
      return issueListSchema.parse(await response.json());
    },
    enabled: csrf !== undefined,
    // What was found stays, until what is looked for now is.
    placeholderData: keepPreviousData,
    refetchInterval: issuesRefreshMs,
  });

const issueUrl = (floorId: string, issue: number): string =>
  `/api/floors/${encodeURIComponent(floorId)}/issues/${String(issue)}`;

export const issueDetailQuery = (floorId: string, issue: number) =>
  queryOptions({
    queryKey: [...issuesKey, "detail", floorId, issue],
    queryFn: () => getJson(issueUrl(floorId, issue), issueDetailSchema),
    refetchInterval: issuesRefreshMs,
  });

export const agentChoicesQuery = (floorId: string, issue: number) =>
  queryOptions({
    queryKey: [...issuesKey, "agents", floorId, issue],
    queryFn: () =>
      getJson(`${issueUrl(floorId, issue)}/agents`, agentChoicesSchema),
    staleTime: 0,
  });

/** The events after which an issue may be, or read, otherwise. */
export const issueEventTypes: readonly EventType[] = [
  "repository.issues_changed",
  "issue.agent_choice_removed",
  "issue.agent_chosen",
  "issue.assigned",
  "issue.closed",
  "issue.label_changed",
  "issue.picked_up",
  "issue.reopened",
  "issue.routed",
  "issue.triaged",
  "sandbox.started",
  "sandbox.stopped",
  "agent.queue_changed",
  "agent.status_changed",
  "agent.created",
  "agent.removed",
  "batch.planned",
  "batch.approved",
  "batch.started",
  "batch.finished",
  "branch.pushed",
  "cap.reached",
  "config.changed",
  "floor.created",
  "floor.archived",
  "floor.renamed",
  "floor.stopped",
  "floor.continued",
  "manager.issue_filed",
  "notice.raised",
  "notice.dismissed",
  "notice.acted_on",
  "owner.comment",
  "plan.changes_requested",
  "preview.running",
  "preview.stopped",
  "pull_request.opened",
  "pull_request.merged",
  "qa.reported",
  "request.adopted",
  "request.dismissed",
  "review.posted",
];

/**
 * Keeps the page current while mounted (FR-797): read again once a burst of
 * events ends, and when the stream (re)opens. Answers with a way to read it
 * again now.
 */
export function useLiveIssues(floorId: string | undefined): () => void {
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const again = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: issuesKey });
  }, [queryClient]);
  const { status } = useEventStream(
    { types: [...issueEventTypes] },
    {
      maxEvents: 1,
      onEvent: ({ event }) => {
        const about = subjectOf(event).floorId;
        if (floorId !== undefined && about !== null && about !== floorId) {
          return;
        }
        // Not put off by each new event, or a busy Office is never read.
        timer.current ??= setTimeout(() => {
          timer.current = undefined;
          again();
        }, issueEventDebounceMs);
      },
    },
  );
  useEffect(() => {
    if (status === "open") {
      again();
    }
  }, [status, again]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  return again;
}

/** What an action answered, in words when it was refused. */
export type Acted =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Sends the page's actions as the signed-in Owner; `ready` once it can. */
export function useIssueSender() {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const csrf = session?.csrfToken;
  const send = async (
    method: "POST" | "PUT" | "DELETE",
    url: string,
    body: unknown,
    headers?: Readonly<Record<string, string>>,
  ): Promise<Acted> => {
    let answer: Acted;
    try {
      const response = await sendJson(method, url, body, csrf, headers);
      if (response.ok) {
        answer = { ok: true };
      } else {
        const { error, message, problems } = await readApiError(response);
        answer = {
          ok: false,
          code: error,
          message: problems?.join(" ") ?? message ?? "That did not work.",
        };
      }
    } catch (failure) {
      answer = {
        ok: false,
        code: "unreachable",
        message: failure instanceof Error ? failure.message : String(failure),
      };
    }
    // Done or refused, what the page has read may no longer be so.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: issuesKey }),
      ...(answer.ok
        ? [queryClient.invalidateQueries({ queryKey: noticesKey })]
        : []),
    ]);
    return answer;
  };
  return {
    ready: csrf !== undefined,
    csrf,
    send,
    choose: (
      floorId: string,
      issue: number,
      body: {
        readonly agentId: string;
        readonly mark: string;
        readonly handOver: boolean;
      },
    ) => send("PUT", `${issueUrl(floorId, issue)}/agent`, body),
    letManagerChoose: (floorId: string, issue: number, mark: string) =>
      send("DELETE", `${issueUrl(floorId, issue)}/agent`, { mark }),
  };
}

export { issueErrorCodes, issueUrl };

const lastFloorKey = "ai-office:issues-floor";

/** The Floor the page last showed; undefined for All Floors, or none kept. */
export function lastIssuesFloor(): string | undefined {
  try {
    const kept = globalThis.localStorage.getItem(lastFloorKey);
    return kept === null || kept === "" ? undefined : kept;
  } catch {
    // A private window, or storage turned off.
    return undefined;
  }
}

/** Remembers what the page shows, for the next time it opens. */
export function rememberIssuesFloor(floorId: string | undefined): void {
  try {
    globalThis.localStorage.setItem(lastFloorKey, floorId ?? "");
  } catch {
    // Not kept: the page opens on All Floors next time.
  }
}
