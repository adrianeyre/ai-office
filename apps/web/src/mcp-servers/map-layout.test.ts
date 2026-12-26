import { mcpCallerKey, type McpOverview } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { fakeAgent, fakeKey } from "../testing/fake-mcp-office.ts";
import { busyMcpOffice, smallMcpOffice } from "../testing/mcp-office-data.ts";
import {
  edges,
  found,
  groupsOf,
  journey,
  layOut,
  lineChosen,
  marksOf,
  serverBroken,
  type MapLayout,
} from "./map-layout.ts";

// Where everything on the map is (MCP Servers PRD, FR-303 to FR-305).

const none = new Set<string>();
const lineIds = (layout: MapLayout) => layout.lines.map(({ id }) => id).sort();

/** Every access there is, as the lines' ids. */
const accessIds = ({ servers }: McpOverview) =>
  servers
    .flatMap((server) =>
      server.access.map(({ caller }) => `${mcpCallerKey(caller)}>${server.id}`),
    )
    .sort();

describe("the map's layout", () => {
  it("has a line for every access given, and no other", () => {
    for (const office of [smallMcpOffice().office, busyMcpOffice()]) {
      const overview = office.overview();
      const all = new Set(groupsOf(overview.callers).map(({ id }) => id));
      expect(lineIds(layOut(overview, none))).toEqual(accessIds(overview));
      // Collapsed, each still leaves its Floor.
      expect(lineIds(layOut(overview, all))).toEqual(accessIds(overview));
    }
  });

  it("puts callers by Floor, and API keys last", () => {
    const callers = [
      fakeKey("laptop"),
      fakeAgent("Ada", "Coder", "Web shop"),
      fakeAgent("Ken", "Coder", "Mobile apps"),
      fakeAgent("Grace", "Manager", "Web shop"),
    ];
    expect(
      groupsOf(callers).map(({ name, callers: each }) => [
        name,
        each.map((caller) => caller.name),
      ]),
    ).toEqual([
      ["Web shop", ["Ada", "Grace"]],
      ["Mobile apps", ["Ken"]],
      ["API keys", ["laptop"]],
    ]);
  });

  it("leaves a collapsed Floor's lines at the Floor, and no two nodes overlapping", () => {
    const { office } = smallMcpOffice();
    const overview = office.overview();
    const open = layOut(overview, none);
    const closed = layOut(overview, new Set(["floor:web-shop"]));
    expect(closed.rows.length).toBe(open.rows.length - 5);
    const [shop] = closed.rows;
    const fromShop = closed.lines.filter(({ callerKey }) =>
      callerKey.endsWith("-web-shop"),
    );
    expect(new Set(fromShop.map(({ from }) => from)).size).toBe(1);
    expect(fromShop[0]?.from).toBe((shop?.y ?? 0) + 20);
    for (const layout of [
      open,
      closed,
      layOut(busyMcpOffice().overview(), none),
    ]) {
      layout.rows.slice(1).forEach((row, at) => {
        expect(row.y - (layout.rows[at]?.y ?? 0)).toBeGreaterThanOrEqual(36);
      });
      layout.servers.slice(1).forEach((spot, at) => {
        expect(spot.y - (layout.servers[at]?.y ?? 0)).toBeGreaterThan(
          layout.serverHeight,
        );
      });
      const last = layout.servers.at(-1);
      expect(layout.height).toBeGreaterThan(
        (last?.y ?? 0) + layout.serverHeight,
      );
    }
  });

  it("finds names on either side, leaving a side with no match whole", () => {
    const { office } = smallMcpOffice();
    const overview = office.overview();
    const names = (search: string) => {
      const { servers, callers, nothing } = found(overview, search);
      return [servers.length, callers.map(({ name }) => name), nothing];
    };
    expect(names("ada")).toEqual([7, ["Ada"], false]);
    expect(found(overview, " SLACK ").servers.map(({ name }) => name)).toEqual([
      "Slack",
    ]);
    expect(found(overview, "slack").callers).toHaveLength(11);
    expect(names("zebra")[2]).toBe(true);
    // One found in a collapsed Floor is shown.
    const layout = layOut(overview, new Set(["floor:web-shop"]), "ada");
    expect(layout.rows.map(({ kind }) => kind)).toEqual(["group", "caller"]);
  });

  it("marks each break where it happened, and a call that waits at its gate", () => {
    const { office, ids, callers } = smallMcpOffice();
    const { servers } = office;
    const slack = servers.find(({ server }) => server.id === ids.slack);
    if (slack === undefined) {
      throw new Error("There is a Slack.");
    }
    const fault = (place: "caller" | "ai_office" | "server") => ({
      place,
      errorKind: "internal" as const,
      refusal: null,
      tool: "send_message",
      at: new Date().toISOString(),
      until: null,
    });
    slack.server = {
      ...slack.server,
      access: slack.server.access.map((access) =>
        access.caller.id === callers.grace.id
          ? { ...access, fault: fault("caller") }
          : access.caller.id === callers.ada.id
            ? { ...access, fault: fault("ai_office") }
            : access.caller.id === callers.laptop.id
              ? { ...access, waitingNoticeId: "notice-1" }
              : access,
      ),
    };
    const width = 1200;
    const at = edges(width);
    const marks = marksOf(layOut(office.overview(), none), width).filter(
      ({ serverId }) => serverId === ids.slack,
    );
    const mark = (place: string, kind = "fault") =>
      marks.find((each) => each.place === place && each.kind === kind);
    expect(marks).toHaveLength(3);
    expect(mark("caller")).toMatchObject({
      callerKeys: [mcpCallerKey(callers.grace)],
      x: at.caller + 20,
    });
    expect(mark("ai_office")?.callerKeys).toEqual([mcpCallerKey(callers.ada)]);
    expect(mark("ai_office", "waiting")).toMatchObject({
      noticeIds: ["notice-1"],
      x: at.officeLeft,
    });
    // Beside each other, both can be pressed.
    expect(
      (mark("ai_office", "waiting")?.x ?? 0) - (mark("ai_office")?.x ?? 0),
    ).toBeGreaterThanOrEqual(24);

    slack.server = {
      ...slack.server,
      access: slack.server.access.map((access) => ({
        ...access,
        waitingNoticeId: null,
        fault: access.caller.id === callers.ada.id ? fault("server") : null,
      })),
    };
    expect(serverBroken(slack.server)).toBe(true);
    const [broken, ...rest] = marksOf(
      layOut(office.overview(), none),
      width,
    ).filter(({ serverId }) => serverId === ids.slack);
    expect(rest).toEqual([]);
    expect(broken?.place).toBe("server");
    expect(broken?.x).toBeGreaterThan(at.officeRight);
  });

  it("breaks a server's own line while it is not working or needs a sign-in, and not while paused", () => {
    const { office } = smallMcpOffice();
    expect(
      Object.fromEntries(
        office.servers.map(({ server }) => [
          server.state,
          serverBroken(server),
        ]),
      ),
    ).toEqual({
      working: false,
      slow: false,
      sign_in_needed: true,
      not_working: true,
      paused: false,
    });
  });

  it("sends a pulse from the caller, through AI Office, to the server", () => {
    const width = 1200;
    const at = edges(width);
    const points = journey({ from: 100, to: 400 }, width);
    expect(points[0]).toEqual({ x: at.caller, y: 100 });
    expect(points.at(-1)).toEqual({ x: at.server, y: 400 });
    expect(points.some(({ x, y }) => x === at.officeRight && y === 400)).toBe(
      true,
    );
    points.slice(1).forEach(({ x }, each) => {
      expect(x).toBeGreaterThan(points[each]?.x ?? 0);
    });
  });

  it("chooses a line by its caller or its server", () => {
    const line = { callerKey: "agent:ada", serverId: "slack" };
    expect(lineChosen(line, undefined)).toBe(false);
    expect(lineChosen(line, { kind: "server", id: "slack" })).toBe(true);
    expect(lineChosen(line, { kind: "server", id: "gmail" })).toBe(false);
    expect(lineChosen(line, { kind: "caller", key: "agent:ada" })).toBe(true);
    expect(lineChosen(line, { kind: "caller", key: "key:ada" })).toBe(false);
  });
});
