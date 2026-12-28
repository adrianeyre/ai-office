import type { RiskScore } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import {
  riskHeldBack,
  riskOf,
  riskRulesVersion,
  type ModelRecord,
  type RiskInputs,
} from "./risk.ts";

// The Risk Score's rules (its PRD, FR-426 to FR-430): each limit at, below
// and above it, and each input missing.

const record: ModelRecord = {
  model: "claude-opus-5-6",
  size: "small",
  merged: 20,
  broke: 1,
};

/** What scores Low, with some of it changed. */
const inputs = (changes: Partial<RiskInputs> = {}): RiskInputs => ({
  headSha: "c0ffee1",
  sensitive: [],
  lines: 14,
  everyFile: true,
  dependentFiles: { value: 0 },
  testStrength: { value: { noticed: 6, tried: 6, languages: [] } },
  rounds: { value: 1 },
  records: [{ value: record }],
  ...changes,
});

const scoreOf = (changes: Partial<RiskInputs>): RiskScore =>
  riskOf(inputs(changes)).score;
const textsOf = (changes: Partial<RiskInputs>): string[] =>
  riskOf(inputs(changes)).reasons.map(({ text }) => text);
const strength = (
  noticed: number,
  tried: number,
  languages: string[] = [],
) => ({
  testStrength: { value: { noticed, tried, languages } },
});
const modelRecord = (merged: number, broke: number) => ({
  records: [{ value: { ...record, merged, broke } }],
});

describe("Low", () => {
  it("needs every rule to hold, and lists them all with their values", () => {
    expect(riskOf(inputs())).toEqual({
      score: "low",
      headSha: "c0ffee1",
      rulesVersion: riskRulesVersion,
      reasons: [
        "It changes no sensitive path.",
        "It changes 14 lines, at most 200.",
        "No other file uses what it changes.",
        "Its Test Strength is 6 of 6 (100%), at least 85%.",
        "It took 1 round of review, at most 2.",
        "1 of claude-opus-5-6's 20 merged Small issues broke the default branch, at most 5%.",
      ].map((text) => ({ score: "low", text })),
    });
  });

  it("holds with nothing for Test Strength to measure", () => {
    expect(scoreOf({ testStrength: { value: null } })).toBe("low");
  });
});

describe("each limit, at, below and above it (FR-426, FR-427)", () => {
  it.each<[string, Partial<RiskInputs>, RiskScore]>([
    ["199 lines", { lines: 199 }, "low"],
    ["200 lines", { lines: 200 }, "low"],
    ["201 lines", { lines: 201 }, "medium"],
    ["799 lines", { lines: 799 }, "medium"],
    ["800 lines", { lines: 800 }, "medium"],
    ["801 lines", { lines: 801 }, "high"],
    ["4 other files", { dependentFiles: { value: 4 } }, "low"],
    ["5 other files", { dependentFiles: { value: 5 } }, "low"],
    ["6 other files", { dependentFiles: { value: 6 } }, "medium"],
    ["19 other files", { dependentFiles: { value: 19 } }, "medium"],
    ["20 other files", { dependentFiles: { value: 20 } }, "medium"],
    ["21 other files", { dependentFiles: { value: 21 } }, "high"],
    ["Test Strength of 86%", strength(86, 100), "low"],
    ["Test Strength of 85%", strength(17, 20), "low"],
    ["Test Strength of 84%", strength(84, 100), "medium"],
    ["Test Strength of 61%", strength(61, 100), "medium"],
    ["Test Strength of 60%", strength(6, 10), "medium"],
    ["Test Strength of 59%", strength(59, 100), "high"],
    ["1 round", { rounds: { value: 1 } }, "low"],
    ["2 rounds", { rounds: { value: 2 } }, "low"],
    ["3 rounds", { rounds: { value: 3 } }, "medium"],
    ["4 rounds", { rounds: { value: 4 } }, "medium"],
    ["5 rounds", { rounds: { value: 5 } }, "high"],
    ["6 rounds", { rounds: { value: 6 } }, "high"],
    ["19 merged issues", modelRecord(19, 0), "medium"],
    ["20 merged issues", modelRecord(20, 0), "low"],
    ["21 merged issues", modelRecord(21, 0), "low"],
    ["4% broke it", modelRecord(25, 1), "low"],
    ["5% broke it", modelRecord(20, 1), "low"],
    ["6% broke it", modelRecord(100, 6), "medium"],
  ])("%s", (_name, changes, score) => {
    expect(scoreOf(changes)).toBe(score);
  });

  it("is High for a sensitive path, naming it and its glob", () => {
    expect(
      textsOf({
        sensitive: [{ path: "src/auth/session.ts", pattern: "**/auth/**" }],
      }),
    ).toEqual([
      "It changes a sensitive path `src/auth/session.ts` (`**/auth/**`).",
    ]);
    expect(
      textsOf({
        sensitive: [
          { path: "src/auth/session.ts", pattern: "**/auth/**" },
          { path: "src/auth/login.ts", pattern: "**/auth/**" },
        ],
      }),
    ).toEqual([
      "It changes 2 sensitive paths, such as `src/auth/session.ts` (`**/auth/**`).",
    ]);
  });
});

describe("what was not measured (FR-428)", () => {
  const missing = { missing: "It could not be read." };

  it.each<[string, Partial<RiskInputs>, string]>([
    ["Dependent Code", { dependentFiles: missing }, missing.missing],
    ["Test Strength", { testStrength: missing }, missing.missing],
    ["the rounds", { rounds: missing }, missing.missing],
    ["the Model's record", { records: [missing] }, missing.missing],
    ["no Model at all", { records: [] }, "The coder's Model has no record."],
    [
      "one issue's Model of two",
      { records: [{ value: record }, missing] },
      missing.missing,
    ],
    [
      "files GitHub does not list",
      { everyFile: false },
      "It changes more files than GitHub lists, so not all count.",
    ],
    [
      "a language Test Strength cannot measure",
      strength(6, 6, ["Python"]),
      "Test Strength cannot measure its Python.",
    ],
  ])("is never Low without %s, and says so", (_name, changes, text) => {
    expect(riskOf(inputs(changes))).toMatchObject({
      score: "medium",
      reasons: [{ score: "medium", text }],
    });
  });

  it("is still High when a High rule applies", () => {
    expect(
      riskOf(
        inputs({ lines: 912, rounds: { value: 7 }, testStrength: missing }),
      ),
    ).toMatchObject({
      score: "high",
      reasons: [
        { text: "It changes 912 lines, more than 800." },
        { text: "It took 7 rounds of review: 5 or more." },
      ],
    });
  });
});

describe("the reasons on a Notice", () => {
  it("name the score, then every rule that decided it", () => {
    expect(
      riskHeldBack(riskOf(inputs({ lines: 201, rounds: { value: 3 } }))),
    ).toBe(
      "it is Medium risk: it changes 201 lines, more than 200; it took 3 rounds of review, more than 2",
    );
  });
});
