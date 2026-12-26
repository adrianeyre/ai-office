import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

// The MCP Servers map on made-up data (MCP Servers PRD, FR-303 to FR-307):
// its frame rate and readability with 50 Agents, 20 API keys and 15
// servers, a failure played at each place, and its pictures.

const imagesDir = fileURLToPath(new URL("../../docs/images/", import.meta.url));

interface Access {
  readonly caller: { readonly kind: string; readonly id: string };
}
/** What of the made-up office (`apps/web/src/testing/`) is used here. */
interface MadeUpOffice {
  readonly callers: { readonly kind: string; readonly id: string }[];
  readonly servers: {
    readonly server: {
      readonly id: string;
      readonly name: string;
      readonly state: string;
      readonly access: readonly Access[];
    };
  }[];
  setState(id: string, state: string, error?: object): void;
  call(caller: object, serverId: string, given?: object): Promise<void>;
}
declare global {
  interface Window {
    mcpOffice: MadeUpOffice;
  }
}

const open = async (page: Page, query: string) => {
  await page.goto(`/?${query}`);
  await expect(page.getByTestId("mcp-map")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
};

/** Shoots the page as it stands, once nothing on it moves. */
const shoot = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  await expect(page.locator("[data-pulse]")).toHaveCount(0);
  await page.screenshot({ path: `${imagesDir}${name}.png` });
};

/** Every server working, with a call on each line behind it. */
const allWorking = (page: Page) =>
  page.evaluate(async () => {
    const office = window.mcpOffice;
    for (const { server } of office.servers) {
      office.setState(server.id, "working");
    }
    for (const { server } of office.servers) {
      for (const { caller } of server.access) {
        const by = office.callers.find(
          ({ kind, id }) => kind === caller.kind && id === caller.id,
        );
        if (by !== undefined) {
          await office.call(by, server.id, { ms: 1 });
        }
      }
    }
  });

test("holds 60 frames a second with 50 Agents, 20 API keys and 15 servers", async ({
  page,
}) => {
  await open(page, "office=busy&bar=off");
  const size = await page.evaluate(() => ({
    agents: window.mcpOffice.callers.filter(({ kind }) => kind === "agent")
      .length,
    keys: window.mcpOffice.callers.filter(({ kind }) => kind === "key").length,
    servers: window.mcpOffice.servers.length,
    lines: document.querySelectorAll("[data-line]").length,
  }));
  expect(size).toMatchObject({ agents: 50, keys: 20, servers: 15 });
  const measured = await page.evaluate(async () => {
    const office = window.mcpOffice;
    const joined = office.servers.flatMap(({ server }) =>
      server.access.map(({ caller }) => ({ caller, serverId: server.id })),
    );
    let next = 0;
    // Twenty calls a second, all over the map, while it is used.
    const calls = setInterval(() => {
      const line = joined[(next += 7) % joined.length];
      const by = office.callers.find(({ id }) => id === line?.caller.id);
      if (line !== undefined && by !== undefined) {
        void office.call(by, line.serverId, { ms: 300 });
      }
    }, 50);
    const nodes = [
      ...document.querySelectorAll<HTMLElement>("[data-server]"),
    ].slice(0, 5);
    const uses = setInterval(() => {
      nodes[Math.floor(next / 7) % nodes.length]?.click();
    }, 1000);
    const frames: number[] = [];
    let most = 0;
    await new Promise<void>((resolve) => {
      let last = performance.now();
      const until = last + 10_000;
      const frame = (now: number) => {
        frames.push(now - last);
        last = now;
        most = Math.max(most, document.querySelectorAll("[data-pulse]").length);
        if (now < until) {
          requestAnimationFrame(frame);
        } else {
          resolve();
        }
      };
      requestAnimationFrame(frame);
    });
    clearInterval(calls);
    clearInterval(uses);
    const ordered = [...frames].sort((a, b) => a - b);
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    return {
      gpu: String(
        info == null
          ? "unknown"
          : gl?.getParameter(info.UNMASKED_RENDERER_WEBGL),
      ),
      framesPerSecond:
        (1000 * frames.length) / frames.reduce((sum, ms) => sum + ms, 0),
      medianMs: ordered[Math.floor(ordered.length / 2)],
      p99Ms: ordered[Math.floor(ordered.length * 0.99)],
      overTwoFrames: frames.filter((ms) => ms > 34).length,
      frames: frames.length,
      mostPulsesAtOnce: most,
    };
  });
  console.log(JSON.stringify({ ...size, ...measured }, null, 2));
  expect(measured.mostPulsesAtOnce).toBeGreaterThan(5);
  expect(measured.framesPerSecond).toBeGreaterThanOrEqual(59);
});

test("stays readable at that size: Floors collapse, names are found, a choice fades the rest", async ({
  page,
}) => {
  await open(page, "office=busy&bar=off&theme=light");
  const nodes = page.locator("[data-node]");
  const shown = await nodes.count();
  await page.locator("[data-node][aria-expanded=false]").first().click();
  expect(await nodes.count()).toBeGreaterThan(shown);
  await page.locator("[data-server]").first().click();
  await expect(page.locator("[data-server][data-faded]")).toHaveCount(14);
  await shoot(page, "mcp-servers-busy");
});

test("breaks at the place a failure is played, and mends", async ({ page }) => {
  await open(page, "office=small&theme=light");
  await page.evaluate(async () => {
    for (const { server } of window.mcpOffice.servers) {
      window.mcpOffice.setState(server.id, "working");
    }
    await Promise.resolve();
  });
  await expect(page.locator("[data-mark]")).toHaveCount(0);
  for (const place of ["caller", "ai_office", "server"]) {
    await page.evaluate((at) => {
      const office = window.mcpOffice;
      const found = office.servers.find(
        ({ server }) => server.access.length > 0,
      );
      const access = found?.server.access[0];
      const by = office.callers.find(({ id }) => id === access?.caller.id);
      if (found === undefined || by === undefined) {
        throw new Error("Nobody may use anything.");
      }
      void office.call(by, found.server.id, {
        place: at,
        ms: 50,
        ...(at === "caller"
          ? { refusal: "too_many_calls" }
          : { errorKind: at === "server" ? "timed_out" : "internal" }),
      });
    }, place);
    await expect(page.locator(`[data-mark="${place}"]`)).toHaveCount(1);
    await expect(page.locator("[data-mark]")).toHaveCount(1);
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`every state's picture (${theme})`, async ({ page }) => {
    await open(page, `office=small&bar=off&theme=${theme}`);
    await shoot(page, `mcp-servers-states${theme === "dark" ? "-dark" : ""}`);
  });
}

test("the guide's pictures: working, and with one that broke", async ({
  page,
}) => {
  await open(page, "office=small&bar=off&theme=light");
  await allWorking(page);
  await expect(page.locator('[data-server][data-state="working"]')).toHaveCount(
    7,
  );
  await shoot(page, "mcp-servers");
  const id = await page.evaluate(() => {
    const office = window.mcpOffice;
    const slack = office.servers.find(({ server }) => server.name === "Slack");
    office.setState(slack?.server.id ?? "", "not_working", {
      kind: "server_error",
      details: "HTTP 500: Internal Server Error",
    });
    return slack?.server.id ?? "";
  });
  await page.locator(`[data-server="${id}"]`).click();
  await expect(page.getByTestId("mcp-error")).toBeVisible();
  await shoot(page, "mcp-servers-error");
});

test("a phone's picture: the table", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?office=small&bar=off&theme=light");
  await expect(page.getByRole("table").first()).toBeVisible();
  await shoot(page, "mcp-servers-phone");
});
