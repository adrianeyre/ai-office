import type {
  EvidenceImage,
  Notice,
  PullRequestEvidence,
  VisualEvidence,
} from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { eventSources, type EventSourceLike } from "./event-stream.ts";
import { createAppRouter } from "./router.tsx";

// Visual Evidence where the Owner decides (Seeing the change PRD, FR-255;
// scenarios 1 and 2), against a stubbed server.

const base = "ba5eba5e";
const head = "c0ffee1c0ffee1";
const moved = "d00d1e5".repeat(6).slice(0, 40);

const shot = (
  screenName: string,
  side: "before" | "after",
  width: 1280 | 390,
  overrides: Partial<EvidenceImage> = {},
): EvidenceImage => ({
  id: `${screenName}-${side}-${String(width)}`.toLowerCase(),
  screen: screenName,
  side,
  width,
  sha: side === "before" ? base : head,
  headSha: head,
  takenBy: "qa",
  ...overrides,
});

const basket = (["before", "after"] as const).flatMap((side) =>
  ([1280, 390] as const).map((width) => shot("Basket", side, width)),
);

const evidenceOf = (
  overrides: Partial<VisualEvidence> = {},
  headSha = head,
): PullRequestEvidence => ({
  pullRequest: {
    number: 14,
    title: "Add a basket",
    url: "https://github.com/adrianeyre/web-shop/pull/14",
    open: true,
    headSha,
  },
  evidence: [
    {
      issue: 4,
      pullRequest: 14,
      outcome: "captured",
      reason: "",
      headSha: head,
      images: basket,
      problems: [],
      createdAt: "2026-12-20T10:00:00.000Z",
      ...overrides,
    },
  ],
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
  actions: [{ id: "approve_and_merge", label: "Approve and merge" }],
  createdAt: "2026-12-20T12:00:00.000Z",
  dismissedAt: null,
  actedAt: null,
  actedOn: null,
};

let streams: { url: string; source: EventSourceLike }[];
let evidence: PullRequestEvidence;
let acted: unknown[];

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  streams = [];
  acted = [];
  evidence = evidenceOf();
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
        acted.push([url, JSON.parse(init.body as string)]);
        return Promise.resolve(Response.json({}));
      }
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({
            csrfToken: "csrf-token-1",
            expiresAt: "2027-10-15T12:00:00.000Z",
          }),
        );
      }
      if (url.startsWith("/api/notices")) {
        return Promise.resolve(Response.json({ notices: [awaitingApproval] }));
      }
      if (url === "/api/floors/web-shop/pull-requests/14/evidence") {
        return Promise.resolve(Response.json(evidence));
      }
      if (url === "/api/floors") {
        return Promise.resolve(Response.json({ floors: [] }));
      }
      return Promise.resolve(Response.json({}, { status: 404 }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const renderAt = (path: string) =>
  render(
    <App
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
      router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))}
    />,
  );

describe("before and after in the approval Notice (scenario 1)", () => {
  it("shows each pair at both widths with its commit, and the Owner approves from there", async () => {
    const user = userEvent.setup();
    renderAt("/notices");
    const heading = await screen.findByRole("heading", {
      name: "PR #14 awaiting your approval",
    });
    const item = heading.closest("li") as HTMLElement;
    for (const width of [1280, 390]) {
      const pair = await within(item).findByRole("listitem", {
        name: `Basket, ${String(width)} px`,
      });
      const [before, after] = within(pair).getAllByRole("figure");
      expect(before?.textContent).toContain("Before");
      expect(before?.textContent).toContain(`${String(width)} px`);
      expect(before?.textContent).toContain("ba5eba5");
      expect(after?.textContent).toContain("After");
      expect(after?.textContent).toContain("c0ffee1");
      // Each says in words what it shows, and opens full size by keyboard.
      const image = within(pair).getByAltText(
        `Basket, before the change, ${String(width)} px wide, at commit ba5eba5`,
      );
      expect(image.getAttribute("src")).toBe(
        `/api/floors/web-shop/evidence-images/basket-before-${String(width)}`,
      );
      const link = image.closest("a");
      link?.focus();
      expect(document.activeElement).toBe(link);
    }
    expect(within(item).queryByText(/Not the latest/)).toBeNull();

    await user.click(
      within(item).getByRole("button", { name: "Approve and merge" }),
    );
    expect(acted).toEqual([
      ["/api/notices/notice-1/act", { action: "approve_and_merge" }],
    ]);
  });

  it("says why there are none, and still offers Approve and merge (scenario 2)", async () => {
    evidence = evidenceOf({
      outcome: "failed",
      reason: "the app didn't start: it needs a Redis server",
      images: [],
    });
    renderAt("/notices");
    expect(
      await screen.findByText(
        "No screenshots: the app didn't start: it needs a Redis server",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Approve and merge" }),
    ).toBeTruthy();
  });

  it("shows three screens, and links to the rest", async () => {
    evidence = evidenceOf({
      images: ["A", "B", "C", "D"].map((name) => shot(name, "after", 1280)),
    });
    renderAt("/notices");
    const link = await screen.findByRole("link", {
      name: "See all 4 screens",
    });
    expect(link.getAttribute("href")).toBe("/floors/web-shop/pull-requests/14");
    expect(screen.queryByAltText(/^D,/)).toBeNull();
  });
});

describe("the pull request's page", () => {
  it("marks screenshots of an older commit once the head moves on (#130, AC3)", async () => {
    renderAt("/floors/web-shop/pull-requests/14");
    expect(await screen.findAllByRole("figure")).toHaveLength(4);
    expect(screen.queryByText(/Not the latest/)).toBeNull();

    evidence = evidenceOf(
      {
        images: [
          ...basket.slice(0, 3),
          shot("Basket", "after", 390, {
            sha: moved,
            headSha: moved,
            takenBy: "designer",
          }),
        ],
      },
      moved,
    );
    const stream = streams.find(({ url }) => url.includes("visual_evidence"));
    act(() => {
      stream?.source.onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            id: 7,
            occurredAt: "2026-12-20T13:00:00.000Z",
            event: {
              type: "branch.pushed",
              version: 1,
              floorId: "web-shop",
              agentId: "ada",
              issue: 4,
              branch: "ai-office/4-basket",
              sha: moved,
              commits: 1,
            },
          }),
        }),
      );
    });
    expect(
      await screen.findAllByText("Not the latest: taken at c0ffee1"),
    ).toHaveLength(3);
    expect(screen.getByText("by the designer")).toBeTruthy();
  });

  it("says a new screen has no before, and what was not captured", async () => {
    evidence = evidenceOf({
      images: [shot("Saved", "after", 1280), shot("Saved", "after", 390)],
      problems: [{ screen: "Checkout", reason: "It needs a payment account." }],
    });
    renderAt("/floors/web-shop/pull-requests/14");
    expect(await screen.findByText("New screen")).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Not captured" })).getByRole(
        "listitem",
      ).textContent,
    ).toBe("Checkout: It needs a payment account.");
  });

  it("says when there is no evidence", async () => {
    evidence = { ...evidence, evidence: [] };
    renderAt("/floors/web-shop/pull-requests/14");
    expect(await screen.findByText(/QA has taken no screenshots/)).toBeTruthy();
  });
});
