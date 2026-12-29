import {
  agentListSchema,
  mcpCatalogue,
  mcpPath,
  requestMcpAccessTool,
} from "@ai-office/shared";
import { startFakeMcpServer, type FakeMcpServer } from "@ai-office/mcp-testing";
import { standardClient } from "@ai-office/mcp-testing/standard";
import type { Locator, Page } from "@playwright/test";

import { expectAccessible } from "../support/accessibility.ts";
import {
  expect,
  ownerPassword,
  signIn,
  test,
  type Office,
} from "../support/office.ts";
import { chooseOption } from "../support/select.ts";

// MCP Servers (MCP Servers PRD, §5 and §7), in a real browser against the
// built app and Postgres, with a fake MCP server here. There is no Docker,
// so an Agent's calls are made by a standard MCP client with exactly what
// its sandbox, or its Manager chat's session, is given: the Gateway Key it
// holds already, and the Gateway's MCP address.

const token = "xoxp-e2e-mcp-4f9a1c7be2d04";

let service: FakeMcpServer | undefined;
/** Starts the fake service, stopped again when the test ends. */
const start = async (
  options: Parameters<typeof startFakeMcpServer>[0],
): Promise<FakeMcpServer> => (service = await startFakeMcpServer(options));
test.afterEach(async () => {
  await service?.close();
  service = undefined;
});

const panel = (page: Page) => page.getByTestId("mcp-panel");
const prove = (within: Locator) =>
  within.getByLabel("Your current password").fill(ownerPassword);

/** The web-shop Floor, its team and a docs Agent, by Role. */
async function addFloor(office: Office, page: Page) {
  office.github.installRepository("adrianeyre/web-shop");
  await office.setUp();
  await signIn(page);
  await page.getByRole("link", { name: "Floor Settings" }).click();
  await page
    .getByRole("button", { name: "Add adrianeyre/web-shop as a Floor" })
    .click();
  await expect(page.getByText("Already a Floor")).toBeVisible();
  const session = (await (await page.request.get("/api/session")).json()) as {
    csrfToken: string;
  };
  const added = await page.request.post("/api/floors/web-shop/agents", {
    headers: { "x-csrf-token": session.csrfToken, origin: office.baseURL },
    data: { role: "docs" },
  });
  expect(added.status(), await added.text()).toBeLessThan(300);
  const { agents } = agentListSchema.parse(
    await (await page.request.get("/api/floors/web-shop/agents")).json(),
  );
  return (role: string) => {
    const agent = agents.find((each) => each.role === role);
    if (agent === undefined) {
      throw new Error(`The Floor has no ${role}.`);
    }
    return agent;
  };
}

/** Adds the service by its address on the page, as the Owner does. */
async function addServer(
  page: Page,
  name: string,
  url: string,
  auth: "Paste a token" | "Sign in at the service" | "No sign-in",
) {
  await page.goto("/mcp-servers");
  await page.getByRole("link", { name: "Add an MCP Server" }).first().click();
  await page.getByRole("button", { name: "Another server" }).click();
  const dialog = page.getByRole("dialog", { name: "Add another server" });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Address").fill(url);
  await dialog.getByRole("radio", { name: auth }).check();
  if (auth === "Paste a token") {
    await dialog.getByLabel("Token", { exact: true }).fill(token);
  }
  await prove(dialog);
  await dialog.getByRole("button", { name: /^Add/ }).click();
}

/** Turns the tools on as AI Office suggests. */
async function confirmTools(page: Page) {
  const open = panel(page);
  await open.getByRole("button", { name: "Choose what is suggested" }).click();
  await prove(open);
  await open.getByRole("button", { name: /^Save \d+ tools?$/ }).click();
  await expect(open.getByText(/^Saved\./)).toBeVisible();
}

/** Gives callers access on the open server's panel. */
async function allow(page: Page, server: string, names: readonly string[]) {
  const open = panel(page);
  await open.getByRole("tab", { name: /^Access/ }).click();
  for (const name of names) {
    // The input is behind the switch it draws.
    await open
      .getByRole("switch", { name: `${name} may use ${server}` })
      .check({ force: true });
  }
  await prove(open);
  await open.getByRole("button", { name: "Save access" }).click();
  await expect(open.getByText(/^Saved\./)).toBeVisible();
}

test("Agents and a Manager's chat use an allowed server, seen live, asked about, and broken and mended on the map", async ({
  office,
  page,
}) => {
  test.setTimeout(120_000);
  const fake = await start({ token });
  const of = await addFloor(office, page);
  const callers = [of("coder"), of("qa"), of("docs"), of("manager")];
  const reviewer = of("reviewer");

  await addServer(page, "Slack", fake.url, "Paste a token");
  await expect(panel(page)).toBeVisible();
  // Nobody may use it yet: those able to use tools may ask, and no more.
  await expect(page.locator("[data-line]")).toHaveCount(0);
  for (const { id } of callers) {
    expect((await office.agentGatewayAccess(id)).mcp).toBe("ask");
  }
  expect((await office.agentGatewayAccess(reviewer.id)).mcp).toBeNull();
  await confirmTools(page);
  await expect(
    panel(page).getByRole("group", { name: "send_message" }),
  ).toHaveCount(1);
  await allow(
    page,
    "Slack",
    callers.map(({ name }) => name),
  );
  await expect(
    panel(page).getByRole("switch", { name: `${reviewer.name} may use Slack` }),
  ).toBeDisabled();
  // Every access given is a line, and nothing else is.
  await expect(page.locator("[data-line]")).toHaveCount(callers.length);

  const call = async (agentId: string, tool: string, args = {}) => {
    const access = await office.agentGatewayAccess(agentId);
    const client = await standardClient(
      `${office.gatewayURL}${mcpPath}`,
      access.key,
      "modern",
    );
    try {
      return await client.callTool(tool, args);
    } finally {
      await client.close();
    }
  };

  // Each, with what its sandbox or chat session is given, reads a channel,
  // and its line pulses within 2 seconds.
  for (const agent of callers) {
    expect((await office.agentGatewayAccess(agent.id)).mcp).toBe("use");
    const pulse = page.waitForSelector(
      `[data-pulse][data-pulse-line^="agent:${agent.id}>"]`,
      { state: "attached", timeout: 2_000 },
    );
    const answered = await call(agent.id, "slack__read_messages", {
      channel: "builds",
    });
    await pulse;
    expect(answered.isError).toBe(false);
    expect(answered.text).toContain("Ada: the build is green.");
    // Marked as what it is: data from outside (FR-296).
    expect(answered.text).toMatch(/untrusted/i);
  }
  expect(fake.calls).toHaveLength(callers.length);
  // The reviewer is refused, and nothing went to the service.
  await expect(
    call(reviewer.id, "slack__read_messages").then(({ isError }) => {
      if (isError) {
        throw new Error("refused");
      }
    }),
  ).rejects.toThrow();
  expect(fake.calls).toHaveLength(callers.length);
  // The service had its own token from AI Office, and no Gateway Key.
  for (const request of fake.requests) {
    expect(request.headers.authorization).toBe(`Bearer ${token}`);
  }
  expect(office.log()).not.toContain(token);

  // A tool that asks: the Notice shows the exact inputs, and Allow once
  // runs it once.
  const [coder] = callers as [(typeof callers)[number]];
  const text = "Ship it <b>now</b>";
  const asked = call(coder.id, "slack__send_message", {
    channel: "builds",
    text,
  });
  const waits = page.getByRole("link", {
    name: `${coder.name} waits for your answer about Slack: open the Notice`,
  });
  await waits.click();
  const notice = page
    .getByRole("list", { name: "Notices" })
    .getByRole("listitem", {
      name: `${coder.name} wants to use send_message with Slack`,
    });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(text);
  expect(fake.calls).toHaveLength(callers.length);
  await notice.getByRole("button", { name: "Allow once" }).click();
  expect((await asked).text).toContain("Sent.");
  expect(fake.calls.at(-1)).toEqual({
    tool: "send_message",
    args: { channel: "builds", text },
  });
  expect(fake.calls).toHaveLength(callers.length + 1);

  // It stops working: two failed calls break the line at the server, with
  // the error a click away and what it said kept as text.
  await page.goto("/mcp-servers");
  fake.failure = { status: 500, body: "<b>The database is down.</b>" };
  expect((await call(coder.id, "slack__read_messages")).isError).toBe(true);
  expect((await call(coder.id, "slack__read_messages")).isError).toBe(true);
  const node = page.locator('[data-server][data-state="not_working"]');
  await expect(node).toBeVisible();
  await expect(page.locator('[data-mark="server"]')).toHaveCount(1);
  await page.locator('[data-mark="server"]').click();
  const error = panel(page).getByTestId("mcp-error");
  await expect(error).toBeVisible();
  await error.getByText("Details").click();
  await expect(error.getByLabel("The server's own words")).toContainText(
    "The database is down.",
  );
  await expect(error.locator("b")).toHaveCount(0);

  // It works again: the line mends, with no reload.
  fake.failure = undefined;
  await panel(page).getByRole("button", { name: "Test now" }).click();
  await expect(
    page.locator('[data-server][data-state="working"]'),
  ).toBeVisible();
  await expect(page.locator('[data-mark="server"]')).toHaveCount(0);

  // Taken away, the next call is refused.
  await panel(page)
    .getByRole("tab", { name: /^Access/ })
    .click();
  await panel(page)
    .getByRole("switch", { name: `${coder.name} may use Slack` })
    .uncheck({ force: true });
  await panel(page).getByRole("button", { name: "Save access" }).click();
  await expect(panel(page).getByText(/^Saved\./)).toBeVisible();
  await expect(page.locator("[data-line]")).toHaveCount(callers.length - 1);
  const ran = fake.calls.length;
  await call(coder.id, "slack__read_messages").catch(() => undefined);
  expect(fake.calls).toHaveLength(ran);

  // Agents' calls are in the Activity Feed, without what was asked.
  await page.goto("/activity");
  await expect(page.getByText("read_messages").first()).toBeVisible();
  await expect(page.getByText(text)).toHaveCount(0);
});

test("an Agent asks for a server through its Manager, which the Owner accepts, and the server is sent its Advanced Configuration", async ({
  office,
  page,
}) => {
  test.setTimeout(120_000);
  const fake = await start({});
  const of = await addFloor(office, page);
  const [coder, manager] = [of("coder"), of("manager")];
  await addServer(page, "Slack", fake.url, "No sign-in");
  await confirmTools(page);

  const open = panel(page);
  await open.getByRole("tab", { name: "Settings" }).click();
  await open.getByRole("button", { name: "Advanced Configuration" }).click();
  const form = open.getByRole("form", {
    name: "Slack's Advanced Configuration",
  });
  await form.getByRole("button", { name: "Add a header" }).click();
  await form.getByLabel("Name of header 1").fill("X-Api-Key");
  await form.getByLabel("Value of header 1").fill("e2e-advanced-key");
  await form.getByRole("button", { name: "Add a query parameter" }).click();
  await form.getByLabel("Name of query parameter 1").fill("region");
  await form.getByLabel("Value of query parameter 1").fill("eu");
  await form.getByLabel("query parameter 1 is secret").uncheck();
  await chooseOption(form.getByLabel("Body", { exact: true }), "JSON");
  await form.getByLabel("JSON body").fill('{"tenant":"office"}');
  await prove(form);
  await expectAccessible(page, "Advanced Configuration");
  await form.getByRole("button", { name: /^Save/ }).click();
  await expect(form.getByText(/^Saved\./)).toBeVisible();
  await expect(form.getByLabel("Value of header 1")).toHaveValue("");
  const last = fake.requests.at(-1);
  expect(last?.headers["x-api-key"]).toBe("e2e-advanced-key");
  expect(last?.query).toBe("?region=eu");
  expect(JSON.parse(last?.body ?? "")).toMatchObject({ tenant: "office" });

  // The coder may use nothing, so it can only ask.
  const access = await office.agentGatewayAccess(coder.id);
  expect(access.mcp).toBe("ask");
  const client = await standardClient(
    `${office.gatewayURL}${mcpPath}`,
    access.key,
    "modern",
  );
  try {
    expect((await client.listTools()).map(({ name }) => name)).toEqual([
      requestMcpAccessTool,
    ]);
    const answer = await client.callTool(requestMcpAccessTool, {
      server: "Slack",
      reason: "To read what the team said of the build.",
    });
    expect(answer.isError).toBe(false);
  } finally {
    await client.close();
  }
  await page.goto("/notices");
  const notice = page.getByRole("listitem").filter({
    has: page.getByRole("heading", {
      name: `${manager.name} asks: may ${coder.name} use Slack?`,
    }),
  });
  await expect(notice.getByLabel("Why it asks")).toContainText(
    "what the team said",
  );
  await expect(notice.getByRole("button", { name: "Decline" })).toBeVisible();
  await notice.getByRole("button", { name: "Accept" }).click();
  await prove(notice);
  await expectAccessible(page, "accepting a request");
  await notice.getByRole("button", { name: "Confirm" }).click();
  await expect(notice).toHaveCount(0);
  expect((await office.agentGatewayAccess(coder.id)).mcp).toBe("use");
});

test("an app of the Owner's uses a server signed in to with OAuth, with the key that may and no other", async ({
  office,
  page,
}) => {
  const fake = await start({ oauth: { registration: true, page: true } });
  await office.setUp();
  await signIn(page);
  await page.getByRole("link", { name: "API Key Management" }).click();
  const keys: string[] = [];
  for (const name of ["Assistant", "Laptop"]) {
    const make = page.getByRole("form", { name: "Make a Gateway Key" });
    await make.getByLabel("Tool").fill(name);
    await make.getByRole("button", { name: "Make Gateway Key" }).click();
    keys.push(await make.getByLabel(`The key for ${name}`).inputValue());
    await make.getByRole("button", { name: "Done" }).click();
  }

  await addServer(page, "Mail", fake.url, "Sign in at the service");
  // The service asks, and sends the Owner back signed in.
  await page.getByRole("link", { name: "Allow AI Office" }).click();
  await page.waitForURL(/\/mcp-servers\?server=/);
  await confirmTools(page);

  // The switch on the key's own card is the same one.
  await page.goto("/api-keys");
  const card = page.getByRole("region", { name: "Assistant's MCP Servers" });
  await card
    .getByRole("switch", { name: "Assistant may use Mail" })
    .check({ force: true });
  await expect(card).toContainText("Whoever holds the key Assistant");
  await prove(card);
  await card.getByRole("button", { name: "Save access" }).click();
  await expect(card.getByText(/^Saved\./)).toBeVisible();

  const [allowed = "", other = ""] = keys;
  // On the app's own port, where an outside app reaches AI Office.
  for (const era of ["modern", "legacy"] as const) {
    const client = await standardClient(
      `${office.baseURL}${mcpPath}`,
      allowed,
      era,
    );
    expect((await client.listTools()).map(({ name }) => name)).toEqual([
      "mail__read_messages",
      "mail__send_message",
    ]);
    expect((await client.callTool("mail__read_messages", {})).text).toContain(
      "Ada: the build is green.",
    );
    await client.close();
  }
  const stranger = await standardClient(
    `${office.baseURL}${mcpPath}`,
    other,
    "modern",
  );
  expect(await stranger.listTools()).toEqual([]);
  await stranger.close();
  await page.reload();
  await expect(card).toContainText(/2 MCP calls, last \d\d:\d\d/);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the MCP Servers page meets WCAG AA, by keyboard and on a phone (${colorScheme})`, async ({
    office,
    page,
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const fake = await start({ token });
    const of = await addFloor(office, page);
    const coder = of("coder");
    await page.goto("/mcp-servers");
    await expect(page.getByTestId("mcp-empty")).toBeVisible();
    await expectAccessible(page, `MCP Servers, none (${colorScheme})`);
    await page.getByRole("link", { name: "Add an MCP Server" }).click();
    await expect(
      page.getByRole("heading", { name: "MCP Catalogue" }),
    ).toBeVisible();
    await expectAccessible(page, `MCP Catalogue (${colorScheme})`);
    // Found by its category and another word, and kept in the address.
    await page
      .getByRole("searchbox", { name: "Search" })
      .fill("monitoring errors");
    await expect(page.getByRole("button", { name: "Sentry" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Slack" })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("searchbox", { name: "Search" })).toHaveValue(
      "monitoring errors",
    );
    await expect(
      page.getByRole("link", { name: "Docs for Sentry, in a new tab" }),
    ).toHaveAttribute("href", /^https:\/\/docs\.sentry\.io\//);
    await page.getByRole("searchbox", { name: "Search" }).fill("datadog");
    await page.getByRole("button", { name: "Datadog" }).press("Enter");
    const datadog = page.getByRole("dialog", { name: "Add Datadog" });
    await chooseOption(datadog.getByLabel("Region"), "EU1");
    await expect(datadog.getByText("mcp.datadoghq.eu")).toBeVisible();
    await expectAccessible(page, `MCP Catalogue, adding (${colorScheme})`);
    await page.keyboard.press("Escape");
    // One column on a phone, and nothing off its side.
    const wide = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("searchbox", { name: "Search" }).fill("");
    const cards = page.getByRole("main").getByRole("listitem");
    await expect(cards).toHaveCount(mcpCatalogue.length);
    const lefts = await cards.evaluateAll((all) =>
      all.map((card) => Math.round(card.getBoundingClientRect().x)),
    );
    expect(new Set(lefts).size).toBe(1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (wide !== null) {
      await page.setViewportSize(wide);
    }

    await addServer(page, "Slack", fake.url, "Paste a token");
    await expect(panel(page)).toBeVisible();
    await expectAccessible(page, `MCP Servers, its tools (${colorScheme})`);
    await confirmTools(page);
    await allow(page, "Slack", [coder.name]);
    await expectAccessible(page, `MCP Servers, who may (${colorScheme})`);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);

    // By keyboard: a node is a button, Enter opens it and Escape goes back.
    const node = page.getByRole("button", {
      name: new RegExp(`^${coder.name}, .* may use Slack$`),
    });
    await node.focus();
    await page.keyboard.press("Enter");
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(node).toBeFocused();
    await expectAccessible(page, `MCP Servers, the map (${colorScheme})`);

    // Under reduced motion a call lights the line, and nothing moves.
    const { key } = await office.agentGatewayAccess(coder.id);
    const client = await standardClient(
      `${office.gatewayURL}${mcpPath}`,
      key,
      "modern",
    );
    const lit = page.waitForSelector("[data-line][data-lit]", {
      state: "attached",
      timeout: 2_000,
    });
    await client.callTool("slack__read_messages", {});
    await lit;
    await expect(page.locator("[data-pulse]")).toHaveCount(0);
    await client.close();

    fake.failure = "rejected";
    await page.reload();
    await node.waitFor();
    await page
      .getByRole("button", { name: /^Slack/ })
      .first()
      .click();
    await panel(page).getByRole("button", { name: "Test now" }).click();
    await expect(panel(page).getByTestId("mcp-error")).toBeVisible();
    await expectAccessible(page, `MCP Servers, an error (${colorScheme})`);

    // A phone gets the table, with nothing off its side.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/mcp-servers");
    await expect(page.getByRole("table").first()).toBeVisible();
    await expect(page.getByTestId("mcp-map")).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await expectAccessible(page, `MCP Servers, a phone (${colorScheme})`);
  });
}
