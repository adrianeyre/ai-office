import {
  defaultFloorSettings,
  type DependencyUpkeepOverview,
  type Floor,
  type UpkeepRun,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { DependencyUpkeepCard } from "./dependency-upkeep-card.tsx";
import { chooseOption } from "./testing/select.ts";

// A Floor's Dependency Upkeep card (its PRD, FR-649, FR-652, FR-657,
// FR-659): turning it on, and what each week came to.

const at = "2026-12-28T09:00:00.000Z";
const api = "/api/floors/web-shop/dependency-upkeep";
const upgrade = {
  name: "lodash",
  from: "4.17.1",
  to: "4.17.21",
  manifests: ["package.json"],
  alert: { issue: 7 },
  made: true,
  changed: "Safer templates.",
  fixed: "<b>One</b> import.",
  reason: "",
};
const run = (changes: Partial<UpkeepRun> = {}): UpkeepRun => ({
  id: "one",
  week: "2026-12-28",
  status: "working",
  issue: 12,
  url: "https://github.com/adrianeyre/web-shop/issues/12",
  pullRequest: 13,
  upgrades: [
    upgrade,
    {
      ...upgrade,
      name: "vite",
      alert: null,
      made: false,
      reason: "It breaks the build.",
    },
  ],
  leftOut: [{ name: "react", reason: "its version is set in a pnpm catalog" }],
  majors: [{ name: "zod", from: "4.0.0", to: "5.0.0", issue: null, url: null }],
  reason: "",
  startedAt: at,
  ...changes,
});

function show(
  overview: Partial<DependencyUpkeepOverview> = {},
  options: { readonly refuse?: string; readonly archivedAt?: string } = {},
) {
  let now: DependencyUpkeepOverview = {
    settings: { enabled: false, day: 1, time: "09:00" },
    nextRunAt: null,
    timeZone: "Europe/London",
    runs: [],
    ...overview,
  };
  const floor: Floor = {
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
    archivedAt: options.archivedAt ?? null,
  };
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
        const body: unknown = JSON.parse(init?.body as string);
        sent.push({ method, url, body });
        if (options.refuse !== undefined) {
          return Promise.resolve(
            Response.json(
              { error: "dependency_upkeep_not_now", message: options.refuse },
              { status: 409 },
            ),
          );
        }
        if (method === "PUT") {
          now = {
            ...now,
            settings: body as DependencyUpkeepOverview["settings"],
            nextRunAt: at,
          };
        }
      }
      return Promise.resolve(Response.json(now));
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <DependencyUpkeepCard floor={floor} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("is off at first, and turned on with a day and time", async () => {
  const sent = show();
  const user = userEvent.setup();
  expect(await screen.findByText("It is off.")).toBeDefined();
  expect(screen.getByText("It has not run yet.")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Run it now" })).toBeNull();
  expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
    "disabled",
    true,
  );
  await user.click(screen.getByRole("checkbox"));
  await chooseOption(user, screen.getByLabelText("Day"), "Wednesday");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(sent).toEqual([
    {
      method: "PUT",
      url: `${api}/settings`,
      body: { enabled: true, day: 3, time: "09:00" },
    },
  ]);
  expect(
    await screen.findByText(/^Next: Monday.* \(Europe\/London\)\.$/),
  ).toBeDefined();
  expect(screen.getByRole("button", { name: "Run it now" })).toHaveProperty(
    "disabled",
    false,
  );
});

it("shows each week's upgrades, those left out with why, and files a major version", async () => {
  const sent = show({
    runs: [
      run(),
      run({
        id: "two",
        week: "2026-12-21",
        status: "nothing",
        issue: null,
        url: null,
        pullRequest: null,
        upgrades: [],
        leftOut: [],
        majors: [],
      }),
    ],
  });
  const user = userEvent.setup();
  const upgrades = await screen.findByRole("list", { name: "Upgrades" });
  expect(upgrades.textContent).toContain(
    "lodash 4.17.1 → 4.17.21 Security Alert #7",
  );
  // What the coder says is text, never markup.
  expect(upgrades.textContent).toContain("Fixed: <b>One</b> import.");
  await user.click(screen.getByText("2 left out"));
  const left = screen.getByRole("list", { name: "Left out" });
  expect(
    within(left)
      .getAllByRole("listitem")
      .map(({ textContent }) => textContent),
  ).toEqual([
    "vite: It breaks the build.",
    "react: its version is set in a pnpm catalog",
  ]);
  expect(
    screen.getByRole("link", { name: "PR #13" }).getAttribute("href"),
  ).toBe("https://github.com/adrianeyre/web-shop/pull/13");
  expect(screen.getByText("Nothing to upgrade")).toBeDefined();
  await user.click(screen.getByText("1 major version, not made"));
  await user.click(
    screen.getByRole("button", { name: "File an issue for zod 5.0.0" }),
  );
  expect(sent).toEqual([
    { method: "POST", url: `${api}/runs/one/majors`, body: { name: "zod" } },
  ]);
});

it("says why it will not run now, and is not changed on an archived Floor", async () => {
  const settings = { enabled: true, day: 1, time: "09:00" };
  show({ settings }, { refuse: "The last one, #12, is still open." });
  await userEvent.click(
    await screen.findByRole("button", { name: "Run it now" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "The last one, #12, is still open.",
  );
  cleanup();
  show({ settings }, { archivedAt: at });
  expect(await screen.findByRole("checkbox")).toHaveProperty("disabled", true);
  expect(screen.queryByRole("button", { name: "Run it now" })).toBeNull();
});
