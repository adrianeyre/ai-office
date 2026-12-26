import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { evidencePairs, evidenceSummary } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { gitIn } from "../sandbox/git-backed-github.ts";
import {
  approve,
  branch,
  ofType,
  repository,
  scenario,
  type Scenario,
  type ScenarioOptions,
} from "../work/scenario.ts";
import { bothSides, saveManifest, saveShots } from "./test-images.ts";

// Visual Evidence end to end (Seeing the change PRD, FR-250 to FR-256;
// scenarios 1 and 2): QA, a script in the fake sandbox standing in for an
// Agent with a browser, saves screenshots in the folder mounted for them;
// AI Office keeps them, links to them in its comment and carries on.

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

/** Runs issue #1 with each round of review approving. */
const run = async (options: ScenarioOptions, rounds = 1): Promise<Scenario> => {
  setup = await scenario({ visualEvidence: true, ...options });
  const approvals = Array.from({ length: rounds }, approve);
  setup.model.answer(setup.grace.id, ...approvals);
  setup.model.answer(setup.quinta.id, ...approvals);
  await setup.run();
  return setup;
};

const evidenceOf = async (current: Scenario) => {
  const [evidence] = await current.stores.visualEvidence.ofPullRequest(
    "web-shop",
    2,
  );
  if (evidence === undefined) {
    throw new Error("There is no evidence.");
  }
  return evidence;
};

const commentOf = async (current: Scenario, start: string) =>
  (await current.fake.repository(repository).listComments(2)).findLast(
    ({ body }) => body.startsWith(start),
  )?.body ?? "";

const headOf = (current: Scenario) =>
  gitIn(current.remote, "rev-parse", branch);

describe("QA's screenshots", () => {
  it("are kept as pairs at both widths, with a new screen's after alone, and nothing is committed (AC1, AC5)", async () => {
    const current = await run({
      qa: [
        {
          result: "pass",
          addsTest: true,
          screenshots: ({ into }) =>
            saveShots(into, [
              ...bothSides("Basket"),
              { screen: "Saved baskets", side: "after", width: 1280 },
              { screen: "Saved baskets", side: "after", width: 390 },
            ]),
        },
      ],
    });
    const evidence = await evidenceOf(current);
    const head = await headOf(current);
    const base = await gitIn(current.remote, "merge-base", "main", branch);
    expect(evidence).toMatchObject({
      issue: 1,
      outcome: "captured",
      headSha: head,
      problems: [],
    });
    expect(
      evidencePairs(evidence.images).map(({ screen, width, before, after }) => [
        screen,
        width,
        before?.sha,
        after?.sha,
      ]),
    ).toEqual([
      ["Basket", 1280, base, head],
      ["Basket", 390, base, head],
      ["Saved baskets", 1280, undefined, head],
      ["Saved baskets", 390, undefined, head],
    ]);
    const files = await gitIn(
      current.remote,
      "ls-tree",
      "-r",
      "--name-only",
      branch,
    );
    expect(files).toContain("test/basket-1.test.ts");
    expect(files).not.toMatch(/png|evidence\.json/);

    // The comment links to them, says what seeing them needs, and embeds
    // nothing (#129, AC3).
    const comment = await commentOf(current, "**QA ");
    expect(comment).toContain(
      "2 screens, before and after the change, at 1280 px and 390 px: [see them in AI Office](https://office.example.com/floors/web-shop/pull-requests/2). Seeing them needs the Owner's sign-in to AI Office.",
    );
    expect(comment).not.toMatch(/!\[|<img|data:/);
    expect(
      ofType(await current.events(), "visual_evidence.captured"),
    ).toMatchObject([{ outcome: "captured", screens: 2, pullRequest: 2 }]);

    // QA was told what to capture and where.
    const [prompt = ""] = current.qaPrompts;
    expect(prompt).toContain("at 1280 px and 390 px wide");
    expect(prompt).toContain(
      "/home/agent/.ai-office/screenshots/evidence.json",
    );
    expect(prompt).toContain("Never commit one");
  });

  it("are none, said so, when the change has no screens (AC2)", async () => {
    const current = await run({
      qa: [
        {
          result: "pass",
          screenshots: ({ into }) =>
            saveManifest(into, { outcome: "no_screens" }),
        },
      ],
    });
    const evidence = await evidenceOf(current);
    expect(evidence).toMatchObject({ outcome: "no_screens", images: [] });
    expect(await commentOf(current, "**QA ")).toContain(
      "No screenshots: this change has no screens.",
    );
  });

  it("say why when the app does not start, and the issue moves on (AC3, scenario 2)", async () => {
    const current = await run({
      qa: [
        {
          result: "pass",
          screenshots: ({ into }) =>
            saveManifest(into, {
              outcome: "failed",
              reason: "the app didn't start: it needs a Redis server",
            }),
        },
      ],
    });
    const evidence = await evidenceOf(current);
    expect(evidenceSummary(evidence)).toBe(
      "No screenshots: the app didn't start: it needs a Redis server",
    );
    expect(
      ofType(await current.events(), "issue.label_changed").map(({ to }) => to),
    ).toContain("ready-to-merge");
  });

  it("never hold up a round when QA leaves none at all", async () => {
    const current = await run({ qa: [{ result: "pass" }] });
    expect(evidenceSummary(await evidenceOf(current))).toBe(
      "No screenshots: the Agent left no usable record of any.",
    );
    expect(ofType(await current.events(), "qa.reported")).toHaveLength(1);
  });

  it("are replaced by the next round's (#130, AC5)", async () => {
    const take = (name: string) => ({
      screenshots: ({ into }: { readonly into: string }) =>
        saveShots(into, bothSides(name)),
    });
    const current = await run(
      {
        qa: [
          { result: "fail", ...take("Old basket") },
          { result: "pass", ...take("Basket") },
        ],
      },
      2,
    );
    const evidence = await evidenceOf(current);
    expect(new Set(evidence.images.map(({ screen }) => screen))).toEqual(
      new Set(["Basket"]),
    );
    expect(evidence.headSha).toBe(await headOf(current));
  });
});

describe("the designer's screenshots (#130)", () => {
  it("start from QA's, read-only, join them, and mark those of an older commit (AC1 to AC3)", async () => {
    const seen: { files: string[]; writable: boolean; first: string }[] = [];
    const current = await run({
      qa: [
        {
          result: "pass",
          screenshots: ({ into }) => saveShots(into, bothSides("Basket")),
        },
      ],
      design: [
        {
          result: "pass",
          fixesStyle: true,
          screenshots: async ({ into, given = "" }) => {
            const files = (await readdir(given)).sort();
            const [first = ""] = files;
            seen.push({
              files,
              writable: ((await stat(join(given, first))).mode & 0o222) !== 0,
              first: (await readFile(join(given, first))).toString("latin1"),
            });
            await saveShots(into, [
              { screen: "Basket", side: "after", width: 390, tag: "again" },
              { screen: "Empty basket", side: "after", width: 1280 },
              { screen: "Empty basket", side: "after", width: 390 },
            ]);
          },
        },
      ],
    });
    expect(seen).toEqual([
      {
        files: [
          "01-before-1280.png",
          "02-before-390.png",
          "03-after-1280.png",
          "04-after-390.png",
        ],
        writable: false,
        first: expect.stringContaining("Basket before 1280") as string,
      },
    ]);
    expect(current.designPrompts[0]).toContain(
      '- `01-before-1280.png`: "Basket", before, 1280 px',
    );

    const evidence = await evidenceOf(current);
    const head = await headOf(current);
    expect(
      evidence.images.map(({ screen, side, width, takenBy, headSha }) => [
        screen,
        side,
        width,
        takenBy,
        headSha === head,
      ]),
    ).toEqual([
      // The designer's fix moved the head on, so QA's show an older commit.
      ["Basket", "before", 1280, "qa", false],
      ["Basket", "before", 390, "qa", false],
      ["Basket", "after", 1280, "qa", false],
      ["Basket", "after", 390, "designer", true],
      ["Empty basket", "after", 1280, "designer", true],
      ["Empty basket", "after", 390, "designer", true],
    ]);
  });

  it("leave QA's as they are when it takes none", async () => {
    const current = await run({
      qa: [
        {
          result: "pass",
          screenshots: ({ into }) => saveShots(into, bothSides("Basket")),
        },
      ],
      design: [{ result: "pass" }],
    });
    expect((await evidenceOf(current)).images).toHaveLength(4);
    expect(await commentOf(current, "**Design ")).not.toContain("Screenshots");
  });
});

describe("without Visual Evidence", () => {
  it("nothing is asked for, mounted or said", async () => {
    const current = await run({ visualEvidence: false });
    expect(current.qaPrompts[0]).not.toContain("Screenshots for the Owner");
    expect(await commentOf(current, "**QA ")).not.toContain("Screenshots");
    expect(
      await current.stores.visualEvidence.ofPullRequest("web-shop", 2),
    ).toEqual([]);
  });
});
