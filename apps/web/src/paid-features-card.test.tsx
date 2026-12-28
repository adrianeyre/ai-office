import type { PaidFeatures, PaidFeatureView } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PaidFeaturesCard } from "./paid-features-card.tsx";

// The Paid Features card (their PRD, FR-703), against a stubbed server.

const telegram: PaidFeatureView = {
  feature: "telegram",
  enabled: false,
  importedOn: false,
  limit: null,
  used: { tokens: 0, usd: 0 },
  usedOfLimit: { tokens: 0, usd: 0 },
  needs: [],
};
const texts: PaidFeatureView = {
  ...telegram,
  feature: "texts",
  enabled: true,
  limit: { unit: "money", amount: 4, currency: "GBP", usd: 5 },
  used: { tokens: 0, usd: 1 },
  usedOfLimit: { tokens: 0, usd: 4 },
};

function open(features: PaidFeatureView[], refuse?: string) {
  let now = features;
  const sent: { url: string; method: string; body: unknown }[] = [];
  const view = (): PaidFeatures => ({
    features: now,
    resetsAt: "2026-11-01T00:00:00.000Z",
    timeZone: "Europe/London",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "PUT" || init?.method === "POST") {
        const body = JSON.parse(init.body as string) as {
          enabled?: boolean;
          limit?: PaidFeatureView["limit"];
        };
        sent.push({ url, method: init.method, body });
        if (refuse !== undefined) {
          return Promise.resolve(
            Response.json(
              { error: "invalid_request", problems: [refuse] },
              { status: 400 },
            ),
          );
        }
        now = now.map((each) =>
          url.endsWith("turn-all-off")
            ? { ...each, enabled: false }
            : url.endsWith(`/${each.feature}`)
              ? {
                  ...each,
                  enabled: body.enabled ?? false,
                  limit: body.limit ?? each.limit,
                }
              : each,
        );
      }
      const answers: Record<string, unknown> = {
        "/api/session": {
          csrfToken: "csrf-token-1",
          expiresAt: "2026-10-15T12:00:00.000Z",
        },
        "/api/office/currency": {
          currency: "GBP",
          manualRate: null,
          rates: { USD: 1, GBP: 0.8 },
          ratesUpdatedAt: "2026-10-09T00:00:00.000Z",
        },
      };
      return Promise.resolve(Response.json(answers[url] ?? view()));
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PaidFeaturesCard />
    </QueryClientProvider>,
  );
  return sent;
}

/** A button, once the session its request needs has loaded. */
async function ready(name: string): Promise<HTMLElement> {
  const button = await screen.findByRole("button", { name });
  await vi.waitFor(() => {
    expect(button.hasAttribute("disabled")).toBe(false);
  });
  return button;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const form = (name: string) => screen.findByRole("form", { name });

describe("the Paid Features card", () => {
  it("asks for a limit before it turns one on, by keyboard", async () => {
    const user = userEvent.setup();
    const sent = open([telegram]);
    const card = within(await form("Telegram"));
    const on = await ready("Turn Telegram on");
    on.focus();
    await user.keyboard("{Enter}");
    expect((await card.findByRole("alert")).textContent).toBe(
      "Give a monthly limit first.",
    );
    expect(sent).toEqual([]);
    const limit = card.getByLabelText("Telegram monthly limit (tokens)");
    expect(document.activeElement).toBe(limit);

    await user.keyboard("500000");
    on.focus();
    await user.keyboard("{Enter}");
    expect(await card.findByText("Telegram is on.")).toBeDefined();
    expect(sent).toEqual([
      {
        url: "/api/office/paid-features/telegram",
        method: "PUT",
        body: { enabled: true, limit: { unit: "tokens", tokens: 500_000 } },
      },
    ]);
  });

  it("shows this month's use of a shared limit, and what it costs money for", async () => {
    open([texts]);
    const card = await form("Texts");
    expect(card.textContent).toContain("Each text, on your Twilio account.");
    expect(card.textContent).toContain("80%");
    expect(card.textContent).toContain("by Calls");
    expect(within(card).getByRole("meter").getAttribute("aria-valuenow")).toBe(
      "0.8",
    );
  });

  it("says what one still needs, and what an import had on", async () => {
    open([
      { ...telegram, importedOn: true, needs: ["Connect your Telegram bot."] },
    ]);
    const card = await form("Telegram");
    expect(card.textContent).toContain("Connect your Telegram bot.");
    expect(card.textContent).toContain("you imported had it on");
    expect(
      within(card)
        .getByRole("button", { name: "Turn Telegram on" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("turns all off, and says so", async () => {
    const user = userEvent.setup();
    const sent = open([telegram, texts]);
    await user.click(await ready("Turn all off"));
    expect(await screen.findByText(/Every Paid Feature is off/)).toBeDefined();
    expect(sent[0]?.url).toBe("/api/office/paid-features/turn-all-off");
    expect(
      within(await form("Texts")).getByRole("button", {
        name: "Turn Texts on",
      }),
    ).toBeDefined();
  });

  it("says why the server refused", async () => {
    const user = userEvent.setup();
    open([texts], "There is no exchange rate for GBP today.");
    const card = within(await form("Texts"));
    await user.click(await ready("Turn Texts off"));
    expect((await card.findByRole("alert")).textContent).toBe(
      "There is no exchange rate for GBP today.",
    );
  });
});
