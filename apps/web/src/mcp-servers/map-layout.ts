import {
  mcpCallerKey,
  type McpAccess,
  type McpCaller,
  type McpFaultPlace,
  type McpOverview,
  type McpServer,
} from "@ai-office/shared";

// Where everything on the map is (MCP Servers PRD, FR-303, FR-305): pure
// arithmetic, so nothing is measured while it draws. Callers are rows on
// the left, by Floor with the API keys last. Servers are cards on the
// right, each facing its own gate in AI Office, in the middle. An access
// is a line from its caller to the gate, and on to the server.

export const rowHeight = 36;
export const groupHeight = 40;
const groupGap = 10;
const serverGap = { least: 12, most: 34 };
/** Many servers are drawn closer, so they fit a screen. */
const heightOfServer = (count: number): number => (count > 9 ? 52 : 66);
/** A map with more lines than this draws them finer. */
const busyFrom = 60;
/** Above the first row: AI Office's own name. */
export const topSpace = 52;

/** The narrowest the map is drawn; the page shows its table below it. */
export const leastMapWidth = 640;

const side = (width: number): number =>
  Math.round(Math.min(248, Math.max(184, width * 0.27)));
const officeWidth = (width: number): number => (width < 760 ? 116 : 152);

/** Callers more than this start with their Floors collapsed. */
export const collapseFrom = 24;

export interface CallerGroup {
  readonly id: string;
  readonly name: string;
  readonly kind: "floor" | "keys";
  readonly callers: readonly McpCaller[];
}

export const keysGroup = "keys";

/** Callers by Floor, in the order given, with the API keys last. */
export function groupsOf(callers: readonly McpCaller[]): CallerGroup[] {
  const groups = new Map<
    string,
    { id: string; name: string; kind: "floor" | "keys"; callers: McpCaller[] }
  >();
  for (const caller of callers) {
    const key = caller.kind === "key";
    const id = key ? keysGroup : `floor:${caller.floorId ?? ""}`;
    const group = groups.get(id) ?? {
      id,
      name: key ? "API keys" : (caller.floorName ?? "No Floor"),
      kind: key ? ("keys" as const) : ("floor" as const),
      callers: [],
    };
    group.callers.push(caller);
    groups.set(id, group);
  }
  return [...groups.values()].sort(
    (a, b) => Number(a.kind === "keys") - Number(b.kind === "keys"),
  );
}

export interface GroupRow {
  readonly kind: "group";
  readonly group: CallerGroup;
  readonly collapsed: boolean;
  /** Its callers that may use a server. */
  readonly connected: number;
  readonly y: number;
}
export interface CallerRow {
  readonly kind: "caller";
  readonly caller: McpCaller;
  readonly y: number;
}
export interface ServerSpot {
  readonly server: McpServer;
  readonly y: number;
}
export interface Line {
  readonly id: string;
  readonly callerKey: string;
  readonly serverId: string;
  readonly access: McpAccess;
  readonly from: number;
  readonly to: number;
}

export interface MapLayout {
  readonly rows: readonly (GroupRow | CallerRow)[];
  readonly servers: readonly ServerSpot[];
  readonly lines: readonly Line[];
  readonly height: number;
  readonly serverHeight: number;
  /** So many lines that each is drawn finer until something is chosen. */
  readonly busy: boolean;
  /** Whether the search found nothing on either side. */
  readonly nothingFound: boolean;
}

const has = (text: string | null, needle: string): boolean =>
  text?.toLowerCase().includes(needle) ?? false;

/** What a search leaves: a side with no match stays whole. */
export function found(
  { servers, callers }: Pick<McpOverview, "servers" | "callers">,
  search: string,
): {
  readonly servers: readonly McpServer[];
  readonly callers: readonly McpCaller[];
  readonly byCaller: boolean;
  readonly nothing: boolean;
} {
  const needle = search.trim().toLowerCase();
  if (needle === "") {
    return { servers, callers, byCaller: false, nothing: false };
  }
  const someServers = servers.filter(
    ({ name, url }) => has(name, needle) || has(url, needle),
  );
  const someCallers = callers.filter(
    ({ name, role, floorName }) =>
      has(name, needle) || has(role, needle) || has(floorName, needle),
  );
  return {
    servers: someServers.length === 0 ? servers : someServers,
    callers: someCallers.length === 0 ? callers : someCallers,
    byCaller: someCallers.length > 0,
    nothing: someServers.length + someCallers.length === 0,
  };
}

/** Lays the map out. `collapsed` are the ids of the groups closed up. */
export function layOut(
  overview: Pick<McpOverview, "servers" | "callers">,
  collapsed: ReadonlySet<string>,
  search = "",
): MapLayout {
  const { servers, callers, byCaller, nothing } = found(overview, search);
  const connected = new Set(
    overview.servers.flatMap(({ access }) =>
      access.map(({ caller }) => mcpCallerKey(caller)),
    ),
  );
  const rows: (GroupRow | CallerRow)[] = [];
  const callerY = new Map<string, number>();
  let y = topSpace;
  for (const group of groupsOf(callers)) {
    // A search that found callers shows them.
    const closed = !byCaller && collapsed.has(group.id);
    rows.push({
      kind: "group",
      group,
      collapsed: closed,
      connected: group.callers.filter((caller) =>
        connected.has(mcpCallerKey(caller)),
      ).length,
      y,
    });
    const middle = y + groupHeight / 2;
    y += groupHeight;
    for (const caller of group.callers) {
      if (closed) {
        callerY.set(mcpCallerKey(caller), middle);
      } else {
        rows.push({ kind: "caller", caller, y });
        callerY.set(mcpCallerKey(caller), y + rowHeight / 2);
        y += rowHeight;
      }
    }
    y += groupGap;
  }
  const left = y;
  const serverHeight = heightOfServer(servers.length);
  const spare =
    (left - topSpace - servers.length * serverHeight) /
    Math.max(1, servers.length);
  const step =
    serverHeight + Math.min(serverGap.most, Math.max(serverGap.least, spare));
  const spots = servers.map((server, at) => ({
    server,
    y: topSpace + at * step,
  }));
  const lines = spots.flatMap(({ server, y: top }) =>
    server.access.flatMap((access) => {
      const callerKey = mcpCallerKey(access.caller);
      const from = callerY.get(callerKey);
      return from === undefined
        ? []
        : [
            {
              id: `${callerKey}>${server.id}`,
              callerKey,
              serverId: server.id,
              access,
              from,
              to: top + serverHeight / 2,
            },
          ];
    }),
  );
  return {
    rows,
    servers: spots,
    lines,
    serverHeight,
    busy: lines.length > busyFrom,
    height: Math.max(left, topSpace + servers.length * step) + 12,
    nothingFound: nothing,
  };
}

/** The columns' edges, for a map this wide. */
export function edges(width: number) {
  const middle = officeWidth(width);
  const officeLeft = Math.round((width - middle) / 2);
  return {
    caller: side(width),
    officeLeft,
    officeRight: officeLeft + middle,
    server: width - side(width),
  };
}

interface Point {
  readonly x: number;
  readonly y: number;
}
type Curve = readonly [Point, Point, Point, Point];

/** A line's first part: from its caller to the server's gate. */
export function approach(
  line: Pick<Line, "from" | "to">,
  width: number,
): Curve {
  const { caller, officeLeft } = edges(width);
  const bend = (officeLeft - caller) * 0.55;
  return [
    { x: caller, y: line.from },
    { x: caller + bend, y: line.from },
    { x: officeLeft - bend, y: line.to },
    { x: officeLeft, y: line.to },
  ];
}

export const curvePath = ([a, b, c, d]: Curve): string =>
  `M${String(a.x)} ${String(a.y)}C${String(b.x)} ${String(b.y)} ${String(c.x)} ${String(c.y)} ${String(d.x)} ${String(d.y)}`;

export function pointOn([a, b, c, d]: Curve, t: number): Point {
  const u = 1 - t;
  const mix = (axis: "x" | "y") =>
    u ** 3 * a[axis] +
    3 * u ** 2 * t * b[axis] +
    3 * u * t ** 2 * c[axis] +
    t ** 3 * d[axis];
  return { x: mix("x"), y: mix("y") };
}

/** The points a pulse passes, evenly in time, from the caller to the server. */
export function journey(
  line: Pick<Line, "from" | "to">,
  width: number,
  steps = 24,
): Point[] {
  const curve = approach(line, width);
  const { officeLeft, officeRight, server } = edges(width);
  const points = Array.from({ length: steps + 1 }, (_, at) =>
    pointOn(curve, at / steps),
  );
  const straight = 8;
  for (let at = 1; at <= straight; at += 1) {
    points.push({
      x:
        at <= 3
          ? officeLeft + ((officeRight - officeLeft) * at) / 3
          : officeRight + ((server - officeRight) * (at - 3)) / (straight - 3),
      y: line.to,
    });
  }
  return points;
}

/** Where a server's own line is broken: its state, or its last answer. */
export const serverBroken = (server: McpServer): boolean =>
  server.state === "not_working" ||
  server.state === "sign_in_needed" ||
  (server.state !== "paused" &&
    server.access.some(({ fault }) => fault?.place === "server"));

/** A mark on the map where lines are broken, or wait for the Owner. */
export interface MapMark {
  readonly id: string;
  readonly kind: "fault" | "waiting";
  readonly place: McpFaultPlace;
  readonly serverId: string;
  /** The callers whose lines it marks. */
  readonly callerKeys: readonly string[];
  readonly noticeIds: readonly string[];
  readonly x: number;
  readonly y: number;
}

/** Every mark, one for lines that break at the same point. */
export function marksOf(layout: MapLayout, width: number): MapMark[] {
  const { caller: callerEdge, officeLeft, server: serverEdge } = edges(width);
  const marks = new Map<
    string,
    MapMark & { callerKeys: string[]; noticeIds: string[] }
  >();
  const mark = (
    given: Omit<MapMark, "callerKeys" | "noticeIds">,
    callerKey?: string,
    noticeId?: string,
  ) => {
    const kept = marks.get(given.id) ?? {
      ...given,
      callerKeys: [],
      noticeIds: [],
    };
    if (callerKey !== undefined) {
      kept.callerKeys.push(callerKey);
    }
    if (noticeId !== undefined) {
      kept.noticeIds.push(noticeId);
    }
    marks.set(given.id, kept);
  };
  for (const { server, y } of layout.servers) {
    if (serverBroken(server)) {
      mark({
        id: `server:${server.id}`,
        kind: "fault",
        place: "server",
        serverId: server.id,
        x: serverEdge - 18,
        y: y + layout.serverHeight / 2,
      });
    }
  }
  for (const line of layout.lines) {
    const { fault, waitingNoticeId } = line.access;
    if (waitingNoticeId !== null) {
      mark(
        {
          id: `waiting:${line.serverId}`,
          kind: "waiting",
          place: "ai_office",
          serverId: line.serverId,
          x: officeLeft,
          y: line.to,
        },
        line.callerKey,
        waitingNoticeId,
      );
    }
    if (fault?.place === "caller") {
      mark(
        {
          id: `caller:${String(line.from)}`,
          kind: "fault",
          place: "caller",
          serverId: line.serverId,
          x: callerEdge + 20,
          y: line.from,
        },
        line.callerKey,
      );
    }
    if (fault?.place === "ai_office") {
      mark(
        {
          id: `ai_office:${line.serverId}`,
          kind: "fault",
          place: "ai_office",
          serverId: line.serverId,
          x: officeLeft - 2,
          y: line.to,
        },
        line.callerKey,
      );
    }
  }
  // Where a call waits at the same gate, the break is beside it.
  return [...marks.values()].map((each) =>
    each.id === `ai_office:${each.serverId}` &&
    marks.has(`waiting:${each.serverId}`)
      ? { ...each, x: each.x - 26 }
      : each,
  );
}

/** What is chosen on the page, as its address keeps it. */
export type McpSelection =
  | { readonly kind: "server"; readonly id: string }
  | { readonly kind: "caller"; readonly key: string };

/** Whether a line belongs to what is chosen. */
export const lineChosen = (
  line: Pick<Line, "callerKey" | "serverId">,
  selection: McpSelection | undefined,
): boolean =>
  selection !== undefined &&
  (selection.kind === "server"
    ? line.serverId === selection.id
    : line.callerKey === selection.key);
