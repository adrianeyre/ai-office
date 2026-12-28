import {
  mcpCallerKey,
  mcpErrorWords,
  type McpCaller,
  type McpOverview,
  type McpServer,
  type McpServerRemoved,
} from "@ai-office/shared";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, useId, type ReactNode } from "react";

import { TableFrame } from "@/components/ui/table-frame.tsx";

import { mayUse } from "./access.tsx";
import { CallerPanel, callsText } from "./caller-panel.tsx";
import {
  CallerIcon,
  ServiceIcon,
  StateBadge,
  aboutTokensText,
  callerAbout,
  faultText,
  givenText,
  namesText,
  tookText,
  whenText,
} from "./look.tsx";
import { found, groupsOf, type McpSelection } from "./map-layout.ts";
import { ServerPanel } from "./server-panel.tsx";

// The table (MCP Servers PRD, FR-306): everything the map shows, and the
// same panels and switches, opened under their row. It is what phones get.

const cell = "border-b px-3 py-2.5 align-top";
const head = "border-b px-3 py-2 text-left";
/** Columns a phone does without; the row says them under its name. */
const wide = "hidden md:table-cell";

/** The button that opens a row. */
function Opener({
  open,
  controls,
  label,
  children,
  onToggle,
}: {
  open: boolean;
  controls: string;
  label: string;
  children: ReactNode;
  onToggle: () => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      aria-label={label}
      className="flex w-full items-center gap-2 rounded-md text-left font-medium pointer-coarse:min-h-11"
      onClick={onToggle}
    >
      <Chevron aria-hidden className="size-4 shrink-0 opacity-70" />
      {children}
    </button>
  );
}

/** What is wrong with a caller's lines, in short. */
const faultsOf = (caller: McpCaller, servers: readonly McpServer[]) =>
  servers.flatMap((server) => {
    const access = server.access.find(
      (given) => mcpCallerKey(given.caller) === mcpCallerKey(caller),
    );
    return access?.fault == null
      ? []
      : [`${server.name}: ${faultText(access.fault, server.name)}`];
  });

export function McpTable({
  overview,
  search,
  selection,
  tab,
  onSelect,
  onRemoved,
}: {
  overview: McpOverview;
  search: string;
  selection: McpSelection | undefined;
  tab?: string | undefined;
  onSelect: (selection: McpSelection | undefined) => void;
  onRemoved: (name: string, removed: McpServerRemoved) => void;
}) {
  const id = useId();
  const { servers, callers, nothing } = found(overview, search);
  if (nothing) {
    return null;
  }
  return (
    <div className="space-y-6" data-testid="mcp-table">
      <TableFrame label="MCP Servers, scrollable">
        <table className="w-full text-sm">
          <caption className="sr-only">MCP Servers and how each is</caption>
          <thead>
            <tr>
              <th scope="col" className={head}>
                Server
              </th>
              <th scope="col" className={head}>
                State
              </th>
              <th scope="col" className={`${head} ${wide}`}>
                Tools
              </th>
              <th scope="col" className={`${head} ${wide}`}>
                Who may use it
              </th>
              <th scope="col" className={`${head} ${wide}`}>
                Last answer
              </th>
            </tr>
          </thead>
          <tbody>
            {servers.map((server) => {
              const open =
                selection?.kind === "server" && selection.id === server.id;
              const panel = `${id}-server-${server.id}`;
              const { allow, ask, off, review } = server.toolCounts;
              const who = namesText(
                overview.callers
                  .filter((caller) => mayUse(server, caller))
                  .map(({ name }) => name),
                3,
              );
              const tools = `${String(allow)} allow, ${String(ask)} ask, ${String(off)} off${review > 0 ? `, ${String(review)} to review` : ""}`;
              const takes = `${aboutTokensText(server.toolTokens)} to describe`;
              return (
                <Fragment key={server.id}>
                  <tr data-server-row={server.id}>
                    <th scope="row" className={`${cell} text-left font-normal`}>
                      <Opener
                        open={open}
                        controls={panel}
                        label={`${server.name}'s details`}
                        onToggle={() => {
                          onSelect(
                            open
                              ? undefined
                              : { kind: "server", id: server.id },
                          );
                        }}
                      >
                        <ServiceIcon
                          service={server.service}
                          className="size-7"
                        />
                        <span className="min-w-0 break-words">
                          {server.name}
                        </span>
                      </Opener>
                      <span className="mt-1 block text-xs text-muted-foreground md:hidden">
                        {tools}, {takes}. Used by {who}.
                      </span>
                    </th>
                    <td className={cell}>
                      <StateBadge state={server.state} />
                      {server.error !== null && server.state !== "paused" && (
                        <span className="mt-1 block text-xs text-destructive">
                          {mcpErrorWords(server.error.kind, server.name).what}
                        </span>
                      )}
                    </td>
                    <td className={`${cell} ${wide}`}>
                      {tools}
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {takes}
                      </span>
                    </td>
                    <td className={`${cell} ${wide}`}>{who}</td>
                    <td className={`${cell} ${wide} whitespace-nowrap`}>
                      {server.lastCheckedAt === null
                        ? "Not checked yet"
                        : `${whenText(server.lastCheckedAt)}${server.latencyMs === null ? "" : `, ${tookText(server.latencyMs)}`}`}
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={5} id={panel} className="border-b p-4">
                        <ServerPanel
                          key={server.id}
                          server={server}
                          overview={overview}
                          tab={tab}
                          onRemoved={onRemoved}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </TableFrame>
      <TableFrame label="Agents and API keys, scrollable">
        <table className="w-full text-sm">
          <caption className="sr-only">
            Agents by Floor, and API keys, and what each may use
          </caption>
          <thead>
            <tr>
              <th scope="col" className={head}>
                Agent or API key
              </th>
              <th scope="col" className={head}>
                May use
              </th>
              <th scope="col" className={`${head} ${wide}`}>
                Calls
              </th>
            </tr>
          </thead>
          {groupsOf(callers).map((group) => (
            <tbody key={group.id}>
              <tr>
                <th
                  scope="rowgroup"
                  colSpan={3}
                  className="border-b bg-muted/40 px-3 py-1.5 text-left text-xs font-semibold"
                >
                  {group.name}
                </th>
              </tr>
              {group.callers.map((caller) => {
                const key = mcpCallerKey(caller);
                const open =
                  selection?.kind === "caller" && selection.key === key;
                const panel = `${id}-caller-${key}`;
                const allowed = overview.servers.filter((server) =>
                  mayUse(server, caller),
                );
                const faults = faultsOf(caller, allowed);
                const given = givenText(overview, caller);
                return (
                  <Fragment key={key}>
                    <tr data-caller-row={key}>
                      <th
                        scope="row"
                        className={`${cell} text-left font-normal`}
                      >
                        <Opener
                          open={open}
                          controls={panel}
                          label={`${caller.name}'s MCP Servers`}
                          onToggle={() => {
                            onSelect(
                              open ? undefined : { kind: "caller", key },
                            );
                          }}
                        >
                          <CallerIcon caller={caller} className="opacity-70" />
                          <span className="min-w-0 break-words">
                            {caller.name}
                          </span>
                        </Opener>
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {callerAbout(caller)}
                          {caller.disabled ? ", off" : ""}
                        </span>
                      </th>
                      <td className={cell}>
                        {caller.unable !== null
                          ? `Cannot use tools: ${caller.unable}`
                          : allowed.length === 0
                            ? "Nothing"
                            : namesText(
                                allowed.map(({ name }) => name),
                                5,
                              )}
                        {given !== undefined && (
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {given}
                          </span>
                        )}
                        {faults.map((fault) => (
                          <span
                            key={fault}
                            className="mt-1 block text-xs text-destructive"
                          >
                            {fault}
                          </span>
                        ))}
                      </td>
                      <td className={`${cell} ${wide}`}>
                        {callsText(overview.servers, caller)}
                      </td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={3} id={panel} className="border-b p-4">
                          <CallerPanel caller={caller} overview={overview} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          ))}
        </table>
      </TableFrame>
    </div>
  );
}
