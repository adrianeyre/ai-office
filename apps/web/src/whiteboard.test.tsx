import {
  defaultQualitySettings,
  builtInRole,
  randomAvatar,
  type BatchDetail,
  type FloorWallBoard,
  type GrillingSession,
  type Plan,
} from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import {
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
import { chooseOption } from "./testing/select.ts";

// A Floor's whiteboard (PRD FR-25.3, FR-58), against a stubbed server: its
// Batches' Plans, current and past, each version browsable; the latest
// version of a Plan awaiting approval edited (moved, dropped, annotated),
// saved for the Manager to replan, then approved. Opened from a Notice's
// link, on the Batch it names. An issue's work Roles, which take turns on
// its branch (FR-25 (1)), reordered or removed before approving. The
// Kickoff's acknowledgements, concerns marked, and a finished Batch's
// Wrap-up (FR-25.2, FR-25.6). A running Grilling Session's live outline
// and settled decisions (FR-80).

const floor = {
  id: "web-shop",
  name: "Web shop",
  repository: "adrianeyre/web-shop",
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
  createdAt: "2026-10-08T12:00:00.000Z",
  archivedAt: null,
};

const agent = (id: string, name: string, role: string) => ({
  id,
  floorId: "web-shop",
  name,
  role,
  stage: builtInRole(role)?.stage ?? null,
  aiProvider: "Claude",
  model: "claude-opus-5-5",
  modelOverride: null,
  effort: null,
  extraInstructions: "",
  freshStartThreshold: null,
  enabled: true,
  status: "idle",
  avatar: randomAvatar(),
  tokenCaps: { daily: null, monthly: null },
  createdAt: "2026-10-08T12:00:00.000Z",
  leavingAt: null,
  sizes: ["small", "medium", "large"],
  forecast: null,
  contractor: null,
});

const at = (minute: number) =>
  new Date(Date.UTC(2026, 9, 9, 10, minute)).toISOString();

const item = (
  issue: number,
  title: string,
  overrides: Partial<Plan["items"][number]> = {},
): Plan["items"][number] => ({
  issue,
  title,
  dependsOn: [],
  files: [],
  agentId: "ada",
  note: "",
  ...overrides,
});

const plan = (
  batchId: number,
  version: number,
  overrides: Partial<Plan> = {},
): Plan => ({
  batchId,
  version,
  draftedBy: "model",
  agentId: "grace",
  summary: "The basket first.",
  items: [],
  overlaps: [],
  parallel: [],
  leftOut: [],
  editedFrom: null,
  changesRequested: null,
  filed: [],
  createdAt: at(version),
  ...overrides,
});

const firstPlan = plan(2, 1, {
  items: [
    item(1, "Add a basket", { files: ["src/basket.ts"], note: "First." }),
    item(2, "Show the total", { dependsOn: [1], agentId: "alan" }),
    item(3, "Tidy the footer"),
  ],
  parallel: [[1, 3], [2]],
});

/** The Floor's Batches, as the stub server keeps them. */
function initialBatches(): BatchDetail[] {
  const pastPlan = plan(1, 1, {
    summary: "An older Batch.",
    items: [item(7, "Old work")],
    parallel: [[7]],
  });
  const finishedPlan = plan(3, 1, {
    summary: "A finished Batch.",
    items: [item(8, "Add a search box"), item(9, "Show prices in euros")],
    parallel: [[8, 9]],
  });
  return [
    {
      batch: {
        id: 3,
        planCheck: null,
        floorId: "web-shop",
        issues: [8, 9],
        status: "finished",
        onePullRequest: false,
        chatMessageId: null,
        agentId: "grace",
        createdAt: at(0),
        startedAt: at(0),
        started: [8, 9],
        plan: finishedPlan,
        acknowledgements: [],
        finishedAt: at(50),
        wrapUp: {
          planVersion: 1,
          issues: [
            {
              issue: 8,
              title: "Add a search box",
              outcome: "merged",
              pullRequest: {
                number: 12,
                url: "https://github.com/adrianeyre/web-shop/pull/12",
              },
              agentId: "ada",
              rounds: { review: 2, qa: 1 },
              tokens: 120_500,
              estimatedCostUsd: 1.234,
            },
            {
              issue: 9,
              title: "Show prices in euros",
              outcome: "blocked",
              pullRequest: {
                number: 13,
                url: "https://github.com/adrianeyre/web-shop/pull/13",
              },
              agentId: "alan",
              rounds: { review: 3, qa: 0 },
              tokens: 90_000,
              estimatedCostUsd: 0.9,
            },
          ],
          leftOut: [],
          totals: {
            merged: 1,
            closed: 0,
            blocked: 1,
            notStarted: 0,
            tokens: 210_500,
            estimatedCostUsd: 2.134,
          },
          // #8 was filed from a Spec, whose design its work departs from.
          designChecks: [
            {
              folder: ".agents/specs/search",
              sessionId: 4,
              pullRequests: [12],
              departures: [
                "Architecture: the design searches through the catalogue service; src/search.ts reads the database itself.",
              ],
              problem: null,
            },
          ],
        },
      },
      plans: [finishedPlan],
      sizes: [],
      forecast: null,
    },
    {
      batch: {
        id: 2,
        // A Recurring Goal's Plan waits for the Owner with its Plan Check.
        planCheck: {
          reviewers: [{ agentId: "ada", name: "Ada", answered: true }],
          findings: [
            {
              agentId: "ada",
              reviewer: "Ada",
              kind: "order",
              text: "#2 builds on #1's basket, but could start first.",
              accepted: true,
              reason: "#2 now waits for #1.",
            },
            {
              agentId: "ada",
              reviewer: "Ada",
              kind: "smaller",
              text: "#3 could go with #1.",
              accepted: false,
              reason: "They change different files.",
            },
          ],
          unchecked: false,
        },
        floorId: "web-shop",
        issues: [1, 2, 3],
        status: "awaiting_approval",
        onePullRequest: false,
        chatMessageId: null,
        agentId: "grace",
        createdAt: at(1),
        startedAt: null,
        started: [],
        plan: firstPlan,
        acknowledgements: [
          {
            agentId: "ada",
            planVersion: 1,
            response: "ok",
            concern: null,
            by: "model",
            createdAt: at(1),
          },
          {
            agentId: "alan",
            planVersion: 1,
            response: "concern",
            concern: "#2 needs the basket's total from #1's API.",
            by: "model",
            createdAt: at(1),
          },
        ],
        finishedAt: null,
        wrapUp: null,
      },
      plans: [firstPlan],
      sizes: [],
      forecast: null,
    },
    {
      batch: {
        id: 1,
        // No reviewer answered its Plan Check in time.
        planCheck: {
          reviewers: [{ agentId: "ada", name: "Ada", answered: false }],
          findings: [],
          unchecked: true,
        },
        floorId: "web-shop",
        issues: [7],
        status: "in_progress",
        onePullRequest: true,
        chatMessageId: 41,
        agentId: "grace",
        createdAt: at(0),
        startedAt: at(0),
        started: [7],
        plan: pastPlan,
        acknowledgements: [],
        finishedAt: null,
        wrapUp: null,
      },
      plans: [pastPlan],
      sizes: [],
      forecast: null,
    },
  ];
}

/** A store's work Role, as the Role library serves it. */
const storeRole = (id: string, name: string) => ({
  id,
  name,
  stage: "work",
  description: `${name}'s work.`,
  instructions: "",
  skills: [],
  deskDressing: "books",
  aiProvider: "Claude",
  model: null,
  inStartingTeam: false,
});

/** A store's Batch: "add the autumn range", the merchandiser then the copywriter. */
function storeBatches(): BatchDetail[] {
  const autumn = plan(2, 1, {
    summary: "The coats, then their copy.",
    items: [
      item(4, "Add the autumn range", {
        agentId: "mia",
        roles: ["merchandiser", "copywriter"],
      }),
      item(5, "Rewrite the About page", {
        agentId: "cole",
        roles: ["copywriter"],
      }),
    ],
    parallel: [[4, 5]],
  });
  return [
    {
      batch: {
        id: 2,
        planCheck: null,
        floorId: "web-shop",
        issues: [4, 5],
        status: "awaiting_approval",
        onePullRequest: false,
        chatMessageId: null,
        agentId: "grace",
        createdAt: at(1),
        startedAt: null,
        started: [],
        plan: autumn,
        acknowledgements: [],
        finishedAt: null,
        wrapUp: null,
      },
      plans: [autumn],
      sizes: [],
      forecast: null,
    },
  ];
}

let posted: { url: string; body: unknown; csrf: string | null }[];

/** The Sizes each Agent takes, where not all three (FR-133). */
let agentSizes: Readonly<Record<string, ("small" | "medium" | "large")[]>> = {};

function stubServer(initial: BatchDetail[] = initialBatches()) {
  let batches = initial;
  posted = [];
  const replace = (detail: BatchDetail) => {
    batches = batches.map((other) =>
      other.batch.id === detail.batch.id ? detail : other,
    );
    return detail;
  };
  const respond = (url: string, init?: RequestInit): Response => {
    if (url.endsWith("/start-anyway") && init?.method === "POST") {
      startedAnyway.push(url);
      return new Response(null, { status: 204 });
    }
    if (init?.method === "POST") {
      const body = JSON.parse(
        typeof init.body === "string" ? init.body : "{}",
      ) as {
        version: number;
        items?: { issue: number; annotation: string; roles?: string[] }[];
        note?: string;
      };
      posted.push({
        url,
        body,
        csrf: new Headers(init.headers).get("x-csrf-token"),
      });
      const detail = batches.find(({ batch }) => batch.id === 2);
      if (detail === undefined) {
        throw new Error("No Batch 2.");
      }
      if (url.endsWith("/plan") && body.items !== undefined) {
        // The Manager keeps the Owner's order and annotations.
        const kept = body.items;
        const next = plan(2, detail.batch.plan.version + 1, {
          summary: "Replanned in your order.",
          items: kept.map(({ issue, annotation, roles }) => ({
            ...(detail.batch.plan.items.find(
              (planned) => planned.issue === issue,
            ) ?? item(issue, "?")),
            dependsOn: [],
            ...(annotation === "" ? {} : { annotation }),
            // And the Owner's work Roles, in their order.
            ...(roles === undefined ? {} : { roles }),
          })),
          parallel: [kept.map(({ issue }) => issue)],
          leftOut: detail.batch.plan.items
            .filter(({ issue }) => !kept.some((one) => one.issue === issue))
            .map(({ issue }) => ({
              issue,
              reason: "you dropped it from the Plan",
            })),
          editedFrom: detail.batch.plan.version,
        });
        return Response.json(
          replace({
            batch: { ...detail.batch, plan: next },
            plans: [...detail.plans, next],
            sizes: detail.sizes,
            forecast: detail.forecast,
          }),
          { status: 201 },
        );
      }
      if (
        url.endsWith("/request-changes") &&
        body.note?.startsWith("split #3") === true
      ) {
        // The Manager splits #3 into #8 and #9, filed for the note.
        const kept = detail.batch.plan.items.filter(({ issue }) => issue !== 3);
        const next = plan(2, detail.batch.plan.version + 1, {
          summary: "#3 split in two, as you asked.",
          items: [
            ...kept,
            item(8, "Tidy the footer's links"),
            item(9, "Tidy the footer's address", { dependsOn: [8] }),
          ],
          parallel: [[...kept.map(({ issue }) => issue), 8], [9]],
          leftOut: [{ issue: 3, reason: "split into #8 and #9, as you asked" }],
          editedFrom: detail.batch.plan.version,
          changesRequested: body.note,
          filed: [
            { issue: 8, replaces: 3 },
            { issue: 9, replaces: 3 },
          ],
        });
        return Response.json(
          replace({
            batch: { ...detail.batch, plan: next },
            plans: [...detail.plans, next],
            sizes: detail.sizes,
            forecast: detail.forecast,
          }),
          { status: 201 },
        );
      }
      if (url.endsWith("/request-changes") && body.note !== undefined) {
        // The Manager answers the note: the last issue first, as asked.
        const items = [...detail.batch.plan.items].reverse();
        const next = plan(2, detail.batch.plan.version + 1, {
          summary: "Replanned as you asked.",
          items: items.map((each) => ({ ...each, dependsOn: [] })),
          parallel: [items.map(({ issue }) => issue)],
          editedFrom: detail.batch.plan.version,
          changesRequested: body.note,
        });
        return Response.json(
          replace({
            batch: { ...detail.batch, plan: next },
            plans: [...detail.plans, next],
            sizes: detail.sizes,
            forecast: detail.forecast,
          }),
          { status: 201 },
        );
      }
      if (body.version !== detail.batch.plan.version) {
        return Response.json(
          {
            error: "plan_changed",
            message: "The Plan has changed: read it again first.",
          },
          { status: 409 },
        );
      }
      return Response.json(
        replace({
          ...detail,
          batch: {
            ...detail.batch,
            status: "in_progress",
            startedAt: at(30),
            started: detail.batch.plan.parallel[0] ?? [],
          },
        }),
      );
    }
    const one = /^\/api\/floors\/web-shop\/batches\/(\d+)$/.exec(url);
    if (one !== null) {
      const found = batches.find(({ batch }) => batch.id === Number(one[1]));
      return found === undefined
        ? Response.json({ error: "batch_not_found" }, { status: 404 })
        : Response.json(found);
    }
    if (url === "/api/floors/web-shop/batches") {
      return Response.json({ batches: batches.map(({ batch }) => batch) });
    }
    if (url === "/api/floors/web-shop/wall-board" && board !== undefined) {
      return Response.json(board);
    }
    if (url === "/api/floors/web-shop/joint-batches") {
      return Response.json({ jointBatches: [] });
    }
    if (url === "/api/floors/web-shop/agents") {
      return Response.json({
        agents: [
          agent("grace", "Grace", "manager"),
          agent("ada", "Ada", "coder"),
          agent("alan", "Alan", "coder"),
          agent("mia", "Mia", "merchandiser"),
          agent("cole", "Cole", "copywriter"),
        ].map((each) => ({
          ...each,
          sizes: agentSizes[each.id] ?? each.sizes,
        })),
      });
    }
    if (url === "/api/floors/web-shop") {
      return Response.json(floor);
    }
    if (url === "/api/roles") {
      return Response.json({
        roles: [
          {
            ...storeRole("merchandiser", "Merchandiser"),
            agents: 1,
          },
          { ...storeRole("copywriter", "Copywriter"), agents: 1 },
        ],
      });
    }
    if (url === "/api/session") {
      return Response.json({
        csrfToken: "csrf-token-1",
        expiresAt: "2026-10-15T12:00:00.000Z",
      });
    }
    return Response.json({}, { status: 404 });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) =>
      Promise.resolve(respond(url, init)),
    ),
  );
}

let streams: string[];
/** The Floor's wall board, when a case gives one. */
let board: FloorWallBoard | undefined;
/** What was started anyway. */
let startedAnyway: string[];
/** Delivers an event to the page's live streams. */
let deliver: () => void;
let router: ReturnType<typeof createAppRouter>;

function renderPage(path: string) {
  router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <App
      router={router}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
}

const planIssues = () =>
  within(screen.getByRole("list", { name: "The Plan's issues, in order" }))
    .getAllByRole("listitem")
    .map((entry) => entry.textContent);

/**
 * The Grilling Session's paper takes its colours from the theme, and
 * nothing on it sets a fixed palette colour without its own pair: a fixed
 * background with inherited text (or fixed text on the inherited
 * background) is what turned the questions, answers and decisions
 * invisible in dark mode. jsdom does not compute Tailwind's colours, so
 * this reads the classes the browser would apply.
 */
const expectThemeAware = (board: HTMLElement) => {
  expect(board.className).toContain("bg-tone-success");
  expect(board.className).toContain("text-tone-success-foreground");
  const palette =
    "(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\\d+";
  const fixedBackground = new RegExp(
    `^bg-(?:white|black|${palette})(?:/\\d+)?$`,
  );
  const fixedText = new RegExp(`^text-(?:white|black|${palette})$`);
  for (const element of [board, ...board.querySelectorAll("*")]) {
    const classes = (element.getAttribute("class") ?? "").split(/\s+/);
    const background = classes.some((name) => fixedBackground.test(name));
    const text = classes.some((name) => fixedText.test(name));
    expect(
      background === text,
      `${element.tagName} "${element.textContent}": ${classes.join(" ")}`,
    ).toBe(true);
  }
};

describe("the whiteboard", () => {
  beforeEach(() => {
    vi.stubGlobal("scrollTo", vi.fn());
    streams = [];
    board = undefined;
    startedAnyway = [];
    const sources: EventSourceLike[] = [];
    deliver = () => {
      for (const source of sources) {
        source.onmessage?.({
          data: JSON.stringify({
            id: 90,
            occurredAt: at(40),
            event: {
              type: "issue.label_changed",
              version: 1,
              floorId: "web-shop",
              issue: 7,
              from: "needs-work",
              to: "needs-review",
            },
          }),
        } as MessageEvent<string>);
      }
    };
    vi.spyOn(eventSources, "open").mockImplementation((url) => {
      streams.push(url);
      const source: EventSourceLike = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        close: () => undefined,
      };
      sources.push(source);
      return source;
    });
    stubServer();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens on the Batch a Notice names; the Owner moves, drops and annotates its issues, saves them to be replanned, then approves", async () => {
    const user = userEvent.setup();
    renderPage("/floors/web-shop/whiteboard?batch=2");

    expect(
      await screen.findByRole("heading", {
        name: "Batch 2: Awaiting approval",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText("Version 1, drafted, 9 Oct 2026, 10:01."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(planIssues()[0]).toContain("Ada");
    });
    expect(planIssues().map((text) => text.slice(0, 15))).toEqual([
      "#1 Add a basket",
      "#2 Show the tot",
      "#3 Tidy the foo",
    ]);
    expect(planIssues()[1]).toContain("Alan, after #1");
    expect(screen.getByRole("link", { name: "#1" }).getAttribute("href")).toBe(
      "https://github.com/adrianeyre/web-shop/issues/1",
    );
    // Its events keep it live.
    expect(streams.some((url) => url.includes("batch.approved"))).toBe(true);

    // Moving #3 to the top, dropping #2 and writing a note on #1.
    const approve = screen.getByRole("button", { name: "Approve Plan" });
    expect(approve).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Move #1 up" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(screen.getByRole("button", { name: "Move #3 up" }));
    await user.click(screen.getByRole("button", { name: "Move #3 up" }));
    await user.click(screen.getByRole("button", { name: "Drop #2" }));
    expect(
      screen
        .getByRole("button", { name: "Keep #2" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await user.type(
      screen.getByLabelText("Your note on #1"),
      "  Keep it small.  ",
    );
    expect(planIssues().map((text) => text.slice(0, 3))).toEqual([
      "#3 ",
      "#1 ",
      "#2 ",
    ]);
    // Edits must be saved (or undone) before the Plan is approved.
    expect(approve).toHaveProperty("disabled", true);
    expect(
      screen.getByText("Save or undo your edits before approving."),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Save edits and replan" }),
    );
    expect(
      await screen.findByText(
        "Version 2, replanned after your edits to version 1, 9 Oct 2026, 10:02.",
      ),
    ).toBeTruthy();
    expect(posted).toEqual([
      {
        url: "/api/floors/web-shop/batches/2/plan",
        body: {
          version: 1,
          items: [
            { issue: 3, annotation: "" },
            { issue: 1, annotation: "Keep it small." },
          ],
        },
        csrf: "csrf-token-1",
      },
    ]);
    expect(planIssues().map((text) => text.slice(0, 3))).toEqual([
      "#3 ",
      "#1 ",
    ]);
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("Your note on #1").value,
    ).toBe("Keep it small.");
    expect(
      screen.getByText("#2 is left out: you dropped it from the Plan."),
    ).toBeTruthy();
    expect(
      screen.getByText("Approving starts work on #3 and #1."),
    ).toBeTruthy();

    // Approving version 2: the work starts, and the Plan can only be read.
    await user.click(screen.getByRole("button", { name: "Approve Plan" }));
    expect(
      await screen.findByRole("heading", { name: "Batch 2: In progress" }),
    ).toBeTruthy();
    expect(posted.at(-1)).toEqual({
      url: "/api/floors/web-shop/batches/2/approve",
      body: { version: 2 },
      csrf: "csrf-token-1",
    });
    expect(screen.queryByRole("button", { name: "Approve Plan" })).toBeNull();
    expect(planIssues()).toEqual([
      expect.stringContaining("#3 Tidy the footer (started)"),
      expect.stringContaining("Your note: Keep it small."),
    ]);

    // Every version stays browsable.
    await chooseOption(user, screen.getByLabelText("Version"), "1");
    expect(
      screen.getByText("Version 1, drafted, 9 Oct 2026, 10:01."),
    ).toBeTruthy();
    expect(planIssues()).toHaveLength(3);
  });

  it("requests changes to a Plan awaiting approval with a note, which the next version shows; nothing starts until it is approved (FR-188)", async () => {
    const user = userEvent.setup();
    renderPage("/floors/web-shop/whiteboard?batch=2");
    await screen.findByRole("heading", { name: "Batch 2: Awaiting approval" });
    // Its events keep it live, a request for changes among them.
    expect(streams.some((url) => url.includes("plan.changes_requested"))).toBe(
      true,
    );

    // The button opens the note box, and cancelling closes it.
    const button = screen.getByRole("button", { name: "Request changes" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen.queryByLabelText("What should the Manager change?"),
    ).toBeNull();
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByLabelText("What should the Manager change?"),
    ).toBeNull();

    // Unsaved edits are saved or undone first.
    await user.click(screen.getByRole("button", { name: "Drop #2" }));
    expect(button).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Undo edits" }));
    expect(button).toHaveProperty("disabled", false);

    // The note box holds up to 2,000 characters; an empty note is not sent.
    await user.click(button);
    const box = screen.getByLabelText<HTMLTextAreaElement>(
      "What should the Manager change?",
    );
    expect(box.maxLength).toBe(2000);
    const ask = screen.getByRole("button", {
      name: "Ask the Manager to replan",
    });
    expect(ask).toHaveProperty("disabled", true);
    await user.type(box, "   ");
    expect(ask).toHaveProperty("disabled", true);
    await user.type(box, "Run #3 first, the shop opens on Monday.  ");
    expect(screen.getByText(/44 of 2,000 characters\./)).toBeTruthy();
    await user.click(ask);

    // The next version shows the note it answers, and still awaits approval.
    expect(
      await screen.findByText(
        "Version 2, replanned after you asked for changes to version 1, 9 Oct 2026, 10:02.",
      ),
    ).toBeTruthy();
    expect(posted).toEqual([
      {
        url: "/api/floors/web-shop/batches/2/request-changes",
        body: { version: 1, note: "Run #3 first, the shop opens on Monday." },
        csrf: "csrf-token-1",
      },
    ]);
    const asked = screen.getByRole("figure", {
      name: "The changes you asked for",
    });
    expect(asked.textContent).toBe(
      "You asked for changes to version 1:Run #3 first, the shop opens on Monday.",
    );
    expect(planIssues().map((text) => text.slice(0, 3))).toEqual([
      "#3 ",
      "#2 ",
      "#1 ",
    ]);
    expect(
      screen.getByRole("heading", { name: "Batch 2: Awaiting approval" }),
    ).toBeTruthy();
    expect(
      screen.queryByLabelText("What should the Manager change?"),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Approve Plan" })).toHaveProperty(
      "disabled",
      false,
    );

    // Version 1 answers no note.
    await chooseOption(user, screen.getByLabelText("Version"), "1");
    expect(
      screen.queryByRole("figure", { name: "The changes you asked for" }),
    ).toBeNull();
  });

  it("shows a version that splits an issue for the changes asked for: the new issues marked as filed in its place, and the issue split left out (FR-188, scenario 6)", async () => {
    const user = userEvent.setup();
    renderPage("/floors/web-shop/whiteboard?batch=2");
    await screen.findByRole("heading", { name: "Batch 2: Awaiting approval" });
    await user.click(screen.getByRole("button", { name: "Request changes" }));
    await user.type(
      screen.getByLabelText("What should the Manager change?"),
      "split #3, it's two changes",
    );
    await user.click(
      screen.getByRole("button", { name: "Ask the Manager to replan" }),
    );
    expect(
      await screen.findByText(
        "Version 2, replanned after you asked for changes to version 1, 9 Oct 2026, 10:02.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("figure", { name: "The changes you asked for" })
        .textContent,
    ).toBe("You asked for changes to version 1:split #3, it's two changes");
    const issues = planIssues();
    expect(issues.map((text) => text.slice(0, 3))).toEqual([
      "#1 ",
      "#2 ",
      "#8 ",
      "#9 ",
    ]);
    expect(issues[2]).toContain(
      "New: filed for the changes you asked for, in place of #3.",
    );
    expect(issues[0]).not.toContain("New: filed");
    expect(
      within(screen.getByRole("list", { name: "Left out" })).getByText(
        "#3 is left out: split into #8 and #9, as you asked.",
      ),
    ).toBeTruthy();
    // Still awaiting approval: approving it is what starts the work.
    expect(screen.getByRole("button", { name: "Approve Plan" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("shows the Kickoff's acknowledgements, concerns marked, and a finished Batch's Wrap-up: each issue's outcome, pull request, rounds, tokens and cost", async () => {
    const user = userEvent.setup();
    renderPage("/floors/web-shop/whiteboard?batch=2");
    await screen.findByRole("heading", { name: "Batch 2: Awaiting approval" });
    // The Kickoff fills in live, with the rest of the Batch.
    expect(streams.some((url) => url.includes("batch.acknowledged"))).toBe(
      true,
    );
    expect(streams.some((url) => url.includes("batch.finished"))).toBe(true);
    expect(
      screen.getByRole("heading", { name: "Kickoff: 1 concern" }),
    ).toBeTruthy();
    const acknowledgements = within(
      screen.getByRole("list", { name: "Acknowledgements" }),
    ).getAllByRole("listitem");
    await waitFor(() => {
      expect(acknowledgements.map((entry) => entry.textContent)).toEqual([
        "Ada: OK",
        "Alan: #2 needs the basket's total from #1's API.",
      ]);
    });
    expect(
      acknowledgements.map((entry) => entry.getAttribute("data-response")),
    ).toEqual(["ok", "concern"]);
    // The Plan Check's findings beside the Plan: who raised each, its kind,
    // and what the Manager did, and why.
    expect(
      screen.getByRole("heading", {
        name: "Plan Check: 2 findings, 1 accepted",
      }),
    ).toBeTruthy();
    const findings = within(
      screen.getByRole("list", { name: "Plan Check findings" }),
    ).getAllByRole("listitem");
    await waitFor(() => {
      expect(findings.map((entry) => entry.textContent)).toEqual([
        "Ada (Order): #2 builds on #1's basket, but could start first.Accepted: #2 now waits for #1.",
        "Ada (Smaller): #3 could go with #1.Declined: They change different files.",
      ]);
    });
    expect(
      findings.map((entry) => entry.getAttribute("data-accepted")),
    ).toEqual(["true", "false"]);
    expect(streams.some((url) => url.includes("plan.checked"))).toBe(true);
    expect(screen.queryByRole("region", { name: "Wrap-up" })).toBeNull();

    await user.click(
      within(
        screen.getByRole("navigation", { name: "Batches on this whiteboard" }),
      ).getByRole("button", { name: "Batch 3: Finished" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Batch 3: Finished" }),
    ).toBeTruthy();
    const wrapUp = screen.getByRole("region", { name: "Wrap-up" });
    expect(
      within(wrapUp).getByRole("heading", { name: "Wrap-up: 1 of 2 merged" }),
    ).toBeTruthy();
    expect(wrapUp.textContent).toContain(
      "Finished 9 Oct 2026, 10:50, on version 1 of the Plan. 210,500 tokens, about $2.13 (estimated).",
    );
    const cells = () =>
      within(wrapUp)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
        );
    await waitFor(() => {
      expect(cells()).toEqual([
        [
          "#8 Add a search boxAda",
          "Merged",
          "PR #12",
          "2 review, 1 QA",
          "120,500",
          "$1.23",
        ],
        [
          "#9 Show prices in eurosAlan",
          "Blocked",
          "PR #13",
          "3 review, 0 QA",
          "90,000",
          "$0.90",
        ],
      ]);
    });
    expect(
      within(wrapUp).getByRole("link", { name: "PR #13" }).getAttribute("href"),
    ).toBe("https://github.com/adrianeyre/web-shop/pull/13");
    expect(
      within(within(wrapUp).getByRole("list", { name: "Blocked" }))
        .getAllByRole("listitem")
        .map((entry) => entry.textContent),
    ).toEqual(["#9 is blocked: it waits for you at needs-human."]);
    // Where the merged work departs from its Spec's design (FR-117).
    const design = within(wrapUp).getByRole("group", {
      name: "Against .agents/specs/search/design.md",
    });
    expect(design.getAttribute("data-design-check")).toBe("departs");
    expect(design.textContent).toContain(
      "The merged work (pull request #12) departs from .agents/specs/search/design.md in 1 place:",
    );
    expect(
      within(
        within(design).getByRole("list", {
          name: "Departures from the design",
        }),
      )
        .getAllByRole("listitem")
        .map((entry) => entry.textContent),
    ).toEqual([
      "Architecture: the design searches through the catalogue service; src/search.ts reads the database itself.",
    ]);
    expect(design.textContent).toContain(
      "To bring the Spec up to date, say /spec amend search in the Manager chat.",
    );
    expect(screen.queryByRole("region", { name: "Kickoff" })).toBeNull();
  });

  /** Batch 2 awaiting approval and Batch 1 in progress, with Forecasts. */
  const forecastBatches = (
    forecasts: Readonly<Record<number, BatchDetail["forecast"]>>,
  ): BatchDetail[] =>
    initialBatches().map((detail) => ({
      ...detail,
      forecast: forecasts[detail.batch.id] ?? null,
    }));
  const hour = 60 * 60_000;
  const forecastText = () =>
    screen.getByRole("region", { name: "Forecast" }).textContent;

  it("shows a Plan's Forecast before it is approved: a range of time and tokens, what lengthens it, and that waiting for the Owner is not included", async () => {
    stubServer(
      forecastBatches({
        2: {
          forecast: {
            known: true,
            time: { low: 3 * hour, high: 5 * hour },
            tokens: { low: 2_000_000, high: 4_000_000 },
            delays: [],
            unsized: [3],
          },
          owner: { waitedMs: 0, waiting: [] },
        },
      }),
    );
    renderPage("/floors/web-shop/whiteboard?batch=2");
    await screen.findByRole("region", { name: "Forecast" });
    expect(forecastText()).toBe(
      "Forecast3 to 5 hours of work, 2M to 4M tokens#3 has no Size yet, and counts as medium. Time waiting for you is not included.",
    );
  });

  it("gives no numbers with too little history", async () => {
    stubServer(
      forecastBatches({
        2: {
          forecast: { known: false, why: "little_history", sizes: ["large"] },
          owner: { waitedMs: 0, waiting: [] },
        },
      }),
    );
    renderPage("/floors/web-shop/whiteboard?batch=2");
    await screen.findByRole("region", { name: "Forecast" });
    expect(forecastText()).toBe(
      "ForecastNot enough history yetIt needs 10 finished issues of each Size in the Plan, from the last 90 days: there are too few large ones.",
    );
  });

  it("keeps what is left of a Batch current as its issues move, with the time it waited for the Owner beside it", async () => {
    const left = (low: number, high: number, waiting: number[]) =>
      forecastBatches({
        1: {
          forecast: {
            known: true,
            time: { low: low * hour, high: high * hour },
            tokens: { low: 400_000, high: 700_000 },
            delays: ["work_hours"],
            unsized: [],
          },
          owner: { waitedMs: hour / 2, waiting },
        },
      });
    stubServer(left(2, 3, [7]));
    renderPage("/floors/web-shop/whiteboard?batch=1");
    await screen.findByRole("region", { name: "Forecast" });
    expect(forecastText()).toBe(
      "Forecast2 to 3 hours left, 400k to 700k tokensIt includes time outside Work Hours. Time waiting for you is not included.Waited for you: 30 minutes (#7 waits for you now)",
    );
    // The issue moves on: no one reloads the page.
    stubServer(left(1, 1.2, []));
    deliver();
    await waitFor(() => {
      expect(forecastText()).toContain("about 1 hour left");
    });
    expect(forecastText()).toContain("Waited for you: 30 minutes");
    expect(forecastText()).not.toContain("waits for you now");
  });

  it("sets the first Forecast beside the time and tokens a finished Batch took", async () => {
    stubServer(
      initialBatches().map((detail) =>
        detail.batch.wrapUp === null
          ? detail
          : {
              ...detail,
              batch: {
                ...detail.batch,
                wrapUp: {
                  ...detail.batch.wrapUp,
                  forecast: {
                    first: {
                      time: { low: hour, high: 2 * hour },
                      tokens: { low: 150_000, high: 300_000 },
                    },
                    timeMs: 1.9 * hour,
                    tokens: 210_500,
                    ownerMs: 3 * hour,
                  },
                },
              },
            },
      ),
    );
    renderPage("/floors/web-shop/whiteboard?batch=3");
    const table = await screen.findByRole("table", {
      name: "The first Forecast, beside what it took. Issues waited 3 hours for you, which is not counted.",
    });
    expect(
      within(table)
        .getAllByRole("row")
        .map((row) =>
          [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
        ),
    ).toEqual([
      ["", "Forecast", "Actual"],
      ["Time", "1 to 2 hours", "2 hours"],
      ["Tokens", "150k to 300k tokens", "210k tokens"],
    ]);
    expect(screen.queryByRole("region", { name: "Forecast" })).toBeNull();
  });

  it("offers Start anyway for a whole Batch that Work Hours hold", async () => {
    const user = userEvent.setup();
    const opens = new Date(Date.now() + 2 * hour).toISOString();
    board = {
      floorId: "web-shop",
      roundCap: 3,
      qaRoundCap: 3,
      opens: { at: opens, timeZone: "Europe/London" },
      issues: [
        {
          issue: 7,
          url: "https://github.com/adrianeyre/web-shop/issues/7",
          stage: "needs-work",
          status: "waiting",
          agentIds: ["ada"],
          pullRequest: null,
          reviewRounds: 0,
          qaRounds: 0,
          held: { by: "work_hours", opens, timeZone: "Europe/London" },
        },
      ],
      queues: [],
      agents: [],
    };
    renderPage("/floors/web-shop/whiteboard?batch=1");
    await user.click(
      await screen.findByRole("button", { name: "Start Batch 1 anyway" }),
    );
    expect(await screen.findByText("Starting Batch 1.")).toBeTruthy();
    expect(startedAnyway).toEqual([
      "/api/floors/web-shop/batches/1/start-anyway",
    ]);
  });

  it("browses past Batches, read only, and says when a Plan changed under the Owner", async () => {
    const user = userEvent.setup();
    renderPage("/floors/web-shop/whiteboard");

    // It opens on the Batch awaiting approval.
    expect(
      await screen.findByRole("heading", {
        name: "Batch 2: Awaiting approval",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("One pull request")).toBeNull();
    const picker = screen.getByRole("navigation", {
      name: "Batches on this whiteboard",
    });
    await user.click(
      within(picker).getByRole("button", { name: "Batch 1: In progress" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Batch 1: In progress" }),
    ).toBeTruthy();
    expect(screen.getByText("An older Batch.")).toBeTruthy();
    // Asked for in the Manager chat, whose request stands as its approval.
    expect(
      screen.getByText(/by your request in Manager chat/).textContent,
    ).toContain("; approved ");
    // Handed over "in one PR": it says so, and names its branch.
    expect(
      screen.getByText("One pull request").parentElement?.textContent,
    ).toBe(
      "One pull request Its issues are worked one after another on one branch, ai-office/batch-1, and merge together once every one is ready to merge.",
    );
    expect(
      screen.getByRole("heading", { name: "Plan Check: unchecked" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "No reviewer answered in time, so the Plan went ahead unchecked.",
      ),
    ).toBeTruthy();
    expect(planIssues()).toEqual([
      expect.stringContaining("#7 Old work (started)"),
    ]);
    expect(screen.queryByRole("button", { name: /^Move/ })).toBeNull();
    expect(router.state.location.search).toEqual({ batch: 1 });

    // Back on Batch 2, approving a version that is no longer the latest
    // is refused, saying why.
    await user.click(
      within(picker).getByRole("button", {
        name: "Batch 2: Awaiting approval",
      }),
    );
    await screen.findByRole("heading", { name: "Batch 2: Awaiting approval" });
    // Someone else replanned meanwhile.
    await fetch("/api/floors/web-shop/batches/2/plan", {
      method: "POST",
      body: JSON.stringify({
        version: 1,
        items: [{ issue: 2, annotation: "" }],
      }),
    });
    await user.click(screen.getByRole("button", { name: "Approve Plan" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The Plan has changed: read it again first.",
    );
    // The whiteboard reads the Plan again: version 2.
    expect(
      await screen.findByText(
        "Version 2, replanned after your edits to version 1, 9 Oct 2026, 10:02.",
      ),
    ).toBeTruthy();
  });

  it("flags an issue the Plan gives to an Agent that does not take its Size, which stands as the Owner approves it (Scorecards PRD, FR-134)", async () => {
    agentSizes = { mia: ["small"] };
    const [detail] = storeBatches();
    stubServer(
      detail === undefined
        ? []
        : [
            {
              ...detail,
              sizes: [
                { issue: 4, size: "large" },
                { issue: 5, size: "small" },
              ],
            },
          ],
    );
    renderPage("/floors/web-shop/whiteboard?batch=2");
    await screen.findByRole("heading", { name: "Batch 2: Awaiting approval" });
    const flag = await screen.findByText("Mia takes only small issues");
    expect(flag.closest("[role=note]")?.textContent).toContain(
      "#4 is large: the Plan gives it to Mia all the same, as you approve it.",
    );
    // Cole takes every Size: #5 has no flag, and the Plan can be approved.
    expect(
      screen
        .getAllByRole("note")
        .filter(({ textContent }) => textContent.includes("takes only")),
    ).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Approve Plan" })).toHaveProperty(
      "disabled",
      false,
    );
    agentSizes = {};
  });

  it("reorders an issue's work Roles, saved for the Manager to replan in that order before approving; the last Role cannot be removed", async () => {
    stubServer(storeBatches());
    const user = userEvent.setup();
    renderPage("/floors/web-shop/whiteboard?batch=2");
    await screen.findByRole("heading", { name: "Batch 2: Awaiting approval" });

    const rolesOn = (issue: string) =>
      within(
        screen.getByRole("list", { name: `Work Roles on ${issue}, in turn` }),
      )
        .getAllByRole("listitem")
        .map((entry) => entry.textContent);
    await waitFor(() => {
      expect(rolesOn("#4")).toEqual(["Merchandiser", "Copywriter"]);
    });
    // One Role is listed, with nothing to reorder.
    expect(
      screen.queryByRole("list", { name: "Work Roles on #5, in turn" }),
    ).toBeNull();
    expect(screen.getByText("Work Role: Copywriter")).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Move the Copywriter up on #4" }),
    );
    expect(rolesOn("#4")).toEqual(["Copywriter", "Merchandiser"]);
    expect(screen.getByRole("button", { name: "Approve Plan" })).toHaveProperty(
      "disabled",
      true,
    );
    // Removing one leaves the other, which cannot be removed too.
    await user.click(
      screen.getByRole("button", { name: "Remove the Merchandiser on #4" }),
    );
    expect(
      screen.getByRole("button", { name: "Remove the Copywriter on #4" }),
    ).toHaveProperty("disabled", true);
    await user.click(
      screen.getByRole("button", { name: "Keep the Merchandiser on #4" }),
    );
    // Undone, the edits are none; the reorder again, then saved.
    await user.click(
      screen.getByRole("button", { name: "Move the Merchandiser up on #4" }),
    );
    expect(screen.getByRole("button", { name: "Approve Plan" })).toHaveProperty(
      "disabled",
      false,
    );
    await user.click(
      screen.getByRole("button", { name: "Move the Copywriter up on #4" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save edits and replan" }),
    );
    expect(
      await screen.findByText(
        "Version 2, replanned after your edits to version 1, 9 Oct 2026, 10:02.",
      ),
    ).toBeTruthy();
    expect(posted).toEqual([
      {
        url: "/api/floors/web-shop/batches/2/plan",
        body: {
          version: 1,
          items: [
            {
              issue: 4,
              annotation: "",
              roles: ["copywriter", "merchandiser"],
            },
            { issue: 5, annotation: "", roles: ["copywriter"] },
          ],
        },
        csrf: "csrf-token-1",
      },
    ]);
    expect(rolesOn("#4")).toEqual(["Copywriter", "Merchandiser"]);

    // Approved, the Plan reads its Roles in their new order.
    await user.click(screen.getByRole("button", { name: "Approve Plan" }));
    await screen.findByRole("heading", { name: "Batch 2: In progress" });
    expect(posted.at(-1)?.body).toEqual({ version: 2 });
    expect(
      screen.getByText("Work Roles, in turn: Copywriter, then Merchandiser"),
    ).toBeTruthy();
  });

  it("shows the running Grilling Session's live outline and the decisions settled so far, and follows its documents as they are written", async () => {
    const session = (
      overrides: Partial<GrillingSession> = {},
    ): GrillingSession => ({
      id: 3,
      floorId: "web-shop",
      topic: "CSV export",
      skill: "grilling",
      status: "active",
      round: 2,
      awaitingConfirmation: false,
      openQuestions: 1,
      decisionCount: 1,
      startedAt: at(0),
      updatedAt: at(5),
      pausedAt: null,
      endedAt: null,
      questions: [],
      decisions: [
        {
          number: 1,
          text: "An export holds orders only.",
          questions: [1],
          round: 1,
          settledAt: at(5),
        },
      ],
      terms: [],
      facts: [],
      outline: [
        { heading: "Problem", text: "Orders are copied by hand." },
        { heading: "Requirements", text: "A CSV of the shop's orders." },
      ],
      adrs: [],
      processes: [],
      documents: {
        branch: "ai-office/grilling-3",
        files: ["docs/product-requirements-document/csv-export.md"],
        commit: "0123456789abcdef0123456789abcdef01234567",
        writtenAt: at(5),
        pullRequest: null,
        problem: null,
      },
      issues: null,
      sources: [],
      guidelines: [],
      spec: null,
      ...overrides,
    });
    let current = session();
    // The Batches' server, with the Floor's Grilling Sessions too.
    const batchesServer = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (url === "/api/floors/web-shop/grilling-sessions") {
        return Promise.resolve(
          Response.json({
            sessions: [
              { ...current, questions: undefined },
              {
                ...session({ id: 2, topic: "Refunds", status: "ended" }),
                questions: undefined,
              },
            ],
          }),
        );
      }
      if (url === "/api/floors/web-shop/grilling-sessions/3") {
        return Promise.resolve(
          Response.json({ session: current, messages: [] }),
        );
      }
      return batchesServer(url, init);
    });
    const sources: { url: string; source: EventSourceLike }[] = [];
    vi.spyOn(eventSources, "open").mockImplementation((url) => {
      streams.push(url);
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
    renderPage("/floors/web-shop/whiteboard");

    const board = await screen.findByRole("region", {
      name: "Grilling Session on the whiteboard",
    });
    expectThemeAware(board);
    expect(
      within(board).getByRole("heading", {
        level: 2,
        name: "Grilling Session 3: CSV export",
      }),
    ).toBeTruthy();
    expect(
      within(board)
        .getAllByRole("heading", { level: 4 })
        .map(({ textContent }) => textContent),
    ).toEqual(["Problem", "Requirements"]);
    expect(within(board).getByText("A CSV of the shop's orders.")).toBeTruthy();
    expect(
      within(board)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["An export holds orders only."]);
    expect(board.textContent).toContain(
      "Kept on ai-office/grilling-3: docs/product-requirements-document/csv-export.md.",
    );
    // The Plans are still there, below it.
    expect(
      await screen.findByRole("heading", {
        name: "Batch 2: Awaiting approval",
      }),
    ).toBeTruthy();

    // A turn settles a decision and rewrites a section: its documents'
    // event brings the whiteboard up to date.
    current = session({
      outline: [
        { heading: "Problem", text: "Orders are copied by hand, weekly." },
        { heading: "Requirements", text: "A CSV of the shop's orders." },
      ],
      decisions: [
        ...session().decisions,
        {
          number: 2,
          text: "Exports are built at once.",
          questions: [2],
          round: 2,
          settledAt: at(6),
        },
      ],
    });
    const stream = sources.find(({ url }) =>
      url.includes("grilling.documents_written"),
    );
    expect(stream).toBeDefined();
    stream?.source.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({
          id: 41,
          occurredAt: at(6),
          event: {
            type: "grilling.documents_written",
            version: 1,
            floorId: "web-shop",
            agentId: "grace",
            sessionId: 3,
            branch: "ai-office/grilling-3",
            sha: "1123456789abcdef0123456789abcdef01234567",
            files: 1,
          },
        }),
      }),
    );
    await waitFor(() => {
      expect(
        within(board)
          .getAllByRole("listitem")
          .map(({ textContent }) => textContent),
      ).toEqual(["An export holds orders only.", "Exports are built at once."]);
    });
    expect(
      within(board).getByText("Orders are copied by hand, weekly."),
    ).toBeTruthy();
  });
  it("shows the running session's current round, each question with its status, and follows the session as it changes (FR-83)", async () => {
    const question = (
      number: number,
      round: number | null,
      status: "open" | "answered" | "withdrawn",
    ) => ({
      number,
      round,
      text: `Question ${String(number)}?`,
      recommended: "Yes.",
      dependsOn: [],
      status,
      answer: status === "answered" ? "Yes." : null,
      acceptedRecommended: status === "answered",
      answeredAt: status === "answered" ? at(5) : null,
    });
    let current: GrillingSession = {
      id: 3,
      floorId: "web-shop",
      topic: "CSV export",
      skill: "grilling",
      status: "active",
      round: 2,
      awaitingConfirmation: false,
      openQuestions: 1,
      decisionCount: 0,
      startedAt: at(0),
      updatedAt: at(5),
      pausedAt: null,
      endedAt: null,
      questions: [
        question(1, 1, "answered"),
        question(2, 2, "answered"),
        question(3, 2, "open"),
        question(4, 2, "withdrawn"),
        question(5, null, "open"),
      ],
      decisions: [],
      terms: [],
      facts: [],
      outline: [],
      adrs: [],
      processes: [],
      documents: null,
      issues: null,
      sources: [],
      guidelines: [],
      spec: null,
    };
    const batchesServer = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (url === "/api/floors/web-shop/grilling-sessions") {
        return Promise.resolve(
          Response.json({ sessions: [{ ...current, questions: undefined }] }),
        );
      }
      if (url === "/api/floors/web-shop/grilling-sessions/3") {
        return Promise.resolve(
          Response.json({ session: current, messages: [] }),
        );
      }
      return batchesServer(url, init);
    });
    const sources: { url: string; source: EventSourceLike }[] = [];
    vi.spyOn(eventSources, "open").mockImplementation((url) => {
      streams.push(url);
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
    renderPage("/floors/web-shop/whiteboard");

    const board = await screen.findByRole("region", {
      name: "Grilling Session on the whiteboard",
    });
    const round = () => {
      const heading = within(board).getByRole("heading", {
        name: /questions$/,
      });
      return [
        heading.textContent,
        ...[...(heading.parentElement?.querySelectorAll("li") ?? [])].map(
          ({ textContent }) => textContent,
        ),
      ];
    };
    // Round 2's questions only: not round 1's, nor one still waiting.
    expect(round()).toEqual([
      "Round 2's questions",
      "2.Question 2? Answered",
      "3.Question 3? Open",
      "4.Question 4? Withdrawn",
    ]);
    expectThemeAware(board);

    // Round 3 is asked: the session's event brings the whiteboard up to date.
    current = {
      ...current,
      round: 3,
      questions: [...current.questions.slice(0, 4), question(5, 3, "open")].map(
        (each) => (each.number === 3 ? question(3, 2, "answered") : each),
      ),
    };
    const stream = sources.find(({ url }) =>
      url.includes("grilling.session_changed"),
    );
    expect(stream).toBeDefined();
    stream?.source.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({
          id: 42,
          occurredAt: at(6),
          event: {
            type: "grilling.session_changed",
            version: 1,
            floorId: "web-shop",
            agentId: "grace",
            sessionId: 3,
            change: "round",
            status: "active",
            round: 3,
            openQuestions: 1,
            decisions: 2,
          },
        }),
      }),
    );
    await waitFor(() => {
      expect(round()).toEqual(["Round 3's questions", "5.Question 5? Open"]);
    });
  });
});
