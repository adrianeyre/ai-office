import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  pagesOf,
  pagesScript,
  scriptCommand,
} from "@ai-office/orchestrator/testing";
import { expect, test, chromium } from "@playwright/test";

// The script that measures a pull request's pages (Regression Budgets PRD,
// FR-503, FR-504, §7), with a real Chromium and the real axe-core: a small
// app started, checked and timed as it is in a sandbox, where only the
// browser's path differs.

const app = `
import { createServer } from "node:http";
createServer((request, response) => {
  if (request.url === "/missing") {
    response.statusCode = 404;
    return response.end("Not found");
  }
  const delay = request.url === "/slow" ? 400 : 0;
  setTimeout(() => {
    response.setHeader("content-type", "text/html");
    response.end(\`<!doctype html><html lang="en"><title>Shop</title><main>
      <h1>Shop</h1>\${request.url === "/icon" ? '<button class="icon"></button>' : ""}
      <img src="https://example.com/x.png" alt="A cup">
    </main></html>\`);
  }, delay);
}).listen(Number(process.env.PORT), process.env.HOST);
`;

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });

const run = (cwd: string, script: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", scriptCommand], { cwd });
    let output = "";
    child.stdout.on("data", (text) => (output += String(text)));
    child.stderr.on("data", (text) => (output += String(text)));
    child.on("error", reject);
    child.on("close", () => {
      resolve(output);
    });
    child.stdin.end(script);
  });

test("checks and times the pages of an app it starts and stops", async () => {
  test.setTimeout(120_000);
  const folder = await mkdtemp(join(tmpdir(), "ai-office-pages-"));
  try {
    await writeFile(join(folder, "server.mjs"), app);
    const port = await freePort();
    const output = await run(
      folder,
      pagesScript({
        command: "node server.mjs",
        port,
        pages: ["/", "/icon", "/slow", "/missing"],
        browser: {
          module: createRequire(import.meta.url).resolve("@playwright/test"),
          executable: chromium.executablePath(),
        },
      }),
    );
    const measured = pagesOf(output);
    if (measured?.status !== "measured") {
      throw new Error(`Nothing was measured: ${output.slice(-2000)}`);
    }
    const [home, icon, slow, missing] = measured.pages;
    expect(home).toMatchObject({ status: 200, violations: [] });
    expect(icon?.violations).toMatchObject([
      {
        rule: "button-name",
        impact: "critical",
        elements: [
          { target: "button", html: '<button class="icon"></button>' },
        ],
      },
    ]);
    expect(home?.loads).toHaveLength(5);
    expect(Math.min(...(slow?.loads ?? [0]))).toBeGreaterThanOrEqual(395);
    expect(missing).toMatchObject({ status: 404, loads: [] });
    // Nothing it started is left.
    await expect(fetch(`http://localhost:${String(port)}/`)).rejects.toThrow();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
