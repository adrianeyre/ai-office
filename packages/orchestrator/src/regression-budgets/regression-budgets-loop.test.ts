import { createServer } from "node:net";
import type { AddressInfo } from "node:net";

import type { FloorSettings } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { gitIn } from "../sandbox/git-backed-github.ts";
import {
  approve,
  branch,
  labelsOf,
  ofType,
  repository,
  scenario,
  type Scenario,
  type ScenarioOptions,
} from "../work/scenario.ts";

// Regression Budgets end to end (their PRD, §5 and FR-525 to FR-536): both
// sides are really built and served, in throwaway copies of the scenario's
// repository; only the browser is a stand-in (`fake-browser.ts`).

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

/** Short words that hardly compress, and that no secret looks like. */
const noise = (length: number, seed = 1): string => {
  let state = seed;
  let text = "";
  while (text.length < length) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    text += `${(state >> 8).toString(36)}\n`;
  }
  return text;
};

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });

const startingFiles = {
  // Every build names its files anew, as a bundler does.
  "build.mjs": `
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
if (existsSync("broken")) process.exit(1);
mkdirSync("dist/assets", { recursive: true });
for (const [from, name] of [["lib/app.js", "index"], ["lib/date.js", "date"]]) {
  if (!existsSync(from)) continue;
  const hash = createHash("sha256").update(readFileSync(from)).digest("hex").slice(0, 8);
  copyFileSync(from, "dist/assets/" + name + "-0" + hash + ".js");
}
`,
  "server.mjs": `
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
createServer((request, response) => {
  const file = "pages" + (request.url === "/" ? "/index" : request.url) + ".html";
  response.statusCode = existsSync(file) ? 200 : 404;
  response.end(existsSync(file) ? readFileSync(file) : "Not found");
}).listen(Number(process.env.PORT));
`,
  "lib/app.js": noise(30_000),
  "pages/index.html":
    '<main data-load-ms="240"><b id="old" data-violates="button-name"></b><i id="mild" data-violates="region"></i></main>',
};

const run = async (
  options: ScenarioOptions & { readonly rounds?: number } = {},
  floor: Partial<FloorSettings> = {},
): Promise<Scenario> => {
  const current = await scenario({
    ...options,
    startingFiles: { ...startingFiles, ...options.startingFiles },
    floor: {
      regressionBudgets: true,
      budgetBuildCommand: "node build.mjs",
      budgetBuildOutput: "dist",
      previewCommand: "node server.mjs",
      previewPort: await freePort(),
      ...floor,
    },
  });
  setup = current;
  const approvals = Array.from({ length: options.rounds ?? 1 }, () =>
    approve(),
  );
  current.model.answer(current.grace.id, ...approvals);
  current.model.answer(current.quinta.id, ...approvals);
  await current.run();
  return current;
};

const qaComment = async (current: Scenario): Promise<string> =>
  (await current.fake.repository(repository).listComments(2)).find(({ body }) =>
    body.includes("**QA "),
  )?.body ?? "";

const measured = async (current: Scenario) =>
  ofType(await current.events(), "regression_budgets.measured");

const builds = (current: Scenario): number =>
  current.copyCommands.filter((command) => command.includes("build.mjs"))
    .length;

describe("Regression Budgets", () => {
  it("are not measured on a Floor that has them off, whose QA is as it was", async () => {
    const current = await run({}, { regressionBudgets: false });
    expect(await qaComment(current)).not.toContain("Regression Budgets");
    expect(await measured(current)).toEqual([]);
    expect(current.copyCommands).toEqual([]);
  });

  it("pass a pull request within them, whose every file has a new name", async () => {
    const current = await run({
      coderFiles: { "lib/app.js": `${noise(30_000)}// Changed.\n` },
    });
    const comment = await qaComment(current);
    expect(comment).toContain("**QA passed**");
    expect(comment).toContain("### Regression Budgets");
    expect(comment).toContain(
      "- Within: Accessibility: no new serious or critical violation on 1 page. The 1 the default branch already has is not counted.",
    );
    expect(comment).toContain(
      "- Within: Page speed: `/` in 240 ms, from 240 ms.",
    );
    expect(await measured(current)).toMatchObject([
      {
        issue: 1,
        pullRequest: 2,
        findings: [
          { kind: "bundle", verdict: "within" },
          { kind: "accessibility", verdict: "within" },
          { kind: "speed", verdict: "within" },
        ],
      },
    ]);
    expect(await labelsOf(current, 1)).toContain("ready-to-merge");
    const [record] = await current.stores.quality.budgetsOf("web-shop", 2);
    expect(record?.baseSha).toBe(
      await gitIn(current.remote, "rev-parse", "main"),
    );
    expect(await current.stores.quality.speedMeasured("web-shop")).toBe(1);
  });

  it("fail the round of a bundle that grew too large, naming the file to the coder (scenario 1)", async () => {
    const current = await run({
      rounds: 2,
      coderFiles: { "lib/date.js": noise(34_000, 3) },
      qa: [{ result: "pass" }],
    });
    const comment = await qaComment(current);
    expect(comment).toContain("**QA failed**");
    expect(comment).toMatch(
      /Bundle size grew by \d+(\.\d)? kB \(\d+(\.\d)?%\), past 5% and 10 kB/,
    );
    expect(comment).toMatch(/- `assets\/date\.js` is new: \d+(\.\d)? kB\./);
    const [, fix = ""] = current.prompts;
    expect(fix).toContain(
      "Bundle size is over this Floor's Regression Budget.",
    );
    expect(fix).toContain("`assets/date.js` is new");
    // It counts toward QA's Round Cap, as any other failure does.
    expect(
      (await current.stores.reviews.qaReports("web-shop", 1))[0]?.result,
    ).toBe("fail");
    expect(fix).toContain("2 rounds of QA are left");
  });

  it("fail the round of a new violation, not of those there already (scenario 2)", async () => {
    const current = await run({
      coderFiles: {
        "pages/index.html": `${startingFiles["pages/index.html"]}<button id="icon" data-violates="button-name"></button>`,
      },
    });
    const comment = await qaComment(current);
    expect(comment).toContain("**QA failed**");
    expect(comment).toContain(
      "- `/`: `button-name` (critical), Must have text, at `#icon`.",
    );
    expect(comment).not.toContain("#old");
  });

  it("only warn of a slower page, and the pull request moves on (scenario 3)", async () => {
    const slower = {
      "pages/index.html": startingFiles["pages/index.html"].replace(
        "240",
        "640",
      ),
    };
    const current = await run({ coderFiles: slower });
    const comment = await qaComment(current);
    expect(comment).toContain("**QA passed**");
    expect(comment).toContain(
      "- Warning: Page speed: 1 page is slower by more than 20% and 200 ms, which only warns.",
    );
    expect(comment).toContain(
      "`/` loads 400 ms (166.7%) slower: 640 ms, from 240 ms.",
    );
    expect(await labelsOf(current, 1)).toContain("ready-to-merge");
  });

  it("fail the round of a slower page once the Owner lets speed block (FR-532)", async () => {
    const current = await run(
      {
        coderFiles: {
          "pages/index.html": startingFiles["pages/index.html"].replace(
            "240",
            "640",
          ),
        },
      },
      { budgetSpeedBlocks: true },
    );
    expect(await qaComment(current)).toContain("**QA failed**");
  });

  it("measure the bundle of a Floor with no web page, and say there is none (scenario 4)", async () => {
    const current = await run({}, { previewCommand: "", previewPort: null });
    const comment = await qaComment(current);
    expect(comment).toContain("- Within: Bundle size is unchanged");
    expect(comment).toContain(
      "- Not measured: Accessibility was not measured: there is no web page to measure, as this Floor has no Start command and Port.",
    );
    expect(comment).toContain("- Not measured: Page speed was not measured:");
    expect(comment).toContain("**QA passed**");
    expect(await current.stores.quality.speedMeasured("web-shop")).toBe(0);
  });

  it("block nothing when the default branch does not build (scenario 5)", async () => {
    const current = await run({ startingFiles: { broken: "yes" } });
    const comment = await qaComment(current);
    expect(comment).toContain(
      "- Not measured: Bundle size was not measured: the build fails on the default branch.",
    );
    expect(comment).toContain("**QA passed**");
    expect(await labelsOf(current, 1)).toContain("ready-to-merge");
  });

  it("block nothing when the app does not start", async () => {
    const current = await run({}, { previewCommand: "exit 3" });
    expect(await qaComment(current)).toContain(
      "- Not measured: Accessibility was not measured: the Start command ended with exit code 3, on the default branch.",
    );
    expect(await labelsOf(current, 1)).toContain("ready-to-merge");
  });

  it("are never measured twice for the same commit, base and settings (FR-534)", async () => {
    const current = await run();
    expect(builds(current)).toBe(2);
    const floor = await current.stores.floors.get("web-shop");
    const pullRequest = await current.fake
      .repository(repository)
      .getPullRequest(2);
    if (floor === undefined) {
      throw new Error("There is no Floor.");
    }
    const again = (changes: Partial<typeof floor> = {}) =>
      current.budgetMeter.measure({
        floor: { ...floor, ...changes },
        issue: 1,
        pullRequest,
        branch,
        headSha: pullRequest.head.sha,
        signal: new AbortController().signal,
      });
    const [kept] = await current.stores.quality.budgetsOf("web-shop", 2);
    expect((await again()).findings).toEqual(kept?.findings);
    expect(builds(current)).toBe(2);
    // Another limit is another question.
    await again({ budgetBundleKb: 20 });
    expect(builds(current)).toBe(4);
  });

  it("change no branch, and leave QA's copy as it was (FR-536)", async () => {
    const current = await run();
    expect(
      await gitIn(
        current.remote,
        "branch",
        "--list",
        "--format=%(refname:short)",
      ),
    ).toBe([branch, "main"].join("\n"));
    expect(
      await gitIn(current.remote, "ls-tree", "-r", "--name-only", branch),
    ).not.toContain("dist/");
  });
});
