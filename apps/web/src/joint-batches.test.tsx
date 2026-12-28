import {
  defaultFloorSettings,
  type JointBatch,
  type JointIssue,
} from "@ai-office/shared";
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

import { App } from "./app.tsx";
import { eventSources, type EventSourceLike } from "./event-stream.ts";
import { createAppRouter } from "./router.tsx";

// The Joint Batches on a Floor's whiteboard (their PRD, FR-335), against a
// stubbed server. On the leading Floor: the whole Plan with each issue's
// Floor and state, each other Manager's check, and the Owner's choices. On
// another: its own part alone, labelled, with links to the issues it waits
// for, and none of the choices.

const floorOf = (id: string, name: string) => ({
  ...defaultFloorSettings,
  id,
  name,
  repository: `acme/${id}`,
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
  previewCommand: "",
  previewPort: null,
  briefOutput: false,
  ownerOnlyPaths: [],
  changedLinesLimit: null,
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
  gitIdentity: null,
  createdAt: "2026-10-08T12:00:00.000Z",
  archivedAt: null,
});

const issue = (
  key: number,
  floorId: string,
  title: string,
  overrides: Partial<JointIssue> = {},
): JointIssue => ({
  key,
  floorId,
  title,
  body: `${title}, for the shop.`,
  acceptanceCriteria: [`${title} works.`],
  dependsOn: [],
  state: "planned",
  issue: null,
  batchId: null,
  pullRequest: null,
  ...overrides,
});

const joint = (overrides: Partial<JointBatch> = {}): JointBatch => ({
  id: 4,
  leadFloorId: "shop-api",
  floors: [
    { id: "shop-api", name: "Shop API" },
    { id: "web-shop", name: "Web shop" },
  ],
  goal: "Add gift cards to checkout",
  status: "awaiting_approval",
  version: 1,
  approvedVersion: null,
  summary: "The endpoint, then the box.",
  suggestion: "",
  note: null,
  checks: [
    {
      floorId: "web-shop",
      agentId: "hopper",
      manager: "Hopper",
      concerns: ["The box needs the card's currency too."],
    },
  ],
  issues: [
    issue(1, "shop-api", "Add the gift card endpoint"),
    issue(2, "web-shop", "Add the gift card box", { dependsOn: [1] }),
  ],
  problem: null,
  createdAt: "2026-10-09T10:00:00.000Z",
  ...overrides,
});

/** Under way: the endpoint has failed, and the box waits for it. */
const failed = joint({
  status: "in_progress",
  approvedVersion: 1,
  issues: [
    issue(1, "shop-api", "Add the gift card endpoint", {
      state: "failed",
      issue: { number: 11, url: "https://github.com/acme/shop-api/issues/11" },
      batchId: 7,
      pullRequest: {
        number: 12,
        url: "https://github.com/acme/shop-api/pull/12",
      },
    }),
    issue(2, "web-shop", "Add the gift card box", {
      dependsOn: [1],
      state: "waiting",
      issue: { number: 21, url: "https://github.com/acme/web-shop/issues/21" },
      batchId: 9,
    }),
  ],
});

let current: JointBatch[];
let batches: unknown[];
let posted: { url: string; body: unknown; csrf: string | null }[];
let refusal: { status: number; message: string } | undefined;
let sources: { url: string; source: EventSourceLike }[];

function respond(url: string, init?: RequestInit): Response {
  if (init?.method === "POST") {
    posted.push({
      url,
      body: JSON.parse(typeof init.body === "string" ? init.body : "{}"),
      csrf: new Headers(init.headers).get("x-csrf-token"),
    });
    return refusal === undefined
      ? Response.json({ jointBatches: current })
      : Response.json(
          { error: "joint_batch_changed", message: refusal.message },
          { status: refusal.status },
        );
  }
  const [, floorId, rest] =
    /^\/api\/floors\/(shop-api|web-shop)(\/.*)?$/.exec(url) ?? [];
  if (floorId !== undefined) {
    switch (rest) {
      case undefined:
        return Response.json(
          floorOf(floorId, floorId === "shop-api" ? "Shop API" : "Web shop"),
        );
      case "/joint-batches":
        return Response.json({ jointBatches: current });
      case "/batches":
        return Response.json({ batches });
      case "/batches/9":
        return Response.json({ batch: batches[0], plans: [plan], sizes: [] });
      case "/agents":
        return Response.json({ agents: [] });
    }
  }
  if (url === "/api/session") {
    return Response.json({
      csrfToken: "csrf-token-1",
      expiresAt: "2026-10-15T12:00:00.000Z",
    });
  }
  return Response.json({}, { status: 404 });
}

const plan = {
  batchId: 9,
  version: 1,
  draftedBy: "rules",
  agentId: "hopper",
  summary: "This Floor's part.",
  items: [
    {
      issue: 21,
      title: "Add the gift card box",
      dependsOn: [],
      files: [],
      agentId: null,
      note: "",
    },
  ],
  overlaps: [],
  parallel: [[21]],
  leftOut: [],
  editedFrom: null,
  changesRequested: null,
  filed: [],
  createdAt: "2026-10-09T10:00:00.000Z",
};
const part = {
  id: 9,
  planCheck: null,
  floorId: "web-shop",
  issues: [21],
  status: "in_progress",
  onePullRequest: false,
  chatMessageId: null,
  agentId: "hopper",
  createdAt: "2026-10-09T10:00:00.000Z",
  startedAt: "2026-10-09T10:00:00.000Z",
  started: [],
  plan,
  acknowledgements: [],
  finishedAt: null,
  wrapUp: null,
};

function open(path: string) {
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
}

const shown = (name: RegExp | string) => screen.findByRole("region", { name });

describe("Joint Batches on the whiteboard", () => {
  beforeEach(() => {
    vi.stubGlobal("scrollTo", vi.fn());
    current = [joint()];
    batches = [];
    posted = [];
    refusal = undefined;
    sources = [];
    vi.spyOn(eventSources, "open").mockImplementation((url) => {
      const source: EventSourceLike = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        close: () => undefined,
      };
      sources.push({ url, source });
      return source;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) =>
        Promise.resolve(respond(url, init)),
      ),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("on the leading Floor", () => {
    it("shows the whole Plan: each issue's Floor, state and waits, and each Manager's check", async () => {
      open("/floors/shop-api/whiteboard");
      const board = within(await shown("Joint Batch 4: Awaiting approval"));
      board.getByText("Add gift cards to checkout");
      board.getByText(/This Floor leads it, across Shop API, Web shop/);
      const [endpoint, box] = within(
        board.getByRole("list", { name: "Every issue of the Joint Batch" }),
      )
        .getAllByRole("listitem")
        .filter((row) => row.querySelector("details") !== null);
      expect(endpoint?.textContent).toMatch(
        /^Shop APIAdd the gift card endpointPlanned/,
      );
      expect(box?.textContent).toMatch(
        /^Web shopAdd the gift card boxPlannedWaits for:Shop API: Add the gift card endpoint \(planned\)/,
      );
      expect(
        board.getByText("The box needs the card's currency too."),
      ).toBeDefined();
      expect(board.getByText(/Web shop, Hopper:/)).toBeDefined();
      // Nothing is under way yet, so there is nothing to replan or stop.
      expect(board.queryByRole("button", { name: /Replan|Stop/ })).toBeNull();
    });

    it("approves the version it shows", async () => {
      open("/floors/shop-api/whiteboard");
      const board = within(await shown(/Joint Batch 4/));
      const approve = board.getByRole("button", { name: "Approve the Plan" });
      await waitFor(() => {
        expect(approve).toHaveProperty("disabled", false);
      });
      current = [joint({ status: "in_progress", approvedVersion: 1 })];
      await userEvent.click(approve);
      await shown("Joint Batch 4: In progress");
      expect(posted).toEqual([
        {
          url: "/api/floors/shop-api/joint-batches/4/approve",
          body: { version: 1 },
          csrf: "csrf-token-1",
        },
      ]);
      expect(
        screen.queryByRole("button", { name: "Approve the Plan" }),
      ).toBeNull();
    });

    it("sends the Plan back with a note, and says why one was refused", async () => {
      open("/floors/shop-api/whiteboard");
      const board = within(await shown(/Joint Batch 4/));
      const ask = board.getByRole("button", { name: "Ask for changes" });
      await waitFor(() => {
        expect(ask).toHaveProperty("disabled", false);
      });
      await userEvent.click(ask);
      const replan = board.getByRole("button", {
        name: "Ask the Manager to replan",
      });
      expect(replan).toHaveProperty("disabled", true);
      await userEvent.type(
        board.getByLabelText("What should the Manager change?"),
        " Split the box in two. ",
      );
      refusal = { status: 409, message: "A later version is there." };
      await userEvent.click(replan);
      expect((await board.findByRole("alert")).textContent).toBe(
        "A later version is there.",
      );
      expect(posted[0]).toMatchObject({
        url: "/api/floors/shop-api/joint-batches/4/request-changes",
        body: { version: 1, note: "Split the box in two." },
      });
    });

    it("discards the Plan only once asked twice", async () => {
      open("/floors/shop-api/whiteboard");
      const board = within(await shown(/Joint Batch 4/));
      const discard = board.getByRole("button", { name: "Discard" });
      await waitFor(() => {
        expect(discard).toHaveProperty("disabled", false);
      });
      await userEvent.click(discard);
      await userEvent.click(board.getByRole("button", { name: "Keep it" }));
      expect(posted).toEqual([]);
      await userEvent.click(board.getByRole("button", { name: "Discard" }));
      current = [joint({ status: "discarded" })];
      await userEvent.click(
        board.getByRole("button", { name: "Yes, discard it" }),
      );
      // Over, so it is folded away with the earlier ones.
      await screen.findByText("Earlier Joint Batches (1)");
      expect(posted.map(({ url, body }) => [url, body])).toEqual([
        ["/api/floors/shop-api/joint-batches/4/discard", { version: 1 }],
      ]);
    });

    it("offers Replan the rest and Stop once an issue has failed", async () => {
      current = [failed];
      open("/floors/shop-api/whiteboard?joint=4");
      const board = within(await shown("Joint Batch 4: In progress"));
      board.getByText("Needs you");
      expect(
        board.getByRole("link", { name: "PR #12" }).getAttribute("href"),
      ).toBe("https://github.com/acme/shop-api/pull/12");
      const replan = board.getByRole("button", { name: "Replan the rest" });
      await waitFor(() => {
        expect(replan).toHaveProperty("disabled", false);
      });
      await userEvent.click(replan);
      await waitFor(() => {
        expect(posted.map(({ url }) => url)).toEqual([
          "/api/floors/shop-api/joint-batches/4/replan",
        ]);
      });
      await userEvent.click(
        await board.findByRole("button", { name: "Stop the Joint Batch" }),
      );
      await userEvent.click(
        board.getByRole("button", { name: "Yes, stop it" }),
      );
      await waitFor(() => {
        expect(posted.at(-1)?.url).toBe(
          "/api/floors/shop-api/joint-batches/4/stop",
        );
      });
    });
  });

  describe("on another Floor", () => {
    it("shows its own part, labelled, with links to the issues it waits for", async () => {
      current = [failed];
      batches = [part];
      open("/floors/web-shop/whiteboard");
      const board = within(await shown("Joint Batch 4: In progress"));
      const rows = within(
        board.getByRole("list", {
          name: "This Floor's issues in the Joint Batch",
        }),
      )
        .getAllByRole("listitem")
        .filter((row) => row.querySelector("details") !== null);
      expect(rows).toHaveLength(1);
      const waits = within(
        board.getByRole("list", {
          name: "What “Add the gift card box” waits for",
        }),
      );
      expect(waits.getByRole("listitem").textContent).toBe(
        "Shop API: #11 Add the gift card endpoint (needs you)",
      );
      expect(
        waits.getByRole("link", { name: "#11" }).getAttribute("href"),
      ).toBe("https://github.com/acme/shop-api/issues/11");
      expect(
        board
          .getByRole("link", { name: "see the whole Plan" })
          .getAttribute("href"),
      ).toBe("/floors/shop-api/whiteboard?joint=4");
      // The choices are the leading Floor's.
      expect(board.queryAllByRole("button")).toEqual([]);
      // Its own Batch says which Joint Batch it is a part of.
      const batch = within(await shown("Batch 9: In progress"));
      expect(batch.getByText("Joint Batch 4")).toBeDefined();
    });

    it("follows it live", async () => {
      current = [failed];
      open("/floors/web-shop/whiteboard");
      await shown("Joint Batch 4: In progress");
      const stream = sources.find(({ url }) =>
        url.includes("joint_batch.changed"),
      );
      expect(stream).toBeDefined();
      current = [{ ...failed, status: "stopped" }];
      act(() => {
        stream?.source.onmessage?.(
          new MessageEvent("message", {
            data: JSON.stringify({
              id: 5,
              occurredAt: "2026-10-09T11:00:00.000Z",
              event: {
                type: "joint_batch.changed",
                version: 1,
                floorId: "web-shop",
                jointBatchId: 4,
                leadFloorId: "shop-api",
                change: "stopped",
              },
            }),
          }),
        );
      });
      await screen.findByText("Earlier Joint Batches (1)");
    });
  });

  it("shows nothing where the Floor has none", async () => {
    current = [];
    open("/floors/web-shop/whiteboard");
    await screen.findByText(/No Plans yet/);
    expect(screen.queryByText(/Joint Batch/)).toBeNull();
  });
});
