import {
  mcpCallerKey,
  type McpOverview,
  type McpServer,
  type McpServerRemoved,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { Map as MapIcon, Plus, Rows3, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { PageHeader } from "@/components/ui/page-header.tsx";
import { LoadingMessage } from "@/components/ui/spinner.tsx";
import { cn } from "@/lib/utils.ts";

import { usePhoneView } from "../phone-view.ts";
import { AddServer } from "./add-server.tsx";
import { CallerPanel } from "./caller-panel.tsx";
import { stateLooks } from "./look.tsx";
import {
  collapseFrom,
  groupsOf,
  leastMapWidth,
  found,
  type McpSelection,
} from "./map-layout.ts";
import { McpMap, createCallFeed } from "./mcp-map.tsx";
import { McpTable } from "./mcp-table.tsx";
import { mcpOverviewQuery, useMcpLive } from "./queries.ts";
import { ServerPanel } from "./server-panel.tsx";

// MCP Servers (`/mcp-servers`; MCP Servers PRD, FR-303 to FR-306): the map
// of who may use what and whether it works, the table with the same, and
// the panel of whatever is chosen. What is chosen is in the address, so a
// Notice can lead to it.

export type McpView = "map" | "table";

export interface McpServersSearch {
  readonly server?: string | undefined;
  /** A caller, as `agent:<id>` or `key:<id>`. */
  readonly caller?: string | undefined;
  readonly view?: McpView | undefined;
}

/** Wide enough for the panel to stand beside the map. */
const besideFrom = 1080;
const panelWidth = 400;

/** An element's width, as it changes. */
function useWidth(): [(element: HTMLElement | null) => void, number] {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (element === null) {
      return;
    }
    const measure = () => {
      setWidth(Math.floor(element.getBoundingClientRect().width));
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [element]);
  return [setElement, width];
}

/** The groups closed up, starting with all of them on a busy map. */
function useCollapsed(overview: McpOverview | undefined) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const first = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        overview !== undefined && overview.callers.length > collapseFrom
          ? groupsOf(overview.callers).map(({ id }) => id)
          : [],
      ),
    [overview],
  );
  const collapsed = chosen ?? first;
  const toggle = useCallback(
    (id: string) => {
      setChosen((before) => {
        const next = new Set(before ?? first);
        if (!next.delete(id)) {
          next.add(id);
        }
        return next;
      });
    },
    [first],
  );
  return { collapsed, toggle, setAll: setChosen };
}

/** How many servers are in each state, at a glance. */
function Summary({ servers }: { servers: readonly McpServer[] }) {
  const parts = [
    ["working", "working"],
    ["slow", "slow"],
    ["sign_in_needed", "to sign in to"],
    ["not_working", "not working"],
    ["paused", "paused"],
    ["checking", "being checked"],
  ] as const;
  return (
    <ul
      aria-label="How the servers are"
      className="flex flex-wrap gap-x-4 gap-y-1 text-sm"
    >
      {parts.flatMap(([state, words]) => {
        const count = servers.filter((each) => each.state === state).length;
        const { icon: Icon, ink } = stateLooks[state];
        return count === 0
          ? []
          : [
              <li
                key={state}
                className={cn("flex items-center gap-1.5 font-medium", ink)}
              >
                <Icon aria-hidden className="size-4" />
                {count} {words}
              </li>,
            ];
      })}
    </ul>
  );
}

function Empty({ onAdd }: { onAdd: () => void }) {
  return (
    <div
      data-testid="mcp-empty"
      className="mx-auto max-w-xl space-y-4 rounded-2xl border border-dashed p-8 text-center"
    >
      <h2 className="text-lg font-semibold">Connect your first MCP Server</h2>
      <p className="text-sm text-muted-foreground">
        An MCP Server lets an outside service, such as Slack or Gmail, offer its
        tools to AI: reading a channel, say, or drafting an email. Sign in to
        one here, and choose which Agents and API keys may use it and which
        tools need your answer first. They never see your sign-in.
      </p>
      <Button onClick={onAdd}>
        <Plus aria-hidden />
        Add an MCP Server
      </Button>
    </div>
  );
}

/** The panel of what is chosen: beside the map, or over the page. */
function Panel({
  title,
  beside,
  children,
  onClose,
}: {
  title: string;
  beside: boolean;
  children: ReactNode;
  onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [from] = useState(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  useEffect(() => {
    heading.current?.focus({ preventScroll: beside });
  }, [title, beside]);
  const close = () => {
    onClose();
    from?.focus();
  };
  // A button pressed may be gone, and the focus with it: Escape still closes.
  const closeNow = useRef(close);
  useEffect(() => {
    closeNow.current = close;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && event.target === document.body) {
        closeNow.current();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);
  return (
    <aside
      aria-labelledby="mcp-panel-title"
      data-testid="mcp-panel"
      className={cn(
        "flex flex-col overflow-hidden border bg-card text-card-foreground",
        beside
          ? "sticky top-4 max-h-[calc(100dvh-6rem)] shrink-0 rounded-2xl shadow-sm"
          : "fixed inset-y-0 right-0 z-40 w-[min(26rem,100vw)] shadow-xl",
      )}
      style={beside ? { width: panelWidth } : undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <h2
          id="mcp-panel-title"
          ref={heading}
          tabIndex={-1}
          className="min-w-0 flex-1 truncate font-semibold outline-none"
        >
          {title}
        </h2>
        <Button
          size="icon"
          variant="ghost"
          aria-label={`Close ${title}`}
          onClick={close}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div
        role="region"
        aria-labelledby="mcp-panel-title"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto p-4"
      >
        {children}
      </div>
    </aside>
  );
}

const removedText = (name: string, { signIn }: McpServerRemoved): string =>
  signIn === "withdrawn"
    ? `${name} was removed, and its sign-in was withdrawn there.`
    : signIn === "withdraw_there"
      ? `${name} was removed, and its sign-in deleted here. Withdraw it at ${name} too, where you made it: AI Office cannot.`
      : `${name} was removed.`;

export function McpServersPage({
  search: { server: serverId, caller: callerKey, view },
  onSearchChange,
}: {
  search: McpServersSearch;
  onSearchChange: (search: McpServersSearch) => void;
}) {
  const { data: overview, isError } = useQuery(mcpOverviewQuery);
  const [feed] = useState(createCallFeed);
  useMcpLive(feed.tell);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string>();
  const [said, setSaid] = useState<string>();
  const [find, setFind] = useState("");
  const phone = usePhoneView();
  const [frame, width] = useWidth();
  const { collapsed, toggle, setAll } = useCollapsed(overview);

  const narrow = phone || (width > 0 && width < leastMapWidth);
  const shown: McpView = narrow ? "table" : (view ?? "map");
  const selection = useMemo<McpSelection | undefined>(
    () =>
      serverId !== undefined
        ? { kind: "server", id: serverId }
        : callerKey !== undefined
          ? { kind: "caller", key: callerKey }
          : undefined,
    [serverId, callerKey],
  );
  const change = useRef(onSearchChange);
  useEffect(() => {
    change.current = onSearchChange;
  });
  const select = useCallback(
    (next: McpSelection | undefined) => {
      change.current({
        view,
        ...(next?.kind === "server" ? { server: next.id } : {}),
        ...(next?.kind === "caller" ? { caller: next.key } : {}),
      });
    },
    [view],
  );
  const onRemoved = useCallback(
    (name: string, removed: McpServerRemoved) => {
      setSaid(removedText(name, removed));
      select(undefined);
    },
    [select],
  );
  const closeAdding = useCallback(() => {
    setAdding(false);
  }, []);

  const server = overview?.servers.find(({ id }) => id === serverId);
  const caller = overview?.callers.find(
    (each) => mcpCallerKey(each) === callerKey,
  );
  const groups = useMemo(
    () => groupsOf(overview?.callers ?? []).map(({ id }) => id),
    [overview],
  );
  const tab =
    server !== undefined &&
    (server.id === added || server.toolCounts.review > 0)
      ? "tools"
      : undefined;
  const nothing = overview !== undefined && found(overview, find).nothing;
  const empty = overview?.servers.length === 0;
  const beside = width >= besideFrom;
  const open = shown === "map" && (server ?? caller) !== undefined;
  const mapWidth = Math.max(
    leastMapWidth,
    open && beside ? width - panelWidth - 24 : width,
  );

  return (
    <section className="space-y-6">
      <PageHeader
        title="MCP Servers"
        description="Outside services your Agents and API keys may use, through AI Office. A line is access you gave."
        actions={
          empty ? undefined : (
            <Button
              onClick={() => {
                setAdding(true);
              }}
            >
              <Plus aria-hidden />
              Add an MCP Server
            </Button>
          )
        }
      />
      {said !== undefined && (
        <p role="status" className="text-sm">
          {said}
        </p>
      )}
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          The MCP Servers could not be loaded.
        </p>
      )}
      <div ref={frame}>
        {overview === undefined ? (
          !isError && (
            <LoadingMessage className="text-sm">
              Loading the MCP Servers…
            </LoadingMessage>
          )
        ) : empty ? (
          <Empty
            onAdd={() => {
              setAdding(true);
            }}
          />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
              <Summary servers={overview.servers} />
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Input
                  type="search"
                  aria-label="Find an Agent, API key or server"
                  placeholder="Find a name"
                  autoComplete="off"
                  className="w-44"
                  value={find}
                  onChange={(event) => {
                    setFind(event.target.value);
                  }}
                />
                {shown === "map" && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setAll(new Set(collapsed.size === 0 ? groups : []));
                    }}
                  >
                    {collapsed.size === 0 ? "Collapse all" : "Expand all"}
                  </Button>
                )}
                {!narrow && (
                  <div
                    role="group"
                    aria-label="Show as"
                    className="flex overflow-hidden rounded-lg border border-input/60"
                  >
                    {(
                      [
                        ["map", "Map", MapIcon],
                        ["table", "Table", Rows3],
                      ] as const
                    ).map(([each, label, Icon]) => (
                      <button
                        key={each}
                        type="button"
                        aria-pressed={shown === each}
                        className="flex h-9 items-center gap-1.5 px-3 text-sm font-medium hover:bg-accent focus-visible:-outline-offset-2 aria-pressed:bg-primary aria-pressed:text-primary-foreground pointer-coarse:h-11"
                        onClick={() => {
                          onSearchChange({
                            server: serverId,
                            caller: callerKey,
                            view: each === "map" ? undefined : each,
                          });
                        }}
                      >
                        <Icon aria-hidden className="size-4" />
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {nothing && (
              <p role="status" className="text-sm text-muted-foreground">
                Nothing is called “{find.trim()}”.
              </p>
            )}
            {shown === "table" ? (
              <McpTable
                overview={overview}
                search={find}
                selection={selection}
                tab={tab}
                onSelect={select}
                onRemoved={onRemoved}
              />
            ) : (
              width > 0 &&
              !nothing && (
                <div className="flex items-start gap-6">
                  <McpMap
                    overview={overview}
                    width={mapWidth}
                    collapsed={collapsed}
                    search={find}
                    selection={
                      server === undefined && caller === undefined
                        ? undefined
                        : selection
                    }
                    feed={feed}
                    onSelect={select}
                    onToggle={toggle}
                  />
                  {server !== undefined && (
                    <Panel
                      key={server.id}
                      title={server.name}
                      beside={beside}
                      onClose={() => {
                        select(undefined);
                      }}
                    >
                      <ServerPanel
                        server={server}
                        overview={overview}
                        tab={tab}
                        onRemoved={onRemoved}
                      />
                    </Panel>
                  )}
                  {caller !== undefined && (
                    <Panel
                      key={callerKey}
                      title={caller.name}
                      beside={beside}
                      onClose={() => {
                        select(undefined);
                      }}
                    >
                      <CallerPanel caller={caller} overview={overview} />
                    </Panel>
                  )}
                </div>
              )
            )}
          </div>
        )}
      </div>
      <Dialog
        open={adding}
        onClose={closeAdding}
        title="Add an MCP Server"
        closeLabel="Close"
      >
        {overview !== undefined && (
          <AddServer
            servers={overview.servers}
            callbackUrl={overview.callbackUrl}
            onAdded={(server) => {
              setAdding(false);
              setAdded(server.id);
              setSaid(
                `${server.name} was added. Choose which of its tools to allow, then who may use it.`,
              );
              select({ kind: "server", id: server.id });
            }}
          />
        )}
      </Dialog>
    </section>
  );
}
