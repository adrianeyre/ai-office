import {
  mcpCallerKey,
  mcpErrorWords,
  mcpServerStateNames,
  type McpCallerRef,
  type McpLiveMessage,
  type McpOverview,
  type McpServer,
} from "@ai-office/shared";
import {
  Ban,
  Building2,
  ChevronDown,
  ChevronRight,
  Hand,
  X,
} from "lucide-react";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Link } from "@tanstack/react-router";

import { cn } from "@/lib/utils.ts";

import {
  CallerIcon,
  ServiceIcon,
  callerAbout,
  namesText,
  placeWords,
  plural,
  stateLooks,
} from "./look.tsx";
import {
  approach,
  curvePath,
  edges,
  groupHeight,
  journey,
  layOut,
  lineChosen,
  marksOf,
  rowHeight,
  serverBroken,
  type CallerRow,
  type GroupRow,
  type Line,
  type MapLayout,
  type MapMark,
  type McpSelection,
  type ServerSpot,
} from "./map-layout.ts";

// The map (MCP Servers PRD, FR-303 to FR-306): Agents by Floor and API
// keys, AI Office in the middle with a gate for each server, and the
// servers. A line is an access that was given, and nothing else. Only a
// real call moves along one. The nodes are buttons, read out with what
// they are joined to; the lines themselves are for the eye alone.

export type McpLiveCall = Extract<McpLiveMessage, { type: "call" }>;

/** Tells the map of each real call, without drawing it all again. */
export interface CallFeed {
  subscribe(listener: (call: McpLiveCall) => void): () => void;
}

export function createCallFeed(): CallFeed & {
  readonly tell: (call: McpLiveCall) => void;
} {
  const listeners = new Set<(call: McpLiveCall) => void>();
  return {
    tell: (call) => {
      for (const listener of listeners) {
        listener(call);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const reducedMotion = (): boolean => {
  const { matchMedia } = globalThis as {
    matchMedia?: (query: string) => MediaQueryList;
  };
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
};

/** How long a pulse takes from the caller to the server. */
const pulseMs = 900;
/** How long a line stays lit instead, where nothing should move. */
const litMs = 1600;
/** More pulses than this at once say nothing more. */
const mostPulses = 60;

/**
 * Plays a pulse for each real call: out as it starts, and back as its
 * answer comes. Each is one small element the browser moves by itself, so
 * a busy map stays smooth. With reduced motion the line is lit, still.
 */
function usePulses(
  feed: CallFeed,
  layer: RefObject<HTMLDivElement | null>,
  lines: readonly Line[],
  width: number,
): void {
  const now = useRef({ lines, width });
  useEffect(() => {
    now.current = { lines, width };
  }, [lines, width]);
  useEffect(
    () =>
      feed.subscribe((call) => {
        const at = layer.current;
        const line = now.current.lines.find(
          ({ callerKey, serverId }) =>
            serverId === call.serverId &&
            callerKey === mcpCallerKey(call.caller),
        );
        if (at === null || line === undefined || document.hidden) {
          return;
        }
        const back = call.phase === "finished";
        if (back && call.outcome !== "ok" && call.outcome !== "tool_error") {
          // It broke, or was refused: nothing came back along the line.
          return;
        }
        if (reducedMotion()) {
          const drawn = at.parentElement?.querySelector(
            `[data-line="${CSS.escape(line.id)}"]`,
          );
          drawn?.setAttribute("data-lit", "");
          setTimeout(() => drawn?.removeAttribute("data-lit"), litMs);
          return;
        }
        if (at.childElementCount >= mostPulses) {
          return;
        }
        const pulse = document.createElement("span");
        pulse.dataset["pulse"] = back ? "back" : "out";
        pulse.dataset["pulseLine"] = line.id;
        at.append(pulse);
        if (typeof pulse.animate !== "function") {
          setTimeout(() => {
            pulse.remove();
          }, pulseMs);
          return;
        }
        const points = journey(line, now.current.width);
        const moving = pulse.animate(
          (back ? points.toReversed() : points).map(({ x, y }) => ({
            transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`,
          })),
          { duration: pulseMs, easing: "cubic-bezier(0.45, 0, 0.55, 1)" },
        );
        const end = () => {
          pulse.remove();
        };
        moving.onfinish = end;
        moving.oncancel = end;
      }),
    [feed, layer],
  );
}

/** Every line, and each server's own part of them. */
const Lines = memo(function Lines({
  layout,
  width,
  selection,
}: {
  layout: MapLayout;
  width: number;
  selection: McpSelection | undefined;
}) {
  const { officeRight, server: serverEdge } = edges(width);
  const chosenServers = new Set(
    layout.lines
      .filter((line) => lineChosen(line, selection))
      .map(({ serverId }) => serverId),
  );
  const look = (chosen: boolean) =>
    selection === undefined ? "plain" : chosen ? "chosen" : "faded";
  // What is chosen is drawn last, over the rest.
  const ordered = [...layout.lines].sort(
    (a, b) =>
      Number(lineChosen(a, selection)) - Number(lineChosen(b, selection)),
  );
  return (
    <svg
      aria-hidden
      data-testid="mcp-lines"
      data-busy={layout.busy ? "" : undefined}
      width={width}
      height={layout.height}
      className="mcp-lines pointer-events-none absolute inset-0"
    >
      {ordered.map((line) => (
        <path
          key={line.id}
          data-line={line.id}
          data-look={look(lineChosen(line, selection))}
          data-break={
            line.access.fault?.place === "server"
              ? undefined
              : line.access.fault?.place
          }
          d={curvePath(approach(line, width))}
        />
      ))}
      {layout.servers
        .filter(({ server }) =>
          layout.lines.some(({ serverId }) => serverId === server.id),
        )
        .map(({ server, y }) => {
          const broken = serverBroken(server);
          const at = String(y + layout.serverHeight / 2);
          const from = String(officeRight);
          return (
            <g
              key={server.id}
              data-trunk={server.id}
              data-look={look(chosenServers.has(server.id))}
              data-state={server.state}
            >
              {broken ? (
                <>
                  <path
                    data-break="server"
                    d={`M${from} ${at}H${String(serverEdge - 32)}`}
                  />
                  <path
                    d={`M${String(serverEdge - 5)} ${at}H${String(serverEdge)}`}
                  />
                </>
              ) : (
                <path d={`M${from} ${at}H${String(serverEdge)}`} />
              )}
            </g>
          );
        })}
    </svg>
  );
});

const toolsText = ({ toolCounts: { allow, ask } }: McpServer): string =>
  allow + ask === 0
    ? "Every tool off"
    : [
        ...(allow === 0 ? [] : [`${String(allow)} allow`]),
        ...(ask === 0 ? [] : [`${String(ask)} ask`]),
      ].join(" · ");

/** AI Office: its name, and a gate facing each server. */
function OfficeColumn({ layout, width }: { layout: MapLayout; width: number }) {
  const { officeLeft, officeRight } = edges(width);
  return (
    <div
      aria-hidden
      data-testid="mcp-office"
      className="absolute rounded-2xl bg-mcp-office text-mcp-office-foreground shadow-md"
      style={{
        left: officeLeft,
        width: officeRight - officeLeft,
        top: 0,
        height: layout.height,
      }}
    >
      <p className="flex h-11 items-center justify-center gap-2 px-2 text-sm font-semibold tracking-tight">
        <Building2 className="size-4" />
        AI Office
      </p>
      {layout.servers.map(({ server, y }) => (
        <p
          key={server.id}
          className="absolute inset-x-0 flex h-7 items-center justify-center border-y border-mcp-office-foreground/20 bg-mcp-office-foreground/10 px-1 text-center text-[0.6875rem] leading-tight font-medium tabular-nums"
          style={{ top: y + layout.serverHeight / 2 - 14 }}
        >
          {toolsText(server)}
        </p>
      ))}
    </div>
  );
}

/** Moves among a side's nodes with the up and down arrows, Home and End. */
function onColumnKeyDown(event: KeyboardEvent<HTMLUListElement>): void {
  const nodes = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[data-node]"),
  ];
  const at = nodes.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "ArrowDown"
      ? nodes[at + 1]
      : event.key === "ArrowUp"
        ? nodes[at - 1]
        : event.key === "Home"
          ? nodes[0]
          : event.key === "End"
            ? nodes.at(-1)
            : undefined;
  if (at !== -1 && next !== undefined) {
    event.preventDefault();
    next.focus();
  }
}

const nodeClass =
  "absolute flex items-center gap-2 border bg-card text-left text-sm text-card-foreground transition-colors hover:border-input";
const fadedClass = "border-transparent bg-transparent text-muted-foreground";
const chosenClass = "border-primary ring-1 ring-primary";

/** The dot a line starts or ends at. */
function Port({ side, joined }: { side: "left" | "right"; joined: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute top-1/2 size-2 -translate-y-1/2 rounded-full border-[1.5px]",
        side === "right" ? "-right-1" : "-left-1",
        joined
          ? "border-mcp-line bg-mcp-line"
          : "border-mcp-line bg-background",
      )}
    />
  );
}

const Callers = memo(function Callers({
  layout,
  width,
  selection,
  lit,
  names,
  onSelect,
  onToggle,
}: {
  layout: MapLayout;
  width: number;
  selection: McpSelection | undefined;
  lit: ReadonlySet<string>;
  /** Each caller's servers, by name. */
  names: ReadonlyMap<string, readonly string[]>;
  onSelect: (selection: McpSelection | undefined) => void;
  onToggle: (groupId: string) => void;
}) {
  const { caller: right } = edges(width);
  const group = ({ group: each, collapsed, connected, y }: GroupRow) => {
    const Chevron = collapsed ? ChevronRight : ChevronDown;
    const what = each.kind === "keys" ? "key" : "Agent";
    return (
      <li key={each.id} className="contents">
        <button
          type="button"
          data-node
          aria-expanded={!collapsed}
          className={cn(
            "absolute left-0 flex items-center gap-1.5 rounded-lg pr-3 pl-1 text-left hover:bg-accent",
            collapsed && "border bg-card",
          )}
          style={{ top: y, height: groupHeight, width: right }}
          onClick={() => {
            onToggle(each.id);
          }}
        >
          <Chevron aria-hidden className="size-4 shrink-0 opacity-70" />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">
            {each.name}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            <span className="sr-only">
              {plural(each.callers.length, what)}, {connected} with access
            </span>
            <span
              aria-hidden
              title={`${String(connected)} of ${String(each.callers.length)} may use a server`}
            >
              {connected}/{each.callers.length}
            </span>
          </span>
          {collapsed && <Port side="right" joined={connected > 0} />}
        </button>
      </li>
    );
  };
  const caller = ({ caller: each, y }: CallerRow) => {
    const key = mcpCallerKey(each);
    const chosen = selection?.kind === "caller" && selection.key === key;
    const faded = selection !== undefined && !chosen && !lit.has(key);
    const servers = names.get(key) ?? [];
    return (
      <li key={key} className="contents">
        <button
          type="button"
          data-node
          data-caller={key}
          data-faded={faded ? "" : undefined}
          aria-pressed={chosen}
          aria-label={[
            each.name,
            callerAbout(each),
            each.unable !== null
              ? `cannot use tools: ${each.unable}`
              : servers.length === 0
                ? "no access"
                : `may use ${namesText(servers, servers.length)}`,
            ...(each.disabled ? ["off"] : []),
          ].join(", ")}
          title={each.unable ?? undefined}
          className={cn(
            nodeClass,
            "left-3 rounded-lg px-2.5",
            faded && fadedClass,
            chosen && chosenClass,
          )}
          style={{ top: y + 2, height: rowHeight - 4, width: right - 12 }}
          onClick={() => {
            onSelect(chosen ? undefined : { kind: "caller", key });
          }}
        >
          {each.unable === null ? (
            <CallerIcon caller={each} className="opacity-70" />
          ) : (
            <Ban aria-hidden className="size-4 shrink-0 opacity-70" />
          )}
          <span className="min-w-0 truncate font-medium">{each.name}</span>{" "}
          <span className="ml-auto min-w-0 shrink-[2] truncate text-xs text-muted-foreground">
            {each.disabled ? "Off" : (each.role ?? "")}
          </span>
          {each.unable === null && (
            <Port side="right" joined={servers.length > 0} />
          )}
        </button>
      </li>
    );
  };
  return (
    <ul aria-label="Agents by Floor, and API keys" onKeyDown={onColumnKeyDown}>
      {layout.rows.map((row) =>
        row.kind === "group" ? group(row) : caller(row),
      )}
    </ul>
  );
});

function ServerNode({
  spot: { server, y },
  left,
  width,
  height,
  chosen,
  faded,
  onSelect,
}: {
  spot: ServerSpot;
  left: number;
  width: number;
  height: number;
  chosen: boolean;
  faded: boolean;
  onSelect: (selection: McpSelection | undefined) => void;
}) {
  const { icon: Icon, ink } = stateLooks[server.state];
  const { review } = server.toolCounts;
  return (
    <li className="contents">
      <button
        type="button"
        data-node
        data-server={server.id}
        data-state={server.state}
        data-faded={faded ? "" : undefined}
        aria-pressed={chosen}
        aria-label={[
          server.name,
          mcpServerStateNames[server.state],
          ...(review === 0 ? [] : [`${String(review)} to review`]),
          ...(server.error === null
            ? []
            : [mcpErrorWords(server.error.kind, server.name).what]),
          toolsText(server),
          server.access.length === 0
            ? "nobody may use it"
            : `${plural(server.access.length, "caller")} may use it`,
        ].join(", ")}
        className={cn(
          nodeClass,
          "gap-3 rounded-xl px-3 shadow-xs",
          faded && fadedClass,
          faded && "shadow-none",
          chosen && chosenClass,
        )}
        style={{ top: y, left, width, height }}
        onClick={() => {
          onSelect(chosen ? undefined : { kind: "server", id: server.id });
        }}
      >
        <Port side="left" joined={server.access.length > 0} />
        <ServiceIcon service={server.service} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{server.name}</span>{" "}
          <span
            className={cn(
              "mt-0.5 flex items-center gap-1 text-xs font-medium",
              ink,
            )}
          >
            <Icon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                server.state === "checking" && "animate-spin",
              )}
            />
            <span className="truncate">
              {mcpServerStateNames[server.state]}
              {review > 0 && (
                <span className="font-normal text-foreground">
                  <span aria-hidden> · </span>
                  {review} to review
                </span>
              )}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

/** A break, with its error one click away, or a call that waits. */
function Mark({
  mark,
  overview,
  faded,
  onSelect,
}: {
  mark: MapMark;
  overview: McpOverview;
  faded: boolean;
  onSelect: (selection: McpSelection | undefined) => void;
}) {
  const server = overview.servers.find(({ id }) => id === mark.serverId);
  const names = mark.callerKeys.map(
    (key) =>
      overview.callers.find((caller) => mcpCallerKey(caller) === key)?.name ??
      "Someone",
  );
  const style = { left: mark.x - 12, top: mark.y - 12 };
  const base = cn(
    "absolute z-10 flex size-6 items-center justify-center rounded-full border-2 border-background shadow-sm transition-opacity",
    // A fingertip's size, without moving its neighbours.
    "after:absolute after:-inset-1.5 pointer-coarse:after:-inset-2.5",
    faded && "opacity-40 hover:opacity-100 focus-visible:opacity-100",
  );
  if (mark.kind === "waiting") {
    const [notice] = mark.noticeIds;
    return (
      <Link
        to="/notices"
        search={{ notice }}
        data-mark="waiting"
        aria-label={`${namesText(names)} ${names.length === 1 ? "waits" : "wait"} for your answer about ${server?.name ?? "a server"}: open the Notice`}
        title={`${namesText(names)}: waiting for your answer`}
        className={cn(base, "bg-mcp-slow text-background")}
        style={style}
      >
        <Hand aria-hidden className="size-3.5" />
      </Link>
    );
  }
  const one = mark.callerKeys.length === 1 ? mark.callerKeys[0] : undefined;
  const where = placeWords[mark.place];
  return (
    <button
      type="button"
      data-mark={mark.place}
      aria-label={
        mark.place === "server"
          ? `${server?.name ?? "The server"}: ${where.toLowerCase()}. Show the error`
          : `${namesText(names)}: ${where.toLowerCase()}. Show the error`
      }
      title={where}
      className={cn(base, "bg-mcp-broken text-background")}
      style={style}
      onClick={() => {
        onSelect(
          mark.place === "server" || one === undefined
            ? { kind: "server", id: mark.serverId }
            : { kind: "caller", key: one },
        );
      }}
    >
      <X aria-hidden className="size-3.5" strokeWidth={3} />
    </button>
  );
}

export function McpMap({
  overview,
  width,
  collapsed,
  search,
  selection,
  feed,
  onSelect,
  onToggle,
}: {
  overview: McpOverview;
  /** How wide it is drawn. */
  width: number;
  collapsed: ReadonlySet<string>;
  search: string;
  selection: McpSelection | undefined;
  feed: CallFeed;
  onSelect: (selection: McpSelection | undefined) => void;
  onToggle: (groupId: string) => void;
}) {
  const layout = useMemo(
    () => layOut(overview, collapsed, search),
    [overview, collapsed, search],
  );
  const marks = useMemo(() => marksOf(layout, width), [layout, width]);
  const names = useMemo(() => {
    const each = new Map<string, string[]>();
    const add = (caller: McpCallerRef, name: string) => {
      const key = mcpCallerKey(caller);
      each.set(key, [...(each.get(key) ?? []), name]);
    };
    for (const server of overview.servers) {
      for (const { caller } of server.access) {
        add(caller, server.name);
      }
    }
    return each;
  }, [overview]);
  /** What the chosen one is joined to, which stays lit. */
  const lit = useMemo(
    () =>
      new Set(
        layout.lines
          .filter((line) => lineChosen(line, selection))
          .flatMap(({ callerKey, serverId }) => [callerKey, serverId]),
      ),
    [layout, selection],
  );
  const pulses = useRef<HTMLDivElement>(null);
  usePulses(feed, pulses, layout.lines, width);
  const { server: serverLeft } = edges(width);
  return (
    <div
      role="group"
      aria-label="Map of who may use which MCP Server"
      data-testid="mcp-map"
      className="relative"
      style={{ height: layout.height, width }}
    >
      <Lines layout={layout} width={width} selection={selection} />
      <Callers
        layout={layout}
        width={width}
        selection={selection}
        lit={lit}
        names={names}
        onSelect={onSelect}
        onToggle={onToggle}
      />
      <OfficeColumn layout={layout} width={width} />
      <ul aria-label="MCP Servers" onKeyDown={onColumnKeyDown}>
        {layout.servers.map((spot) => {
          const chosen =
            selection?.kind === "server" && selection.id === spot.server.id;
          return (
            <ServerNode
              key={spot.server.id}
              spot={spot}
              left={serverLeft}
              width={width - serverLeft}
              height={layout.serverHeight}
              chosen={chosen}
              faded={
                selection !== undefined && !chosen && !lit.has(spot.server.id)
              }
              onSelect={onSelect}
            />
          );
        })}
      </ul>
      <div
        ref={pulses}
        aria-hidden
        data-testid="mcp-pulses"
        className="pointer-events-none absolute inset-0"
      />
      {marks.map((mark) => (
        <Mark
          key={mark.id}
          mark={mark}
          overview={overview}
          faded={
            selection !== undefined &&
            !(selection.kind === "server"
              ? selection.id === mark.serverId
              : mark.callerKeys.includes(selection.key) ||
                (mark.place === "server" && lit.has(mark.serverId)))
          }
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}
