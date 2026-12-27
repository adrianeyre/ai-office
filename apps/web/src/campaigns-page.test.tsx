import { defaultFloorSettings, type Campaign } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { CampaignBoard } from "./campaigns-page.tsx";
import { createAppRouter } from "./router.tsx";

// A Campaign's board (Migration Campaigns PRD, FR-662, FR-667, FR-668,
// FR-671): confirming its files, what is done, under way and left, and
// pausing, changing, resuming and ending it.

const at = "2026-12-28T09:00:00.000Z";
const api = "/api/floors/web-shop/campaigns/3";
const pull = (number: number) =>
  `https://github.com/adrianeyre/web-shop/pull/${String(number)}`;

const campaign = (changes: Partial<Campaign> = {}): Campaign => ({
  id: 3,
  name: "Rename oldName",
  status: "running",
  waiting: "",
  counts: { left: 2, under_way: 1, done: 1, left_out: 1, still_matches: 1 },
  createdAt: at,
  instructions: "Rename it.",
  pattern: "oldName\\(",
  globs: ["src/**"],
  groupSize: 10,
  sampleApproved: true,
  places: [
    { path: "src/a.ts", state: "done", group: 1 },
    { path: "src/b.ts", state: "still_matches", group: 1 },
    { path: "src/c.ts", state: "under_way", group: 3 },
    { path: "src/d.ts", state: "left", group: 2 },
    { path: "src/e.ts", state: "left", group: null },
    { path: "src/f.ts", state: "left_out", group: null },
  ],
  groups: [
    {
      number: 1,
      sample: true,
      status: "done",
      files: ["src/a.ts", "src/b.ts"],
      issue: 11,
      url: "https://github.com/adrianeyre/web-shop/issues/11",
      pullRequest: { number: 12, url: pull(12) },
      reason: "",
    },
    {
      number: 2,
      sample: false,
      status: "failed",
      files: ["src/d.ts"],
      issue: 13,
      url: "https://github.com/adrianeyre/web-shop/issues/13",
      pullRequest: null,
      reason: "It was handed to you as blocked.",
    },
    {
      number: 3,
      sample: false,
      status: "working",
      files: ["src/c.ts"],
      issue: 14,
      url: "https://github.com/adrianeyre/web-shop/issues/14",
      pullRequest: null,
      reason: "",
    },
  ],
  ...changes,
});

function show(given: Campaign, answers: Partial<Campaign> = {}) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({ csrfToken: "csrf-token-1", expiresAt: at }),
        );
      }
      if (method !== "GET") {
        sent.push({ method, url, body: JSON.parse(init?.body as string) });
        return Promise.resolve(Response.json({ ...given, ...answers }));
      }
      return Promise.resolve(Response.json(given));
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <CampaignBoard floorId="web-shop" id={3} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows every file, and begins with those left ticked", async () => {
  const confirming = campaign({
    status: "confirming",
    groups: [],
    places: ["src/a.ts", "src/b.ts"].map((path) => ({
      path,
      state: "left",
      group: null,
    })),
  });
  const sent = show(confirming, { status: "running" });
  const files = await screen.findByRole("list", { name: "Files" });
  expect(within(files).getAllByRole("checkbox")).toHaveLength(2);
  await userEvent.click(screen.getByLabelText("src/b.ts"));
  await userEvent.click(
    screen.getByRole("button", { name: "Confirm 1 file and begin" }),
  );
  expect(sent).toEqual([
    {
      method: "POST",
      url: `${api}/confirm`,
      body: { leaveOut: ["src/b.ts"] },
    },
  ]);
});

it("shows what is done, under way and left, by group and file, with links", async () => {
  show(campaign());
  const done = await screen.findByRole("region", { name: "Done 1" });
  expect(done.textContent).toContain("The sample");
  expect(
    within(done).getByRole("link", { name: "PR #12" }).getAttribute("href"),
  ).toBe(pull(12));
  expect(done.textContent).toContain(
    "1 file still matching after their group merged",
  );
  const underWay = screen.getByRole("region", { name: "Under way 1" });
  expect(underWay.textContent).toContain("Group 3");
  expect(
    within(underWay).getByRole("link", { name: "Issue #14" }),
  ).toBeDefined();
  const left = screen.getByRole("region", { name: "Left 2" });
  expect(left.textContent).toContain("src/e.ts");
  expect(left.textContent).toContain("It was handed to you as blocked.");
  expect(left.textContent).toContain("1 file you left out");
  expect(screen.getByText("1 of 5 files done")).toBeDefined();
  expect(
    screen.getByRole("progressbar", { name: "Files done" }),
  ).toHaveProperty("value", 1);
});

it("is paused, and ended only when asked twice", async () => {
  const sent = show(campaign());
  await userEvent.click(await screen.findByRole("button", { name: "End" }));
  expect(sent).toEqual([]);
  expect(screen.getByText(/cannot be resumed/)).toBeDefined();
  await userEvent.click(
    screen.getByRole("button", { name: "End it for good" }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Pause" }));
  expect(sent.map(({ url }) => url)).toEqual([`${api}/end`, `${api}/pause`]);
});

it("says why it stopped, and takes new instructions before it is resumed", async () => {
  const waiting = "Two groups failed in a row. The last: Its issue was closed.";
  const sent = show(campaign({ status: "stopped", waiting }));
  expect(await screen.findByText(waiting)).toBeDefined();
  const words = screen.getByLabelText("What to change");
  await userEvent.clear(words);
  await userEvent.type(words, "Import it first.");
  await userEvent.click(
    screen.getByRole("button", { name: "Save for the groups to come" }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Resume" }));
  expect(sent).toEqual([
    {
      method: "PATCH",
      url: api,
      body: { instructions: "Import it first.", groupSize: 10 },
    },
    { method: "POST", url: `${api}/resume`, body: {} },
  ]);
});

it("is begun on its page, with a pattern the Manager proposes, and its board shown", async () => {
  vi.stubGlobal("scrollTo", vi.fn());
  const sent: { url: string; body: unknown }[] = [];
  const created = campaign({ status: "confirming", groups: [] });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        sent.push({ url, body: JSON.parse(init.body as string) });
        return Promise.resolve(
          url.endsWith("/propose")
            ? Response.json({ pattern: "oldName\\(", globs: ["src/**"] })
            : Response.json(created, { status: 201 }),
        );
      }
      switch (url) {
        case "/api/session":
          return Promise.resolve(
            Response.json({ csrfToken: "csrf-token-1", expiresAt: at }),
          );
        case "/api/floors/web-shop":
          return Promise.resolve(
            Response.json({
              ...defaultFloorSettings,
              ownerOnlyPaths: [],
              requiredReviewerAgentIds: [],
              id: "web-shop",
              name: "Web shop",
              repository: "adrianeyre/web-shop",
              githubRepositoryId: 1,
              template: { id: "development", name: "Development" },
              theme: "office",
              defaultBranch: "main",
              createdAt: at,
              archivedAt: null,
            }),
          );
        case "/api/floors/web-shop/campaigns":
          return Promise.resolve(Response.json({ campaigns: [] }));
        case api:
          return Promise.resolve(Response.json(created));
        default:
          return Promise.resolve(Response.json({}, { status: 404 }));
      }
    }),
  );
  render(
    <App
      router={createAppRouter(
        createMemoryHistory({ initialEntries: ["/floors/web-shop/campaigns"] }),
      )}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  const form = within(
    await screen.findByRole("form", { name: "New Campaign" }),
  );
  await userEvent.type(form.getByLabelText("Name"), "Rename oldName");
  await userEvent.type(form.getByLabelText("What to change"), "Rename it.");
  await userEvent.click(
    form.getByRole("button", { name: "Have the Manager propose one" }),
  );
  expect(form.getByLabelText("Search pattern")).toHaveProperty(
    "value",
    "oldName\\(",
  );
  await userEvent.click(form.getByRole("button", { name: "Find the files" }));
  expect(
    await screen.findByRole("region", { name: "Confirm the files" }),
  ).toBeDefined();
  expect(sent).toEqual([
    {
      url: "/api/floors/web-shop/campaigns/propose",
      body: { words: "Rename it." },
    },
    {
      url: "/api/floors/web-shop/campaigns",
      body: {
        name: "Rename oldName",
        instructions: "Rename it.",
        pattern: "oldName\\(",
        globs: ["src/**"],
        groupSize: 10,
      },
    },
  ]);
});
