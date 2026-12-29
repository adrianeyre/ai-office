import type { OfficeEvent } from "@ai-office/events/schema";
import { changedByToken, eventTypes } from "@ai-office/events/schema";
import type { StreamedEvent } from "@ai-office/events/stream";
import { defaultQualitySettings, randomAvatar } from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sourceLinks } from "./activity-feed.tsx";
import { App } from "./app.tsx";
import { eventSources, type EventSourceLike } from "./event-stream.ts";
import { describeEvent, eventTypeGroups } from "./event-text.ts";
import { createAppRouter } from "./router.tsx";
import { chooseOption, optionsOf } from "./testing/select.ts";

// The Activity Feed (PRD FR-52) against a stubbed server, with the live
// event stream driven by the test.

const at = (second: number) =>
  new Date(Date.UTC(2026, 9, 8, 12, 0, second)).toISOString();

const stored = (id: number, event: OfficeEvent): StreamedEvent => ({
  id,
  occurredAt: at(id),
  event,
});

const log: StreamedEvent[] = [
  stored(1, {
    type: "sign_in.succeeded",
    version: 1,
    ip: "203.0.113.7",
    userAgent: null,
  }),
  stored(2, {
    type: "floor.created",
    version: 1,
    floorId: "web-shop",
    name: "web-shop",
    repository: "adrianeyre/web-shop",
  }),
  stored(3, {
    type: "issue.label_changed",
    version: 1,
    floorId: "web-shop",
    issue: 4,
    agentId: "ada",
    from: "needs-work",
    to: "needs-review",
  }),
  stored(4, {
    type: "notice.raised",
    version: 1,
    noticeId: "notice-1",
    kind: "action",
    title: "PR #14 awaiting your approval",
    floorId: "blog",
  }),
  stored(5, {
    type: "config.changed",
    version: 1,
    scope: "floor",
    floorId: "blog",
    keys: ["roundCap"],
  }),
];

/** Settings changes with their values and who made them (FR-178 to FR-180). */
const changesLog: StreamedEvent[] = [
  ...log,
  // Scenario 3 (Steering work in flight PRD): who changed the cap?
  stored(6, {
    type: "config.changed",
    version: 1,
    scope: "floor",
    floorId: "web-shop",
    keys: ["tokenCaps.daily"],
    changes: [{ key: "tokenCaps.daily", before: 2_000_000, after: 5_000_000 }],
    by: { kind: "api_key", name: "ci-tools" },
  }),
  stored(7, {
    type: "config.changed",
    version: 1,
    scope: "agent",
    floorId: "web-shop",
    agentId: "ada",
    keys: ["extraInstructions", "enabled"],
    changes: [
      { key: "extraInstructions", characters: { before: 1204, after: 1388 } },
      { key: "enabled", before: true, after: false },
    ],
    by: { kind: "manager" },
  }),
  stored(8, {
    type: "config.changed",
    version: 1,
    scope: "office",
    keys: ["webhooks.secret", "webhooks.enabled"],
    changes: [
      { key: "webhooks.secret", hidden: true },
      { key: "webhooks.enabled", before: false, after: true },
    ],
    by: { kind: "password", name: "Adrian Eyre" },
  }),
];

const changeTexts = [
  "Office: webhooks.secret changed, value hidden; webhooks.enabled off → on, by Adrian Eyre",
  "Ada: extraInstructions changed (1,204 → 1,388 characters); enabled on → off, by the Manager",
  "Floor web-shop: daily Token Cap 2,000,000 → 5,000,000, by API key ci-tools",
];

const floor = (id: string) => ({
  id,
  name: id,
  repository: `adrianeyre/${id}`,
  githubRepositoryId: 1,
  template: { id: "development", name: "Development" },
  theme: "office" as const,
  defaultBranch: "main",
  setupCommand: "",
  testCommand: "",
  mergePolicy: "send_to_me",
  roundCap: 3,
  stallDetection: true,
  proofsRequired: false,
  mergeWatch: true,
  ownerOnlyPaths: [],
  changedLinesLimit: null,
  ...defaultQualitySettings,
  previewCommand: "",
  previewPort: null,
  briefOutput: false,
  tokenCaps: { daily: null, monthly: null },
  concurrencyLimit: null,
  priority: 0,
  requiredReviewerAgentIds: [],
  planApproval: true,
  mostAgents: 8,
  spinOffFromChat: true,
  hourlyStatusUpdates: true,
  workHours: null,
  freshStartThreshold: 85,
  learnFromCorrections: true,
  correctionsDay: 1,
  correctionsTime: "09:00",
  correctionsTokenCap: null,
  skillProposals: false,
  skillProposalsTokenCap: null,
  alertSeverities: [],
  deployments: null,
  productionWatch: null,
  stagedRollouts: null,
  gitIdentity: null,
  createdAt: at(0),
  archivedAt: null,
});

const ada = {
  id: "ada",
  floorId: "web-shop",
  name: "Ada",
  role: "coder",
  stage: "work",
  aiProvider: "Claude",
  model: "claude-opus-5-5",
  modelOverride: null,
  effort: null,
  extraInstructions: "",
  freshStartThreshold: null,
  enabled: true,
  avatar: randomAvatar(() => 0.5, []),
  tokenCaps: { daily: null, monthly: null },
  createdAt: at(0),
  leavingAt: null,
  sizes: ["small", "medium", "large"],
  contractor: null,
};

/** A server answering GET /api/events from `log`, as the real one does. */
function stubServer(pageSize = 50, served: readonly StreamedEvent[] = log) {
  const requests: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const parsed = new URL(url, "http://office");
      if (parsed.pathname === "/api/events") {
        requests.push(parsed);
        const query = parsed.searchParams;
        const before = Number(query.get("before") ?? Infinity);
        const types = query.get("type")?.split(",");
        const matching = served
          .filter(({ id, occurredAt, event }) => {
            const fields = event as {
              floorId?: string;
              agentId?: string;
              issue?: number;
            };
            return (
              id < before &&
              (!query.has("floorId") ||
                fields.floorId === query.get("floorId")) &&
              (!query.has("agentId") ||
                fields.agentId === query.get("agentId")) &&
              (!query.has("issue") ||
                String(fields.issue) === query.get("issue")) &&
              (types === undefined || types.includes(event.type)) &&
              (!query.has("changedBy") ||
                ((event.type === "config.changed" ||
                  event.type === "role.changed" ||
                  event.type === "skill.changed") &&
                  event.by !== undefined &&
                  changedByToken(event.by) === query.get("changedBy"))) &&
              (!query.has("from") || occurredAt >= (query.get("from") ?? "")) &&
              (!query.has("to") || occurredAt < (query.get("to") ?? ""))
            );
          })
          .toReversed();
        const events = matching.slice(0, pageSize);
        return Promise.resolve(
          Response.json({
            events,
            nextBefore:
              matching.length > pageSize ? (events.at(-1)?.id ?? null) : null,
          }),
        );
      }
      if (url === "/api/floors") {
        return Promise.resolve(
          Response.json({ floors: [floor("web-shop"), floor("blog")] }),
        );
      }
      if (url === "/api/floors/web-shop/agents") {
        return Promise.resolve(Response.json({ agents: [ada] }));
      }
      if (url === "/api/owner-passwords") {
        return Promise.resolve(
          Response.json({
            passwords: [
              {
                id: "first",
                first: true,
                name: "Adrian Eyre",
                nickname: "Adrian",
                timeZone: "Europe/London",
                createdAt: null,
                lastUsedAt: null,
              },
            ],
          }),
        );
      }
      if (url === "/api/gateway-keys") {
        return Promise.resolve(
          Response.json({
            keys: [
              {
                id: "key-1",
                kind: "owner_tool",
                name: "ci-tools",
                agentId: null,
                floorId: null,
                hint: "aio_gk_AbCd",
                createdAt: at(0),
                lastUsedAt: null,
                revokedAt: null,
              },
              {
                id: "key-2",
                kind: "agent",
                name: "Ada",
                agentId: "ada",
                floorId: "web-shop",
                hint: "aio_gk_EfGh",
                createdAt: at(0),
                lastUsedAt: null,
                revokedAt: null,
              },
            ],
          }),
        );
      }
      if (url === "/api/floors/blog/agents") {
        return Promise.resolve(Response.json({ agents: [] }));
      }
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({ csrfToken: "csrf", expiresAt: at(59) }),
        );
      }
      return Promise.resolve(Response.json({}, { status: 404 }));
    }),
  );
  return { requests };
}

interface FakeStream extends Omit<EventSourceLike, "readyState"> {
  readyState: number;
  readonly url: string;
  send(data: unknown): void;
}

let streams: FakeStream[];

function renderAt(path: string) {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  );
  render(
    <App
      router={router}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  return router;
}

const entries = async () => {
  const list = await screen.findByRole("list", { name: "Activity" });
  return within(list)
    .getAllByRole("listitem")
    .filter((item) => item.parentElement === list);
};

const texts = async () =>
  (await entries()).map((item) => item.querySelector("p")?.textContent ?? "");

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  streams = [];
  vi.spyOn(eventSources, "open").mockImplementation((url) => {
    const source: FakeStream = {
      url,
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      close() {
        source.readyState = 2;
      },
      send(data: unknown) {
        source.onmessage?.(
          new MessageEvent("message", { data: JSON.stringify(data) }),
        );
      },
    };
    streams.push(source);
    return source;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Activity Feed", () => {
  it("lists every event newest first, each linked to its source", async () => {
    stubServer();
    renderAt("/activity");
    await waitFor(async () => {
      expect(await texts()).toEqual([
        "Floor settings changed: roundCap.",
        "Action Notice: PR #14 awaiting your approval",
        "#4 moved from needs-work to needs-review by Ada.",
        'Floor "web-shop" added for adrianeyre/web-shop.',
        "The Owner signed in from 203.0.113.7.",
      ]);
    });
    const [, notice, moved] = await entries();
    if (notice === undefined || moved === undefined) {
      throw new Error("The feed lost its entries.");
    }
    const movedSources = within(
      within(moved).getByRole("list", { name: "Sources" }),
    );
    expect(
      movedSources
        .getByRole("link", { name: "#4 on GitHub" })
        .getAttribute("href"),
    ).toBe("https://github.com/adrianeyre/web-shop/issues/4");
    expect(
      movedSources.getByRole("link", { name: "Ada" }).getAttribute("href"),
    ).toBe("/?floor=web-shop&inspect=agent%3Aada");
    expect(
      within(notice).getByRole("link", { name: "Notice" }).getAttribute("href"),
    ).toBe("/notices?notice=notice-1");
    expect(screen.getByText("That is everything.")).toBeDefined();
  });

  it("narrows the list by Floor, Agent, issue and type, in the address", async () => {
    const { requests } = stubServer();
    const router = renderAt("/activity");
    await screen.findByRole("list", { name: "Activity" });

    await waitFor(() => {
      expect(
        optionsOf(screen.getByLabelText("Floor")).map(({ text }) => text),
      ).toContain("blog");
    });
    await chooseOption(userEvent, screen.getByLabelText("Floor"), "web-shop");
    await waitFor(async () => {
      expect(await texts()).toHaveLength(2);
    });
    expect(router.state.location.search).toEqual({ floorId: "web-shop" });

    await chooseOption(userEvent, screen.getByLabelText("Agent"), "ada");
    await waitFor(async () => {
      expect(await texts()).toEqual([
        "#4 moved from needs-work to needs-review by Ada.",
      ]);
    });

    await chooseOption(userEvent, screen.getByLabelText("Floor"), "");
    await chooseOption(userEvent, screen.getByLabelText("Type"), "Signed in");
    await waitFor(async () => {
      expect(await texts()).toEqual(["The Owner signed in from 203.0.113.7."]);
    });
    expect(router.state.location.search).toEqual({ type: "sign_in.succeeded" });

    await chooseOption(userEvent, screen.getByLabelText("Type"), "");
    await userEvent.type(screen.getByLabelText("Issue"), "4");
    await waitFor(async () => {
      expect(await texts()).toHaveLength(1);
    });
    expect(requests.at(-1)?.searchParams.get("issue")).toBe("4");
  });

  it("narrows the list by time", async () => {
    stubServer();
    renderAt(
      `/activity?from=${encodeURIComponent(at(2))}&to=${encodeURIComponent(at(4))}`,
    );
    await waitFor(async () => {
      expect(await texts()).toEqual([
        "#4 moved from needs-work to needs-review by Ada.",
        'Floor "web-shop" added for adrianeyre/web-shop.',
      ]);
    });
    expect(screen.getByLabelText<HTMLInputElement>("From").value).not.toBe("");
  });

  it("loads older events a page at a time", async () => {
    const { requests } = stubServer(2);
    renderAt("/activity");
    await waitFor(async () => {
      expect(await texts()).toHaveLength(2);
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Load older events" }),
    );
    await waitFor(async () => {
      expect(await texts()).toHaveLength(4);
    });
    expect(requests.at(-1)?.searchParams.get("before")).toBe("4");
    await userEvent.click(
      screen.getByRole("button", { name: "Load older events" }),
    );
    await waitFor(async () => {
      expect(await texts()).toHaveLength(5);
    });
    expect(screen.getByText("That is everything.")).toBeDefined();
  });

  it("streams nothing in when the time range has ended", async () => {
    stubServer();
    renderAt(`/activity?to=${encodeURIComponent(at(4))}`);
    await waitFor(async () => {
      expect(await texts()).toHaveLength(3);
    });
    // No stream at all: Browser notifications are off here.
    expect(streams).toEqual([]);
  });

  it("shows new events at the top as they stream in", async () => {
    stubServer();
    renderAt("/activity?floorId=web-shop");
    await waitFor(async () => {
      expect(await texts()).toHaveLength(2);
    });
    const stream = streams.find(({ url }) => url.includes("floorId=web-shop"));
    // It resumes right after the newest event read, so none is missed.
    expect(stream?.url).toBe(
      "/api/events/stream?floorId=web-shop&lastEventId=3",
    );
    act(() => {
      stream?.send(
        stored(6, {
          type: "agent.status_changed",
          version: 1,
          floorId: "web-shop",
          agentId: "ada",
          status: "working",
          issue: 4,
        }),
      );
    });
    await waitFor(async () => {
      expect((await texts())[0]).toBe("Ada is working on #4.");
    });
    expect(await texts()).toHaveLength(3);
  });
});

describe("the Activity Feed's settings changes", () => {
  it("shows each change as setting: before → after, by whoever made it", async () => {
    stubServer(50, changesLog);
    renderAt("/activity");
    await waitFor(async () => {
      expect((await texts()).slice(0, 4)).toEqual([
        ...changeTexts,
        // One from before values were recorded names its keys.
        "Floor settings changed: roundCap.",
      ]);
    });
  });

  it("filters by who changed settings, in the address", async () => {
    const { requests } = stubServer(50, changesLog);
    const router = renderAt("/activity");
    await screen.findByRole("list", { name: "Activity" });
    const changedBy = screen.getByLabelText("Changed by");
    // The Manager, AI Office, each Owner password and each Owner tool's
    // API key: never an Agent's key.
    await waitFor(() => {
      expect(optionsOf(changedBy).map(({ text }) => text)).toEqual([
        "Anyone",
        "the Manager",
        "AI Office",
        "Adrian Eyre (Owner password)",
        "API key ci-tools",
      ]);
    });

    await chooseOption(userEvent, changedBy, "API key ci-tools");
    await waitFor(async () => {
      expect(await texts()).toEqual([
        "Floor web-shop: daily Token Cap 2,000,000 → 5,000,000, by API key ci-tools",
      ]);
    });
    expect(router.state.location.search).toEqual({
      changedBy: "api_key:ci-tools",
    });
    expect(requests.at(-1)?.searchParams.get("changedBy")).toBe(
      "api_key:ci-tools",
    );
    // The live stream is filtered the same way.
    expect(streams.at(-1)?.url).toContain("changedBy=api_key%3Aci-tools");

    await chooseOption(userEvent, changedBy, "the Manager");
    await waitFor(async () => {
      expect(await texts()).toEqual([changeTexts[1]]);
    });

    await chooseOption(userEvent, changedBy, "Anyone");
    await waitFor(async () => {
      expect(await texts()).toHaveLength(changesLog.length);
    });
    expect(router.state.location.search).toEqual({});
  });

  it("shows a Role or Skill edit as field: before → after, by whoever made it", async () => {
    const editsLog: StreamedEvent[] = [
      ...changesLog,
      // A Role edit from before values were recorded names its fields.
      stored(9, {
        type: "role.changed",
        version: 1,
        roleId: "merchandiser",
        name: "Merchandiser",
        keys: ["instructions"],
        agents: 1,
      }),
      stored(10, {
        type: "role.changed",
        version: 1,
        roleId: "merchandiser",
        name: "Merchandiser",
        keys: ["description", "instructions"],
        agents: 2,
        changes: [
          {
            key: "description",
            before: "Arranges the catalogue.",
            after: "Arranges the catalogue and its prices.",
          },
          {
            key: "instructions",
            characters: { before: 1204, after: 1388 },
          },
        ],
        by: { kind: "api_key", name: "ci-tools" },
      }),
      stored(11, {
        type: "skill.changed",
        version: 1,
        skillId: "b6f1c3a2-1d4e-4f5a-9b8c-7d6e5f4a3b2c",
        name: "pdf-processing",
        change: "edited",
        changes: [
          {
            key: "files.SKILL.md",
            characters: { before: 1204, after: 1388 },
          },
          {
            key: "files.scripts/extract.py",
            before: "print('text')",
            after: "print('edited')",
          },
        ],
        by: { kind: "password", name: "Adrian Eyre" },
      }),
      stored(12, {
        type: "skill.changed",
        version: 1,
        skillId: "b6f1c3a2-1d4e-4f5a-9b8c-7d6e5f4a3b2c",
        name: "pdf-processing",
        change: "disabled",
        changes: [{ key: "enabled", before: true, after: false }],
        by: { kind: "manager" },
      }),
    ];
    const skillEdit =
      "Skill \"pdf-processing\" edited: SKILL.md changed (1,204 → 1,388 characters); scripts/extract.py print('text') → print('edited'), by Adrian Eyre.";
    const roleEdit =
      'Role "Merchandiser": routing description Arranges the catalogue. → Arranges the catalogue and its prices.; instructions changed (1,204 → 1,388 characters), by API key ci-tools. It reaches 2 Agents from their next task.';
    stubServer(50, editsLog);
    renderAt("/activity");
    await waitFor(async () => {
      expect((await texts()).slice(0, 4)).toEqual([
        'Skill "pdf-processing" disabled, by the Manager.',
        skillEdit,
        roleEdit,
        'Role "Merchandiser" changed: instructions. It reaches 1 Agent from their next task.',
      ]);
    });

    // The "Changed by" filter finds them as it finds settings changes.
    await chooseOption(
      userEvent,
      await screen.findByLabelText("Changed by"),
      "API key ci-tools",
    );
    await waitFor(async () => {
      expect(await texts()).toEqual([
        roleEdit,
        "Floor web-shop: daily Token Cap 2,000,000 → 5,000,000, by API key ci-tools",
      ]);
    });
    await chooseOption(
      userEvent,
      screen.getByLabelText("Changed by"),
      "Adrian Eyre (Owner password)",
    );
    await waitFor(async () => {
      expect(await texts()).toEqual([skillEdit, changeTexts[0]]);
    });
  });

  it("keeps a changer the address names, though no longer listed", async () => {
    stubServer(50, changesLog);
    renderAt("/activity?changedBy=api_key%3Aold-tool");
    await screen.findByText("Nothing matches these filters.");
    expect(screen.getByLabelText<HTMLButtonElement>("Changed by").value).toBe(
      "api_key:old-tool",
    );
    expect(
      optionsOf(screen.getByLabelText("Changed by")).map(({ text }) => text),
    ).toContain("API key old-tool");
  });
});

describe("event text", () => {
  it("lists every event type in exactly one group", () => {
    const grouped = eventTypeGroups.flatMap(({ types }) => types);
    expect([...grouped].sort()).toEqual([...eventTypes].sort());
  });

  it("says a Plan was approved by the Owner's request in Manager chat (ADR 0012)", () => {
    const approved: Extract<OfficeEvent, { type: "batch.approved" }> = {
      type: "batch.approved",
      version: 1,
      floorId: "web-shop",
      batchId: 3,
      planVersion: 1,
      agentId: "grace",
    };
    const names = { agent: () => "Grace" };
    expect(describeEvent(approved, names)).toBe(
      "The Owner approved version 1 of Batch 3's Plan, by Grace.",
    );
    expect(describeEvent({ ...approved, messageId: 41 }, names)).toBe(
      "Approved by your request in Manager chat: version 1 of Batch 3's Plan, by Grace.",
    );
    expect(describeEvent({ ...approved, specSessionId: 7 }, names)).toBe(
      "Approved by the tasks you confirmed in the Spec of Grilling Session 7: version 1 of Batch 3's Plan, by Grace.",
    );
  });

  it("names Agents, and never needs more than the event", () => {
    expect(
      describeEvent(
        {
          type: "handoff",
          version: 1,
          floorId: "web-shop",
          issue: 4,
          fromAgentId: "ada",
          toAgentId: "grace",
          stage: "needs-review",
          summary: { changed: "Added the basket.", check: "", risks: "" },
        },
        { agent: (id) => (id === "ada" ? "Ada" : "Grace") },
      ),
    ).toBe("Ada handed #4 to Grace (needs-review): Added the basket.");
    // The Owner's Handoff, sending the work back to the coder (ADR 0022).
    expect(
      describeEvent(
        {
          type: "handoff",
          version: 1,
          floorId: "web-shop",
          issue: 4,
          fromAgentId: "owner",
          toAgentId: "ada",
          stage: "needs-work",
          summary: {
            changed: "The Owner sent it back, on GitHub.",
            check: "",
            risks: "",
          },
        },
        { agent: (id) => (id === "ada" ? "Ada" : id) },
      ),
    ).toBe(
      "The Owner handed #4 to Ada (needs-work): The Owner sent it back, on GitHub.",
    );
    const statusUpdate: Extract<OfficeEvent, { type: "status_update.given" }> =
      {
        type: "status_update.given",
        version: 1,
        floorId: "web-shop",
        agentId: "grace",
        agentIds: ["ada"],
        day: "2026-10-12",
        reportedDay: "2026-10-09",
        trigger: "daily",
        messageId: 7,
      };
    expect(
      describeEvent(statusUpdate, {
        agent: (id) => (id === "ada" ? "Ada" : "Grace"),
      }),
    ).toBe(
      "Grace gave the Floor's Status update, as it was opened first today: 2 Agents on Friday 9 October, and today.",
    );
    expect(
      describeEvent(
        { ...statusUpdate, trigger: "hourly", reportedDay: "2026-10-12" },
        { agent: (id) => (id === "ada" ? "Ada" : "Grace") },
      ),
    ).toBe(
      "Grace gave the Floor's hourly Status update, as its Agents work: 2 Agents in the last hour, and today.",
    );
    expect(
      describeEvent({
        type: "sign_in.locked_out",
        version: 1,
        ip: "203.0.113.7",
        lockoutSeconds: 120,
      }),
    ).toBe("Sign-ins from 203.0.113.7 are locked out for 120 seconds.");
    expect(
      describeEvent({
        type: "cap.warning",
        version: 1,
        level: "office",
        period: "daily",
        used: 800_000,
        cap: 1_000_000,
      }),
    ).toBe(
      "The Office used 80% of its daily Token Cap (800,000 of 1,000,000 tokens).",
    );
  });

  it("names Floors as the Owner chose, and tells of a rename (PRD FR-7)", () => {
    const names = {
      agent: (id: string) => id,
      floor: (id: string) => (id === "web-shop" ? "Storefront" : id),
    };
    expect(
      describeEvent(
        {
          type: "floor.renamed",
          version: 1,
          floorId: "web-shop",
          name: "Storefront",
          previousName: "web-shop",
        },
        names,
      ),
    ).toBe('Floor "web-shop" renamed "Storefront".');
    expect(
      describeEvent(
        { type: "floor.archived", version: 1, floorId: "web-shop" },
        names,
      ),
    ).toBe('Floor "Storefront" archived.');
    expect(
      describeEvent(
        {
          type: "cap.reached",
          version: 1,
          level: "floor",
          period: "monthly",
          floorId: "web-shop",
          used: 10,
          cap: 10,
        },
        names,
      ),
    ).toBe(
      'Floor "Storefront" reached its monthly Token Cap (10 of 10 tokens).',
    );
  });

  it("tells of Contractors arriving, kept and leaving, and the issues the Manager files for a chat request (ADR 0004)", () => {
    const names = {
      agent: (id: string) => (id === "mira" ? "Mira" : "Migration writer"),
    };
    expect(
      describeEvent(
        {
          type: "contractor.added",
          version: 1,
          floorId: "web-shop",
          agentId: "mo",
          name: "Migration writer",
          role: "contractor-1a2b3c4d5e",
          roleName: "Migration writer",
          oneOff: true,
          kind: "work",
          batchId: 4,
          managerId: "mira",
        },
        names,
      ),
    ).toBe(
      "Mira added Migration writer, a Contractor in a one-off Migration writer Role, for Batch 4.",
    );
    expect(
      describeEvent(
        {
          type: "contractor.kept",
          version: 1,
          floorId: "web-shop",
          agentId: "mo",
        },
        names,
      ),
    ).toBe(
      "The Owner kept Migration writer on the team: no longer a Contractor.",
    );
    expect(
      describeEvent({
        type: "contractor.left",
        version: 1,
        floorId: "web-shop",
        agentId: "mo",
        name: "Migration writer",
        batchId: 4,
      }),
    ).toBe("Migration writer left: Batch 4 needs it no more.");
    expect(
      describeEvent(
        {
          type: "manager.issue_filed",
          version: 1,
          floorId: "web-shop",
          issue: 12,
          agentId: "mira",
          title: "Add the status column",
          url: "https://github.com/adrianeyre/web-shop/issues/12",
          messageId: 41,
        },
        names,
      ),
    ).toBe(
      'Mira filed issue #12 "Add the status column" for the Owner\'s chat request.',
    );
  });

  it("names the Floor Template a Floor, a Role or a Skill came from (PRD FR-97)", () => {
    const created = {
      type: "floor.created",
      version: 1,
      floorId: "blog",
      name: "blog",
      repository: "adrianeyre/blog",
    } as const;
    expect(describeEvent(created)).toBe(
      'Floor "blog" added for adrianeyre/blog.',
    );
    expect(
      describeEvent({ ...created, template: { id: "blank", name: "Blank" } }),
    ).toBe(
      'Floor "blog" added for adrianeyre/blog, from the Blank Floor Template.',
    );
    const role = {
      type: "role.created",
      version: 1,
      roleId: "merchandiser",
      name: "merchandiser",
      stage: "work",
      duplicatedFrom: null,
    } as const;
    expect(describeEvent(role)).toBe(
      'Role "merchandiser" made, in the work Stage.',
    );
    expect(
      describeEvent({
        ...role,
        template: { id: "online-store", name: "Online store" },
      }),
    ).toBe(
      'Role "merchandiser" added to the library by the Online store Floor Template, in the work Stage.',
    );
    expect(
      describeEvent({
        type: "skill.added",
        version: 1,
        skillId: "b6f1c3a2-1d4e-4f5a-9b8c-7d6e5f4a3b2c",
        name: "product-data",
        source: "template",
        enabled: true,
        template: { id: "online-store", name: "Online store" },
      }),
    ).toBe(
      'Skill "product-data" added to the library by the Online store Floor Template.',
    );
  });

  it("says what happened to each of the Owner's Floor Templates (PRD FR-101)", () => {
    const added = {
      type: "floor_template.added",
      version: 1,
      templateId: "my-shop",
      name: "My shop",
      source: "floor",
      duplicatedFrom: null,
      floorId: "web-shop",
      enabled: true,
    } as const;
    const changed = {
      type: "floor_template.changed",
      version: 1,
      templateId: "my-shop",
      name: "My shop",
      change: "edited",
      keys: ["roles", "manager", "theme"],
    } as const;
    expect(
      [
        added,
        {
          ...added,
          source: "duplicate",
          floorId: null,
          duplicatedFrom: { id: "development", name: "Development" },
        },
        { ...added, source: "file", floorId: null, enabled: false },
        { ...added, source: "git", floorId: null, enabled: false },
        changed,
        { ...changed, change: "reviewed", keys: [] },
        { ...changed, change: "replaced", keys: ["files"] },
        {
          type: "floor_template.removed",
          version: 1,
          templateId: "my-shop",
          name: "My shop",
        },
      ].map((event) => describeEvent(event as OfficeEvent)),
    ).toEqual([
      'Floor Template "My shop" saved from the web-shop Floor\'s set-up.',
      'Floor Template "My shop" made as a copy of Development.',
      'Floor Template "My shop" imported from a file; it waits for review before a Floor can be added from it.',
      'Floor Template "My shop" imported from Git; it waits for review before a Floor can be added from it.',
      'Floor Template "My shop" changed: Roles and counts, Manager\'s guidance, 3D theme.',
      'Floor Template "My shop" reviewed and enabled: a Floor can be added from it.',
      'Floor Template "My shop" replaced by a configuration import; it waits for review before a Floor can be added from it.',
      'Floor Template "My shop" deleted. Floors added from it keep everything it set up.',
    ]);
  });

  it("says how a Grilling Session went, from its counts", () => {
    const changed = (
      change: Extract<
        OfficeEvent,
        { type: "grilling.session_changed" }
      >["change"],
      status: "active" | "paused" | "ended" = "active",
    ): OfficeEvent => ({
      type: "grilling.session_changed",
      version: 1,
      floorId: "web-shop",
      agentId: "mo",
      sessionId: 3,
      change,
      status,
      round: 2,
      openQuestions: 1,
      decisions: 4,
    });
    const names = { agent: () => "Evelyn" };
    expect(
      [
        changed("started"),
        changed("round"),
        changed("settled"),
        changed("paused", "paused"),
        changed("resumed"),
        changed("ended", "ended"),
      ].map((event) => describeEvent(event, names)),
    ).toEqual([
      "Evelyn started Grilling Session 3, in the meeting room.",
      "Evelyn asked round 2 of Grilling Session 3: 1 question open, 4 decisions settled.",
      "Grilling Session 3, round 2: 1 question open, 4 decisions settled.",
      "Grilling Session 3 was paused in round 2, with 1 question open and 4 decisions settled.",
      "Grilling Session 3 was resumed in round 2, with 1 question open and 4 decisions settled.",
      "Grilling Session 3 ended with 4 decisions settled.",
    ]);
  });

  it("says what auto-refresh did to an AI Account's usage windows", () => {
    const refreshed: Extract<
      OfficeEvent,
      { type: "ai_account.window_refreshed" }
    > = {
      type: "ai_account.window_refreshed",
      version: 1,
      aiAccountId: "00000000-0000-4000-8000-000000000001",
      name: "Claude Max",
      windows: ["five_hour"],
      served: true,
      resetsAt: null,
    };
    expect(describeEvent(refreshed)).toBe(
      "Auto-refresh started a new five-hour window on Claude Max.",
    );
    expect(
      describeEvent({ ...refreshed, resetsAt: "2026-10-09T19:01:00.000Z" }),
    ).toBe(
      `Auto-refresh started a new five-hour window on Claude Max; the five-hour window resets at ${new Date("2026-10-09T19:01:00.000Z").toLocaleString()}.`,
    );
    expect(
      describeEvent({
        ...refreshed,
        windows: ["five_hour", "weekly"],
        served: false,
      }),
    ).toBe(
      "Auto-refresh's request to Claude Max was not served, so no new five-hour and weekly window started. It is sent again only once a later window resets.",
    );
  });

  it("says how the Manager triaged an issue, and who judged", () => {
    const triaged = {
      type: "issue.triaged",
      version: 1,
      floorId: "web-shop",
      issue: 4,
      agentId: "ada",
      outcome: "clear",
      priority: "high",
      judgedBy: "model",
    } as const;
    const names = { agent: () => "Ada" };
    expect(describeEvent(triaged, names)).toBe(
      "Ada triaged #4: clear to work, high priority.",
    );
    expect(
      describeEvent(
        { ...triaged, outcome: "unclear", priority: "normal" },
        names,
      ),
    ).toBe(
      "Ada triaged #4: not clear enough to work, so it waits for the Owner.",
    );
    expect(describeEvent({ ...triaged, judgedBy: "rules" }, names)).toBe(
      "Ada triaged #4: clear to work, high priority (by AI Office's rules).",
    );
    expect(describeEvent({ ...triaged, judgedBy: "owner" }, names)).toBe(
      "Ada triaged #4: clear to work, high priority (the Owner's choice).",
    );
    expect(
      describeEvent({ ...triaged, judgedBy: "decision_model" }, names),
    ).toBe(
      "Ada triaged #4: clear to work, high priority (by the Decision Model).",
    );
    // Its Size (Scorecards PRD, FR-132).
    expect(describeEvent({ ...triaged, size: "small" }, names)).toBe(
      "Ada triaged #4: clear to work, high priority, small.",
    );
  });

  it("says which work Role an issue went to, and who chose it", () => {
    const routed = {
      type: "issue.routed",
      version: 1,
      floorId: "web-shop",
      issue: 4,
      agentId: "ada",
      role: "copywriter",
      roleName: "copywriter",
      routedBy: "model",
    } as const;
    const names = { agent: () => "Ada" };
    expect(describeEvent(routed, names)).toBe(
      "Ada gave #4 to the copywriter Role.",
    );
    expect(describeEvent({ ...routed, routedBy: "label" }, names)).toBe(
      "Ada gave #4 to the copywriter Role (by its role label).",
    );
    expect(describeEvent({ ...routed, routedBy: "owner" }, names)).toBe(
      "Ada gave #4 to the copywriter Role (the Owner's choice).",
    );
    expect(describeEvent({ ...routed, routedBy: "plan" }, names)).toBe(
      "Ada gave #4 to the copywriter Role (by its Batch's Plan).",
    );
  });

  it("says what an issue was flagged for, and why", () => {
    const flagged = {
      type: "issue.flagged",
      version: 1,
      floorId: "web-shop",
      issue: 40,
      agentId: "ada",
      kind: "issue",
      ref: "12",
      url: "https://github.com/adrianeyre/web-shop/issues/12",
      reason: "Both ask for a dark theme.",
    } as const;
    const names = { agent: () => "Ada" };
    expect(describeEvent(flagged, names)).toBe(
      'Ada flagged #40: it looks like a duplicate of #12, so it waits for the Owner. "Both ask for a dark theme."',
    );
    expect(
      describeEvent({ ...flagged, kind: "pull_request", ref: "38" }, names),
    ).toContain("it looks like pull request #38 fixed it already");
    expect(
      describeEvent(
        { ...flagged, kind: "commit", ref: "0123456789abcdef" },
        names,
      ),
    ).toContain("it looks like commit 0123456 fixed it already");
  });

  it("says what the Manager's watchdog decided, and what it was refused", () => {
    const names = {
      agent: (id: string) =>
        ({ grace: "Grace", ada: "Ada", alan: "Alan" })[id] ?? id,
    };
    const decision = {
      type: "manager.decision",
      version: 1,
      floorId: "web-shop",
      issue: 4,
      agentId: "grace",
      action: "reassign",
      trigger: "stalled",
      stage: "needs-work",
      fromAgentId: "ada",
      toAgentId: "alan",
    } as const;
    expect(describeEvent(decision, names)).toBe(
      "Grace reassigned #4 (needs-work) from Ada to Alan, as it had stalled.",
    );
    expect(
      describeEvent(
        {
          type: "manager.decision",
          version: 1,
          floorId: "web-shop",
          issue: 4,
          agentId: "grace",
          action: "escalate",
          trigger: "failing",
          stage: "needs-work",
          to: "needs-human",
        },
        names,
      ),
    ).toBe(
      "Grace escalated #4 (needs-work) to the Owner, moving it to needs-human, as it kept failing.",
    );
    expect(
      describeEvent(
        {
          type: "manager.action_refused",
          version: 1,
          floorId: "web-shop",
          issue: 4,
          agentId: "grace",
          action: "merge",
        },
        names,
      ),
    ).toBe(
      'Grace was refused "merge" on #4: a Manager may never merge, change repository settings or raise a cap.',
    );
  });

  it("says whether a pushed branch was rebased onto the default branch before review", () => {
    const pushed = {
      type: "branch.pushed",
      version: 1,
      floorId: "web-shop",
      agentId: "ada",
      issue: 2,
      branch: "ai-office/2-show-the-total",
      sha: "0123456789abcdef0123456789abcdef01234567",
      commits: 2,
    } as const;
    const base = "fedcba9876543210fedcba9876543210fedcba98";
    const names = { agent: () => "Ada" };
    expect(describeEvent(pushed, names)).toBe(
      "ai-office/2-show-the-total pushed for #2 with 2 new commits by Ada.",
    );
    expect(
      describeEvent(
        { ...pushed, rebase: { outcome: "rebased", onto: "main", base } },
        names,
      ),
    ).toBe(
      "ai-office/2-show-the-total pushed for #2 with 2 new commits by Ada, rebased onto main at fedcba9.",
    );
    expect(
      describeEvent(
        { ...pushed, rebase: { outcome: "up_to_date", onto: "main", base } },
        names,
      ),
    ).toBe(
      "ai-office/2-show-the-total pushed for #2 with 2 new commits by Ada, already on main.",
    );
    expect(
      describeEvent(
        {
          ...pushed,
          rebase: {
            outcome: "conflict",
            onto: "main",
            base,
            files: ["src/basket.ts", "src/total.ts"],
          },
        },
        names,
      ),
    ).toBe(
      "ai-office/2-show-the-total pushed for #2 with 2 new commits by Ada, not rebased onto main: src/basket.ts, src/total.ts conflict.",
    );
  });

  it("says a push was refused for a Floor Secret, naming it and the file, never a value (FR-193)", () => {
    expect(
      describeEvent(
        {
          type: "push.refused_secret",
          version: 1,
          floorId: "web-shop",
          agentId: "ada",
          issue: 2,
          branch: "ai-office/2-integration-tests",
          found: [
            { name: "TEST_DATABASE_URL", file: "test/fixtures/db.json" },
            { name: "TEST_DATABASE_URL", file: null },
          ],
        },
        { agent: () => "Ada" },
      ),
    ).toBe(
      "ai-office/2-integration-tests not pushed for #2, by Ada: Floor Secret TEST_DATABASE_URL is in test/fixtures/db.json; Floor Secret TEST_DATABASE_URL is in a commit message. Handed to the Owner.",
    );
  });

  it("links an opened pull request to itself on GitHub", () => {
    const opened: OfficeEvent = {
      type: "pull_request.opened",
      version: 1,
      floorId: "web-shop",
      agentId: "ada",
      issue: 4,
      pullRequest: 14,
      url: "https://github.com/adrianeyre/web-shop/pull/14",
      branch: "ai-office/4-add-a-basket",
    };
    expect(describeEvent(opened, { agent: () => "Ada" })).toBe(
      "Pull request #14 opened for #4, by Ada.",
    );
    expect(sourceLinks(opened, [])).toEqual([
      {
        kind: "github",
        href: "https://github.com/adrianeyre/web-shop/pull/14",
        label: "PR #14 on GitHub",
      },
      { kind: "agent", floorId: "web-shop", agentId: "ada" },
    ]);
  });

  it("says how a Guideline was approved, or that it awaits approval, and links GitHub", () => {
    const sha = "b".repeat(40);
    const names = { agent: (id: string) => id };
    const approved: OfficeEvent = {
      type: "guideline.approved",
      version: 1,
      floorId: "web-shop",
      name: "migrations",
      contentHash: "a".repeat(64),
      approval: "owner_merge",
      sha,
      pullRequest: 12,
      url: "https://github.com/adrianeyre/web-shop/pull/12",
    };
    expect(describeEvent(approved, names)).toBe(
      'Guideline "migrations" approved: the Owner merged PR #12, which changed it. Agents follow this version.',
    );
    expect(sourceLinks(approved, [])).toEqual([
      {
        kind: "github",
        href: "https://github.com/adrianeyre/web-shop/pull/12",
        label: "PR #12 on GitHub",
      },
    ]);
    expect(
      describeEvent(
        {
          type: "guideline.approved",
          version: 1,
          floorId: "web-shop",
          name: "tech",
          contentHash: "a".repeat(64),
          approval: "owner_push",
          sha,
        },
        names,
      ),
    ).toBe(
      'Guideline "tech" approved: the Owner pushed the commit that changed it. Agents follow this version.',
    );
    const awaiting: OfficeEvent = {
      type: "guideline.awaiting",
      version: 1,
      floorId: "web-shop",
      name: "tech",
      contentHash: "c".repeat(64),
      sha,
      url: `https://github.com/adrianeyre/web-shop/commit/${sha}`,
    };
    expect(describeEvent(awaiting, names)).toBe(
      'Guideline "tech" changed in bbbbbbb, which the Owner neither merged nor pushed: it awaits the Owner\'s approval, and Agents keep the last version the Owner approved.',
    );
    expect(sourceLinks(awaiting, [])).toEqual([
      {
        kind: "github",
        href: `https://github.com/adrianeyre/web-shop/commit/${sha}`,
        label: "Commit on GitHub",
      },
    ]);
    expect(
      describeEvent(
        {
          type: "guideline.dismissed",
          version: 1,
          floorId: "web-shop",
          name: "tech",
          contentHash: "c".repeat(64),
        },
        names,
      ),
    ).toBe(
      'The Owner dismissed the change to Guideline "tech": Agents keep the last version the Owner approved.',
    );
  });

  it("says what became of each Hook and each of its runs, and links the answer", () => {
    const names = { agent: (id: string) => (id === "linus" ? "Linus" : id) };
    const run = {
      version: 1,
      floorId: "web-shop",
      hookId: 1,
      name: "Migration check",
      trigger: "pull_request_opened",
      issue: 4,
      pullRequest: 14,
    } as const;
    expect(
      describeEvent(
        {
          type: "hook.added",
          version: 1,
          floorId: "web-shop",
          hookId: 1,
          name: "Migration check",
          trigger: "pull_request_opened",
        },
        names,
      ),
    ).toBe(
      'The Owner added the Hook "Migration check": A pull request is opened.',
    );
    expect(
      describeEvent(
        {
          type: "hook.changed",
          version: 1,
          floorId: "web-shop",
          hookId: 1,
          name: "Migration check",
          fields: ["enabled"],
          by: "owner",
          enabled: false,
        },
        names,
      ),
    ).toBe(
      'The Owner changed the Hook "Migration check" (enabled): it is off.',
    );
    expect(
      describeEvent(
        {
          type: "hook.changed",
          version: 1,
          floorId: "web-shop",
          hookId: 1,
          name: "Migration check",
          fields: ["enabled"],
          by: "failures",
          enabled: false,
        },
        names,
      ),
    ).toBe(
      'The Hook "Migration check" turned itself off after 3 failed runs in a row: the Owner can turn it on again in the Floor admin.',
    );
    expect(
      describeEvent(
        {
          type: "hook.removed",
          version: 1,
          floorId: "web-shop",
          hookId: 1,
          name: "Migration check",
        },
        names,
      ),
    ).toBe('The Owner deleted the Hook "Migration check".');
    expect(
      describeEvent(
        {
          ...run,
          type: "hook.run_started",
          runId: 7,
          agentId: "linus",
          skillName: "migration-check",
        },
        names,
      ),
    ).toBe(
      'Linus started running /migration-check for the Hook "Migration check" on PR #14.',
    );
    const finished: OfficeEvent = {
      ...run,
      type: "hook.run_finished",
      runId: 7,
      agentId: "linus",
      outcome: "succeeded",
      failures: 0,
      turnedOff: false,
      url: "https://github.com/adrianeyre/web-shop/pull/14#issuecomment-1",
    };
    expect(describeEvent(finished, names)).toBe(
      'Linus\'s run of the Hook "Migration check" on PR #14 finished, and its answer is posted on GitHub.',
    );
    expect(sourceLinks(finished, [])).toContainEqual({
      kind: "github",
      href: "https://github.com/adrianeyre/web-shop/pull/14#issuecomment-1",
      label: "Answer on GitHub",
    });
    expect(
      describeEvent(
        {
          ...run,
          type: "hook.run_finished",
          runId: 9,
          agentId: "linus",
          outcome: "failed",
          error: "Linus's daily Token Cap is reached.",
          failures: 3,
          turnedOff: true,
        },
        names,
      ),
    ).toBe(
      "Linus's run of the Hook \"Migration check\" on PR #14 failed: Linus's daily Token Cap is reached. That is 3 in a row, so the Hook is off now.",
    );
    expect(
      describeEvent(
        { ...run, type: "hook.run_skipped", reason: "rate_limited" },
        names,
      ),
    ).toBe(
      'The Hook "Migration check" did not run on PR #14: it has made all the runs it may this hour.',
    );
  });

  it("names the Spend Caps a change is of, in both currencies", () => {
    expect(
      describeEvent({
        type: "config.changed",
        version: 1,
        scope: "office",
        keys: ["spendCaps.monthly", "spendCaps.unpricedModels"],
        changes: [
          {
            key: "spendCaps.monthly",
            before: null,
            after: { amount: 100, currency: "GBP", limitUsd: 125 },
          },
          { key: "spendCaps.unpricedModels", before: false, after: true },
        ],
        by: { kind: "system" },
      }),
    ).toMatch(
      /monthly Spend Cap .* → £100\.00 \(US\$125\.00\).*Models with no price under Spend Caps/,
    );
  });

  it("says an Agent proposed a Guideline, new or changed, which waits for the Owner", () => {
    const proposed: OfficeEvent = {
      type: "guideline.proposed",
      version: 1,
      floorId: "web-shop",
      agentId: "ada",
      issue: 4,
      name: "migrations",
      contentHash: "e".repeat(64),
      new: false,
    };
    expect(describeEvent(proposed, { agent: () => "Ada" })).toBe(
      'Ada proposed a change to Guideline "migrations" on #4: it waits for the Owner in the Floor admin, and no Agent gets it unless the Owner merges it.',
    );
    expect(
      describeEvent(
        { ...proposed, name: "accessibility", new: true },
        { agent: () => "Ada" },
      ),
    ).toBe(
      'Ada proposed a new Guideline "accessibility" on #4: it waits for the Owner in the Floor admin, and no Agent gets it unless the Owner merges it.',
    );
  });

  it("names the Guidelines a task's prompt left out over its budget, and whose task it was", () => {
    const over: OfficeEvent = {
      type: "guideline.over_budget",
      version: 1,
      floorId: "web-shop",
      task: "work",
      agentId: "ada",
      issue: 12,
      budget: 12_000,
      characters: 15_400,
      leftOut: ["migrations", "api"],
    };
    expect(describeEvent(over, { agent: () => "Ada" })).toBe(
      'Ada\'s work of #12 left out Guidelines "migrations" and "api": the Guidelines it was to follow have 15,400 characters, over the 12,000 a prompt carries.',
    );
    expect(
      describeEvent(
        {
          type: "guideline.over_budget",
          version: 1,
          floorId: "web-shop",
          task: "chat",
          budget: 12_000,
          characters: 13_000,
          leftOut: ["structure"],
        },
        { agent: () => "Ada" },
      ),
    ).toBe(
      'A chat left out Guideline "structure": the Guidelines it was to follow have 13,000 characters, over the 12,000 a prompt carries.',
    );
  });

  it("says what a reviewer's verdict was, and links the review on GitHub", () => {
    const posted: OfficeEvent = {
      type: "review.posted",
      version: 1,
      floorId: "web-shop",
      agentId: "grace",
      issue: 4,
      pullRequest: 14,
      round: 2,
      verdict: "changes_requested",
      blocking: 2,
      nits: 1,
      url: "https://github.com/adrianeyre/web-shop/pull/14#pullrequestreview-7",
    };
    expect(describeEvent(posted, { agent: () => "Grace" })).toBe(
      "Grace reviewed pull request #14 for #4 (round 2): changes requested, with 2 blocking comments and 1 nit.",
    );
    expect(sourceLinks(posted, [])).toEqual([
      {
        kind: "github",
        href: "https://github.com/adrianeyre/web-shop/pull/14#pullrequestreview-7",
        label: "Review of PR #14 on GitHub",
      },
      { kind: "agent", floorId: "web-shop", agentId: "grace" },
    ]);
  });

  it("says what each search for Dependent Code found, or why it could not", () => {
    const searched: OfficeEvent = {
      type: "review.dependent_code",
      version: 1,
      floorId: "web-shop",
      issue: 4,
      pullRequest: 12,
      round: 2,
      outcome: "searched",
      names: ["total", "add", "size", "Item"],
      namesTotal: 4,
      matches: 38,
      shown: 31,
      durationMs: 2100,
    };
    const agent = () => "";
    expect(describeEvent(searched, { agent })).toBe(
      "Dependent Code for PR #12: 4 names, 38 matches, 31 shown, 2.1 s",
    );
    expect(
      describeEvent(
        { ...searched, names: ["total"], namesTotal: 1, matches: 1, shown: 1 },
        { agent },
      ),
    ).toBe("Dependent Code for PR #12: 1 name, 1 match, 1 shown, 2.1 s");
    const none = { ...searched, matches: 0, shown: 0 };
    expect(describeEvent(none, { agent })).toBe(
      "Dependent Code for PR #12: 4 names, 0 matches, 0 shown, 2.1 s",
    );
    expect(
      describeEvent(
        { ...none, outcome: "failed", reason: "Git could not clone it" },
        { agent },
      ),
    ).toBe(
      "Dependent Code for PR #12: 4 names, the search failed (Git could not clone it), 2.1 s",
    );
    expect(
      describeEvent(
        {
          ...none,
          outcome: "timed_out",
          reason: "It took longer than 60 seconds",
          durationMs: 60_012,
        },
        { agent },
      ),
    ).toBe(
      "Dependent Code for PR #12: 4 names, the search ran out of time (It took longer than 60 seconds), 60.0 s",
    );
    expect(sourceLinks(searched, [])).toEqual([]);
  });

  it("shows a line for each outcome of a search for Dependent Code, beside the events there were", async () => {
    const search = {
      type: "review.dependent_code" as const,
      version: 1 as const,
      floorId: "web-shop",
      issue: 4,
      pullRequest: 12,
      round: 1,
      names: ["total"],
      namesTotal: 1,
      shown: 0,
      durationMs: 1500,
    } satisfies Partial<OfficeEvent>;
    stubServer(50, [
      ...log,
      stored(6, { ...search, outcome: "searched", matches: 3, shown: 3 }),
      stored(7, { ...search, outcome: "searched", matches: 0 }),
      stored(8, {
        ...search,
        outcome: "failed",
        matches: 0,
        reason: "Git broke",
      }),
      stored(9, {
        ...search,
        outcome: "timed_out",
        matches: 0,
        reason: "It took too long",
      }),
    ]);
    renderAt("/activity");
    const shown = await texts();
    expect(shown.slice(0, 4)).toEqual([
      "Dependent Code for PR #12: 1 name, the search ran out of time (It took too long), 1.5 s",
      "Dependent Code for PR #12: 1 name, the search failed (Git broke), 1.5 s",
      "Dependent Code for PR #12: 1 name, 0 matches, 0 shown, 1.5 s",
      "Dependent Code for PR #12: 1 name, 3 matches, 3 shown, 1.5 s",
    ]);
    expect(shown).toHaveLength(4 + log.length);
  });

  it("says what QA found, and links its comment on GitHub", () => {
    const reported: OfficeEvent = {
      type: "qa.reported",
      version: 1,
      floorId: "web-shop",
      agentId: "quill",
      issue: 4,
      pullRequest: 14,
      round: 1,
      result: "fail",
      url: "https://github.com/adrianeyre/web-shop/pull/14#issuecomment-9",
    };
    expect(describeEvent(reported, { agent: () => "Quill" })).toBe(
      "Quill checked pull request #14 for #4 (QA round 1): failed.",
    );
    expect(sourceLinks(reported, [])).toEqual([
      {
        kind: "github",
        href: "https://github.com/adrianeyre/web-shop/pull/14#issuecomment-9",
        label: "QA result on PR #14 on GitHub",
      },
      { kind: "agent", floorId: "web-shop", agentId: "quill" },
    ]);
  });

  it("says what a designer found in the UI, and links its comment on GitHub", () => {
    const reported: OfficeEvent = {
      type: "design.reported",
      version: 1,
      floorId: "web-shop",
      agentId: "dee",
      issue: 4,
      pullRequest: 14,
      round: 2,
      result: "changes",
      url: "https://github.com/adrianeyre/web-shop/pull/14#issuecomment-11",
    };
    expect(describeEvent(reported, { agent: () => "Dee" })).toBe(
      "Dee reviewed the UI of pull request #14 for #4 (design round 2): changes requested.",
    );
    expect(
      describeEvent({ ...reported, result: "pass" }, { agent: () => "Dee" }),
    ).toBe(
      "Dee reviewed the UI of pull request #14 for #4 (design round 2): approved.",
    );
    expect(sourceLinks(reported, [])).toEqual([
      {
        kind: "github",
        href: "https://github.com/adrianeyre/web-shop/pull/14#issuecomment-11",
        label: "Design review on PR #14 on GitHub",
      },
      { kind: "agent", floorId: "web-shop", agentId: "dee" },
    ]);
  });

  it("says how the office-wide memory changed, never its text, and what was proposed for and decided on a Role's memory", () => {
    const names = {
      agent: (id: string) => ({ ada: "Ada", grace: "Grace" })[id] ?? id,
    };
    expect(
      describeEvent(
        {
          type: "memory.office_changed",
          version: 1,
          added: 3,
          removed: 1,
          characters: 1412,
        },
        names,
      ),
    ).toBe(
      "The Owner changed the office-wide memory: 3 lines added and 1 removed (1,412 characters now).",
    );
    const proposed: OfficeEvent = {
      type: "memory.role_proposed",
      version: 1,
      floorId: "web-shop",
      agentId: "ada",
      issue: 4,
      role: "qa",
      entries: ["Run the tests twice."],
      refused: 1,
    };
    expect(describeEvent(proposed, names)).toBe(
      'Ada proposed an entry ("Run the tests twice.") for the QA memory, on #4; one was refused for looking like a credential.',
    );
    expect(describeEvent({ ...proposed, entries: [], refused: 2 }, names)).toBe(
      "Ada proposed nothing for the QA memory, on #4; 2 were refused for looking like a credential.",
    );
    const changed: OfficeEvent = {
      type: "memory.role_changed",
      version: 1,
      floorId: "web-shop",
      role: "coder",
      entryId: 7,
      text: "Write the failing test first.",
      change: "accepted",
      by: "manager",
      agentId: "grace",
      reason: "It holds for every coder here.",
    };
    expect(describeEvent(changed, names)).toBe(
      'Grace accepted "Write the failing test first." for the coder memory: It holds for every coder here.',
    );
    // Only the Owner accepts (ADR 0005): the Manager recommends.
    expect(describeEvent({ ...changed, change: "recommended" }, names)).toBe(
      'Grace recommended "Write the failing test first." for the coder memory: It holds for every coder here.',
    );
    expect(
      describeEvent(
        {
          type: "memory.role_changed",
          version: 1,
          floorId: "web-shop",
          role: "coder",
          entryId: 7,
          text: "Write the failing test first.",
          change: "removed",
          by: "owner",
        },
        names,
      ),
    ).toBe(
      'The Owner removed "Write the failing test first." from the coder memory.',
    );
    expect(sourceLinks(changed, [])).toEqual([
      { kind: "agent", floorId: "web-shop", agentId: "grace" },
    ]);
  });

  it("says what was proposed for the repository's memory, and how the Manager curated it, linking its pull request", () => {
    const names = {
      agent: (id: string) => ({ ada: "Ada", grace: "Grace" })[id] ?? id,
    };
    const proposed: OfficeEvent = {
      type: "memory.proposed",
      version: 1,
      floorId: "web-shop",
      agentId: "ada",
      issue: 4,
      entries: ["Run pnpm build first.", "Tests live in test/."],
    };
    expect(describeEvent(proposed, names)).toBe(
      'Ada proposed 2 entries for the repository\'s memory: "Run pnpm build first."; "Tests live in test/.".',
    );
    expect(
      describeEvent({ ...proposed, entries: ["Run pnpm build first."] }, names),
    ).toBe(
      'Ada proposed an entry for the repository\'s memory: "Run pnpm build first.".',
    );
    const curated: OfficeEvent = {
      type: "memory.curated",
      version: 1,
      floorId: "web-shop",
      agentId: "grace",
      reason: "batch",
      batchId: 3,
      curatedBy: "model",
      entries: 6,
      added: 2,
      removed: 1,
      proposals: 3,
      pullRequest: 12,
      url: "https://github.com/adrianeyre/web-shop/pull/12",
    };
    expect(describeEvent(curated, names)).toBe(
      "Grace curated the repository's memory as Batch 3 ended, in PR #12: 6 entries, 2 added and 1 removed, from 3 proposals.",
    );
    expect(sourceLinks(curated, [])).toEqual([
      {
        kind: "github",
        href: "https://github.com/adrianeyre/web-shop/pull/12",
        label: "Memory PR #12 on GitHub",
      },
      { kind: "agent", floorId: "web-shop", agentId: "grace" },
    ]);
    expect(
      describeEvent(
        {
          type: "memory.curated",
          version: 1,
          floorId: "web-shop",
          agentId: "grace",
          reason: "weekly",
          curatedBy: "rules",
          entries: 6,
          added: 0,
          removed: 0,
          proposals: 1,
        },
        names,
      ),
    ).toBe(
      "Grace curated the repository's memory in its weekly tidy-up, by AI Office's rules: nothing changed (1 proposal taken).",
    );
  });

  it("says who merged a pull request, and links it on GitHub", () => {
    const merged: OfficeEvent = {
      type: "pull_request.merged",
      version: 1,
      floorId: "web-shop",
      issue: 4,
      pullRequest: 14,
      url: "https://github.com/adrianeyre/web-shop/pull/14",
      sha: "89abcdef0123456789abcdef0123456789abcdef",
      by: "app",
    };
    expect(describeEvent(merged, { agent: () => "Ada" })).toBe(
      "Pull request #14 for #4 merged by the GitHub App, as the Merge Policy allowed.",
    );
    expect(
      describeEvent({ ...merged, by: "owner" }, { agent: () => "Ada" }),
    ).toBe(
      "Pull request #14 for #4 merged by the GitHub App, as the Owner approved it.",
    );
    expect(sourceLinks(merged, [])).toEqual([
      {
        kind: "github",
        href: "https://github.com/adrianeyre/web-shop/pull/14",
        label: "PR #14 on GitHub",
      },
    ]);
  });
});
