import type { Connection, TelegramLink } from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { createAppRouter } from "./router.tsx";

// Linking the Owner's Telegram account on its Connection (Telegram PRD,
// FR-706 to FR-708), against a stubbed server that behaves as the API does:
// the code is shown once, the account that sent it is confirmed here, and
// unlinking asks first.

const connection: Connection = {
  id: "connection-1",
  name: "My bot",
  type: "telegram",
  rules: {
    actionNotices: true,
    infoNotices: false,
    workComplete: true,
    floorIds: [],
  },
  detailLevel: "titles_and_summaries",
  hint: "bot 123456789",
  details: ["Telegram"],
  paused: false,
  status: "ok",
  consecutiveFailures: 0,
  lastDelivery: null,
  createdAt: "2026-12-28T09:00:00.000Z",
};

const nobody: TelegramLink = {
  linked: null,
  offered: null,
  codeExpiresAt: null,
  ignored: 0,
  problem: null,
};

function renderPage(start: TelegramLink) {
  let link = start;
  const sent: { method: string; url: string; body: unknown }[] = [];
  const json = (body: unknown, status = 200) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      const body: unknown =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      if (method !== "GET") {
        sent.push({ method, url, body });
      }
      const base = "/api/connections/connection-1/telegram";
      if (url === "/api/session") {
        return json({
          csrfToken: "csrf-token-1",
          expiresAt: "2026-12-30T12:00:00.000Z",
        });
      }
      if (url === "/api/connections") {
        return json({ connections: [connection] });
      }
      if (url === base && method === "GET") {
        return json(link);
      }
      if (url === base) {
        link = { ...nobody, ignored: 2 };
        return json(link);
      }
      if (url === `${base}/code`) {
        const expiresAt = new Date(Date.now() + 600_000).toISOString();
        link = { ...nobody, codeExpiresAt: expiresAt };
        return json({ code: "K7PQ2MXA", expiresAt, bot: "office_bot" });
      }
      if (url === `${base}/confirm`) {
        link = {
          ...nobody,
          linked: { name: "Ada (@ada)", since: "2026-12-28T09:10:00.000Z" },
        };
        return json(link);
      }
      if (url === `${base}/refuse`) {
        link = nobody;
        return json(link);
      }
      return json({}, 404);
    }),
  );
  render(
    <App
      router={createAppRouter(
        createMemoryHistory({
          initialEntries: ["/general-settings/connections"],
        }),
      )}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  return { sent };
}

const panel = async () =>
  within(await screen.findByRole("region", { name: "Your Telegram account" }));

/** A button once it can be pressed: the session has loaded. */
const ready = async (name: string) => {
  const button = await (await panel()).findByRole("button", { name });
  await expect.poll(() => (button as HTMLButtonElement).disabled).toBe(false);
  return button;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Linked Chat", () => {
  it("makes a code to send the bot", async () => {
    const user = userEvent.setup();
    const { sent } = renderPage(nobody);
    expect(
      await (await panel()).findByText(/nobody's messages are read/),
    ).toBeTruthy();
    await user.click(await ready("Make a code"));
    expect(await (await panel()).findByText("K7PQ2MXA")).toBeTruthy();
    expect((await panel()).getByText("@office_bot")).toBeTruthy();
    expect(sent).toEqual([
      {
        method: "POST",
        url: "/api/connections/connection-1/telegram/code",
        body: {},
      },
    ]);
  });

  it("links the account that sent the code once the Owner confirms it", async () => {
    const user = userEvent.setup();
    const { sent } = renderPage({
      ...nobody,
      offered: { userId: "77001", name: "Ada (@ada)" },
    });
    expect(await (await panel()).findByText("Ada (@ada)")).toBeTruthy();
    expect((await panel()).getByText(/Telegram number 77001/)).toBeTruthy();
    await user.click(await ready("Yes, link this account"));
    expect(await (await panel()).findByText(/Linked to/)).toBeTruthy();
    expect(sent[0]?.body).toEqual({ userId: "77001" });
    // Linked is not turned on: that is its Paid Feature's switch.
    expect(
      (await panel()).getByRole("link", { name: "Paid Features" }),
    ).toBeTruthy();
  });

  it("refuses an account that is not the Owner's", async () => {
    const user = userEvent.setup();
    const { sent } = renderPage({
      ...nobody,
      offered: { userId: "99009", name: "Ada (@ada)" },
    });
    await user.click(await ready("No, that is not me"));
    expect(
      await (await panel()).findByText(/No account is linked/),
    ).toBeTruthy();
    expect(sent[0]?.url).toContain("/refuse");
  });

  it("asks before it unlinks, and says how many others were dropped", async () => {
    const user = userEvent.setup();
    const { sent } = renderPage({
      ...nobody,
      linked: { name: "Ada (@ada)", since: "2026-12-28T09:10:00.000Z" },
    });
    await user.click(
      await (await panel()).findByRole("button", { name: "Unlink" }),
    );
    expect(sent).toEqual([]);
    await user.click(await ready("Yes, unlink it"));
    expect(
      await (await panel()).findByText(/2 messages from anyone else/),
    ).toBeTruthy();
    expect(sent[0]?.method).toBe("DELETE");
  });

  it("says why messages cannot be collected", async () => {
    renderPage({
      ...nobody,
      problem: "Telegram refused the bot's token (401).",
    });
    expect(
      await (await panel()).findByText(/refused the bot's token/),
    ).toBeTruthy();
  });
});
