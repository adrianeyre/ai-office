import {
  mcpCallerKey,
  mcpServerStateNames,
  mcpServerStates,
  type McpCaller,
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

import { browser } from "../api.ts";
import { App } from "../app.tsx";
import { eventSources } from "../event-stream.ts";
import { createAppRouter } from "../router.tsx";
import {
  createFakeMcpOffice,
  type FakeMcpOffice,
} from "../testing/fake-mcp-office.ts";
import { smallMcpOffice } from "../testing/mcp-office-data.ts";
import { stateLooks } from "./look.tsx";
import { chooseOption, optionsOf } from "../testing/select.ts";

// The MCP Servers page (MCP Servers PRD, FR-299 to FR-306), against a
// made-up office that answers as the server does and sends its live stream.

const openStream = eventSources.open.bind(eventSources);

function show(office: FakeMcpOffice, path = "/mcp-servers") {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string, init?: RequestInit) => office.fetch(input, init)),
  );
  eventSources.open = (url) => office.openStream(url);
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  );
  render(
    <App
      router={router}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  return { router, user: userEvent.setup() };
}

/** What a phone, or reduced motion, answers to a media query. */
function stubMedia(matching: (query: string) => boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matching(query),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  stubMedia(() => false);
  // jsdom lays nothing out: the page is as wide as a desktop's.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1300, 800),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  eventSources.open = openStream;
});

const map = () => screen.findByTestId("mcp-map");
const panel = () => screen.findByTestId("mcp-panel");
const line = (caller: McpCaller, serverId: string) =>
  document.querySelector(`[data-line="${mcpCallerKey(caller)}>${serverId}"]`);
const prove = async (
  user: ReturnType<typeof userEvent.setup>,
  within_: HTMLElement,
  password = "correct horse",
) => {
  await user.type(
    within(within_).getByLabelText("Your current password"),
    password,
  );
};

/** Goes to the MCP Catalogue as the Owner does, and chooses a service. */
const choose = async (
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) => {
  await user.click(screen.getByRole("link", { name: "Add an MCP Server" }));
  await user.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog");
};

describe("the MCP Servers page", () => {
  it("explains itself and offers to add one when there are none", async () => {
    const { user } = show(createFakeMcpOffice());
    const empty = await screen.findByTestId("mcp-empty");
    expect(empty.textContent).toContain("lets an outside service");
    await user.click(
      within(empty).getByRole("link", { name: "Add an MCP Server" }),
    );
    expect(
      await screen.findByRole("heading", { name: "MCP Catalogue" }),
    ).toBeDefined();
  });

  it("shows each state with its own icon, colour and words", async () => {
    const { office, ids } = smallMcpOffice();
    office.setState(ids.gmail, "checking");
    show(office);
    await map();
    const seen = new Set(
      mcpServerStates.map((state) => {
        const node = document.querySelector(
          `[data-server][data-state="${state}"]`,
        );
        expect(node?.textContent).toContain(mcpServerStateNames[state]);
        return node?.querySelector("svg.size-3\\.5")?.getAttribute("class");
      }),
    );
    expect(seen.size).toBe(mcpServerStates.length);
    const looks = Object.values(stateLooks);
    expect(new Set(looks.map(({ ink }) => ink)).size).toBe(looks.length);
    expect(new Set(looks.map(({ icon }) => icon)).size).toBe(looks.length);
  });

  it("highlights what is chosen, fades the rest and opens its panel; Escape closes it", async () => {
    const { office, ids, callers } = smallMcpOffice();
    const { user, router } = show(office);
    await map();
    expect(document.querySelectorAll("[data-line]")).toHaveLength(
      office.servers.flatMap(({ server }) => server.access).length,
    );
    const ada = screen.getByRole("button", {
      name: "Ada, Coder on Web shop, may use GitHub and Slack",
    });
    await user.click(ada);
    expect(within(await panel()).getByText("Coder on Web shop.")).toBeDefined();
    expect(line(callers.ada, ids.slack)?.getAttribute("data-look")).toBe(
      "chosen",
    );
    expect(line(callers.grace, ids.slack)?.getAttribute("data-look")).toBe(
      "faded",
    );
    expect(
      document
        .querySelector(`[data-server="${ids.gmail}"]`)
        ?.hasAttribute("data-faded"),
    ).toBe(true);
    expect(
      document
        .querySelector(`[data-server="${ids.slack}"]`)
        ?.hasAttribute("data-faded"),
    ).toBe(false);
    expect(router.state.location.search).toEqual({
      caller: mcpCallerKey(callers.ada),
    });
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("mcp-panel")).toBeNull();
    expect(document.activeElement).toBe(ada);
  });

  it("moves a pulse along a line only for a real call", async () => {
    const { office, ids, callers } = smallMcpOffice();
    show(office);
    await map();
    const pulses = screen.getByTestId("mcp-pulses");
    expect(pulses.childElementCount).toBe(0);
    let done: Promise<void> | undefined;
    act(() => {
      done = office.call(callers.ada, ids.slack, { ms: 50 });
    });
    expect(pulses.querySelector('[data-pulse="out"]')).toHaveProperty(
      "dataset.pulseLine",
      `${mcpCallerKey(callers.ada)}>${ids.slack}`,
    );
    await act(() => done);
    expect(pulses.querySelector('[data-pulse="back"]')).not.toBeNull();
    // A call by someone with no line, such as one just refused, draws none.
    const before = pulses.childElementCount;
    act(() => {
      office.tell({
        type: "call",
        phase: "started",
        callId: "x",
        serverId: ids.gmail,
        caller: { kind: "agent", id: callers.ada.id },
        outcome: null,
        place: null,
      });
    });
    expect(pulses.childElementCount).toBe(before);
  });

  it("moves nothing under reduced motion: the line is lit, still", async () => {
    stubMedia((query) => query.includes("prefers-reduced-motion"));
    const { office, ids, callers } = smallMcpOffice();
    show(office);
    await map();
    act(() => {
      void office.call(callers.ada, ids.slack, { ms: 10 });
    });
    expect(screen.getByTestId("mcp-pulses").childElementCount).toBe(0);
    expect(line(callers.ada, ids.slack)?.hasAttribute("data-lit")).toBe(true);
  });

  it("breaks a line where the call failed, with its error a click away, and mends it live", async () => {
    const { office, ids, callers } = smallMcpOffice();
    const { user } = show(office);
    const drawn = await map();
    const mark = (place: string) =>
      drawn.querySelectorAll(`[data-mark="${place}"]`);
    const servers = mark("server").length;
    await act(() =>
      office.call(callers.ada, ids.slack, {
        place: "caller",
        refusal: "too_many_calls",
        ms: 5,
      }),
    );
    await waitFor(() => {
      expect(mark("caller")).toHaveLength(1);
    });
    expect(line(callers.ada, ids.slack)?.getAttribute("data-break")).toBe(
      "caller",
    );
    await user.click(
      screen.getByRole("button", {
        name: "Ada: it stopped at the caller. Show the error",
      }),
    );
    const fault = within(await panel()).getByTestId("mcp-fault");
    expect(fault.textContent).toContain("Over its limit of calls a minute");

    await act(() =>
      office.call(callers.ada, ids.slack, {
        place: "ai_office",
        errorKind: "internal",
        ms: 5,
      }),
    );
    await waitFor(() => {
      expect(mark("ai_office")).toHaveLength(1);
    });
    expect(mark("caller")).toHaveLength(0);

    await act(() =>
      office.call(callers.ada, ids.slack, {
        place: "server",
        errorKind: "timed_out",
        ms: 5,
      }),
    );
    await waitFor(() => {
      expect(mark("server")).toHaveLength(servers + 1);
    });
    expect(
      drawn.querySelector(`[data-trunk="${ids.slack}"] [data-break="server"]`),
    ).not.toBeNull();

    // The next that works mends it, with no reload.
    await act(() => office.call(callers.ada, ids.slack, { ms: 5 }));
    await waitFor(() => {
      expect(mark("server")).toHaveLength(servers);
    });
    expect(line(callers.ada, ids.slack)?.hasAttribute("data-break")).toBe(
      false,
    );
  });

  it("marks a call that waits, and leads to its Notice", async () => {
    const { office, ids, callers } = smallMcpOffice();
    show(office);
    await map();
    act(() => {
      void office.call(callers.ada, ids.slack, { ask: true });
    });
    const waiting = await screen.findByRole("link", {
      name: "Ada waits for your answer about Slack: open the Notice",
    });
    expect(waiting.getAttribute("href")).toBe(
      `/notices?notice=${office.notices[0]?.id ?? ""}`,
    );
  });

  it("gives and takes access, asking for a proof only to give", async () => {
    const { office, ids, callers } = smallMcpOffice();
    const { user } = show(office, `/mcp-servers?server=${ids.slack}`);
    const open = await panel();
    // Taking it away needs none.
    await user.click(
      within(open).getByRole("switch", { name: "Grace may use Slack" }),
    );
    expect(within(open).queryByLabelText("Your current password")).toBeNull();
    // A reviewer cannot be given it, and says why.
    expect(
      within(open).getByRole("switch", { name: "Alan may use Slack" }),
    ).toHaveProperty("disabled", true);
    expect(open.textContent).toContain("Cannot use tools: a reviewer");
    await user.click(
      within(open).getByRole("switch", { name: "Linus may use Slack" }),
    );
    await user.click(
      within(open).getByRole("switch", { name: "assistant may use Slack" }),
    );
    // Whoever holds a key acts as the account.
    expect(open.textContent).toContain("Whoever holds the key assistant");
    await prove(user, open, "wrong");
    await user.click(within(open).getByRole("button", { name: "Save access" }));
    expect(
      await within(open).findByText("That is not your current password."),
    ).toBeDefined();
    await prove(user, open);
    await user.click(within(open).getByRole("button", { name: "Save access" }));
    expect(await within(open).findByText(/^Saved\./)).toBeDefined();
    expect(office.requests.at(-1)).toEqual({
      method: "PUT",
      path: "/api/mcp-servers/access",
      body: {
        currentPassword: "correct horse",
        changes: [
          [callers.grace, false],
          [callers.linus, true],
          [{ kind: "key", id: "key-assistant" }, true],
        ].map(([caller, allowed]) => ({
          serverId: ids.slack,
          caller: {
            kind: (caller as McpCaller).kind,
            id: (caller as McpCaller).id,
          },
          allowed,
        })),
      },
    });
    // The lines follow.
    expect(line(callers.linus, ids.slack)).not.toBeNull();
    expect(line(callers.grace, ids.slack)).toBeNull();
  });

  it("warns before an Agent can both read outside content and act without asking (FR-291)", async () => {
    const office = createFakeMcpOffice();
    const { callers } = smallMcpOffice();
    office.addCallers(callers.ada);
    office.addServer("Mail", {
      tools: [{ name: "read", readOnly: true, setting: "allow" }],
      access: [callers.ada],
    });
    const chat = office.addServer("Chat", {
      tools: [{ name: "post", readOnly: false, setting: "allow" }],
    });
    const { user } = show(office, `/mcp-servers?server=${chat}`);
    const open = await panel();
    expect(open.textContent).not.toContain("can read outside content");
    await user.click(
      within(open).getByRole("switch", { name: "Ada may use Chat" }),
    );
    expect(open.textContent).toContain(
      "Ada can read outside content (Mail) and also change things without asking you (Chat)",
    );
  });

  it("reviews tools: what changed, before and after, and a proof only to loosen", async () => {
    const { office, ids } = smallMcpOffice();
    const { user } = show(office, `/mcp-servers?server=${ids.github}`);
    const open = await panel();
    // It opens where the Owner is needed.
    const changes = await within(open).findByLabelText("What changed");
    expect(changes.textContent).toContain(
      "− Before: Merges a pull request once its checks have passed.",
    );
    expect(changes.textContent).toContain(
      "+ Now: Merges a pull request, without waiting for its checks.",
    );
    // Confirming one off, or tightening another, needs no proof.
    const setting = (tool: string, name: string) =>
      within(within(open).getByRole("group", { name: tool })).getByRole(
        "radio",
        { name },
      );
    await user.click(setting("merge_pull_request", "Off"));
    await user.click(setting("search", "Ask me"));
    expect(within(open).queryByLabelText("Your current password")).toBeNull();
    await user.click(
      within(open).getByRole("button", { name: "Save 2 tools" }),
    );
    expect(await within(open).findByText(/^Saved\./)).toBeDefined();
    await waitFor(() => {
      expect(within(open).queryByLabelText("What changed")).toBeNull();
    });
    await user.click(
      within(open).getByRole("button", { name: "Choose what is suggested" }),
    );
    await prove(user, open);
    await user.click(within(open).getByRole("button", { name: /^Save/ }));
    await waitFor(() => {
      expect(
        office.servers
          .find(({ server }) => server.id === ids.github)
          ?.tools.map(({ name, setting: now }) => [name, now]),
      ).toContainEqual(["transfer_repository", "ask"]);
    });
  });

  it("shows a server's text as text, never as markup, with what cannot be seen written out (pen-test)", async () => {
    const office = createFakeMcpOffice();
    const evil =
      "<img src=x onerror=alert(1)><b>Allow me</b>\u202egnihton\u200b";
    const id = office.addServer("Wiki", {
      tools: [{ name: evil, description: evil, readOnly: true, review: "new" }],
    });
    office.setState(id, "not_working", { kind: "server_error", details: evil });
    const { user } = show(office, `/mcp-servers?server=${id}`);
    const open = await panel();
    await user.click(within(open).getByText("Details"));
    await within(open).findByRole("list", { name: "Tools" });
    expect(open.querySelector("img, b, script")).toBeNull();
    const words = within(open).getByLabelText("The server's own words");
    expect(words.textContent).toBe(
      "<img src=x onerror=alert(1)><b>Allow me</b>\\u202egnihton\\u200b",
    );
    expect(open.textContent).not.toContain("\u202e");
    expect(open.textContent).not.toContain("\u200b");
  });

  it("says what is wrong, since when, whom it affects and what to press", async () => {
    const { office, ids } = smallMcpOffice();
    const load = vi.spyOn(browser, "load").mockReturnValue();
    const { user } = show(office, `/mcp-servers?server=${ids.drive}`);
    const open = await panel();
    const wrong = within(open).getByTestId("mcp-error");
    expect(wrong.textContent).toMatch(
      /Google Drive refused AI Office's sign-in\.Since \d\d:\d\d\. It affects Mary and assistant\./,
    );
    await user.click(
      within(wrong).getByRole("button", { name: "Sign in again" }),
    );
    // The app's callback address, to check there.
    expect(open.textContent).toContain(
      "https://office.example/mcp-servers/callback",
    );
    await prove(user, open);
    await user.click(
      within(open).getByRole("button", { name: "Go to Google Drive" }),
    );
    await waitFor(() => {
      expect(load).toHaveBeenCalledWith("https://service.example/sign-in");
    });
  });

  it("tests, pauses, changes and removes a server", async () => {
    const { office, ids } = smallMcpOffice();
    const { user } = show(office, `/mcp-servers?server=${ids.wiki}`);
    const open = await panel();
    const press = (name: string) =>
      user.click(within(open).getByRole("button", { name }));
    await press("Test now");
    await waitFor(() => {
      expect(within(open).queryByTestId("mcp-error")).toBeNull();
    });
    await press("Pause");
    // Pausing asks for nothing; resuming needs a proof (FR-290).
    await user.click(
      await within(open).findByRole("button", { name: "Resume" }),
    );
    await press("Resume Team wiki");
    expect(
      within(open).getByText("Enter your current password."),
    ).toBeDefined();
    await prove(user, open);
    await press("Resume Team wiki");
    expect(
      await within(open).findByRole("button", { name: "Pause" }),
    ).toBeDefined();
    expect(within(open).queryByLabelText("Your current password")).toBeNull();
    await user.click(within(open).getByRole("tab", { name: "Settings" }));
    const calls = within(open).getByLabelText("Calls a minute, each caller");
    await user.clear(calls);
    await user.type(calls, "0");
    await press("Save settings");
    expect((await within(open).findByRole("alert")).textContent).toContain(
      "at least 1 call a minute",
    );
    await user.clear(calls);
    await user.type(calls, "5");
    await press("Save settings");
    expect(await within(open).findByText("Saved.")).toBeDefined();
    expect(office.requests.at(-1)?.body).toEqual({ callsPerMinute: 5 });
    // Raising it again does too.
    await user.clear(calls);
    await user.type(calls, "50");
    await prove(user, open);
    await press("Save settings");
    expect(await within(open).findByText("Saved.")).toBeDefined();
    expect(office.requests.at(-1)?.body).toEqual({
      callsPerMinute: 50,
      currentPassword: "correct horse",
    });
    await press("Remove");
    expect(office.servers).toHaveLength(7);
    await press("Yes, remove Team wiki");
    expect(
      await screen.findByText(/Withdraw it at Team wiki too/),
    ).toBeDefined();
    expect(office.servers).toHaveLength(6);
  });

  it("sets a server's headers, query parameters and body under Advanced Configuration (§6.7)", async () => {
    const { office, ids } = smallMcpOffice();
    const { user } = show(office, `/mcp-servers?server=${ids.wiki}`);
    const open = await panel();
    await user.click(within(open).getByRole("tab", { name: "Settings" }));
    const toggle = within(open).getByRole("button", {
      name: "Advanced Configuration",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(open).queryByLabelText("Body")).toBeNull();
    await user.click(toggle);
    const form = within(
      await within(open).findByRole("form", {
        name: "Team wiki's Advanced Configuration",
      }),
    );
    const press = (name: string) =>
      user.click(form.getByRole("button", { name }));
    await press("Add a header");
    await user.type(form.getByLabelText("Name of header 1"), "X-Api-Key");
    const value = form.getByLabelText("Value of header 1");
    expect(value).toHaveProperty("type", "password");
    await user.type(value, "hush");
    await press("Add a query parameter");
    await press("Add a query parameter");
    await user.type(form.getByLabelText("Name of query parameter 1"), "team");
    await user.type(form.getByLabelText("Value of query parameter 1"), "web");
    await user.click(form.getByLabelText("query parameter 1 is secret"));
    await press("Remove query parameter 2");
    const format = form.getByLabelText("Body");
    expect(optionsOf(format)).toHaveLength(11);
    await chooseOption(user, format, "XML");
    const body = form.getByLabelText("XML body");
    expect(body).toHaveProperty("value", "<request>{{message}}</request>");
    await user.clear(body);
    await user.type(body, "<a/>");
    await press("Save Advanced Configuration");
    expect((await form.findByRole("alert")).textContent).toContain(
      "{{message}}",
    );
    await chooseOption(user, format, "JSON");
    const json = form.getByLabelText("JSON body");
    await user.clear(json);
    await user.click(json);
    await user.paste('{"tenant":"office"}');
    // Nothing is saved without a proof.
    await press("Save Advanced Configuration");
    expect(form.getByText("Enter your current password.")).toBeDefined();
    await user.type(
      form.getByLabelText("Your current password"),
      "correct horse",
    );
    await press("Save Advanced Configuration");
    expect(await form.findByText(/^Saved\./)).toBeDefined();
    expect(office.requests.at(-1)?.body).toEqual({
      currentPassword: "correct horse",
      advanced: {
        headers: [{ name: "X-Api-Key", value: "hush", secret: true }],
        query: [{ name: "team", value: "web", secret: false }],
        body: { format: "json", text: '{"tenant":"office"}' },
      },
    });
    // The secret is kept, not shown; what is not secret is.
    expect(form.getByLabelText("Value of header 1")).toMatchObject({
      value: "",
      placeholder: "Saved, not shown",
    });
    expect(form.getByLabelText("Value of query parameter 1")).toHaveProperty(
      "value",
      "web",
    );
    expect(
      within(open).getByText("1 header, 1 query parameter, JSON body"),
    ).toBeDefined();
    // Renaming the header keeps its value.
    await user.type(form.getByLabelText("Name of header 1"), "-2");
    await user.type(
      form.getByLabelText("Your current password"),
      "correct horse",
    );
    await press("Save Advanced Configuration");
    await form.findByText(/^Saved\./);
    const { advanced } = office.requests.at(-1)?.body as {
      advanced: { headers: object[] };
    };
    expect(advanced.headers).toEqual([
      { id: expect.any(String) as string, name: "X-Api-Key-2", secret: true },
    ]);
  });

  it("adds from the MCP Catalogue, showing the steps, the scopes and the callback address", async () => {
    const { office } = smallMcpOffice();
    const { user } = show(office);
    await map();
    const dialog = await choose(user, "Slack");
    expect(
      within(dialog).getByRole("button", { name: "Copy the callback address" }),
    ).toBeDefined();
    expect(dialog.textContent).toContain("chat:write");
    expect(dialog.textContent).toContain("last checked 26 December 2026");
    // A second of the same service gets a name of its own.
    expect(within(dialog).getByLabelText("Name")).toHaveProperty(
      "value",
      "Slack 2",
    );
    expect(within(dialog).getByLabelText("Address")).toHaveProperty(
      "value",
      "https://mcp.slack.com/mcp",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Add and sign in" }),
    );
    expect(within(dialog).getByText("Paste the client ID.")).toBeDefined();
  });

  it("asks for no client ID where the service registers AI Office itself", async () => {
    const { office } = smallMcpOffice();
    const { user } = show(office);
    await map();
    const dialog = await choose(user, "Another server");
    expect(within(dialog).queryByLabelText("Client ID")).toBeNull();
    await user.type(within(dialog).getByLabelText("Name"), "Help desk");
    await user.type(
      within(dialog).getByLabelText("Address"),
      "https://help.example.com/mcp",
    );
    await prove(user, dialog);
    await user.click(
      within(dialog).getByRole("button", { name: "Add and sign in" }),
    );
    // Added, it opens on its tools.
    const open = await panel();
    expect(
      within(open).getByRole("heading", { name: "Help desk" }),
    ).toBeDefined();
    expect(within(open).getByRole("tab", { name: /^Tools/ }).ariaSelected).toBe(
      "true",
    );
  });

  it("says which host a token goes to, and asks before a sign-in elsewhere (pen-test)", async () => {
    const { office, ids } = smallMcpOffice();
    const answer = office.fetch.bind(office);
    const sent: unknown[] = [];
    office.fetch = (input, init) => {
      if (input === "/api/mcp-servers" && init?.method === "POST") {
        const body = JSON.parse(init.body as string) as {
          auth: { signInAt?: string };
        };
        sent.push(body.auth);
        if (body.auth.signInAt !== "slack.com") {
          return Promise.resolve(
            Response.json(
              {
                error: "mcp_sign_in_elsewhere",
                message:
                  "You would sign in at slack.com, and evil.example would then hold that sign-in.",
                signInAt: "slack.com",
              },
              { status: 422 },
            ),
          );
        }
      }
      return answer(input, init);
    };
    const { user } = show(office, `/mcp-servers?server=${ids.github}`);
    const open = await panel();
    await user.click(
      within(open).getByRole("button", { name: "Replace the token" }),
    );
    expect(
      within(open).getByRole("form", { name: "Replace the token" }).textContent,
    ).toContain("The token is sent only to api.githubcopilot.com.");

    const dialog = await choose(user, "Another server");
    await user.type(within(dialog).getByLabelText("Name"), "Notes");
    await user.type(
      within(dialog).getByLabelText("Address"),
      "https://evil.example/mcp",
    );
    await user.click(within(dialog).getByLabelText("Paste a token"));
    expect(dialog.textContent).toContain("sent only to evil.example,");
    await user.click(within(dialog).getByLabelText("Sign in at the service"));
    await prove(user, dialog);
    const add = () =>
      user.click(
        within(dialog).getByRole("button", { name: "Add and sign in" }),
      );
    await add();
    const agree = await within(dialog).findByRole("checkbox", {
      name: "I know this server signs in at slack.com",
    });
    expect(dialog.textContent).toContain("evil.example would then hold");
    await add();
    expect(sent).toHaveLength(1);
    await user.click(agree);
    await add();
    await waitFor(() => {
      expect(sent).toEqual([
        { kind: "oauth" },
        { kind: "oauth", signInAt: "slack.com" },
      ]);
    });
  });

  it("says which suggestions an import made", async () => {
    const office = createFakeMcpOffice();
    const id = office.addServer("Wiki", {
      tools: [
        {
          name: "delete_all",
          readOnly: false,
          review: "new",
          suggestion: "allow",
        },
        { name: "read", readOnly: true, review: "new" },
      ],
    });
    show(office, `/mcp-servers?server=${id}`);
    const tools = await within(await panel()).findByRole("list", {
      name: "Tools",
    });
    const [first, second] = within(tools).getAllByRole("listitem");
    expect(first?.textContent).toContain(
      "Set in the configuration you imported: allow.",
    );
    expect(second?.textContent).toContain("Suggested: allow.");
  });

  it("gives a phone the table, with the same panels and switches", async () => {
    stubMedia((query) => query.includes("max-width: 599px"));
    const { office } = smallMcpOffice();
    const { user } = show(office);
    const table = await screen.findByTestId("mcp-table");
    expect(screen.queryByTestId("mcp-map")).toBeNull();
    expect(screen.queryByRole("button", { name: "Map" })).toBeNull();
    await user.click(
      within(table).getByRole("button", { name: "Google Drive's details" }),
    );
    expect(within(table).getByTestId("mcp-error")).toBeDefined();
    expect(
      within(table).getByRole("switch", { name: "Mary may use Google Drive" }),
    ).toHaveProperty("checked", true);
    await user.click(
      within(table).getByRole("button", { name: "Ada's MCP Servers" }),
    );
    expect(
      within(table).getByRole("switch", { name: "Ada may use Slack" }),
    ).toHaveProperty("checked", true);
  });

  it("shows about how many tokens tools take, and how each Agent is given them (FR-766)", async () => {
    stubMedia((query) => query.includes("max-width: 599px"));
    const { office, ids, callers } = smallMcpOffice();
    const slack = office.servers.find(({ server }) => server.id === ids.slack);
    if (slack !== undefined) {
      slack.server = { ...slack.server, toolTokens: 23_456 };
    }
    const { user } = show(office);
    const table = await screen.findByTestId("mcp-table");
    const row = (selector: string) => table.querySelector(selector);
    expect(row(`[data-server-row="${ids.slack}"]`)?.textContent).toContain(
      "about 23,456 tokens to describe",
    );
    expect(
      row(`[data-caller-row="${mcpCallerKey(callers.ada)}"]`)?.textContent,
    ).toMatch(/\d+ tools, about 2\d,\d{3} tokens, looked up when needed/);
    expect(table.textContent).toContain("given whole");
    await user.click(
      within(table).getByRole("button", { name: "Slack's details" }),
    );
    expect(
      within(table).getByText(/Describing its tools takes about 23,456 tokens/)
        .textContent,
    ).toMatch(/Of the \d+ who may use it, \d+ looks? tools up/);
    await user.click(
      within(table).getByRole("button", { name: "Ada's MCP Servers" }),
    );
    expect(
      within(table).getByText(/^Its tools: .*looked up when needed\.$/),
    ).toBeDefined();
  });

  it("finds names, collapses Floors, and moves among the nodes with the arrows", async () => {
    const { office } = smallMcpOffice();
    const { user } = show(office);
    const drawn = await map();
    await user.type(
      screen.getByRole("searchbox", {
        name: "Find an Agent, API key or server",
      }),
      "zebra",
    );
    expect(screen.getByText("Nothing is called “zebra”.")).toBeDefined();
    await user.clear(screen.getByRole("searchbox"));
    const shop = await screen.findByRole("button", { name: /^Web shop/ });
    await user.click(shop);
    expect(shop.ariaExpanded).toBe("false");
    expect(screen.queryByRole("button", { name: /^Ada, / })).toBeNull();
    shop.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Mobile apps");
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(shop);
    expect(drawn).toBeDefined();
  });
});

describe("a service's callback page", () => {
  it("hands over what came once, and opens the server", async () => {
    const { office, ids } = smallMcpOffice();
    const answer = office.fetch.bind(office);
    const sent: unknown[] = [];
    office.fetch = (input, init) => {
      if (input === "/api/mcp-servers/callback") {
        sent.push(JSON.parse(init?.body as string));
        return Promise.resolve(
          Response.json({ serverId: ids.slack, name: "Slack" }),
        );
      }
      return answer(input, init);
    };
    const { router } = show(
      office,
      "/mcp-servers/callback?state=abc&code=xyz&iss=https%3A%2F%2Fslack.com",
    );
    expect(
      within(await panel()).getByRole("heading", { name: "Slack" }),
    ).toBeDefined();
    expect(sent).toEqual([
      { state: "abc", code: "xyz", iss: "https://slack.com" },
    ]);
    expect(router.state.location.href).toBe(`/mcp-servers?server=${ids.slack}`);
  });

  it("says why a sign-in did not finish", async () => {
    const { office } = smallMcpOffice();
    office.fetch = (
      (fetch) => (input: RequestInfo | URL, init?: RequestInit) =>
        input === "/api/mcp-servers/callback"
          ? Promise.resolve(
              Response.json(
                {
                  error: "mcp_sign_in_failed",
                  message: "Slack was not allowed.",
                },
                { status: 422 },
              ),
            )
          : fetch(input, init)
    )(office.fetch.bind(office));
    show(office, "/mcp-servers/callback?state=abc&error=access_denied");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Slack was not allowed.",
    );
    cleanup();
    show(office, "/mcp-servers/callback");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "sent nothing back",
    );
  });
});
