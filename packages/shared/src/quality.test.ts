import { describe, expect, it } from "vitest";

import { defaultFloorSettings } from "./floors.ts";
import {
  missingForQuality,
  qualityRefusal,
  type QualityMeans,
  type QualitySettings,
} from "./quality.ts";

const everything: QualityMeans = { qaAgent: true, speedMeasured: 20 };
const nothing: QualityMeans = { qaAgent: false, speedMeasured: 0 };
const off: QualitySettings = { ...defaultFloorSettings };
const withApp: QualitySettings = {
  ...off,
  previewCommand: "pnpm start",
  previewPort: 3000,
};

describe("what a Floor lacks", () => {
  it("names the QA Agent and the Test command for Test Strength (FR-423)", () => {
    expect(missingForQuality.testStrength(off, nothing)).toEqual([
      "a QA Agent",
      "a Test command",
    ]);
    expect(missingForQuality.testStrength(off, everything)).toEqual([
      "a Test command",
    ]);
    expect(
      missingForQuality.testStrength(
        { ...off, testCommand: "pnpm test" },
        everything,
      ),
    ).toEqual([]);
  });

  it("needs a build command with its folder, or an app, for Regression Budgets (FR-525)", () => {
    const missing = (floor: Partial<QualitySettings>) =>
      missingForQuality.regressionBudgets({ ...off, ...floor }, everything);
    expect(missing({})).toEqual([
      "either a build command with the folder it builds to, or a Start command and a Port for Previews",
    ]);
    expect(missing({ budgetBuildCommand: "pnpm build" })).toEqual([
      "the folder the build command builds to",
    ]);
    expect(missing({ budgetBuildOutput: "dist" })).toEqual([
      "the build command",
    ]);
    expect(
      missing({ budgetBuildCommand: "pnpm build", budgetBuildOutput: "dist" }),
    ).toEqual([]);
    expect(missing(withApp)).toEqual([]);
  });

  it("names the QA Agent, Start command and Port for Exploratory QA (FR-549)", () => {
    expect(missingForQuality.exploratoryQa(off, nothing)).toEqual([
      "a QA Agent",
      "a Start command",
      "a Port",
    ]);
    expect(missingForQuality.exploratoryQa(withApp, everything)).toEqual([]);
  });
});

describe("a change refused", () => {
  const refusal = (
    before: Partial<QualitySettings>,
    after: Partial<QualitySettings>,
    means = everything,
  ) => qualityRefusal({ ...off, ...before }, { ...off, ...after }, means);
  const testCommand = "pnpm test";

  it("turns Test Strength on at Report only, then Required", () => {
    expect(refusal({}, { testStrength: "report" })).toBe(
      "Test Strength needs a Test command.",
    );
    expect(refusal({}, { testStrength: "report", testCommand })).toBe(
      undefined,
    );
    expect(refusal({}, { testStrength: "required", testCommand })).toBe(
      "Test Strength starts at Report only. Choose Required after that.",
    );
    expect(
      refusal(
        { testStrength: "report", testCommand },
        { testStrength: "required", testCommand },
      ),
    ).toBe(undefined);
  });

  it("always lets one be turned off, and other settings change", () => {
    expect(refusal({ testStrength: "required" }, {}, nothing)).toBe(undefined);
    expect(
      refusal(
        { testStrength: "report", exploratoryQa: true },
        { testStrength: "report", exploratoryQa: true, testCommand },
        nothing,
      ),
    ).toBe(undefined);
  });

  it("lets page speed block only after 20 pull requests were measured (FR-532)", () => {
    const at = (speedMeasured: number) =>
      refusal(
        {},
        { budgetSpeedBlocks: true },
        { qaAgent: true, speedMeasured },
      );
    expect(at(19)).toBe(
      "Page speed can block after 20 pull requests were measured. There are 19 so far.",
    );
    expect(at(20)).toBe(undefined);
    expect(at(21)).toBe(undefined);
  });

  it("names what Regression Budgets and Exploratory QA lack", () => {
    expect(refusal({}, { regressionBudgets: true }, nothing)).toBe(
      "Regression Budgets need a QA Agent and either a build command with the folder it builds to, or a Start command and a Port for Previews.",
    );
    expect(refusal({}, { exploratoryQa: true }, nothing)).toBe(
      "Exploratory QA needs a QA Agent, a Start command and a Port.",
    );
    expect(refusal({}, { ...withApp, exploratoryQa: true })).toBe(undefined);
  });
});
