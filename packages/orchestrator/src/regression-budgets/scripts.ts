import {
  bundleMeasureSchema,
  pagesMeasureSchema,
  speedLoads,
  type BundleMeasure,
  type PagesMeasure,
} from "@ai-office/shared";
import axe from "axe-core";

// The scripts that measure a build and its pages from inside a throwaway
// copy (Regression Budgets PRD, FR-501 to FR-504, FR-509). Each is given to
// Node on its standard input, so nothing is written among the repository's
// files, and prints one line of JSON after a mark. The repository's code
// runs beside them, so what they print is parsed as untrusted.

const mark = "AI-OFFICE-MEASURED:";

/** Where Playwright and Chromium are: in every sandbox image. */
export interface BrowserPlace {
  /** The module that has `chromium`, for `require`. */
  readonly module: string;
  readonly executable: string;
}

export const sandboxBrowser: BrowserPlace = {
  module: "/opt/agent-tools/node_modules/playwright-core",
  executable: "/usr/bin/chromium",
};

/**
 * Runs the script it is given on standard input, without any Node options
 * of the repository's.
 */
export const scriptCommand = "NODE_OPTIONS= node --input-type=commonjs -";

/** The JSON a script printed after its mark, or undefined. */
const printed = (output: string): unknown => {
  const line = output
    .split("\n")
    .findLast((each) => each.startsWith(mark))
    ?.slice(mark.length);
  if (line === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
};

export const bundleOf = (output: string): BundleMeasure | undefined =>
  bundleMeasureSchema.safeParse(printed(output)).data;

export const pagesOf = (output: string): PagesMeasure | undefined =>
  pagesMeasureSchema.safeParse(printed(output)).data;

const withInput = (script: string, input: unknown): string =>
  // A line separator is one to JavaScript and not to JSON.
  `const input = JSON.parse(${JSON.stringify(JSON.stringify(input)).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")});\n${script}`;

/** Sizes each file a browser is sent, gzipped (FR-501). */
export const bundleScript = (folder: string): string =>
  withInput(
    String.raw`
const { gzipSync } = require("node:zlib");
const { readdirSync, readFileSync, statSync } = require("node:fs");
const { join } = require("node:path");
const files = [];
const walk = (folder, prefix) => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = prefix + entry.name;
    // A link is not followed: it may lead out of the build.
    if (entry.isDirectory()) {
      walk(join(folder, entry.name), path + "/");
    } else if (entry.isFile() && /\.(?:js|mjs|css|wasm)$/i.test(entry.name)) {
      files.push({
        path,
        bytes: gzipSync(readFileSync(join(folder, entry.name))).length,
      });
    }
  }
};
let found = false;
try {
  found = statSync(input.folder).isDirectory();
} catch {}
if (found) walk(input.folder, "");
console.log("\n" + input.mark + JSON.stringify({ found, files }));
`,
    { folder: folder === "" ? "." : folder, mark },
  );

/**
 * Starts the app, checks each page with axe-core and times its loads
 * (FR-503, FR-504). The browser reaches the app and nothing else, so what
 * another host does never changes the verdict.
 */
export const pagesScript = (options: {
  readonly command: string;
  readonly port: number;
  readonly pages: readonly string[];
  readonly browser?: BrowserPlace;
  /** How long the app has to answer; two minutes by default. */
  readonly startMs?: number;
}): string =>
  withInput(
    String.raw`
const { spawn } = require("node:child_process");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const done = (result) =>
  new Promise((resolve) =>
    process.stdout.write("\n" + input.mark + JSON.stringify(result) + "\n", resolve),
  );
const origin = "http://localhost:" + input.port;
// In a process group of its own, so all it starts ends with it.
const app = spawn("sh", ["-c", input.command], {
  detached: true,
  env: { ...process.env, PORT: String(input.port), HOST: "0.0.0.0" },
  stdio: ["ignore", "ignore", "ignore"],
});
let exited;
app.on("error", () => { exited = 1; });
app.on("exit", (code) => { exited = code ?? 1; });
const stop = () => {
  try { process.kill(-app.pid, "SIGKILL"); } catch {}
};
process.on("SIGTERM", () => { stop(); process.exit(1); });

const answers = async () => {
  try {
    await fetch(origin + input.pages[0], {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    return true;
  } catch {
    return false;
  }
};

/** How long the page took to load, once it has. */
const loadTime = [
  "(async () => {",
  "  const entry = () => performance.getEntriesByType('navigation')[0];",
  "  while (!(entry()?.loadEventEnd > 0)) await new Promise((next) => setTimeout(next, 20));",
  "  return entry().loadEventEnd;",
  "})()",
].join("\n");
const check = "axe.run(document, { resultTypes: ['violations'] }).then(({ violations }) => violations)";

const measure = async (browser, path) => {
  const open = async (look) => {
    // A new session each time: nothing is cached from the last.
    const context = await browser.newContext({
      reducedMotion: "reduce",
      viewport: { width: 1280, height: 800 },
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const response = await page.goto(origin + path, { waitUntil: "load", timeout: 30_000 });
      return await look(page, response?.status() ?? null);
    } finally {
      await context.close();
    }
  };
  const result = { path, status: null, violations: [], loads: [] };
  try {
    // The first load also warms the app up, and is not timed.
    await open(async (page, status) => {
      await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      await page.evaluate(input.axe);
      result.violations = (await page.evaluate(check))
        .filter(({ impact }) => impact === "serious" || impact === "critical")
        .map(({ id, impact, help, nodes }) => ({
          rule: id,
          impact,
          help: String(help).slice(0, 300),
          elements: nodes.slice(0, 1000).map(({ target, html }) => ({
            target: target.flat(Infinity).join(" ").slice(0, 1000),
            html: String(html).slice(0, 1000),
          })),
        }));
      result.status = status;
    });
    if (result.status !== null && result.status < 400) {
      for (let load = 0; load < input.loads; load += 1) {
        result.loads.push(await open((page) => page.evaluate(loadTime)));
      }
    }
  } catch {
    // It did not load, or not every time: it is not measured.
    result.loads = [];
  }
  return result;
};

(async () => {
  const end = Date.now() + input.startMs;
  let up = false;
  while (!(up = await answers()) && exited === undefined && Date.now() < end) {
    await sleep(250);
  }
  if (!up) {
    await done({
      status: "not_started",
      reason:
        exited === undefined
          ? "the app did not answer on port " + input.port + " in " + Math.round(input.startMs / 1000) + " seconds"
          : "the Start command ended with exit code " + exited,
    });
    return;
  }
  const { chromium } = require(input.browser.module);
  const browser = await chromium.launch({
    executablePath: input.browser.executable,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost",
    ],
  });
  const pages = [];
  try {
    for (const path of input.pages) pages.push(await measure(browser, path));
  } finally {
    await browser.close();
  }
  await done({ status: "measured", pages });
})()
  .catch((error) =>
    done({ status: "not_started", reason: ("the browser failed: " + error.message).slice(0, 500) }),
  )
  .finally(() => { stop(); process.exit(0); });
`,
    {
      command: options.command,
      port: options.port,
      pages: options.pages,
      browser: options.browser ?? sandboxBrowser,
      startMs: options.startMs ?? 120_000,
      loads: speedLoads,
      axe: axe.source,
      mark,
    },
  );
