import {
  mcpCallerKey,
  type McpCaller,
  type McpOverview,
  type McpServer,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { AccessSwitches, RiskWarning, Warning, mayUse } from "./access.tsx";
import { RecentCalls } from "./calls.tsx";
import {
  StateBadge,
  aboutTokensText,
  callerAbout,
  faultText,
  givenText,
  placeWords,
  plural,
  whenText,
} from "./look.tsx";
import { mcpOverviewQuery } from "./queries.ts";

// One Agent or API key (MCP Servers PRD, FR-286): which MCP Servers it may
// use, on the MCP Servers page, in the Agent's settings and on the key's
// card alike.

const accessOf = (server: McpServer, caller: McpCaller) =>
  server.access.find(
    (given) => mcpCallerKey(given.caller) === mcpCallerKey(caller),
  );

/** Its calls in all, and its last one, for a key's card. */
export function callsText(
  servers: readonly McpServer[],
  caller: McpCaller,
): string {
  const given = servers.flatMap((server) => accessOf(server, caller) ?? []);
  const calls = given.reduce((sum, access) => sum + access.calls, 0);
  const last = given
    .flatMap(({ lastCallAt }) => lastCallAt ?? [])
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  return last === undefined
    ? "No MCP calls yet"
    : `${plural(calls, "MCP call")}, last ${whenText(last)}`;
}

/** The switches: one for each MCP Server. */
function CallerSwitches({
  caller,
  overview,
}: {
  caller: McpCaller;
  overview: McpOverview;
}) {
  return (
    <AccessSwitches
      servers={overview.servers}
      empty="No MCP Server has been added yet."
      groups={[
        {
          id: "servers",
          name: null,
          switches: overview.servers.map((server) => {
            const access = accessOf(server, caller);
            return {
              server,
              caller,
              label: (
                <span className="flex flex-wrap items-center gap-2">
                  {server.name}
                  <StateBadge state={server.state} />
                </span>
              ),
              name: `${caller.name} may use ${server.name}`,
              about: (
                <>
                  {server.toolCounts.allow + server.toolCounts.ask === 0
                    ? "Every tool is off"
                    : `${plural(server.toolCounts.allow, "tool")} allowed, ${String(server.toolCounts.ask)} asked about, ${aboutTokensText(server.toolTokens)}`}
                  {access !== undefined && access.lastCallAt !== null
                    ? `. ${plural(access.calls, "call")}, last ${whenText(access.lastCallAt)}`
                    : ""}
                  .
                </>
              ),
            };
          }),
        },
      ]}
    />
  );
}

export function CallerPanel({
  caller,
  overview,
}: {
  caller: McpCaller;
  overview: McpOverview;
}) {
  const allowed = overview.servers.filter((server) => mayUse(server, caller));
  const given = givenText(overview, caller);
  const faults = allowed.flatMap((server) => {
    const fault = accessOf(server, caller)?.fault;
    return fault == null ? [] : [{ server, fault }];
  });
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {callerAbout(caller)}
        {caller.disabled
          ? caller.kind === "key"
            ? ". The key is disabled, so its calls are refused"
            : ". It is paused"
          : ""}
        .
      </p>
      {given !== undefined && <p className="text-sm">Its tools: {given}.</p>}
      {caller.unable !== null && (
        <Warning>
          {caller.name} cannot use tools: {caller.unable}
        </Warning>
      )}
      {faults.map(({ server, fault }) => (
        <div
          key={server.id}
          data-testid="mcp-fault"
          className="rounded-lg bg-tone-danger p-3 text-sm text-tone-danger-foreground"
        >
          <p className="font-medium">{faultText(fault, server.name)}</p>
          <p>
            {placeWords[fault.place]}, when {caller.name} used{" "}
            <span className="font-mono text-xs">{fault.tool}</span> with{" "}
            {server.name} at {whenText(fault.at)}.
          </p>
        </div>
      ))}
      <RiskWarning caller={caller} servers={overview.servers} />
      <section aria-labelledby="caller-servers" className="space-y-2">
        <h3 id="caller-servers" className="text-sm font-medium">
          MCP Servers it may use
        </h3>
        <CallerSwitches caller={caller} overview={overview} />
      </section>
      {allowed.length > 0 && (
        <section aria-labelledby="caller-calls" className="space-y-2">
          <h3 id="caller-calls" className="text-sm font-medium">
            Recent calls
          </h3>
          <RecentCalls
            servers={allowed}
            caller={{ kind: caller.kind, id: caller.id }}
          />
        </section>
      )}
    </div>
  );
}

/** Which MCP Servers `id` may use, among an Agent's or key's settings. */
export function CallerMcpServers({
  kind,
  id,
}: {
  kind: McpCaller["kind"];
  id: string;
}) {
  const { data: overview, isError } = useQuery(mcpOverviewQuery);
  const caller = overview?.callers.find(
    (each) => each.kind === kind && each.id === id,
  );
  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        The MCP Servers could not be loaded.
      </p>
    );
  }
  if (overview === undefined || caller === undefined) {
    return null;
  }
  return (
    <section aria-label={`${caller.name}'s MCP Servers`} className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-sm font-medium">MCP Servers</h3>
        <p className="text-xs text-muted-foreground">
          {callsText(overview.servers, caller)}
        </p>
        <Link
          to="/mcp-servers"
          search={{ caller: mcpCallerKey(caller) }}
          className="ml-auto text-xs underline underline-offset-4"
        >
          See it on the map
        </Link>
      </div>
      {caller.unable !== null ? (
        <p className="text-sm text-muted-foreground">
          {caller.name} cannot use tools: {caller.unable}
        </p>
      ) : (
        <>
          <RiskWarning caller={caller} servers={overview.servers} />
          <CallerSwitches caller={caller} overview={overview} />
        </>
      )}
    </section>
  );
}
