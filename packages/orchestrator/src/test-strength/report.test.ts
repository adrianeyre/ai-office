import type { TestStrengthResult } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { parseQaReport } from "../qa/report.ts";
import {
  codeSpan,
  excusesOf,
  requiredGaps,
  settled,
  testStrengthComment,
} from "./report.ts";

// Test Strength in words (its PRD, FR-420 to FR-424).

const ids = new Set(["B1", "B2", "B3"]);

const result: TestStrengthResult = {
  outcome: "measured",
  reason: "",
  noticed: 17,
  tried: 20,
  notCompiled: 1,
  notTried: 2,
  gaps: ["B1", "B2", "B3"].map((id, index) => ({
    id,
    path: "src/a.ts",
    line: index + 1,
    rule: "comparison_boundary",
    before: "a >= b",
    after: "a > b",
    state: "unnoticed",
    reason: "",
  })),
  languages: ["Python"],
  rulesVersion: 1,
};

describe("what QA says of each break", () => {
  it("excuses only one it was given, with a reason", () => {
    expect([
      ...excusesOf(
        [
          "B1 filled",
          "- **B2** excused: the list is",
          "  sorted already",
          "b3: excused",
          "B9 excused: made up",
        ].join("\n"),
        ids,
      ),
    ]).toEqual([["B2", "the list is sorted already"]]);
  });

  it("is read from the report only when it was given breaks", () => {
    const report = [
      "<qa-report>",
      "Result: pass",
      "Summary: It works.",
      "Breaks:",
      "B1 excused - nothing reads it",
      "Steps: none",
      "</qa-report>",
    ].join("\n");
    expect(parseQaReport(report)?.excuses).toBeUndefined();
    const read = parseQaReport(report, undefined, false, ids);
    expect(read?.summary).toBe("It works.");
    expect([...(read?.excuses ?? [])]).toEqual([["B1", "nothing reads it"]]);
  });
});

describe("the result once QA is done", () => {
  const done = settled(
    result,
    new Set(["B1"]),
    new Map([
      ["B1", "no need"],
      ["B2", "either order is the same"],
    ]),
  );

  it("keeps the count from before, and lists every gap with what became of it", () => {
    expect(done.noticed).toBe(17);
    expect(testStrengthComment(done).join("\n")).toBe(
      [
        "",
        "### Test Strength",
        "",
        "Test Strength: 17 of 20 Planted Breaks were noticed by the tests, before QA added any.",
        "",
        "2 breaks were not tried, as the time ran out.",
        "",
        "1 break did not compile, so is not counted.",
        "",
        "Not measured: the changes in Python.",
        "",
        "- `src/a.ts:1`: `a >= b` became `a > b`: a test QA added now notices it.",
        "- `src/a.ts:2`: `a >= b` became `a > b`: no test notices it. QA says none could: either order is the same.",
        "- `src/a.ts:3`: `a >= b` became `a > b`: no test notices it.",
      ].join("\n"),
    );
  });

  it("fails a round only for what is neither filled nor excused", () => {
    expect(requiredGaps(done)).toEqual([
      "`src/a.ts:3`: `a >= b` became `a > b`",
    ]);
    expect(
      requiredGaps({ ...result, outcome: "not_measured", gaps: [] }),
    ).toEqual([]);
  });

  it("says why nothing was measured", () => {
    const none = { ...result, gaps: [], notCompiled: 0, notTried: 0 };
    expect(
      testStrengthComment({
        ...none,
        outcome: "not_measured",
        reason: "Python",
      }).at(-1),
    ).toBe("Test Strength: not measured (Python).");
    expect(
      testStrengthComment({
        ...none,
        outcome: "nothing_to_measure",
        languages: [],
      }).at(-1),
    ).toBe("Test Strength: nothing to measure.");
  });
});

it("quotes code whatever backticks it has", () => {
  expect(codeSpan("a")).toBe("`a`");
  expect(codeSpan("a `b` c")).toBe("``a `b` c``");
  expect(codeSpan("`${a}`")).toBe("`` `${a}` ``");
});
