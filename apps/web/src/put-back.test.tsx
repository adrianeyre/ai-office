import type { ConfigChange, EventOfType } from "@ai-office/events/schema";
import type { Floor, PutBackRequest } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeEvent } from "./event-text.ts";
import { PutBack } from "./put-back.tsx";

// Put back in the Activity Feed (Undo a settings change PRD, FR-215,
// FR-217 and FR-218), against a stubbed server.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Answer = readonly [status: number, body: unknown];

const json = ([status, body]: Answer) =>
  new Response(JSON.stringify(body), { status });

/** Shows Put back for `changes`, the server giving `answers` in turn. */
function show(
  changes: ConfigChange[],
  answers: readonly Answer[] = [[200, { putBack: [] }]],
  options: {
    floors?: readonly string[];
    event?: Partial<EventOfType<"config.changed">>;
  } = {},
) {
  const sent: { url: string; body: PutBackRequest; csrf: string | null }[] = [];
  const left = [...answers];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/session") {
        return Promise.resolve(
          json([
            200,
            {
              csrfToken: "csrf-1",
              expiresAt: "2026-12-27T00:00:00.000Z",
              allowedInternalHosts: [],
            },
          ]),
        );
      }
      if (init?.method === "POST") {
        sent.push({
          url,
          body: JSON.parse(init.body as string) as PutBackRequest,
          csrf: new Headers(init.headers).get("x-csrf-token"),
        });
        return Promise.resolve(json(left.shift() ?? [500, {}]));
      }
      return Promise.resolve(json([200, { agents: [] }]));
    }),
  );
  const event: EventOfType<"config.changed"> = {
    type: "config.changed",
    version: 1,
    scope: "floor",
    floorId: "web-shop",
    keys: changes.map(({ key }) => key),
    changes,
    ...options.event,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PutBack
        eventId={6}
        event={event}
        floors={(options.floors ?? ["web-shop"]).map((id) => ({ id }) as Floor)}
      />
    </QueryClientProvider>,
  );
  return { sent };
}

const cap: ConfigChange = {
  key: "tokenCaps.daily",
  before: 2_000_000,
  after: 5_000_000,
};
const roundCap: ConfigChange = { key: "roundCap", before: 10, after: 5 };

const since: Answer = [
  409,
  {
    error: "put_back_changed_since",
    settings: [{ key: "roundCap", current: 20, earlier: 10 }],
  },
];

describe("Put back", () => {
  it("returns a cap raised overnight by keyboard (scenario 1)", async () => {
    const user = userEvent.setup();
    const { sent } = show([cap], [[200, { putBack: ["tokenCaps.daily"] }]]);
    await user.tab();
    const button = screen.getByRole("button", {
      name: "Put back daily Token Cap to 2,000,000",
    });
    expect(document.activeElement).toBe(button);
    await user.keyboard("{Enter}");
    expect(await screen.findByText("daily Token Cap put back.")).toBe(
      screen.getByRole("status"),
    );
    expect(sent).toMatchObject([
      { url: "/api/events/6/put-back", body: { keys: ["tokenCaps.daily"] } },
    ]);
  });

  it("reads in the feed as put back, and by whom", () => {
    expect(
      describeEvent({
        type: "config.changed",
        version: 1,
        scope: "floor",
        floorId: "web-shop",
        keys: ["tokenCaps.daily"],
        changes: [
          { key: "tokenCaps.daily", before: 5_000_000, after: 2_000_000 },
        ],
        by: { kind: "password", name: "Laptop password" },
        putsBack: 6,
      }),
    ).toBe(
      "Floor web-shop: daily Token Cap 5,000,000 → 2,000,000, put back by Laptop password",
    );
  });

  it("asks before putting back a setting that changed since (scenario 2)", async () => {
    const user = userEvent.setup();
    const { sent } = show(
      [roundCap],
      [since, [200, { putBack: ["roundCap"] }]],
    );
    await user.click(
      screen.getByRole("button", { name: "Put back roundCap to 10" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Changed since" });
    expect(dialog.textContent).toContain("roundCap is 20 now. Put back to 10?");
    expect(sent).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Put back" }));
    await screen.findByText("roundCap put back.");
    expect(sent[1]?.body).toEqual({
      keys: ["roundCap"],
      confirmed: [{ key: "roundCap", current: 20 }],
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("puts nothing back when the Owner says no, and returns to the button", async () => {
    const user = userEvent.setup();
    const { sent } = show([roundCap], [since]);
    const button = screen.getByRole("button", {
      name: "Put back roundCap to 10",
    });
    await user.click(button);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent).toHaveLength(1);
    expect(document.activeElement).toBe(button);
  });

  it("offers each of several settings, and all that can be", async () => {
    const user = userEvent.setup();
    const { sent } = show(
      [cap, roundCap, { key: "secrets.TOKEN", hidden: true }],
      [[200, { putBack: ["tokenCaps.daily", "roundCap"] }]],
    );
    expect(screen.getAllByRole("button")).toHaveLength(3);
    await user.click(
      screen.getByRole("button", {
        name: "Put back all: daily Token Cap, roundCap",
      }),
    );
    await screen.findByText("All put back.");
    expect(sent[0]?.body).toEqual({});
  });

  it.each<[string, ConfigChange, string[]]>([
    ["value hidden", { key: "secrets.TOKEN", hidden: true }, ["web-shop"]],
    [
      "text not kept",
      { key: "setupCommand", characters: { before: 900, after: 3 } },
      ["web-shop"],
    ],
    ["no longer exists", roundCap, []],
  ])("says %s where it cannot be put back", (reason, change, floors) => {
    show([change], [], { floors });
    expect(screen.getByText(reason)).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says no longer exists for an Agent removed since", async () => {
    show([{ key: "enabled", before: true, after: false }], [], {
      event: { scope: "agent", agentId: "ada" },
    });
    expect(await screen.findByText("no longer exists")).toBeDefined();
  });

  it("shows the settings page's own refusal", async () => {
    const user = userEvent.setup();
    show(
      [roundCap],
      [
        [
          422,
          {
            error: "not_a_reviewer",
            message: '"ada" is not one of web-shop\'s reviewer Agents.',
          },
        ],
      ],
    );
    await user.click(screen.getByRole("button"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      '"ada" is not one of web-shop\'s reviewer Agents.',
    );
  });

  it("offers nothing for a change from before values were recorded", () => {
    show([]);
    expect(screen.queryByRole("list")).toBeNull();
  });
});
