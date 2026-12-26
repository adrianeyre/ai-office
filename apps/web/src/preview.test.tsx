import type { Notice, Preview, PreviewStatus } from "@ai-office/shared";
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

import { browser } from "./api.ts";
import { App } from "./app.tsx";
import { eventSources, type EventSourceLike } from "./event-stream.ts";
import { askForPreview } from "./preview.tsx";
import { createAppRouter } from "./router.tsx";

// Open preview in each state (Seeing the change PRD, FR-258, FR-264 to
// FR-266; scenarios 3 to 5), against a stubbed server: the button and what
// it opens, the commit and how far behind it is, Restart and Stop, a failed
// start's output, and the warning beside Approve and merge.

const old = "c0ffee1".repeat(6).slice(0, 40);
const head = "d00d1e5".repeat(6).slice(0, 40);

const previewOf = (overrides: Partial<Preview> = {}): Preview => ({
  id: "0123456789abcdef0123456789abcdef",
  floorId: "web-shop",
  pullRequest: 14,
  state: "running",
  headSha: head,
  latestSha: head,
  behind: 0,
  reason: "",
  output: "",
  startedAt: "2026-12-26T09:00:00.000Z",
  endedAt: null,
  ...overrides,
});

const awaitingApproval: Notice = {
  id: "notice-1",
  kind: "action",
  title: "PR #14 awaiting your approval",
  floorId: "web-shop",
  agentId: null,
  issue: { number: 4, url: "https://github.com/adrianeyre/web-shop/issues/4" },
  pullRequest: {
    number: 14,
    url: "https://github.com/adrianeyre/web-shop/pull/14",
  },
  ciRunUrl: null,
  links: [],
  positions: [],
  details: null,
  actions: [{ id: "approve_and_merge", label: "Approve and merge", sha: head }],
  createdAt: "2026-12-26T08:00:00.000Z",
  dismissedAt: null,
  actedAt: null,
  actedOn: null,
};

const path = "/api/floors/web-shop/pull-requests/14/preview";
const page = "/floors/web-shop/pull-requests/14/preview";
const link = "http://0123.localhost:3045/.ai-office/open?link=abc";

let status: PreviewStatus;
/** What each POST answers with; the status it leaves behind. */
let answers: Record<string, () => Response>;
let posted: { url: string; csrf: string | null }[];
let streams: { url: string; source: EventSourceLike }[];
let open: boolean;
/** Where the tab went on to. */
let wentTo: string[];

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("scrollTo", vi.fn());
  wentTo = [];
  vi.spyOn(browser, "replace").mockImplementation((url) => {
    wentTo.push(url);
  });
  status = { unavailable: null, preview: null, openedSha: null };
  answers = {};
  posted = [];
  streams = [];
  open = true;
  vi.spyOn(eventSources, "open").mockImplementation((url) => {
    const source: EventSourceLike = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onerror: null,
      close: () => undefined,
    };
    streams.push({ url, source });
    return source;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted.push({
          url,
          csrf: new Headers(init.headers).get("x-csrf-token"),
        });
        const answer = answers[url.slice(path.length + 1)];
        return Promise.resolve(answer?.() ?? Response.json(status));
      }
      const bodies: Record<string, unknown> = {
        "/api/session": {
          csrfToken: "csrf-token-1",
          expiresAt: "2027-10-15T12:00:00.000Z",
        },
        [path]: status,
        "/api/floors": { floors: [] },
        "/api/floors/web-shop/pull-requests/14/evidence": {
          pullRequest: {
            number: 14,
            title: "Add a basket",
            url: "https://github.com/adrianeyre/web-shop/pull/14",
            open,
            headSha: head,
          },
          evidence: [],
        },
      };
      if (url.startsWith("/api/notices")) {
        return Promise.resolve(Response.json({ notices: [awaitingApproval] }));
      }
      const body = bodies[url];
      return Promise.resolve(
        body === undefined
          ? Response.json({}, { status: 404 })
          : Response.json(body),
      );
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const renderAt = (address: string) =>
  render(
    <App
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
      router={createAppRouter(
        createMemoryHistory({ initialEntries: [address] }),
      )}
    />,
  );

/** The server says something happened: what is shown is read again. */
const happened = (event: object) => {
  const stream = streams.find(({ url }) => url.includes("preview.stopped"));
  act(() => {
    stream?.source.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({
          id: 7,
          occurredAt: "2026-12-26T09:30:00.000Z",
          event: { version: 1, floorId: "web-shop", ...event },
        }),
      }),
    );
  });
};

const group = () =>
  screen.findByRole("group", { name: "Preview of pull request #14" });

describe("Open preview, on an open pull request", () => {
  it("opens AI Office's own page in a new tab, which starts it and goes on to it once it runs (scenario 3)", async () => {
    const user = userEvent.setup();
    renderAt("/notices");
    const button = within(await group()).getByRole("link", {
      name: "Open preview of pull request #14 (opens in a new tab)",
    });
    expect(button.getAttribute("href")).toBe(page);
    expect(button.getAttribute("target")).toBe("_blank");
    expect(button.getAttribute("rel")).toBe("noopener");
    // Nothing starts but by the click.
    expect(posted).toEqual([]);
    button.addEventListener("click", (event) => {
      event.preventDefault();
    });
    await user.click(button);
    cleanup();

    answers = {
      start: () => {
        status = {
          ...status,
          preview: previewOf({ state: "starting", output: "Installing…" }),
        };
        return Response.json(status);
      },
      link: () => Response.json({ url: link }),
    };
    renderAt(page);
    expect(await screen.findByText("Preview starting")).toBeTruthy();
    expect(screen.getByText("Installing…")).toBeTruthy();
    expect(wentTo).toEqual([]);

    status = { ...status, preview: previewOf() };
    happened({ type: "preview.running", pullRequest: 14, headSha: head });
    await waitFor(() => {
      expect(wentTo).toEqual([link]);
    });
    expect(posted).toEqual([
      { url: `${path}/start`, csrf: "csrf-token-1" },
      { url: `${path}/link`, csrf: "csrf-token-1" },
    ]);
  });

  it("starts nothing for a tab the Owner did not open with it", async () => {
    renderAt(page);
    const button = await screen.findByRole("button", { name: "Open preview" });
    expect(posted).toEqual([]);
    await userEvent.click(button);
    expect(posted).toEqual([{ url: `${path}/start`, csrf: "csrf-token-1" }]);
  });

  it("says why it could not start, such as the limit", async () => {
    answers = {
      start: () =>
        Response.json(
          {
            error: "preview_limit_reached",
            message: "One Preview may run at once, and #9 is running.",
          },
          { status: 409 },
        ),
    };
    askForPreview("web-shop", 14);
    renderAt(page);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "One Preview may run at once, and #9 is running.",
    );
    expect(wentTo).toEqual([]);
  });

  it.each([
    [
      "no_domain",
      /need a preview domain/,
      "Previews in General Settings",
      "/general-settings#previews",
    ],
    [
      "no_start_command",
      /no Start command and Port/,
      "this Floor's settings",
      "/floor-settings/web-shop",
    ],
  ] as const)(
    "explains what to configure when it is not set up: %s (scenario 5)",
    async (unavailable, text, settings, href) => {
      const user = userEvent.setup();
      status = { ...status, unavailable };
      renderAt("/notices");
      const button = within(await group()).getByRole("button", {
        name: "Open preview of pull request #14",
      });
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByRole("link", { name: settings })).toBeNull();
      await user.click(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByText(text)).toBeTruthy();
      expect(
        screen.getByRole("link", { name: settings }).getAttribute("href"),
      ).toBe(href);
      expect(posted).toEqual([]);
    },
  );

  it("is not on a closed pull request's page", async () => {
    open = false;
    renderAt("/floors/web-shop/pull-requests/14");
    expect(await screen.findByText(/Add a basket/)).toBeTruthy();
    expect(
      screen.queryByRole("group", { name: "Preview of pull request #14" }),
    ).toBeNull();
  });
});

describe("a Preview's state and commit", () => {
  it("says how many commits it is behind as the pull request moves on, and Restart runs the new head (scenario 4)", async () => {
    const user = userEvent.setup();
    status = {
      ...status,
      openedSha: old,
      preview: previewOf({ headSha: old, latestSha: old }),
    };
    renderAt("/floors/web-shop/pull-requests/14");
    const state = within(await group());
    expect(state.getByText("Preview running")).toBeTruthy();
    expect(state.getByText("c0ffee1")).toBeTruthy();
    expect(state.queryByText(/behind/)).toBeNull();

    status = { ...status, preview: previewOf({ headSha: old, behind: 3 }) };
    happened({
      type: "branch.pushed",
      agentId: "ada",
      issue: 4,
      branch: "ai-office/4-basket",
      sha: head,
      commits: 3,
    });
    expect(await state.findByText("3 commits behind")).toBeTruthy();
    // It still runs the commit it was started at: nothing restarts itself.
    expect(state.getByText("c0ffee1")).toBeTruthy();
    expect(posted).toEqual([]);

    answers = {
      restart: () => {
        status = { ...status, preview: previewOf({ state: "starting" }) };
        return Response.json(status);
      },
    };
    await user.click(state.getByRole("button", { name: "Restart" }));
    expect(await state.findByText("Preview starting")).toBeTruthy();
    expect(state.getByText("d00d1e5")).toBeTruthy();
    expect(state.queryByText(/behind/)).toBeNull();
    expect(posted).toEqual([{ url: `${path}/restart`, csrf: "csrf-token-1" }]);
  });

  it("is stopped by Stop, and says why it stopped", async () => {
    status = { ...status, preview: previewOf() };
    answers = {
      stop: () => {
        status = {
          ...status,
          preview: previewOf({
            state: "stopped",
            reason: "you stopped it",
            endedAt: "2026-12-26T09:10:00.000Z",
          }),
        };
        return Response.json(status);
      },
    };
    renderAt("/notices");
    const state = within(await group());
    await userEvent.click(state.getByRole("button", { name: "Stop" }));
    expect(await state.findByText("Preview stopped")).toBeTruthy();
    expect(state.getByText("It stopped because you stopped it.")).toBeTruthy();
    expect(state.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("that failed to start shows why, and its recent output (#133, AC5)", async () => {
    status = {
      ...status,
      preview: previewOf({
        state: "failed",
        reason: "Its app ended with exit code 1 before it answered.",
        output: "Error: connect ECONNREFUSED redis:6379",
      }),
    };
    renderAt("/notices");
    const state = within(await group());
    expect(state.getByText("Preview failed")).toBeTruthy();
    expect(state.getByText(/exit code 1/)).toBeTruthy();
    const output = state.getByLabelText("The Preview's recent output");
    expect(output.textContent).toContain("ECONNREFUSED");
    expect(output.closest("details")?.open).toBe(true);
  });
});

describe("beside Approve and merge (FR-265)", () => {
  const warning =
    "You previewed c0ffee1, not d00d1e5, the commit about to merge.";

  it("warns when the Owner previewed an older commit than would merge", async () => {
    status = { ...status, openedSha: old };
    renderAt("/notices");
    expect(await screen.findByText(warning)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Approve and merge" }),
    ).toBeTruthy();
  });

  it.each([
    ["they previewed that commit", head],
    ["they previewed none", null],
  ])("says nothing when %s", async (_when, openedSha) => {
    status = { ...status, openedSha };
    renderAt("/notices");
    await group();
    expect(screen.queryByText(/the commit about to merge/)).toBeNull();
  });
});
