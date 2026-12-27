import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { createRequire } from "node:module";

import {
  containerBrowser,
  explore,
  spawnProgram,
  type PreviewContainer,
} from "@ai-office/orchestrator/testing";
import { chromium, expect, test } from "@playwright/test";

// The browser Exploratory QA uses (its PRD, FR-524 to FR-529, §5, §7), with
// a real Chromium: what it sees of a page, what it counts as a fault, and
// what it refuses to open. The Model's answers are the test's own.

type Finding = Parameters<Parameters<typeof explore>[0]["onFinding"]>[0];

const page = (body: string): string =>
  `<!doctype html><html lang="en"><title>Shop</title><main>${body}</main></html>`;

const pages: Readonly<Record<string, string>> = {
  "/": page(`<h1>Shop</h1>
    <form action="/add" method="post"><label>Quantity <input name="quantity" type="number"></label>
    <button>Add</button></form>
    <label>Size <select name="size"><option>Small</option><option>Large</option></select></label>
    <button onclick="throw new Error('no stock ' + Date.now())">Reserve</button>
    <button onclick="document.body.innerHTML = ''">Clear</button>
    <button onclick="setTimeout(() => { for (;;); })">Count</button>
    <button hidden>Unseen</button>
    <a href="https://shop.example.com/">Our live shop</a>
    <a href="/away">Away</a>
    <a href="/stop">Stop</a>`),
};

/** The app, and what a page of it asked of any other address. */
function shop() {
  const elsewhere: string[] = [];
  const server: Server = createServer((request, response) => {
    if (request.headers.host?.startsWith("localhost") !== true) {
      elsewhere.push(String(request.headers.host));
    }
    if (request.url === "/away") {
      response.writeHead(302, { location: "https://shop.example.com/away" });
      response.end();
      return;
    }
    if (request.url === "/stop") {
      server.closeAllConnections();
      server.close();
      return;
    }
    let body = "";
    request.on("data", (chunk) => (body += String(chunk)));
    request.on("end", () => {
      const found = pages[request.url ?? ""];
      response.statusCode =
        request.url === "/add"
          ? body.includes("quantity=-")
            ? 500
            : 200
          : found === undefined
            ? 404
            : 200;
      response.setHeader("content-type", "text/html");
      response.end(found ?? page("<p>Something</p>"));
    });
  });
  return server;
}

async function start(
  at = 0,
): Promise<{ container: PreviewContainer; port: number }> {
  const server = shop();
  await new Promise<void>((resolve) => {
    server.listen(at, () => {
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  const exited = new Promise<null>((resolve) => {
    server.on("close", () => {
      resolve(null);
    });
  });
  return {
    port,
    container: {
      connect: () => connect(port),
      run: ([file = "", ...args]) => {
        const program = spawnProgram(file, args);
        // A container's programs end with it.
        void exited.then(() => {
          program.stop();
        });
        return program;
      },
      output: () => "",
      exited,
      remove: () => {
        server.closeAllConnections();
        server.close();
        return Promise.resolve();
      },
    },
  };
}

/** Explores with answers that name elements by their name. */
async function exploring(
  answers: readonly {
    readonly action: string;
    readonly on?: string;
    readonly text?: string;
  }[],
) {
  const started = await start();
  let { container } = started;
  const { port } = started;
  const prompts: string[] = [];
  const findings: Finding[] = [];
  const left = [...answers];
  try {
    const outcome = await explore({
      browser: containerBrowser({
        container,
        restart: async () => {
          ({ container } = await start(port));
          return container;
        },
        driver: {
          port,
          loadMs: 5000,
          hangMs: 2000,
          stepMs: 2000,
          browser: {
            module: createRequire(import.meta.url).resolve("@playwright/test"),
            executable: chromium.executablePath(),
          },
        },
      }),
      ask: (prompt) => {
        prompts.push(prompt);
        const { on, ...answer } = left.shift() ?? { action: "finish" };
        const element =
          on === undefined
            ? {}
            : {
                element: Number(
                  new RegExp(`^(\\d+)\\. [^"]*"${on}"`, "m").exec(prompt)?.[1],
                ),
              };
        return Promise.resolve({
          text: JSON.stringify({ ...answer, ...element }),
          tokens: 10,
        });
      },
      signal: AbortSignal.timeout(100_000),
      tokenLimit: 1_000_000,
      halt: () => Promise.resolve(undefined),
      onFinding: (finding) => {
        findings.push(finding);
        return Promise.resolve();
      },
    });
    return { outcome, prompts, findings };
  } finally {
    await container.remove();
  }
}

test("finds a server error twice, with the steps and a screenshot of each", async () => {
  test.setTimeout(120_000);
  const { outcome, prompts, findings } = await exploring([
    { action: "type", on: "Size", text: "Large" },
    { action: "type", on: "Quantity", text: "-1" },
    { action: "click", on: "Add" },
  ]);
  expect(outcome).toMatchObject({ outcome: "finished" });
  expect(prompts[0]).toContain('"Add"');
  expect(prompts[0]).not.toContain("Unseen");
  expect(prompts[2]).toContain('"Quantity", holding "-1"');
  expect(prompts[2]).toContain('"Size", holding "Large (of: Small, Large)"');
  expect(findings).toHaveLength(1);
  expect(findings[0]?.title).toBe("The server failed: 500 POST /add");
  expect(findings[0]?.steps).toEqual([
    "Open /",
    "Type “Large” in the list “Size”",
    "Type “-1” in the number field “Quantity”",
    "Click the button “Add”",
  ]);
  expect(findings[0]?.recording).toHaveLength(4);
});

test("sees an error in the page, a blank page, a hang and an app that ends", async () => {
  test.setTimeout(120_000);
  const { findings } = await exploring(
    ["Reserve", "Clear", "Count", "Stop"].map((on) => ({
      action: "click",
      on,
    })),
  );
  expect(findings.map(({ title }) => title.replace(/\d{5,}/, "…"))).toEqual([
    "An error in the page: no stock …",
    "The page was left blank: at /",
    "The app stopped answering: the page at / hung",
    "The app stopped answering: the app ended by itself",
  ]);
});

test("opens no address but the app's, by a link or a redirect", async () => {
  test.setTimeout(120_000);
  const { outcome, prompts, findings } = await exploring([
    { action: "click", on: "Our live shop" },
    { action: "click", on: "Away" },
    { action: "back" },
  ]);
  expect(outcome.outcome).toBe("finished");
  expect(findings).toEqual([]);
  expect(prompts[1]).toContain(
    "asked for another address (https://shop.example.com)",
  );
  expect(prompts[2]).toContain(
    "asked for another address (https://shop.example.com)",
  );
  // Still in the app.
  expect(prompts[2]).toContain('<page path="/">');
});
