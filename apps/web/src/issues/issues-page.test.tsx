import {
  defaultQualitySettings,
  issueErrorCodes,
  type AgentChoices,
  type Floor,
  type IssueDetail,
  type IssueList,
  type IssueListRequest,
  type IssueRow,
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

import { App } from "../app.tsx";
import { microphone } from "../dictation/recorder.ts";
import { eventSources, type EventSourceLike } from "../event-stream.ts";
import { phoneQuery } from "../phone-view.ts";
import { createAppRouter } from "../router.tsx";
import { issueAgent, issueList, issueRow } from "./test-support.ts";
import { chooseOption } from "../testing/select.ts";

// The Issues page (its PRD, FR-788 to FR-815) against a stubbed server, with
// the live event stream driven by the test.

const floor = (id: string, name: string): Floor => ({
  id,
  name,
  repository: `example/${id}`,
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
  briefOutput: false,
  mergeWatch: true,
  ownerOnlyPaths: [],
  changedLinesLimit: null,
  ...defaultQualitySettings,
  previewCommand: "",
  previewPort: null,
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
});

const ada = issueAgent("ada");
const ben = issueAgent("ben");

const working = issueRow({
  issue: 4,
  title: "Add a basket",
  state: "working",
  stage: "needs-work",
  agents: [ada],
  since: "2026-10-12T07:00:00.000Z",
  reviewRounds: 2,
  labels: ["shop"],
  size: "medium",
  cannotStart: "It is being worked on.",
  links: {
    pullRequest: {
      number: 14,
      url: "https://github.com/example/web-shop/pull/14",
    },
    liveView: "/floors/web-shop/agents/ada",
    plan: { batchId: 3, path: "/floors/web-shop/whiteboard?batch=3" },
  },
});
const waiting = issueRow({
  issue: 5,
  title: "Total the basket",
  state: "waiting",
  stage: "needs-work",
  agents: [ada],
  assigned: { id: "ada", name: "Ada" },
  reason: "Waiting for Ada (your choice)",
  cannotStart: "It is already started.",
});
const fresh = issueRow({ issue: 6, title: "Checkout" });
const second = issueRow({ issue: 7, title: "Receipts" });
const stranger = issueRow({
  issue: 8,
  title: '<img src="https://evil.example/x.png" onerror="alert(1)"> hello',
  openedBy: "stranger",
  fromSomeoneElse: true,
  cannotStart: "Someone else opened it. Adopt it in the Request Inbox first.",
});
const closed = issueRow({
  issue: 1,
  title: "Set up",
  state: "closed",
  cannotStart: "It is closed.",
});
const all = [working, waiting, fresh, second, stranger, closed];

const detailOf = (
  row: IssueRow,
  more: Partial<IssueDetail> = {},
): IssueDetail => ({
  floor: {
    id: "web-shop",
    name: "Web shop",
    repository: "example/web-shop",
    readAt: "2026-10-12T09:00:00.000Z",
    problem: null,
  },
  issue: row,
  body: "What it should do.",
  bodyCut: false,
  can: { answer: [], sendBack: false, startAnyway: false },
  timeline: [],
  olderDeleted: false,
  ...more,
});

const choicesOf = (more: Partial<AgentChoices> = {}): AgentChoices => ({
  purpose: "Choose the coder for #5.",
  startsIt: false,
  working: null,
  agents: [
    {
      agent: ada,
      roleName: "Coder",
      free: false,
      waiting: 2,
      chosen: false,
      cannot: null,
      warnings: [],
    },
    {
      agent: ben,
      roleName: "Coder",
      free: true,
      waiting: 0,
      chosen: false,
      cannot: null,
      warnings: ["Ben does not take issues that are large."],
    },
    {
      agent: issueAgent("cyd"),
      roleName: "Coder",
      free: false,
      waiting: 0,
      chosen: false,
      cannot: "Cyd is paused.",
      warnings: [],
    },
  ],
  mark: "mark-now",
  ...more,
});

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
}

function stubServer() {
  const state: {
    list: (request: IssueListRequest) => IssueList | Response;
    detail: Record<number, IssueDetail>;
    choices: AgentChoices;
    answer: (sent: Sent) => Response;
  } = {
    list: () => issueList(all),
    detail: { 4: detailOf(working), 5: detailOf(waiting), 6: detailOf(fresh) },
    choices: choicesOf(),
    answer: () => Response.json({}),
  };
  const asked: IssueListRequest[] = [];
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const reply = (body: unknown) => Promise.resolve(Response.json(body));
      if (url === "/api/issues/list") {
        const request = JSON.parse(init.body as string) as IssueListRequest;
        asked.push(request);
        const answer = state.list(request);
        return answer instanceof Response
          ? Promise.resolve(answer)
          : reply(answer);
      }
      if (url === "/api/office/dictation") {
        return reply({ model: "whisper-1", enabled: true, problems: [] });
      }
      if (url.endsWith("/dictation")) {
        return reply({ text: "Only orders" });
      }
      if (method !== "GET") {
        const one: Sent = {
          method,
          url,
          body: JSON.parse((init.body as string | undefined) ?? "null"),
          headers: init.headers as Record<string, string>,
        };
        sent.push(one);
        return Promise.resolve(state.answer(one));
      }
      if (url === "/api/floors") {
        return reply({
          floors: [floor("web-shop", "Web shop"), floor("blog", "Blog")],
        });
      }
      if (url === "/api/session") {
        return reply({
          csrfToken: "csrf-token-1",
          expiresAt: "2099-10-15T12:00:00.000Z",
        });
      }
      const detail = /^\/api\/floors\/web-shop\/issues\/(\d+)$/.exec(url);
      const found = state.detail[Number(detail?.[1])];
      if (found !== undefined) {
        return reply(found);
      }
      if (/\/issues\/\d+\/agents$/.test(url)) {
        return reply(state.choices);
      }
      return Promise.resolve(Response.json({}, { status: 404 }));
    }),
  );
  return { state, asked, sent };
}

type Stream = EventSourceLike & { url: string; send(data: unknown): void };
let streams: Stream[];

/** Has the page told that something changed. */
const changed = () => {
  const at = new Date().toISOString();
  act(() => {
    for (const stream of streams.filter(({ url }) =>
      url.includes("repository.issues_changed"),
    )) {
      stream.send({
        id: 1000 + Math.floor(performance.now()),
        occurredAt: at,
        event: {
          type: "repository.issues_changed",
          version: 1,
          floorId: "web-shop",
          changed: 1,
        },
      });
    }
  });
};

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

const table = () => screen.findByRole("table", { name: /Issues, by/ });
const group = (name: RegExp) => screen.findByRole("button", { name });
const rowOf = async (title: string) => {
  const row = (await screen.findByRole("link", { name: title })).closest("tr");
  if (row === null) {
    throw new Error(`${title} is not in a row.`);
  }
  return within(row);
};
const search = (router: ReturnType<typeof renderAt>) =>
  router.state.location.search;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("scrollTo", vi.fn());
  streams = [];
  vi.spyOn(eventSources, "open").mockImplementation((url) => {
    const source: Stream = {
      url: decodeURIComponent(url),
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      close() {
        (source as { readyState: number }).readyState = 2;
      },
      send(data) {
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

describe("the Issues page", () => {
  it("opens All Floors on Working now, with the other groups folded and counted", async () => {
    stubServer();
    renderAt("/issues");
    const head = await group(/^Working now 1 issue$/);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    for (const [name, count] of [
      ["Needs you", "0 issues"],
      ["Waiting", "1 issue"],
      ["Not started", "3 issues"],
      ["Closed", "1 issue"],
    ] as const) {
      const other = await group(new RegExp(`^${name} ${count}$`));
      expect(other.getAttribute("aria-expanded")).toBe("false");
    }
    expect(screen.getByRole("columnheader", { name: "Floor" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add a basket" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Checkout" })).toBeNull();

    await userEvent.click(await group(/^Not started/));
    expect(screen.getByRole("link", { name: "Checkout" })).toBeTruthy();
  });

  it("shows what a row has, and links only to what there is to open", async () => {
    stubServer();
    renderAt("/issues?floor=web-shop");
    const row = await rowOf("Add a basket");
    expect(
      row.getByRole("link", { name: "#4 on GitHub" }).getAttribute("href"),
    ).toBe("https://github.com/example/web-shop/issues/4");
    expect(row.getByText("shop")).toBeTruthy();
    expect(row.getByText("Medium")).toBeTruthy();
    expect(row.getByText("owner")).toBeTruthy();
    expect(row.getByRole("link", { name: "Ada" })).toBeTruthy();
    expect(row.getByText(/On it for/)).toBeTruthy();
    expect(row.getByText("2 rounds of review")).toBeTruthy();
    expect(
      within(row.getByRole("list", { name: "Links of #4" }))
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "https://github.com/example/web-shop/pull/14",
      "https://github.com/example/web-shop/pull/14/checks",
      "/floors/web-shop/agents/ada",
      "/floors/web-shop/whiteboard?batch=3",
    ]);
    const other = await rowOf("Checkout");
    expect(other.queryByRole("list", { name: "Links of #6" })).toBeNull();
    // One Floor needs no Floor column, and Closed is hidden until asked for.
    expect(screen.queryByRole("columnheader", { name: "Floor" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Set up" })).toBeNull();
    await userEvent.click(await group(/^Closed/));
    expect(await screen.findByRole("link", { name: "Set up" })).toBeTruthy();
  });

  it("shows markup in a title as the text it is, and marks another person's issue", async () => {
    stubServer();
    renderAt("/issues?floor=web-shop");
    const row = await rowOf(stranger.title);
    expect((await table()).querySelector("img")).toBeNull();
    expect(row.getByText("From someone else")).toBeTruthy();
    expect(
      row.getByRole("link", { name: /Request Inbox/ }).getAttribute("href"),
    ).toBe("/floor-settings/web-shop#request-inbox");
    expect(row.queryByRole("button", { name: /Choose the Agent/ })).toBeNull();
    const tick = row.getByRole("checkbox", { name: "Tick #8" });
    await userEvent.click(tick);
    expect((tick as HTMLInputElement).checked).toBe(false);
    expect(row.getByText(/Adopt it in the Request Inbox first/)).toBeTruthy();
  });

  it("keeps the Floor, the search and the filters in its address, and clears them", async () => {
    const { asked } = stubServer();
    const router = renderAt("/issues");
    await userEvent.click(
      await screen.findByRole("button", { name: "Web shop" }),
    );
    await userEvent.type(
      screen.getByRole("searchbox", { name: "Search" }),
      "basket",
    );
    await chooseOption(
      userEvent,
      screen.getByLabelText("Work State"),
      "Not started",
    );
    await waitFor(() => {
      expect(search(router)).toEqual({
        floor: "web-shop",
        q: "basket",
        state: "not_started",
      });
    });
    await waitFor(() => {
      expect(asked.at(-1)).toMatchObject({
        floorId: "web-shop",
        filters: { text: "basket", state: "not_started" },
      });
    });
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(search(router)).toEqual({ floor: "web-shop" });
    expect(
      screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" }).value,
    ).toBe("");
  });

  it("opens an address with its filters set", async () => {
    const { asked } = stubServer();
    renderAt(
      "/issues?floor=web-shop&q=basket&state=not_started&label=%221.0%22",
    );
    await table();
    expect(asked[0]).toMatchObject({
      floorId: "web-shop",
      filters: { text: "basket", state: "not_started", label: "1.0" },
    });
    expect(screen.getByLabelText<HTMLButtonElement>("Label").value).toBe("1.0");
  });

  it("shows only the groups that what is looked for is in, and says when it is in none", async () => {
    const { state } = stubServer();
    state.list = () => issueList([fresh]);
    renderAt("/issues?floor=web-shop&q=checkout");
    await group(/^Not started/);
    expect(screen.queryByRole("button", { name: /^Working now/ })).toBeNull();
    state.list = () => issueList([]);
    cleanup();
    renderAt("/issues?floor=web-shop&q=nothing");
    expect(await screen.findByText(/^No issue matches/)).toBeTruthy();
  });

  it("remembers the last Floor in this browser, and that it was All Floors", async () => {
    stubServer();
    const router = renderAt("/issues");
    await userEvent.click(await screen.findByRole("button", { name: "Blog" }));
    cleanup();
    const again = renderAt("/issues");
    await waitFor(() => {
      expect(search(again)).toEqual({ floor: "blog" });
    });
    await userEvent.click(screen.getByRole("button", { name: "All Floors" }));
    expect(search(again)).toEqual({});
    cleanup();
    const third = renderAt("/issues");
    await table();
    expect(search(third)).toEqual({});
    expect(search(router)).toEqual({ floor: "blog" });
  });

  it("shows more of a group, fifty at a time", async () => {
    const { state, asked } = stubServer();
    const many = Array.from({ length: 60 }, (_, index) =>
      issueRow({ issue: index + 1 }),
    );
    state.list = ({ show }) => {
      const list = issueList(many);
      return {
        ...list,
        groups: list.groups.map((each) => ({
          ...each,
          issues: each.issues.slice(0, show?.[each.state] ?? 50),
        })),
      };
    };
    renderAt("/issues?floor=web-shop");
    expect(await screen.findByText("50 of 60 shown")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /^Show more/ }));
    expect(await screen.findByRole("link", { name: "Issue 60" })).toBeTruthy();
    expect(asked.at(-1)?.show).toMatchObject({ not_started: 100 });
  });

  it("sorts by a column, up, down, then as it was", async () => {
    stubServer();
    const router = renderAt("/issues?floor=web-shop");
    await userEvent.click(await screen.findByRole("button", { name: "Agent" }));
    expect(search(router)).toEqual({ floor: "web-shop", sort: "agent" });
    expect(
      screen
        .getByRole("columnheader", { name: "Agent" })
        .getAttribute("aria-sort"),
    ).toBe("ascending");
    await userEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(search(router)).toEqual({
      floor: "web-shop",
      sort: "agent",
      down: 1,
    });
    await userEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(search(router)).toEqual({ floor: "web-shop" });
  });

  it("offers New for the Floor shown, and asks which one on All Floors", async () => {
    stubServer();
    renderAt("/issues");
    await table();
    await userEvent.click(screen.getByRole("button", { name: "New" }));
    expect(screen.queryByRole("link", { name: "Fix a bug" })).toBeNull();
    await chooseOption(
      userEvent,
      screen.getByLabelText("On which Floor?"),
      "Blog",
    );
    expect(
      screen
        .getByRole("link", { name: "Build something new" })
        .getAttribute("href"),
    ).toBe("/floors/blog/manager?start=build");
    expect(
      screen.getByRole("link", { name: "Fix a bug" }).getAttribute("href"),
    ).toBe("/floors/blog/manager?start=bug");
  });

  it("still opens while GitHub is down, and says when it was last read", async () => {
    const { state } = stubServer();
    const [web] = issueList([]).floors;
    if (web === undefined) {
      throw new Error("A Floor.");
    }
    state.list = () =>
      issueList(all, {
        floors: [{ ...web, problem: "GitHub does not answer." }],
      });
    renderAt("/issues?floor=web-shop");
    const alert = await screen.findByText(/could not be read from GitHub/);
    expect(alert.textContent).toContain("GitHub does not answer.");
    expect(alert.textContent).toContain("This is how they were at");
    expect(screen.getByRole("link", { name: "Checkout" })).toBeTruthy();
  });

  it("reads GitHub again on Refresh", async () => {
    const { sent, state } = stubServer();
    state.answer = () => new Response(null, { status: 204 });
    renderAt("/issues?floor=web-shop");
    await table();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(sent[0]).toMatchObject({
      url: "/api/issues/refresh",
      body: { floorId: "web-shop" },
    });
  });
});

describe("following the work live", () => {
  it("tells of the results and of an issue that changes group, and moves neither the focus nor its row", async () => {
    const { state } = stubServer();
    renderAt("/issues?floor=web-shop");
    expect(await screen.findByText("6 issues, 1 of them closed.")).toBeTruthy();
    const link = await screen.findByRole("link", { name: "Checkout" });
    act(() => {
      link.focus();
    });
    state.list = () =>
      issueList([
        { ...working, state: "needs_you", reason: "It asks you something." },
        { ...fresh, state: "working", stage: "needs-work", agents: [ben] },
        second,
      ]);
    changed();
    await waitFor(
      () => {
        expect(screen.getByTestId("issue-changes").textContent).toBe(
          "#4 moved from Working now to Needs you. #6 moved from Not started to Working now.",
        );
      },
      { timeout: 3000 },
    );
    expect(screen.getByText("3 issues.")).toBeTruthy();
    // The row in use is where it was, and says where it stands now.
    expect(document.activeElement).toBe(link);
    expect(link.isConnected).toBe(true);
    expect(link.closest("tbody")?.dataset["group"]).toBe("not_started");
    expect(
      within(link.closest("tr") as HTMLElement).getByText("Working now"),
    ).toBeTruthy();
    // Left, it goes where it belongs.
    act(() => {
      link.blur();
    });
    await waitFor(() => {
      expect(
        screen.getByRole("link", { name: "Checkout" }).closest("tbody")
          ?.dataset["group"],
      ).toBe("working");
    });
  });
});

describe("one issue's panel", () => {
  it("opens at its own address with what happened, and gives the focus back", async () => {
    const { state } = stubServer();
    state.detail[4] = detailOf(working, {
      body: "<script>alert(1)</script> ![x](https://evil.example/x.png)",
      timeline: [
        {
          key: "1",
          kind: "picked_up",
          at: "2026-10-12T07:00:00.000Z",
          who: "Ada",
          text: "Picked it up.",
          href: "/floors/web-shop/agents/ada",
        },
        {
          key: "2",
          kind: "pull_request",
          at: "2026-10-12T08:00:00.000Z",
          who: "Ada",
          text: "Opened pull request #14.",
          href: "https://github.com/example/web-shop/pull/14",
        },
      ],
      olderDeleted: true,
    });
    const router = renderAt("/issues?floor=web-shop");
    await userEvent.click(
      await screen.findByRole("link", { name: "Add a basket" }),
    );
    expect(search(router)).toEqual({ floor: "web-shop", issue: "web-shop:4" });
    const panel = within(
      await screen.findByRole("complementary", { name: "Add a basket" }),
    );
    const heading = panel.getByRole("heading", { level: 2 });
    expect(document.activeElement).toBe(heading);
    expect(
      await panel.findByText(/<script>alert\(1\)<\/script> !\[x\]/),
    ).toBeTruthy();
    expect(heading.closest("aside")?.querySelector("img, script")).toBeNull();
    const list = within(
      panel.getByRole("list", { name: "What happened to #4" }),
    );
    expect(list.getAllByText("Ada")).toHaveLength(2);
    expect(
      list
        .getByRole("link", { name: "Opened pull request #14." })
        .getAttribute("href"),
    ).toBe("https://github.com/example/web-shop/pull/14");
    expect(
      panel.getByText("Older events have been deleted by Retention."),
    ).toBeTruthy();

    await userEvent.click(
      panel.getByRole("button", { name: "Close the panel" }),
    );
    expect(search(router)).toEqual({ floor: "web-shop" });
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("link", { name: "Add a basket" }),
      );
    });
  });

  it("answers its questions with what was read of it, and says what is true now when that has changed", async () => {
    const { state, sent } = stubServer();
    const asks: IssueRow = {
      ...fresh,
      state: "needs_you",
      reason: "It asks which colour.",
      cannotStart: "It waits for you to answer first.",
    };
    state.detail[6] = detailOf(asks, {
      can: { answer: ["Which colour?"], sendBack: true, startAnyway: true },
    });
    state.answer = () => {
      state.detail[6] = detailOf({ ...fresh, state: "closed" });
      return Response.json(
        {
          error: issueErrorCodes.changed,
          message: "#6 has changed. Now: Closed.",
        },
        { status: 409 },
      );
    };
    renderAt("/issues?floor=web-shop&issue=web-shop:6");
    await userEvent.type(await screen.findByLabelText("Your answer"), "Blue");
    expect(
      screen.getByRole("button", { name: "Send back to the coder" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start #6 anyway" }),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(sent[0]).toMatchObject({
      url: "/api/floors/web-shop/issues/6/answer",
      body: { text: "Blue" },
      headers: { "if-match": "mark-6", "x-csrf-token": "csrf-token-1" },
    });
    expect(
      await screen.findByText("#6 has changed. Now: Closed."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByLabelText("Your answer")).toBeNull();
    });
  });
});

describe("the microphone in an issue's panel (Dictation PRD, FR-739)", () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("puts what is said in the answer, and sends nothing itself", async () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("MediaRecorder", vi.fn());
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {},
    });
    vi.spyOn(microphone, "start").mockImplementation(() =>
      Promise.resolve({
        ended: new Promise<void>(() => undefined),
        stop: () => Promise.resolve(new Blob(["speech"])),
        discard: () => undefined,
      }),
    );
    const { state, sent } = stubServer();
    state.detail[6] = detailOf(
      { ...fresh, state: "needs_you" },
      {
        can: { answer: ["Which orders?"], sendBack: false, startAnyway: false },
      },
    );
    renderAt("/issues?floor=web-shop&issue=web-shop:6");
    const button = await screen.findByRole("button", {
      name: "Dictate your answer",
    });
    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).toBe("false");
    });
    await userEvent.click(button);
    await userEvent.click(
      await screen.findByRole("button", { name: "Stop recording" }),
    );
    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("Your answer").value,
      ).toBe("Only orders");
    });
    expect(sent).toEqual([]);
  });
});

describe("starting issues", () => {
  it("ticks those of one Floor, and opens Work on existing issues with them", async () => {
    stubServer();
    const router = renderAt("/issues?floor=web-shop");
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Tick #6" }),
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "Tick #7" }));
    expect(screen.getByText("2 issues of Web shop ticked")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/floors/web-shop/manager");
    });
  });

  it("gives several ticked to one Agent", async () => {
    stubServer();
    const router = renderAt("/issues?floor=web-shop");
    const push = vi.spyOn(router.history, "push");
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Tick #6" }),
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "Tick #7" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Give to one Agent" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Choose Ada" }),
    );
    expect(push).toHaveBeenCalledWith(
      "/floors/web-shop/manager?start=existing&issues=6%2C7&agent=ada",
    );
  });
});

describe("the Agent picker", () => {
  it("says who is free, how many wait, what to know and why not", async () => {
    const { sent } = stubServer();
    renderAt("/issues?floor=web-shop");
    const row = await rowOf("Total the basket");
    expect(row.getByText("Waiting for Ada (your choice)")).toBeTruthy();
    await userEvent.click(
      row.getByRole("button", { name: "Choose the Agent for #5" }),
    );
    const dialog = within(
      screen.getByRole("dialog", { name: "Choose the Agent for #5" }),
    );
    expect(await dialog.findByText("2 issues wait for them")).toBeTruthy();
    expect(dialog.getByText("Free now")).toBeTruthy();
    expect(
      dialog.getByText("Ben does not take issues that are large."),
    ).toBeTruthy();
    expect(dialog.getByText("Cyd is paused.")).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Choose Cyd" })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Choose Ben" }));
    expect(sent[0]).toMatchObject({
      method: "PUT",
      url: "/api/floors/web-shop/issues/5/agent",
      body: { agentId: "ben", mark: "mark-now", handOver: false },
    });
    expect(
      await screen.findByText("#5 is given to Ben: your choice."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: /Choose the Agent/ }),
    ).toBeNull();
  });

  it("confirms first while somebody works on it, and says it uses tokens", async () => {
    const { state, sent } = stubServer();
    state.choices = choicesOf({ working: { id: "ada", name: "Ada" } });
    renderAt("/issues?floor=web-shop");
    const row = await rowOf("Add a basket");
    await userEvent.click(
      row.getByRole("button", { name: "Choose the Agent for #4" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Choose Ben" }),
    );
    const confirm = within(
      screen.getByRole("group", { name: "Confirm the hand-over" }),
    );
    expect(confirm.getByText(/which uses tokens/)).toBeTruthy();
    expect(sent).toEqual([]);
    state.answer = () =>
      Response.json(
        {
          error: issueErrorCodes.notSaved,
          message: "What Ada did could not be saved, so nothing changed.",
        },
        { status: 409 },
      );
    await userEvent.click(
      confirm.getByRole("button", { name: "Give it to Ben" }),
    );
    expect(sent[0]?.body).toEqual({
      agentId: "ben",
      mark: "mark-now",
      handOver: true,
    });
    expect(
      await screen.findByText(
        "What Ada did could not be saved, so nothing changed.",
      ),
    ).toBeTruthy();
  });

  it("opens the summary for an issue not started, and changes nothing itself", async () => {
    const { state, sent } = stubServer();
    state.choices = choicesOf({ startsIt: true });
    const router = renderAt("/issues?floor=web-shop");
    const push = vi.spyOn(router.history, "push");
    const row = await rowOf("Checkout");
    await userEvent.click(
      row.getByRole("button", { name: "Choose the Agent for #6" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Choose Ada" }),
    );
    expect(push).toHaveBeenCalledWith(
      "/floors/web-shop/manager?start=existing&issues=6&agent=ada",
    );
    expect(sent.filter(({ url }) => url.endsWith("/agent"))).toEqual([]);
  });

  it("is undone from the row", async () => {
    const { sent } = stubServer();
    renderAt("/issues?floor=web-shop");
    const row = await rowOf("Total the basket");
    await userEvent.click(
      row.getByRole("button", { name: "Let the Manager choose for #5" }),
    );
    expect(sent[0]).toMatchObject({
      method: "DELETE",
      url: "/api/floors/web-shop/issues/5/agent",
      body: { mark: "mark-5" },
    });
    expect(
      await screen.findByText("The Manager chooses who works on #5."),
    ).toBeTruthy();
  });

  it("opens from the Notice's link, once", async () => {
    stubServer();
    const router = renderAt("/issues?floor=web-shop&issue=web-shop:5&choose=1");
    expect(
      await screen.findByRole("dialog", { name: "Choose the Agent for #5" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(search(router)).toEqual({
        floor: "web-shop",
        issue: "web-shop:5",
      });
    });
  });
});

describe("on a phone", () => {
  it("is cards with the title, the Agent, the Stage and the main link", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === phoneQuery,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    stubServer();
    renderAt("/issues?floor=web-shop");
    const cards = within(
      await screen.findByRole("list", { name: "Working now, issues" }),
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(cards.getByRole("link", { name: /Add a basket/ })).toBeTruthy();
    expect(cards.getByRole("link", { name: "Ada" })).toBeTruthy();
    expect(cards.getByText("Work")).toBeTruthy();
    expect(
      cards.getByRole("link", { name: "PR #14" }).getAttribute("href"),
    ).toBe("https://github.com/example/web-shop/pull/14");
    expect(cards.queryByText("Live view")).toBeNull();
  });
});
