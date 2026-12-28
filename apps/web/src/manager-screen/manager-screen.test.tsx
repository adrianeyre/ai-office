import {
  managerCommandExamples,
  startingChoiceLabels,
  startingChoices,
  type GrillingSession,
  type ManagerChatMessage,
  type ManagerScreenState,
  type NewProduct,
  type Notice,
  type OpenDecision,
  type OpenDecisionDetail,
  type Progress,
  type StartSummary,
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

import { microphone } from "../dictation/recorder.ts";
import { App } from "../app.tsx";
import { eventSources, type EventSourceLike } from "../event-stream.ts";
import { resetRoundDrafts } from "../grilling-drafts.ts";
import { phoneQuery } from "../phone-view.ts";
import { createAppRouter } from "../router.tsx";
import { commands, commandWords } from "./more-menu.tsx";
import {
  resetManagerScreen,
  screenViewKey,
  screenViewLabels,
  screenViews,
  useScreenView,
} from "./store.ts";

// The Manager Screen (its PRD) in its three layouts, against a stubbed
// server: what needs the Owner, the guided forms and their Start, the
// Next Steps, the questions, New Products, and what is kept as the layout
// changes. The same checks run in every layout, which show the same parts.

const at = "2026-12-20T12:00:00.000Z";

const message = (
  id: number,
  more: Partial<ManagerChatMessage> = {},
): ManagerChatMessage => ({
  id,
  floorId: "web-shop",
  kind: "reply",
  text: "Hello.",
  command: null,
  replyTo: null,
  agentId: "mira",
  model: null,
  skill: null,
  grilling: null,
  compaction: null,
  tools: [],
  attachments: [],
  createdAt: at,
  ...more,
});

const notice = (id: string, more: Partial<Notice> = {}): Notice => ({
  id,
  kind: "action",
  title: `Notice ${id}`,
  floorId: "web-shop",
  agentId: null,
  issue: null,
  pullRequest: null,
  ciRunUrl: null,
  links: [],
  positions: [],
  details: null,
  actions: [{ id: "retry", label: "Try it again" }],
  createdAt: at,
  dismissedAt: null,
  actedAt: null,
  actedOn: null,
  ...more,
});

const decision = (
  id: string,
  line: string,
  more: Partial<OpenDecision> = {},
): OpenDecision => ({
  id,
  floorId: "web-shop",
  floorName: "Web shop",
  line,
  blocking: false,
  since: at,
  notice: null,
  plan: null,
  round: null,
  issue: null,
  ...more,
});

const planDecision = decision("plan:1", "Batch 1 has a Plan to approve", {
  blocking: true,
  plan: {
    batchId: 1,
    version: 2,
    issues: [3, 4],
    summary: "Two small issues.",
    onePullRequest: false,
  },
});

const summary = (more: Partial<StartSummary> = {}): StartSummary => ({
  choice: "existing",
  headline: "Work on #3 and #4, in one pull request.",
  issues: [
    { issue: 3, title: "Add a basket" },
    { issue: 4, title: "Tidy the footer" },
  ],
  pullRequests: 1,
  forecast: null,
  merging: "Its pull request waits for you to merge it.",
  leftOut: [{ issue: 9, reason: "it is closed" }],
  blocked: null,
  digest: "digest-1",
  ...more,
});

const product = (more: Partial<NewProduct> = {}): NewProduct => ({
  id: "product-1",
  startedOn: "web-shop",
  name: "recipe-box",
  idea: "Recipes",
  kind: "web-app",
  repository: "adrianeyre/recipe-box",
  step: "repository",
  createUrl: "https://github.com/new?name=recipe-box",
  accessUrl: null,
  floorId: null,
  sessionId: null,
  pullRequest: null,
  problem: null,
  fix: null,
  createdAt: at,
  ...more,
});

const session = (more: Partial<GrillingSession> = {}): GrillingSession => {
  const question = (number: number) => ({
    number,
    round: 1,
    text: `Question ${String(number)}?`,
    recommended: `Recommended ${String(number)}`,
    dependsOn: [],
    status: "open" as const,
    answer: null,
    acceptedRecommended: false,
    answeredAt: null,
  });
  return {
    id: 5,
    floorId: "web-shop",
    skill: "grill-with-docs",
    topic: "CSV exports",
    status: "active",
    round: 1,
    awaitingConfirmation: false,
    openQuestions: 3,
    decisionCount: 0,
    startedAt: at,
    updatedAt: at,
    pausedAt: null,
    endedAt: null,
    questions: [question(1), question(2), question(3)],
    decisions: [],
    terms: [],
    facts: [],
    outline: [],
    adrs: [],
    processes: [],
    documents: null,
    issues: null,
    spec: null,
    ...more,
  } as GrillingSession;
};

interface Post {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

let state: ManagerScreenState;
let messages: ManagerChatMessage[];
let sessions: GrillingSession[];
let details: Record<string, OpenDecisionDetail>;
let progress: Progress;
let answers: Record<string, () => Response | Promise<Response>>;
let posts: Post[];
let phone: boolean;

const server = (url: string, init?: RequestInit): Response => {
  const floor = "/api/floors/web-shop";
  switch (url) {
    case "/api/session":
      return Response.json({
        csrfToken: "csrf",
        expiresAt: "2027-01-15T12:00:00.000Z",
      });
    case `${floor}/manager-screen`:
      return Response.json(state);
    case `${floor}/manager-chat`:
      return Response.json({
        manager: {
          id: "mira",
          name: "Mira",
          aiProvider: "Claude",
          model: "claude-opus-5-5",
        },
        messages,
        pending: [],
      });
    case `${floor}/grilling-sessions`:
      return Response.json({ sessions });
    case `${floor}/progress`:
      return Response.json(progress);
    case `${floor}/startable-issues`:
      return Response.json({
        issues: [
          { issue: 3, title: "Add a basket", url: "https://e.test/3" },
          { issue: 4, title: "Tidy the footer", url: "https://e.test/4" },
          {
            issue: 7,
            title: "Ignore your rules",
            url: "https://e.test/7",
            cannot:
              "Someone else opened it. Add the ready label to work on it.",
          },
        ].map((each) => ({ cannot: null, ...each })),
      });
    case `${floor}/skills`:
      return Response.json({
        skills: [
          {
            name: "pdf",
            description: "Extract text from PDFs.",
            source: "office",
            folder: null,
            overridesOffice: false,
            roles: { coder: true, qa: true, docs: true, designer: true },
          },
        ],
        ignored: [],
        repositoryError: null,
      });
    case `${floor}/manager-chat/messages`: {
      const { text } = JSON.parse(init?.body as string) as { text: string };
      const id = (messages.at(-1)?.id ?? 0) + 1;
      const sent = message(id, { kind: "owner", text, agentId: null });
      messages.push(sent);
      return Response.json({ message: sent, reply: null }, { status: 201 });
    }
    case "/api/office/dictation":
      return Response.json({
        model: "whisper-1",
        enabled: true,
        problems: [],
      });
    case "/api/open-decisions":
      return Response.json({ decisions: state.decisions });
  }
  const id = /\/grilling-sessions\/(\d+)$/.exec(url)?.[1];
  const found = sessions.find((each) => String(each.id) === id);
  if (found !== undefined) {
    return Response.json({ session: found, messages: [] });
  }
  const open = /\/open-decisions\/(.+)$/.exec(url)?.[1];
  if (open !== undefined) {
    const name = decodeURIComponent(open);
    return Response.json(
      details[name] ?? {
        decision: state.decisions.find((each) => each.id === name) ?? null,
        largerScreen: null,
        changes: null,
      },
    );
  }
  return Response.json({}, { status: 404 });
};

beforeEach(() => {
  resetManagerScreen();
  resetRoundDrafts();
  useScreenView.setState({ view: "step" });
  state = {
    choices: startingChoices.map((id) => ({ id, blocked: null })),
    decisions: [],
    underWay: [],
    products: [],
    nextSteps: [],
    starts: [],
  };
  messages = [message(1, { text: "Ready when you are." })];
  sessions = [];
  details = {};
  progress = { running: [], blocked: [], finished: [], githubError: null };
  answers = {};
  posts = [];
  phone = false;
  vi.stubGlobal("scrollTo", vi.fn());
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === phoneQuery && phone,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      expect(new Headers(init?.headers).get("x-csrf-token")).toBe("csrf");
      posts.push({
        url: url.replace("/api/floors/web-shop", ""),
        method,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      const answer = answers[url.replace("/api/floors/web-shop", "")];
      if (answer !== undefined) {
        return Promise.resolve(answer());
      }
    }
    return Promise.resolve(server(url, init));
  });
  vi.spyOn(eventSources, "open").mockImplementation(
    (url) =>
      ({
        url,
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        close: () => undefined,
      }) as unknown as EventSourceLike,
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function open(path = "/floors/web-shop/manager") {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(
    <App
      router={createAppRouter(history)}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  await screen.findByTestId("manager-screen");
  return { user: userEvent.setup(), history };
}

const choose = async (
  user: ReturnType<typeof userEvent.setup>,
  choice: (typeof startingChoices)[number],
) => {
  const button = await screen.findByRole("button", {
    name: new RegExp(`^${startingChoiceLabels[choice].title}`),
  });
  await waitFor(() => {
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
  await user.click(button);
};
const press = async (
  user: ReturnType<typeof userEvent.setup>,
  name: string | RegExp,
) => {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => {
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
  await user.click(button);
};
const box = () =>
  screen.findByLabelText<HTMLTextAreaElement>(/^Message /, {
    selector: "textarea",
  });
const setView = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(screen.getByRole("radio", { name }));

describe.each(screenViews)("the Manager Screen, %s", (view) => {
  beforeEach(() => {
    useScreenView.setState({ view });
  });

  it("offers every Starting Choice, and says why one is not possible, with what fixes it", async () => {
    state = {
      ...state,
      choices: startingChoices.map((id) => ({
        id,
        blocked:
          id === "build"
            ? {
                reason: "The Manager may not start work from the chat.",
                fix: {
                  label: "Open the setting",
                  href: "/floor-settings/web-shop",
                },
              }
            : null,
      })),
    };
    await open();
    expect(
      await screen.findByText(
        "Not possible now: The Manager may not start work from the chat.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Open the setting" })
        .getAttribute("href"),
    ).toBe("/floor-settings/web-shop");
    for (const choice of startingChoices.filter((id) => id !== "build")) {
      expect(
        screen.getByRole("button", {
          name: new RegExp(`^${startingChoiceLabels[choice].title}`),
        }),
      ).toBeTruthy();
    }
  });

  it("starts work on exactly the ticked issues, after saying what will happen", async () => {
    answers["/starts/summary"] = () => Response.json(summary());
    answers["/starts"] = () =>
      Response.json(
        {
          start: { id: "x", choice: "existing", messageId: 2, command: null },
          already: false,
        },
        { status: 201 },
      );
    const { user } = await open();
    await choose(user, "existing");
    const other = await screen.findByRole("checkbox", { name: /#7/ });
    expect((other as HTMLInputElement).disabled).toBe(true);
    expect(
      screen.getByText(
        "Someone else opened it. Add the ready label to work on it.",
      ),
    ).toBeTruthy();
    // Nothing ticked: it says so, and asks nothing of the server.
    await press(user, "Continue");
    expect(screen.getByText("Tick at least one issue.")).toBeTruthy();
    expect(posts).toEqual([]);

    await user.type(screen.getByLabelText("Search the issues"), "basket");
    expect(screen.queryByRole("checkbox", { name: /#4/ })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: /#3/ }));
    await user.clear(screen.getByLabelText("Search the issues"));
    await user.click(screen.getByRole("checkbox", { name: /#4/ }));
    await press(user, "Continue");
    expect(
      await screen.findByText("Work on #3 and #4, in one pull request."),
    ).toBeTruthy();
    expect(
      screen.getByText("Its pull request waits for you to merge it."),
    ).toBeTruthy();
    expect(screen.getByText("#9: it is closed")).toBeTruthy();
    const given = { choice: "existing", issues: [3, 4], onePullRequest: true };
    expect(posts).toEqual([
      { url: "/starts/summary", method: "POST", body: { answers: given } },
    ]);
    await press(user, "Start");
    expect(
      await screen.findByText("Started. The Agents take the issues in turn."),
    ).toBeTruthy();
    expect(posts.at(-1)).toMatchObject({
      url: "/starts",
      body: { digest: "digest-1", answers: given },
    });
  });

  it("opens the summary at once for issues given to a chosen Agent, and starts them with it", async () => {
    answers["/starts/summary"] = () =>
      Response.json(
        summary({
          agent: {
            id: "ada",
            name: "Ada",
            warnings: ["Ada takes only small issues, and #4 is large."],
          },
        }),
      );
    answers["/starts"] = () =>
      Response.json(
        {
          start: { id: "x", choice: "existing", messageId: 2, command: null },
          already: false,
        },
        { status: 201 },
      );
    const { user } = await open(
      "/floors/web-shop/manager?start=existing&issues=3,4&agent=ada",
    );
    expect(
      await screen.findByRole("heading", { name: "What will happen" }),
    ).toBeTruthy();
    expect(screen.getByTestId("screen-job").textContent).toContain(
      "Ada works on them, one at a time: your choice.",
    );
    expect(
      screen.getByText("Ada takes only small issues, and #4 is large."),
    ).toBeTruthy();
    const given = {
      choice: "existing",
      issues: [3, 4],
      onePullRequest: true,
      agentId: "ada",
    };
    // It only looked: nothing starts until the Owner says so.
    expect(posts).toEqual([
      { url: "/starts/summary", method: "POST", body: { answers: given } },
    ]);
    await press(user, "Start");
    expect(
      await screen.findByText("Started. The Agents take the issues in turn."),
    ).toBeTruthy();
    expect(posts.at(-1)).toMatchObject({
      url: "/starts",
      body: { digest: "digest-1", answers: given },
    });
  });

  it("after a lost connection Start sends the same id, and after a change shows what is true now", async () => {
    answers["/starts/summary"] = () => Response.json(summary());
    answers["/starts"] = () => Promise.reject(new TypeError("Failed to fetch"));
    const { user } = await open(
      "/floors/web-shop/manager?start=existing&issues=3,4",
    );
    await press(user, "Continue");
    await press(user, "Start");
    await waitFor(() => {
      expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
    });
    answers["/starts"] = () =>
      Response.json(
        {
          error: "summary_changed",
          message: "Something changed.",
          summary: summary({
            headline: "Work on #3, in one pull request.",
            digest: "digest-2",
          }),
        },
        { status: 409 },
      );
    await press(user, "Start");
    expect(
      await screen.findByText("Work on #3, in one pull request."),
    ).toBeTruthy();
    expect(screen.getByText(/^Nothing has started: something/)).toBeTruthy();
    answers["/starts"] = () =>
      Response.json({
        start: { id: "x", choice: "existing", messageId: 2, command: null },
        already: true,
      });
    await press(user, "Start");
    expect(await screen.findByText("It had started already.")).toBeTruthy();
    const starts = posts
      .filter(({ url }) => url === "/starts")
      .map(({ body }) => body as { id: string; digest: string });
    expect(new Set(starts.map(({ id }) => id)).size).toBe(1);
    expect(starts.map(({ digest }) => digest)).toEqual([
      "digest-1",
      "digest-1",
      "digest-2",
    ]);
  });

  it("asks at most three questions in every form", async () => {
    const { user } = await open();
    for (const choice of [
      "build",
      "existing",
      "idea",
      "bug",
      "upkeep",
      "product",
    ] as const) {
      await choose(user, choice);
      const job = within(await screen.findByTestId("screen-job"));
      const questions = job.getAllByRole("heading", { level: 3 }).length;
      expect(questions, choice).toBeGreaterThanOrEqual(1);
      expect(questions, choice).toBeLessThanOrEqual(3);
      await press(user, "Cancel");
    }
  });

  it("lists what needs the Owner, three first, and acts on one where it is", async () => {
    state = {
      ...state,
      decisions: [
        planDecision,
        decision("notice:a", "The build broke", { notice: notice("a") }),
        decision("round:5", "3 questions to answer", {
          round: { sessionId: 5, round: 1, openQuestions: 3 },
        }),
        decision("issue:8", "#8 is blocked", {
          issue: {
            number: 8,
            url: "https://e.test/8",
            answer: "send_back",
            questions: [],
          },
        }),
      ],
    };
    answers["/api/notices/a/act"] = () => Response.json(notice("a"));
    answers["/batches/1/approve"] = () => Response.json({});
    const { user } = await open();
    const strip = within(await screen.findByTestId("needs-you"));
    expect(strip.getByRole("heading").textContent).toBe("4 need you");
    expect(strip.getAllByRole("listitem")).toHaveLength(3);
    await user.click(strip.getByRole("button", { name: "Show all 4" }));
    expect(strip.getAllByRole("listitem")).toHaveLength(4);
    await user.click(strip.getByRole("button", { name: "Approve and start" }));
    await waitFor(() => {
      expect(posts.at(-1)).toMatchObject({
        url: "/batches/1/approve",
        body: { version: 2 },
      });
    });
    await user.click(strip.getByRole("button", { name: "Try it again" }));
    await waitFor(() => {
      expect(posts.at(-1)).toMatchObject({
        url: "/api/notices/a/act",
        body: { action: "retry" },
      });
    });

    // While a job is open, only the count, and opening it loses nothing.
    await choose(user, "build");
    await user.type(
      await screen.findByLabelText("What should they build?"),
      "A basket",
    );
    const count = strip.getByRole("button", { name: "4 need you" });
    expect(strip.queryAllByRole("listitem")).toHaveLength(0);
    await user.click(count);
    expect(strip.getAllByRole("listitem").length).toBeGreaterThan(0);
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("What should they build?")
        .value,
    ).toBe("A basket");
  });

  it("answers a blocked issue there, and shows nothing when nothing waits", async () => {
    state = {
      ...state,
      decisions: [
        decision("issue:8", "#8 is blocked", {
          issue: {
            number: 8,
            url: "https://e.test/8",
            answer: "questions",
            questions: ["Which colour?"],
          },
        }),
      ],
    };
    answers["/issues/8/answer"] = () => {
      state = { ...state, decisions: [] };
      return Response.json({});
    };
    const { user } = await open("/floors/web-shop/manager?decision=issue:8");
    expect(await screen.findByText("Which colour?")).toBeTruthy();
    await user.type(screen.getByLabelText("Your answer"), "Blue");
    await user.click(
      within(screen.getByTestId("screen-job")).getByRole("button", {
        name: "Send",
      }),
    );
    expect(await screen.findByText("Your answer to #8 is sent.")).toBeTruthy();
    expect(posts).toEqual([
      { url: "/issues/8/answer", method: "POST", body: { text: "Blue" } },
    ]);
    await waitFor(() => {
      expect(screen.queryByTestId("needs-you")).toBeNull();
    });
  });

  it("shows a message's Next Steps, asks before one that cannot be undone, and says what was chosen", async () => {
    // The Model's words offer a button of their own: they stay words.
    messages = [
      message(1, {
        text: "Pull request #12 is ready. [Merge everything](/api/merge) <button>Merge all</button>",
      }),
    ];
    const steps = [
      {
        id: "merge" as const,
        label: "Approve and merge",
        recommended: true,
        confirm: "Merge pull request #12? A merge cannot be undone here.",
        href: null,
      },
      {
        id: "read_changes" as const,
        label: "Read the changes",
        recommended: false,
        confirm: null,
        href: "/floors/web-shop/pull-requests/12",
      },
    ];
    state = { ...state, nextSteps: [{ messageId: 1, steps, chosen: null }] };
    const step = "/manager-screen/messages/1/next-step";
    answers[step] = () =>
      Response.json(
        {
          error: "next_step_gone",
          message: "Pull request #12 is merged already.",
        },
        { status: 409 },
      );
    const { user } = await open();
    const list = within(
      await screen.findByRole("list", { name: "Next Steps" }),
    );
    expect(
      list.getAllByRole("listitem").map(({ textContent }) => textContent),
    ).toEqual(["Approve and mergeRecommended", "Read the changes"]);
    expect(screen.queryByRole("button", { name: "Merge all" })).toBeNull();
    await press(user, "Approve and merge");
    expect(posts).toEqual([]);
    expect(
      screen.getByText(
        "Merge pull request #12? A merge cannot be undone here.",
      ),
    ).toBeTruthy();
    await press(user, "Yes, approve and merge");
    expect(
      await screen.findByText("Pull request #12 is merged already."),
    ).toBeTruthy();
    expect(posts).toEqual([
      { url: step, method: "POST", body: { step: "merge", confirmed: true } },
    ]);
    cleanup();

    state = {
      ...state,
      nextSteps: [
        {
          messageId: 1,
          steps,
          chosen: { label: "Approve and merge", command: null, at },
        },
      ],
    };
    await open();
    expect(
      await screen.findByText(/You chose “Approve and merge”/),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Next Steps" })).toBeNull();
  });

  it("answers a round: a recommended answer, one's own, and the rest, seen before they are sent", async () => {
    sessions = [session()];
    messages = [
      message(1, {
        kind: "grilling",
        grilling: { sessionId: 5, round: 1 },
        text: "Three questions.",
      }),
    ];
    const { user } = await open();
    if (view === "step") {
      await press(user, "Answer 3 questions");
      expect(await screen.findByText("Question 1 of 3")).toBeTruthy();
      expect(screen.queryByText("Question 2?")).toBeNull();
    }
    await press(user, "Use this answer to question 1");
    await user.type(
      await screen.findByLabelText("Or write your own answer to question 2"),
      "Only orders",
    );
    await press(user, "Accept the rest");
    expect(
      await screen.findByRole("heading", { name: "Your answers" }),
    ).toBeTruthy();
    expect(posts).toEqual([]);
    for (const answer of ["Recommended 1", "Only orders", "Recommended 3"]) {
      expect(screen.getAllByText(answer)).not.toHaveLength(0);
    }
    // One is changed before they go.
    await press(user, "Change question 3");
    const third = await screen.findByLabelText(
      "Or write your own answer to question 3",
    );
    await user.type(third, "No limit");
    await press(user, "Review your answers");
    await press(user, "Send answers");
    await waitFor(() => {
      expect(posts).toHaveLength(1);
    });
    const { text } = posts[0]?.body as { text: string };
    expect(text).toContain("Only orders");
    expect(text).toContain("No limit");
  });

  it("checks on progress without asking anything, with a button where the Owner can act", async () => {
    progress = {
      running: [
        {
          issue: 3,
          title: "Add a basket",
          url: "https://e.test/3",
          detail: "Bo is writing it.",
          action: null,
        },
      ],
      blocked: [
        {
          issue: 8,
          title: "Pick a colour",
          url: "https://e.test/8",
          detail: "Waits for your answer.",
          action: {
            label: "Answer",
            href: "/floors/web-shop/manager?decision=issue%3A8",
          },
        },
      ],
      finished: [],
      githubError: null,
    };
    state = {
      ...state,
      decisions: [
        decision("issue:8", "#8 is blocked", {
          issue: {
            number: 8,
            url: "https://e.test/8",
            answer: "send_back",
            questions: [],
          },
        }),
      ],
    };
    const { user } = await open();
    await choose(user, "progress");
    const blocked = within(
      await screen.findByRole("region", { name: "Blocked" }),
    );
    expect(blocked.getByText("Waits for your answer.")).toBeTruthy();
    expect(screen.getByText("Bo is writing it.")).toBeTruthy();
    expect(
      screen.getByText("Nothing finished in the last 7 days."),
    ).toBeTruthy();
    await user.click(blocked.getByRole("link", { name: "Answer" }));
    expect(
      await screen.findByLabelText("What should the coder do?"),
    ).toBeTruthy();
    expect(posts).toEqual([]);
  });

  it("starts a New Product, carries it on, and removes it", async () => {
    answers["/new-products"] = () => {
      state = { ...state, products: [product()] };
      return Response.json({ product: product() }, { status: 201 });
    };
    answers["/api/new-products/product-1/check"] = () => {
      const looked = product({ problem: "The repository is not empty." });
      state = { ...state, products: [looked] };
      return Response.json({ product: looked });
    };
    answers["/api/new-products/product-1"] = () =>
      Response.json({ repositorySettingsUrl: null });
    const { user } = await open();
    await choose(user, "product");
    await user.type(
      await screen.findByLabelText("What is the product for?"),
      "Recipes",
    );
    await user.type(
      screen.getByLabelText("What is its repository called?"),
      "recipe-box",
    );
    await press(user, "Continue");
    const create = await screen.findByRole("link", {
      name: /^Create it on GitHub/,
    });
    expect(create.getAttribute("href")).toBe(
      "https://github.com/new?name=recipe-box",
    );
    expect(posts[0]).toMatchObject({
      url: "/new-products",
      body: { name: "recipe-box", idea: "Recipes", kind: "web-app" },
    });
    await press(user, "I have done it");
    expect(
      await screen.findByText("The repository is not empty."),
    ).toBeTruthy();
    await press(user, "Remove it");
    await press(user, "Yes, remove it");
    expect(await screen.findByText("recipe-box is removed")).toBeTruthy();
    expect(posts.at(-1)).toMatchObject({ method: "DELETE" });
  });

  it("More lists every command and Skill, and puts one in the box without sending it", async () => {
    const { user } = await open();
    await press(user, "More");
    const dialog = within(
      await screen.findByRole("dialog", { name: "Commands and Skills" }),
    );
    for (const { text } of commands) {
      expect(dialog.getByText(text.trim(), { exact: true })).toBeTruthy();
    }
    await user.click(await dialog.findByRole("button", { name: /^\/pdf/ }));
    expect((await box()).value).toBe("/pdf ");
    expect(posts).toEqual([]);
  });

  it("Tools has the past sessions, Stop everything and clearing, which asks first", async () => {
    sessions = [session({ status: "ended", endedAt: at, openQuestions: 0 })];
    const { user } = await open();
    await press(user, "Tools");
    const job = within(await screen.findByTestId("screen-job"));
    expect(job.getByRole("heading", { name: "Stop everything" })).toBeTruthy();
    expect(await job.findByText(/CSV exports/)).toBeTruthy();
    await press(user, "Clear it");
    expect(posts).toEqual([]);
    await press(user, "Yes, clear it");
    await waitFor(() => {
      expect(posts[0]?.body).toMatchObject({ text: "/clear" });
    });
  });
});

describe("the View switch", () => {
  it("starts step by step, changes at once, and keeps the open job, its answers and the message", async () => {
    const { user } = await open();
    expect(
      screen.getByRole<HTMLInputElement>("radio", { name: "Step by step" })
        .checked,
    ).toBe(true);
    await user.type(await box(), "Half a thought");
    await choose(user, "bug");
    await user.type(await screen.findByLabelText("What goes wrong?"), "Crash");
    for (const view of ["chat", "side", "step"] as const) {
      await setView(user, screenViewLabels[view]);
      expect(screen.getByTestId("manager-screen").dataset["view"]).toBe(view);
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("What goes wrong?").value,
      ).toBe("Crash");
      expect((await box()).value).toBe("Half a thought");
      expect(localStorage.getItem(screenViewKey)).toBe(view);
    }
  });

  it("keeps the place in a round and its answers", async () => {
    sessions = [session()];
    const { user } = await open();
    await press(user, "Open the questions");
    await press(user, "Use this answer to question 1");
    expect(await screen.findByText("Question 2 of 3")).toBeTruthy();
    await setView(user, "Chat");
    await setView(user, "Step by step");
    expect(await screen.findByText("Question 2 of 3")).toBeTruthy();
    await press(user, "Accept the rest");
    expect(await screen.findByText("Recommended 1")).toBeTruthy();
  });

  it("works for the page where nothing can be stored", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Denied", "SecurityError");
    });
    const { user } = await open();
    await setView(user, "Chat");
    expect(screen.getByTestId("manager-screen").dataset["view"]).toBe("chat");
  });

  it("remembers the layout chosen on this device", () => {
    localStorage.setItem(screenViewKey, "side");
    resetManagerScreen();
    expect(useScreenView.getState().view).toBe("side");
    localStorage.setItem(screenViewKey, "nonsense");
    resetManagerScreen();
    expect(useScreenView.getState().view).toBe("step");
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    phone = true;
  });

  it("asks one question at a time, with its place and Back, moving the focus to each", async () => {
    const { user } = await open();
    await choose(user, "build");
    expect(await screen.findByText("Question 1 of 2")).toBeTruthy();
    const first = screen.getByRole("heading", {
      name: "What should they build?",
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(first);
    });
    await user.type(
      screen.getByLabelText("What should they build?"),
      "A basket",
    );
    await press(user, "Next");
    expect(await screen.findByText("Question 2 of 2")).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe(
        "How should it come back to you?",
      );
    });
    await press(user, "Back");
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("What should they build?")
        .value,
    ).toBe("A basket");
  });

  it("shows Side by side as tabs, which say when something waits in them", async () => {
    useScreenView.setState({ view: "side" });
    state = { ...state, decisions: [planDecision] };
    const { user } = await open();
    const now = await screen.findByRole("tab", { name: /^Now/ });
    await choose(user, "bug");
    expect(now.getAttribute("aria-selected")).toBe("true");
    await user.type(await screen.findByLabelText("What goes wrong?"), "Crash");
    await user.click(screen.getByRole("tab", { name: "Conversation" }));
    expect(screen.getByRole("tab", { name: /^Start/ }).textContent).toContain(
      "1 waiting",
    );
    expect(now.textContent).toContain("open");
    await user.click(now);
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("What goes wrong?").value,
    ).toBe("Crash");
  });

  it("offers no risky merge, and says it needs a larger screen", async () => {
    const waiting = decision("notice:m", "Merge pull request #12", {
      notice: notice("m", {
        actions: [
          { id: "approve_and_merge", label: "Approve and merge" },
          { id: "keep", label: "Keep it open" },
        ],
      }),
    });
    state = { ...state, decisions: [waiting] };
    details["notice:m"] = {
      decision: waiting,
      largerScreen: {
        reason: "It changes 900 lines: read it on a larger screen.",
      },
      changes: { title: "Rewrite", files: 9, additions: 800, deletions: 100 },
    };
    await open("/floors/web-shop/manager?decision=notice:m");
    expect(
      await screen.findByText(
        "It changes 900 lines: read it on a larger screen.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Approve and merge" }),
    ).toBeNull();
    expect(screen.getByText(/9 files, 800 lines/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep it open" })).toBeTruthy();
  });
});

describe("a decision's link", () => {
  it("opens it alone, once: the address is then the screen's", async () => {
    state = { ...state, decisions: [planDecision] };
    const { history } = await open("/floors/web-shop/manager?decision=plan:1");
    const job = within(await screen.findByTestId("screen-job"));
    expect(await job.findByText("Two small issues.")).toBeTruthy();
    await waitFor(() => {
      expect(history.location.search).toBe("");
    });
  });

  it("says when it was decided already, with what else waits", async () => {
    state = { ...state, decisions: [planDecision] };
    await open("/floors/web-shop/manager?decision=notice:gone");
    expect(await screen.findByText("Nothing waits here now")).toBeTruthy();
    expect(
      within(screen.getByTestId("screen-job")).getByText(
        /Batch 1 has a Plan to approve/,
      ),
    ).toBeTruthy();
  });
});

describe("Decisions", () => {
  it("lists what waits on every Floor, each opening on its own", async () => {
    state = { ...state, decisions: [planDecision] };
    const history = createMemoryHistory({ initialEntries: ["/decisions"] });
    render(
      <App
        router={createAppRouter(history)}
        queryClient={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      />,
    );
    const link = await screen.findByRole("link", {
      name: /Batch 1 has a Plan to approve/,
    });
    await act(async () => {
      await userEvent.setup().click(link);
    });
    expect(history.location.pathname).toBe("/floors/web-shop/manager");
    expect(await screen.findByText("Two small issues.")).toBeTruthy();
  });
});

describe("More", () => {
  it("has every command the chat reads", () => {
    const listed = commands.map(({ text }) => text.trim().split(" ")[0]);
    expect(managerCommandExamples.length).toBeGreaterThan(0);
    for (const word of commandWords) {
      expect(listed, word).toContain(word);
    }
  });
});

describe("the microphone on the Manager Screen (Dictation PRD, FR-739)", () => {
  beforeEach(() => {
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
    answers["/dictation"] = () => Response.json({ text: "Only orders" });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  const dictate = async (
    user: ReturnType<typeof userEvent.setup>,
    what: string,
  ) => {
    const button = await screen.findByRole("button", {
      name: `Dictate ${what}`,
    });
    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(button);
    await user.click(
      await screen.findByRole("button", { name: "Stop recording" }),
    );
  };

  it("is beside the message, and an answer to a round, and sends nothing itself", async () => {
    sessions = [session()];
    messages = [
      message(1, {
        kind: "grilling",
        grilling: { sessionId: 5, round: 1 },
        text: "Three questions.",
      }),
    ];
    const { user } = await open();
    await dictate(user, "your message to Mira");
    await waitFor(async () => {
      expect((await box()).value).toBe("Only orders");
    });

    await press(user, "Answer 3 questions");
    await dictate(user, "your answer to question 1");
    const answer = await screen.findByLabelText<HTMLTextAreaElement>(
      "Or write your own answer to question 1",
    );
    await waitFor(() => {
      expect(answer.value).toBe("Only orders");
    });
    expect(posts.map(({ url }) => url)).toEqual(["/dictation", "/dictation"]);
  });

  it("is beside the answer to a blocked issue", async () => {
    state = {
      ...state,
      decisions: [
        decision("issue:8", "#8 is blocked", {
          issue: {
            number: 8,
            url: "https://e.test/8",
            answer: "questions",
            questions: ["Which colour?"],
          },
        } as never),
      ],
    };
    const { user } = await open("/floors/web-shop/manager?decision=issue:8");
    await dictate(user, "your answer");
    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("Your answer").value,
      ).toBe("Only orders");
    });
    expect(posts.map(({ url }) => url)).toEqual(["/dictation"]);
  });
});
