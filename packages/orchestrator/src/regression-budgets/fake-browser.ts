import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { BrowserPlace } from "./scripts.ts";

// For tests: a browser that only fetches. A page's HTML says what axe-core
// would find of it (`data-violates="button-name"`, on an element with an
// id), and how long it takes to load (`data-load-ms="400"`). The app it
// fetches from is really started, by the same script as in production.

const module = String.raw`
exports.chromium = {
  launch: async () => ({
    close: async () => {},
    newContext: async () => ({
      close: async () => {},
      newPage: async () => {
        let html = "";
        return {
          setDefaultTimeout: () => {},
          waitForLoadState: async () => {},
          goto: async (url) => {
            const response = await fetch(url);
            html = await response.text();
            return { status: () => response.status };
          },
          evaluate: async (script) => {
            if (script.includes("loadEventEnd")) {
              return Number(/data-load-ms="(\d+)"/.exec(html)?.[1] ?? 100);
            }
            if (!script.startsWith("axe.run")) return undefined;
            return [...html.matchAll(/<[^>]*id="([^"]*)"[^>]*data-violates="([^"]*)"[^>]*>/g)].map(
              ([element, id, rule]) => ({
                id: rule,
                impact: rule === "region" ? "moderate" : "critical",
                help: "Must have text",
                nodes: [{ target: ["#" + id], html: element }],
              }),
            );
          },
        };
      },
    }),
  }),
};
`;

/** Writes the module into `folder`, for the measuring script to load. */
export async function fakeBrowser(folder: string): Promise<BrowserPlace> {
  const path = join(folder, "fake-browser.cjs");
  await writeFile(path, module);
  return { module: path, executable: "/nonexistent/chromium" };
}
