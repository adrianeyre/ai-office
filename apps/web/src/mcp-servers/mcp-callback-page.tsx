import { mcpCallbackResponseSchema } from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { PageHeader } from "@/components/ui/page-header.tsx";
import { Spinner } from "@/components/ui/spinner.tsx";

import { sendJson } from "../api.ts";
import { sessionQuery } from "../session.ts";
import { readMcpError } from "./queries.ts";

/** What a service sends the Owner's browser back with (FR-280). */
export interface McpCallback {
  readonly state?: string | undefined;
  readonly code?: string | undefined;
  readonly iss?: string | undefined;
  readonly error?: string | undefined;
  readonly errorDescription?: string | undefined;
}

/**
 * `/mcp-servers/callback`: where a service sends the Owner back after its
 * sign-in. It hands what came to the API once, then goes to the server.
 */
export function McpCallbackPage({
  callback,
  onSignedIn,
}: {
  callback: McpCallback;
  onSignedIn: (serverId: string) => void;
}) {
  const { data: session } = useQuery(sessionQuery);
  const { state, code, error } = callback;
  const nothing =
    state === undefined || (code === undefined && error === undefined);
  const [problem, setProblem] = useState<string>();
  // Each code is handed over once, however often this renders.
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current || session === undefined || nothing) {
      return;
    }
    sent.current = true;
    void (async () => {
      const response = await sendJson(
        "POST",
        "/api/mcp-servers/callback",
        callback,
        session.csrfToken,
      );
      if (!response.ok) {
        const refused = await readMcpError(response);
        setProblem(refused.message ?? "The sign-in did not finish.");
        return;
      }
      const { serverId } = mcpCallbackResponseSchema.parse(
        await response.json(),
      );
      onSignedIn(serverId);
    })();
  }, [callback, nothing, onSignedIn, session]);
  const said = nothing
    ? "The service sent nothing back to finish the sign-in with."
    : problem;
  return (
    <section className="space-y-6">
      <PageHeader
        title="MCP Server sign-in"
        eyebrow={<Link to="/mcp-servers">MCP Servers</Link>}
      />
      {said === undefined ? (
        <p role="status" className="flex items-center gap-2">
          <Spinner />
          Finishing the sign-in…
        </p>
      ) : (
        <>
          <p role="alert" className="text-destructive">
            {said}
          </p>
          <p>
            <Link
              to="/mcp-servers"
              className="font-medium underline underline-offset-4"
            >
              Back to MCP Servers
            </Link>
          </p>
        </>
      )}
    </section>
  );
}
