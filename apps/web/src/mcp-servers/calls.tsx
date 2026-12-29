import {
  visibleText,
  type McpCall,
  type McpCallerRef,
  type McpServer,
} from "@ai-office/shared";
import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { cn } from "@/lib/utils.ts";

import { outcomeText, tookText, whenText } from "./look.tsx";
import { mcpCallsQuery } from "./queries.ts";

// Recent calls (MCP Servers PRD, FR-298): who, which tool, how it went,
// how long it took and its redacted inputs; never what came back.

/** The most calls listed at once. */
const mostCalls = 30;

const inked = (outcome: McpCall["outcome"]): string =>
  outcome === "ok"
    ? "text-mcp-working"
    : outcome === "waiting"
      ? "text-mcp-slow"
      : outcome === "failed"
        ? "text-mcp-broken"
        : "text-muted-foreground";

function Call({ call, withServer }: { call: McpCall; withServer: boolean }) {
  return (
    <li className="item-row px-3 py-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-mono text-xs font-medium break-all">
          {visibleText(call.tool)}
        </span>
        <span className="min-w-0 text-xs text-muted-foreground">
          {withServer ? call.serverName : call.callerName}
        </span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
          {call.durationMs === null ? "" : `${tookText(call.durationMs)} · `}
          <time dateTime={call.startedAt}>{whenText(call.startedAt)}</time>
        </span>
      </div>
      <p className={cn("text-xs font-medium", inked(call.outcome))}>
        {outcomeText(call, call.serverName)}
        {call.answer !== null && call.answeredAt !== null && (
          <span className="font-normal text-muted-foreground">
            {" "}
            ({call.answer === "allowed" ? "allowed once" : "refused"} by{" "}
            {call.answeredBy ?? "the Owner"}, {whenText(call.answeredAt)})
          </span>
        )}
        {call.outcome === "waiting" && call.noticeId !== null && (
          <>
            {" "}
            <Link
              to="/notices"
              search={{ notice: call.noticeId }}
              className="underline underline-offset-4"
            >
              Open the Notice
            </Link>
          </>
        )}
      </p>
      {call.inputs !== "" && call.inputs !== "{}" && (
        <details className="mt-1 text-xs">
          <summary className="w-fit text-muted-foreground">Inputs</summary>
          {/* Focusable, so the keyboard can scroll it (WCAG 2.1.1). */}
          <pre
            tabIndex={0}
            aria-label="Inputs"
            className="mt-1 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono break-words whitespace-pre-wrap"
          >
            {visibleText(call.inputs)}
          </pre>
        </details>
      )}
    </li>
  );
}

/** The latest calls to `servers`: every caller's, or only `caller`'s. */
export function RecentCalls({
  servers,
  caller,
}: {
  servers: readonly McpServer[];
  caller?: McpCallerRef;
}) {
  const answers = useQueries({
    queries: servers.map(({ id }) => mcpCallsQuery(id, caller)),
  });
  if (answers.some(({ isError }) => isError)) {
    return (
      <p role="alert" className="text-sm text-destructive">
        The recent calls could not be loaded.
      </p>
    );
  }
  if (answers.some(({ data }) => data === undefined)) {
    return <p className="text-sm text-muted-foreground">Loading the calls…</p>;
  }
  const calls = answers
    .flatMap(({ data }) => data ?? [])
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, mostCalls);
  return calls.length === 0 ? (
    <p className="text-sm text-muted-foreground">No calls yet.</p>
  ) : (
    <ul aria-label="Recent calls" className="divide-y rounded-lg border">
      {calls.map((call) => (
        <Call key={call.id} call={call} withServer={caller !== undefined} />
      ))}
    </ul>
  );
}
