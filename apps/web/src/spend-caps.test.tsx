import { defaultQualitySettings } from "@ai-office/shared";
import type { Floor, SpendCaps, SpendCapUse } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { createAppRouter } from "./router.tsx";
import { FloorSpendCapsCard, SpendAgainstCaps } from "./spend-caps.tsx";
import { location } from "./totp-settings.tsx";

// Spend Caps (Capacity and forecasts PRD, FR-244 to FR-249), against a
// stubbed server: the Office's in AI Settings, a Floor's in its settings,
// and spending against each in Analytics.

const webShop: Floor = {
  id: "web-shop",
  repository: "adrianeyre/web-shop",
  githubRepositoryId: 101,
  template: { id: "development", name: "Development" },
  theme: "office",
  name: "Web Shop",
  defaultBranch: "main",
  setupCommand: "",
  testCommand: "",
  previewCommand: "",
  previewPort: null,
  briefOutput: false,
  mergePolicy: "send_to_me",
  roundCap: 3,
  stallDetection: true,
  proofsRequired: false,
  ownerOnlyPaths: [],
  changedLinesLimit: null,
  ...defaultQualitySettings,
  tokenCaps: { daily: null, monthly: null },
  concurrencyLimit: null,
  priority: 0,
  requiredReviewerAgentIds: [],
  planApproval: true,
  mostAgents: 8,
  spinOffFromChat: true,
  hourlyStatusUpdates: true,
  learnFromCorrections: false,
  correctionsDay: 1,
  correctionsTime: "09:00",
  correctionsTokenCap: null,
  skillProposals: false,
  skillProposalsTokenCap: null,
  alertSeverities: [],
  deployments: null,
  productionWatch: null,
  stagedRollouts: null,
  freshStartThreshold: 85,
  gitIdentity: null,
  createdAt: "2026-10-08T12:00:00.000Z",
  workHours: null,
  mergeWatch: true,
  archivedAt: null,
};

/** The Office's, set at 80p to the dollar. */
const officeMonthly: SpendCapUse = {
  floorId: null,
  period: "monthly",
  amount: 100,
  currency: "GBP",
  limitUsd: 125,
  setAt: "2026-10-05T09:00:00.000Z",
  spent: { usd: 125, uncounted: 3 },
  resetsAt: "2026-10-31T23:00:00.000Z",
  pausedAgents: 2,
};
const floorDaily: SpendCapUse = {
  ...officeMonthly,
  floorId: "web-shop",
  period: "daily",
  amount: 8,
  limitUsd: 10,
  spent: { usd: 8.5, uncounted: 0 },
  pausedAgents: 0,
};

const spending = (caps: SpendCapUse[]): SpendCaps => ({
  caps,
  spent: {
    daily: { usd: 10, uncounted: 1 },
    monthly: { usd: 125, uncounted: 3 },
  },
  unpricedModels: false,
  timeZone: "Europe/London",
});

function stubServer(caps: SpendCapUse[], refuse?: string) {
  const puts: { url: string; body: unknown; csrf: string | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        puts.push({
          url,
          body: JSON.parse(init.body as string),
          csrf: new Headers(init.headers).get("x-csrf-token"),
        });
        return Promise.resolve(
          refuse === undefined
            ? Response.json(spending(caps))
            : Response.json(
                { error: "invalid_request", problems: [refuse] },
                { status: 400 },
              ),
        );
      }
      const answers: Record<string, unknown> = {
        "/api/office/spend-caps": spending(caps),
        // Pounds have fallen since the caps were set.
        "/api/office/currency": {
          currency: "GBP",
          manualRate: null,
          rates: { USD: 1, GBP: 0.5 },
          ratesUpdatedAt: "2026-10-12T00:00:00.000Z",
        },
        "/api/floors": { floors: [webShop] },
        "/api/session": {
          csrfToken: "csrf-token-1",
          expiresAt: "2026-10-15T12:00:00.000Z",
        },
      };
      const answer = answers[url];
      return Promise.resolve(
        answer === undefined
          ? Response.json({}, { status: 404 })
          : Response.json(answer),
      );
    }),
  );
  return { puts };
}

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });
const show = (children: ReactNode) =>
  render(
    <QueryClientProvider client={newClient()}>{children}</QueryClientProvider>,
  );

async function officeCard() {
  render(
    <App
      router={createAppRouter(
        createMemoryHistory({ initialEntries: ["/ai-settings"] }),
      )}
      queryClient={newClient()}
    />,
  );
  const heading = await screen.findByRole("heading", { name: "Spend Caps" });
  const element = heading.closest<HTMLElement>("[data-slot=card]");
  if (element === null) {
    throw new Error("The Spend Caps heading is not in a card.");
  }
  return within(element);
}

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(location, "hostname").mockReturnValue("localhost");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Office's Spend Caps in AI Settings", () => {
  it("shows a cap in both currencies at the rate it was set, what is spent, and that costs are estimates", async () => {
    stubServer([officeMonthly, floorDaily]);
    const card = await officeCard();
    expect(
      card.getByText(/Costs are estimates from known prices/),
    ).toBeTruthy();
    expect(
      await card.findByLabelText<HTMLInputElement>("Monthly Spend Cap (GBP)"),
    ).toHaveProperty("value", "100");
    expect(
      card.getByLabelText<HTMLInputElement>("Daily Spend Cap (GBP)").value,
    ).toBe("");
    // Not at today's rate.
    expect(
      card.getByText(
        "Set as £100.00 (US$125.00), at the rate on 5 October 2026.",
      ),
    ).toBeTruthy();
    const [use, ...others] = within(
      card.getByRole("list", { name: "Spent so far" }),
    ).getAllByRole("listitem");
    // The Floor's is in its own settings.
    expect(others).toEqual([]);
    expect(use?.textContent).toContain(
      "About £100.00 (US$125.00) of £100.00 (US$125.00) spent this month. Resets 31 October at 23:00.",
    );
    expect(use?.textContent).toContain(
      "Reached: only subscriptions serve now. 2 Agents are paused at it.",
    );
    expect(use?.textContent).toContain(
      "Uncounted: 3 requests whose cost is not known",
    );
  });

  it("saves a new cap, leaving one not touched as it was set", async () => {
    const { puts } = stubServer([officeMonthly]);
    const user = userEvent.setup();
    const card = await officeCard();
    await user.type(await card.findByLabelText("Daily Spend Cap (GBP)"), "7.5");
    expect(card.getByText(/About US\$15\.00 at today's rate/)).toBeTruthy();
    await user.click(
      card.getByRole("checkbox", { name: /Allow Models with no known price/ }),
    );
    await user.click(card.getByRole("button", { name: "Save Spend Caps" }));
    expect((await card.findByRole("status")).textContent).toContain("Saved.");
    expect(puts).toEqual([
      {
        url: "/api/office/spend-caps",
        body: {
          daily: { amount: 7.5, currency: "GBP" },
          monthly: { amount: 100, currency: "GBP" },
          unpricedModels: true,
        },
        csrf: "csrf-token-1",
      },
    ]);
  });

  it("refuses what is no amount before sending it, and says why the server refused", async () => {
    const { puts } = stubServer([], "Today's exchange rate is not known.");
    const user = userEvent.setup();
    const card = await officeCard();
    const daily = await card.findByLabelText("Daily Spend Cap (GBP)");
    await user.type(daily, "0");
    await user.click(card.getByRole("button", { name: "Save Spend Caps" }));
    expect((await card.findByRole("alert")).textContent).toContain(
      "more than 0",
    );
    expect(puts).toEqual([]);

    await user.clear(daily);
    await user.type(daily, "5");
    await user.click(card.getByRole("button", { name: "Save Spend Caps" }));
    await vi.waitFor(() => {
      expect(card.getByRole("alert").textContent).toBe(
        "Today's exchange rate is not known.",
      );
    });
  });
});

describe("a Floor's Spend Caps in its settings", () => {
  it("shows and saves the Floor's own, saying that costs are estimates", async () => {
    const { puts } = stubServer([officeMonthly, floorDaily]);
    const user = userEvent.setup();
    show(<FloorSpendCapsCard floor={webShop} />);
    expect(screen.getByText(/Costs are estimates/)).toBeTruthy();
    const daily = await screen.findByLabelText<HTMLInputElement>(
      "Daily Spend Cap (GBP)",
    );
    expect(daily.value).toBe("8");
    expect(
      screen.getByRole("list", { name: "Spent so far" }).textContent,
    ).toContain("About £6.80 (US$8.50) of £8.00 (US$10.00) spent today.");
    // Whether Models with no price may be used is the Office's to say.
    expect(screen.queryByRole("checkbox")).toBeNull();

    await user.clear(daily);
    await user.click(screen.getByRole("button", { name: "Save Spend Caps" }));
    await screen.findByRole("status");
    expect(puts).toEqual([
      {
        url: "/api/floors/web-shop/spend-caps",
        body: { daily: null, monthly: null },
        csrf: "csrf-token-1",
      },
    ]);
  });
});

describe("spending against each Spend Cap in Analytics", () => {
  it("shows every cap, the Office's and each Floor's", async () => {
    stubServer([officeMonthly, floorDaily]);
    show(<SpendAgainstCaps />);
    const list = await screen.findByRole("list", {
      name: "Spending against each Spend Cap",
    });
    await within(list).findByText("Web Shop, daily");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      expect.stringContaining("The Office, monthly100%"),
      expect.stringContaining("Web Shop, daily85%"),
    ]);
    expect(list.textContent).toContain("Uncounted: 3 requests");
  });

  it("says where to set one while there is none", async () => {
    stubServer([]);
    show(<SpendAgainstCaps />);
    expect(await screen.findByText(/No Spend Cap is set/)).toBeTruthy();
  });
});
