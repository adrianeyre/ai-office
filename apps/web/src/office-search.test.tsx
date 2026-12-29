import {
  floorSettingsCatalogue,
  officeSettingsCatalogue,
  type OfficeSearchRequest,
  type SearchResult,
  type SearchResults,
} from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { createAppRouter } from "./router.tsx";
import { useUiStore } from "./ui-store.ts";
import { chooseOption } from "./testing/select.ts";

// The search box (Office search PRD, FR-362 to FR-364, FR-369): its
// shortcut, choosing with the keyboard, what a screen reader is told,
// narrowing, and where each kind opens. And that every setting it can find
// has a place on its page.

const at = "2026-03-02T09:00:00.000Z";
const shop = { id: "web-shop", name: "Web shop", archived: false };

const found: SearchResult[] = [
  {
    key: "manager:12",
    kind: "chat",
    floor: shop,
    title: "Manager chat",
    extract: "Use <b>half-even</b> rounding",
    at,
    href: "/terminal?message=12",
  },
  {
    key: "issue:web-shop:3",
    kind: "issue",
    floor: shop,
    title: "#3 Rounding",
    extract: "A penny out",
    at,
    href: "https://github.com/adrianeyre/web-shop/issues/3",
  },
  {
    key: "setting:/ai-settings#retries",
    kind: "setting",
    floor: null,
    title: "Retries",
    extract: "How often a failed request is tried again.",
    at: null,
    href: "/ai-settings#retries",
  },
];

function start(answer: Partial<SearchResults> = {}) {
  const asked: OfficeSearchRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const answers: Record<string, () => unknown> = {
        "/api/session": () => ({ csrfToken: "csrf-token-1", expiresAt: at }),
        "/api/search": () => {
          asked.push(JSON.parse(init?.body as string) as OfficeSearchRequest);
          return {
            results: found,
            more: false,
            floors: [shop, { id: "old", name: "Old Floor", archived: true }],
            ...answer,
          };
        },
        "/api/search/messages/direct/12": () => ({
          floorId: null,
          agentId: null,
          messages: [
            { id: 11, byOwner: true, text: "How do we round?", at },
            { id: 12, byOwner: false, text: "Use half-even rounding", at },
          ],
        }),
      };
      const body = answers[url]?.();
      return Promise.resolve(
        body === undefined
          ? Response.json({ status: "ok", database: "up" }, { status: 404 })
          : Response.json(body),
      );
    }),
  );
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/general-settings"] }),
  );
  render(
    <App
      router={router}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  return { asked, router };
}

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  Element.prototype.scrollIntoView = vi.fn();
  useUiStore.setState({ navigationOpen: false });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openBox = async (key: { ctrlKey?: boolean; metaKey?: boolean }) => {
  await screen.findByRole("main");
  await screen.findAllByRole("button", { name: "Search the Office" });
  fireEvent.keyDown(window, { key: "k", ...key });
  return screen.findByRole("combobox", { name: "Search the Office" });
};

/** The results, and not the choices of kind and Floor. */
const shownResults = () =>
  within(screen.getByRole("listbox", { name: "Results" })).findAllByRole(
    "option",
  );

describe("the search box", () => {
  it("opens with Ctrl+K or Cmd+K, starts on its box, and closes on Escape", async () => {
    start();
    for (const key of [{ ctrlKey: true }, { metaKey: true }]) {
      const box = await openBox(key);
      expect(document.activeElement).toBe(box);
      await userEvent.keyboard("{Escape}");
      expect(
        screen.queryByRole("combobox", { name: "Search the Office" }),
      ).toBeNull();
    }
    fireEvent.keyDown(window, { key: "k" });
    expect(
      screen.queryByRole("combobox", { name: "Search the Office" }),
    ).toBeNull();
    const [button] = screen.getAllByRole("button", {
      name: "Search the Office",
    });
    if (button === undefined) {
      throw new Error("There is a button to search.");
    }
    await userEvent.click(button);
    expect(screen.getByRole("dialog", { name: "Search" })).toBeDefined();
  });

  it("shows each result's kind, Floor and text, and says how many", async () => {
    start();
    await openBox({ ctrlKey: true });
    await userEvent.keyboard("round");
    const options = await shownResults();
    expect(options.map(({ textContent }) => textContent)).toEqual([
      "ChatManager chat Web shop · 2 Mar 2026 Use <b>half-even</b> rounding",
      "Issue#3 Rounding(on GitHub) Web shop · 2 Mar 2026 A penny out",
      "SettingRetries The Office How often a failed request is tried again.",
    ]);
    const dialog = screen.getByRole("dialog", { name: "Search" });
    expect(within(dialog).getByRole("status").textContent).toBe("3 results.");
    expect(options[1]?.getAttribute("target")).toBe("_blank");
  });

  it("chooses with the arrows, telling a screen reader which, and opens with Enter", async () => {
    const { router } = start();
    const box = await openBox({ ctrlKey: true });
    await userEvent.keyboard("round");
    const options = await shownResults();
    const chosen = () =>
      options.findIndex(
        ({ id }) => id === box.getAttribute("aria-activedescendant"),
      );
    expect(chosen()).toBe(0);
    await userEvent.keyboard("{ArrowDown}");
    expect(chosen()).toBe(1);
    expect(options[1]?.getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    expect(chosen()).toBe(2);
    expect(document.activeElement).toBe(box);
    await userEvent.keyboard("{ArrowDown}{Enter}");

    // The chat, at the message.
    await waitFor(() => {
      expect(router.state.location.href).toBe("/terminal?message=12");
    });
    expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull();
    const message = (await screen.findByText("Use half-even rounding"))
      .parentElement;
    await waitFor(() => {
      expect(document.activeElement).toBe(message);
    });
    expect(message?.getAttribute("aria-current")).toBe("true");
    await userEvent.click(
      screen.getByRole("button", { name: "Back to the chat" }),
    );
    await waitFor(() => {
      expect(router.state.location.href).toBe("/terminal");
    });
  });

  it("opens a setting's page at the setting", async () => {
    start({ results: found.slice(2) });
    await openBox({ ctrlKey: true });
    await userEvent.keyboard("retries");
    await shownResults();
    await userEvent.keyboard("{Enter}");
    await screen.findByRole("heading", { level: 1, name: "AI Settings" });
    await waitFor(() => {
      expect(document.activeElement?.id).toBe("retries");
    });
  });

  it("narrows by kind and Floor, and takes in archived Floors when ticked", async () => {
    const { asked } = start({ results: [], more: false });
    await openBox({ ctrlKey: true });
    await userEvent.keyboard("round");
    expect(await screen.findByText("Nothing found.")).toBeDefined();
    const dialog = within(screen.getByRole("dialog", { name: "Search" }));
    await chooseOption(userEvent, dialog.getByLabelText("Kind"), "Chats");
    await userEvent.click(dialog.getByLabelText("Include archived Floors"));
    await chooseOption(userEvent, dialog.getByLabelText("Floor"), "Old Floor");
    await waitFor(() => {
      expect(asked.at(-1)).toEqual({
        text: "round",
        kind: "chat",
        floorId: "old",
        includeArchived: true,
      });
    });
  });

  it("says when there are more", async () => {
    start({ more: true });
    await openBox({ ctrlKey: true });
    await userEvent.keyboard("round");
    expect(await screen.findByText(/There are more/)).toBeDefined();
  });
});

describe("the settings it finds (FR-364)", () => {
  it("each have their place on their page", () => {
    const sources = Object.values(
      import.meta.glob<string>("./**/*.tsx", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    ).join("\n");
    // Those named by a constant, checked by their own cards' tests, or in
    // the browser (`after-merge.spec.ts`).
    const named = [
      "guidelines",
      "hooks",
      "recurring-goals",
      "production-watch",
      "outcome-checks",
    ];
    const missing = [...floorSettingsCatalogue, ...officeSettingsCatalogue]
      .flatMap(({ anchor }) => anchor ?? [])
      .filter(
        (anchor) =>
          !named.includes(anchor) &&
          !sources.includes(`id="${anchor}"`) &&
          // A card given its place by name (`quality-settings.tsx`).
          !sources.includes(`anchor="${anchor}"`),
      );
    expect(missing).toEqual([]);
  });
});
