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

// Test Strength end to end (its PRD, §5 and FR-413 to FR-424): the coder's
// code is really broken, and its tests really run, in throwaway copies of
// the scenario's repository.

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

const code = "export const free = (total: number): boolean => total >= 50;\n";
const test = (cases: string): string =>
  [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'import { free } from "../src/basket.ts";',
    `test("free", () => { ${cases} });`,
    "",
  ].join("\n");
/** Tests either side of the threshold, and never at it. */
const weak = test(
  "assert.equal(free(80), true); assert.equal(free(1), false);",
);
const threshold = test("assert.equal(free(50), true);");
/** Tests that check nothing. */
const none = test("free(80);");

const run = async (
  options: ScenarioOptions & { readonly rounds?: number } = {},
): Promise<Scenario> => {
  const current = await scenario({
    written: [code],
    coderFiles: { "test/basket.test.ts": weak },
    ...options,
    floor: {
      testStrength: "report",
      testCommand: "node --test 'test/*.test.ts'",
      ...options.floor,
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

const qaComment = async (current: Scenario, at = 0): Promise<string> =>
  (await current.fake.repository(repository).listComments(2)).filter(
    ({ body }) => body.includes("**QA "),
  )[at]?.body ?? "";

const measured = async (current: Scenario) =>
  ofType(await current.events(), "test_strength.measured");

describe("Test Strength", () => {
  it("is not measured on a Floor that has it off, whose QA is as it was", async () => {
    const current = await run({ floor: { testStrength: "off" } });
    expect(current.qaPrompts[0]).not.toContain("<breaks>");
    expect(current.qaPrompts[0]).not.toContain("Breaks:");
    expect(await qaComment(current)).not.toContain("Test Strength");
    expect(await measured(current)).toEqual([]);
    expect(await current.stores.quality.testStrengths("web-shop", 1)).toEqual(
      [],
    );
  });

  it("gives QA the break no test noticed, and counts its test once plain code sees it work", async () => {
    const current = await run({
      qa: [
        {
          result: "pass",
          files: { "test/threshold.test.ts": threshold },
          breaks: ["B1 filled", "B2 filled", "B3 filled"],
        },
      ],
    });
    const [prompt = ""] = current.qaPrompts;
    expect(prompt).toContain("## Breaks your tests did not notice");
    expect(prompt).toMatch(
      /<breaks>\nB\d\. src\/basket\.ts:1 \(comparison's boundary changed\): total >= 50 became total > 50\n<\/breaks>/,
    );
    const comment = await qaComment(current);
    expect(comment).toContain("**QA passed**");
    expect(comment).toContain(
      "Test Strength: 2 of 3 Planted Breaks were noticed by the tests, before QA added any.",
    );
    expect(comment).toContain(
      "- `src/basket.ts:1`: `total >= 50` became `total > 50`: a test QA added now notices it.",
    );
    expect(await measured(current)).toEqual([
      expect.objectContaining({
        issue: 1,
        pullRequest: 2,
        round: 1,
        outcome: "measured",
        noticed: 2,
        tried: 3,
        filled: 1,
        excused: 0,
        left: 0,
      }),
    ]);
    const [record] = await current.stores.quality.testStrengthOf("web-shop", 2);
    expect(record?.checkedSha).toBe(
      await gitIn(current.remote, "rev-parse", branch),
    );
    expect(record?.headSha).not.toBe(record?.checkedSha);
    // No break reached the branch, whose code is as the coder left it.
    expect(await gitIn(current.remote, "show", `${branch}:src/basket.ts`)).toBe(
      code.trim(),
    );
    expect(
      await gitIn(current.remote, "log", "--format=%s", `main..${branch}`),
    ).toBe("test: what was missed, QA round 1\nfeat: a basket, take 1");
    expect(
      await gitIn(
        current.remote,
        "branch",
        "--list",
        "--format=%(refname:short)",
      ),
    ).toBe([branch, "main"].join("\n"));
  });

  it("does not count a test that would not notice the break, whatever QA says, and only reports it", async () => {
    const current = await run({
      qa: [
        {
          result: "pass",
          files: { "test/threshold.test.ts": none },
          breaks: ["B1 filled", "B2 filled", "B3 filled"],
        },
      ],
    });
    expect(await qaComment(current)).toContain(
      "`total >= 50` became `total > 50`: no test notices it.",
    );
    expect(await measured(current)).toMatchObject([{ filled: 0, left: 1 }]);
    // Report only: the pull request moves on.
    expect(await labelsOf(current, 1)).toContain("ready-to-merge");
  });

  it("does not count a test QA made pass by changing the code under test", async () => {
    const current = await run({
      qa: [
        {
          result: "pass",
          files: {
            "test/threshold.test.ts": threshold,
            "src/basket.ts": `${code}// Changed by QA.\n`,
          },
          breaks: ["B1 filled", "B2 filled", "B3 filled"],
        },
      ],
    });
    expect(await measured(current)).toMatchObject([{ filled: 0, left: 1 }]);
  });

  it("measures nothing when the tests already fail, and QA reports it as it does today", async () => {
    const current = await run({
      coderFiles: {
        "test/basket.test.ts": test("assert.equal(free(1), true);"),
      },
      qa: [{ result: "pass" }],
      floor: { testStrength: "required" },
    });
    expect(current.qaPrompts[0]).not.toContain("<breaks>");
    expect(await qaComment(current)).toContain(
      "Test Strength: not measured (the tests already fail without any break).",
    );
    // Not measured never fails a round, even where it is required.
    expect(await labelsOf(current, 1)).toContain("ready-to-merge");
  });

  it("names another language, and measures nothing", async () => {
    const current = await run({
      written: ["// Nothing yet.\n"],
      coderFiles: { "app/basket.py": "free = total >= 50\n" },
    });
    expect(await qaComment(current)).toContain(
      "Test Strength: not measured (Python).",
    );
  });

  describe("where it is required", () => {
    const floor = { testStrength: "required" } as const;

    it("fails the round for a gap neither filled nor excused, naming the line and the break to the coder", async () => {
      const current = await run({
        rounds: 2,
        floor,
        // QA's own checks pass both times; the coder's second try has none.
        qa: [
          { result: "pass" },
          {
            result: "pass",
            files: { "test/threshold.test.ts": threshold },
          },
        ],
        written: [code, `${code}// Take two.\n`],
      });
      const comment = await qaComment(current);
      expect(comment).toContain("**QA failed**");
      expect(comment).toContain(
        "**This Floor requires Test Strength, and no test notices this break: add a test that does, or change the code so that one can.**",
      );
      expect(comment).not.toContain("### Steps to reproduce");
      const [, fix = ""] = current.prompts;
      expect(fix).toContain("## QA feedback to fix (after QA round 1 of 3)");
      expect(fix).toContain(
        "What to check: Fix what fails, and only that. To reproduce: see what QA found.\n\nThis Floor requires Test Strength",
      );
      expect(fix).toContain(
        "- `src/basket.ts:1`: `total >= 50` became `total > 50`",
      );
      expect(fix).toContain("2 rounds of QA are left");
      expect(
        (await current.stores.reviews.qaReports("web-shop", 1)).map(
          ({ result }) => result,
        ),
      ).toEqual(["fail", "pass"]);
      expect(await labelsOf(current, 1)).toContain("ready-to-merge");
    });

    it("passes a gap QA excuses, which stays listed for the Owner", async () => {
      const current = await run({
        floor,
        qa: [
          {
            result: "pass",
            breaks: ["B1", "B2", "B3"].map(
              (id) => `${id} excused: no order totals exactly 50`,
            ),
          },
        ],
      });
      expect(await labelsOf(current, 1)).toContain("ready-to-merge");
      expect(await qaComment(current)).toContain(
        "`total >= 50` became `total > 50`: no test notices it. QA says none could: no order totals exactly 50.",
      );
      expect(await measured(current)).toMatchObject([
        { noticed: 2, tried: 3, excused: 1, left: 0 },
      ]);
    });
  });
});
