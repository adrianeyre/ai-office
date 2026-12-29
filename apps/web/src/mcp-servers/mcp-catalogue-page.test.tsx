import { mcpCatalogue, mcpCategories } from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../app.tsx";
import { eventSources } from "../event-stream.ts";
import { createAppRouter } from "../router.tsx";
import {
  createFakeMcpOffice,
  type FakeMcpOffice,
} from "../testing/fake-mcp-office.ts";
import { searchCatalogue } from "./catalogue-search.ts";
import { chooseOption } from "../testing/select.ts";

// The MCP Catalogue page (MCP Servers PRD, FR-337 to FR-340).

const openStream = eventSources.open.bind(eventSources);

async function show(
  office: FakeMcpOffice = createFakeMcpOffice(),
  search = "",
) {
  const fetched = vi.fn((input: string, init?: RequestInit) =>
    office.fetch(input, init),
  );
  vi.stubGlobal("fetch", fetched);
  eventSources.open = (url) => office.openStream(url);
  const router = createAppRouter(
    createMemoryHistory({
      initialEntries: [`/mcp-servers/catalogue${search}`],
    }),
  );
  render(
    <App
      router={router}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  await screen.findByRole("heading", { name: "MCP Catalogue" });
  return { router, fetched, user: userEvent.setup() };
}

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  eventSources.open = openStream;
});

const docsLinks = () => screen.queryAllByRole("link", { name: /^Docs for / });
const service = (name: string) => screen.queryByRole("button", { name });

describe("searching the catalogue (FR-338)", () => {
  const names = (search: Parameters<typeof searchCatalogue>[0]) =>
    searchCatalogue(search).groups.flatMap(({ entries }) =>
      entries.map(({ name }) => name),
    );

  it("finds by name, category, type and description, every word of it", () => {
    expect(names({ q: "sentry" })).toEqual(["Sentry"]);
    expect(names({ q: "CRM" })).toContain("HubSpot");
    expect(names({ q: "paste a token" })).toContain("GitHub");
    expect(names({ q: "invoices" })).toContain("Stripe");
    expect(names({ q: "  monitoring   on-call " })).toContain("PagerDuty");
    expect(names({ q: "monitoring invoices" })).toEqual([]);
  });

  it("groups by category, both in order", () => {
    const { groups, count } = searchCatalogue({});
    expect(count).toBe(mcpCatalogue.length);
    const headings = groups.map(({ category }) => mcpCategories[category]);
    const inOrder = (list: readonly string[]) =>
      [...list].sort((a, b) =>
        a.localeCompare(b, "en-GB", { sensitivity: "base" }),
      );
    expect(headings).toHaveLength(Object.keys(mcpCategories).length);
    expect(headings).toEqual(inOrder(headings));
    for (const { entries } of groups) {
      const listed = entries.map(({ name }) => name);
      expect(listed).toEqual(inOrder(listed));
    }
  });

  it("counts each filter with the rest of the search as it is", () => {
    const { types, categories, count } = searchCatalogue({
      category: "development",
      type: "none",
    });
    expect(types.find(({ value }) => value === "none")?.count).toBe(count);
    expect(types.reduce((sum, each) => sum + each.count, 0)).toBe(
      mcpCatalogue.filter(({ category }) => category === "development").length,
    );
    expect(categories.reduce((sum, each) => sum + each.count, 0)).toBe(
      mcpCatalogue.filter(({ signIn }) => signIn === "none").length,
    );
  });
});

describe("the MCP Catalogue page", () => {
  beforeEach(() => {
    // jsdom lays nothing out: the page is as wide as a desktop's.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1300, 800),
    );
  });

  it("lists every service under its category, with its own MCP documentation", async () => {
    await show();
    const links = new Map(
      docsLinks().map((link) => [
        link.getAttribute("aria-label"),
        link.getAttribute("href"),
      ]),
    );
    expect(links).toEqual(
      new Map(
        mcpCatalogue.map(({ name, docs }) => [
          `Docs for ${name}, in a new tab`,
          docs,
        ]),
      ),
    );
    for (const name of Object.values(mcpCategories)) {
      expect(
        screen.getByRole("heading", { level: 2, name: new RegExp(`^${name}`) }),
      ).toBeDefined();
    }
    const docs = screen.getByRole("link", {
      name: "Docs for Stripe, in a new tab",
    });
    expect(docs.getAttribute("href")).toBe("https://docs.stripe.com/mcp");
    expect(docs.getAttribute("target")).toBe("_blank");
    // Beside the button, not in it: it does not choose the service.
    expect(docs.closest("button")).toBeNull();
  });

  it("keeps the search and filters in the address, and says how many it found", async () => {
    const { user, router } = await show();
    await user.type(screen.getByLabelText("Search"), "incidents");
    await chooseOption(user, screen.getByLabelText("Category"), "monitoring");
    await chooseOption(user, screen.getByLabelText("Type"), "oauth_app");
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        q: "incidents",
        category: "monitoring",
        type: "oauth_app",
      });
    });
    expect(docsLinks()).toHaveLength(1);
    expect(service("PagerDuty")).not.toBeNull();
    expect(screen.getByText("1 service found.")).toBeDefined();
  });

  it("opens as its address says, and ignores what it does not know", async () => {
    await show(undefined, "?q=slack&category=communication&type=bogus");
    expect(screen.getByLabelText("Search")).toHaveProperty("value", "slack");
    expect(screen.getByLabelText("Type")).toHaveProperty("value", "");
    expect(service("Slack")).not.toBeNull();
    expect(docsLinks()).toHaveLength(1);
  });

  it("still offers another server when nothing matches", async () => {
    const { user } = await show(undefined, "?q=nothing-like-this");
    expect(screen.getByText(/^No service matches/)).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Another server" }));
    expect(
      await screen.findByRole("dialog", { name: "Add another server" }),
    ).toBeDefined();
  });

  it("marks what is added, links to it, and offers it again", async () => {
    const office = createFakeMcpOffice();
    const first = office.addServer("Slack", { service: "slack" });
    office.addServer("Work chat", { service: "slack" });
    const { user, router } = await show(office, "?q=slack");
    const again = await screen.findByRole("link", {
      name: "Added as Work chat",
    });
    expect(again).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Slack" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Slack" });
    expect(within(dialog).getByLabelText("Name")).toHaveProperty(
      "value",
      "Slack 2",
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("link", { name: /^Added: open Slack/ }));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ server: first });
    });
  });

  it("fills in the address from a region, and refuses one that leaves the service (pen-test)", async () => {
    const { user, fetched } = await show(undefined, "?q=cloud");
    await user.clear(screen.getByLabelText("Search"));
    await user.click(screen.getByRole("button", { name: "Datadog" }));
    const datadog = await screen.findByRole("dialog", { name: "Add Datadog" });
    await chooseOption(user, within(datadog).getByLabelText("Region"), "EU1");
    expect(
      within(datadog).getByText("https://mcp.datadoghq.eu/v1/mcp"),
    ).toBeDefined();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "n8n Cloud" }));
    const n8n = await screen.findByRole("dialog", { name: "Add n8n Cloud" });
    await user.type(within(n8n).getByLabelText("Instance"), "evil.example/x");
    await user.click(
      within(n8n).getByRole("button", { name: "Add and sign in" }),
    );
    expect(within(n8n).getByRole("alert").textContent).toContain(
      "Instance is only the part described",
    );
    expect(fetched.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
      false,
    );
  });

  it("links to the documentation on an added server's panel, and only a catalogue one's", async () => {
    const office = createFakeMcpOffice();
    office.addServer("Work chat", { service: "slack" });
    office.addServer("Wiki");
    const { user, router } = await show(office, "?q=slack");
    await user.click(
      await screen.findByRole("link", { name: "Added as Work chat" }),
    );
    const settings = async () => {
      await user.click(await screen.findByRole("tab", { name: "Settings" }));
      return screen.findByRole("form", { name: /'s settings$/ });
    };
    expect(
      within(await settings())
        .getByRole("link", { name: "Docs for Slack, in a new tab" })
        .getAttribute("href"),
    ).toBe("https://docs.slack.dev/ai/slack-mcp-server/");
    const wiki = office.servers.find(({ server }) => server.name === "Wiki");
    await router.navigate({
      to: "/mcp-servers",
      search: { server: wiki?.server.id },
    });
    await screen.findByRole("heading", { name: "Wiki" });
    expect(
      within(await settings()).queryByRole("link", { name: /^Docs for/ }),
    ).toBeNull();
  });

  it("says Tried only on those the Owner has tried", async () => {
    await show();
    expect(screen.queryAllByText("Tried")).toHaveLength(
      mcpCatalogue.filter(({ tried }) => tried !== undefined).length,
    );
  });

  it("needs nothing filled in for a service with no sign-in", async () => {
    const { user } = await show();
    await user.click(screen.getByRole("button", { name: "DeepWiki" }));
    const dialog = await screen.findByRole("dialog", { name: "Add DeepWiki" });
    expect(within(dialog).queryByLabelText("Token")).toBeNull();
    expect(within(dialog).queryByLabelText("Client ID")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Add" })).toBeDefined();
    expect(dialog.textContent).toContain("last checked 26 December 2026");
  });
});
