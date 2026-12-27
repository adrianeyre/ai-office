import { z } from "zod";

import { explorationSchema } from "./exploratory-qa.ts";
import type { FloorSettings } from "./floors.ts";
import { budgetRecordSchema, speedBlocksAfter } from "./regression-budgets.ts";
import { riskAssessmentSchema } from "./risk-score.ts";
import { testStrengthRecordSchema } from "./test-strength.ts";

/**
 * What AI Office measured of a pull request, for its page and its Notice
 * (`GET /api/floors/:floorId/pull-requests/:pullRequest/quality`).
 */
export const pullRequestQualitySchema = z.object({
  /** Its latest Risk Score; null before it is ready to merge. */
  risk: riskAssessmentSchema.nullable(),
  /** Each of its issues' latest result. */
  testStrength: z.array(testStrengthRecordSchema),
  budgets: z.array(budgetRecordSchema),
  /** Its latest exploration. */
  exploration: explorationSchema.nullable(),
});
export type PullRequestQuality = z.infer<typeof pullRequestQualitySchema>;

/** The settings below, and what they rest on. */
export type QualitySettings = Pick<
  FloorSettings,
  | "testCommand"
  | "previewCommand"
  | "previewPort"
  | "testStrength"
  | "regressionBudgets"
  | "budgetBuildCommand"
  | "budgetBuildOutput"
  | "budgetSpeedBlocks"
  | "exploratoryQa"
>;

/** What a Floor has, beyond its settings, that they need. */
export interface QualityMeans {
  /** Whether it has a QA Agent. */
  readonly qaAgent: boolean;
  /** How many of its pull requests had their page speed measured. */
  readonly speedMeasured: number;
}

const list = (items: readonly string[]): string =>
  new Intl.ListFormat("en-GB").format(items);

const hasApp = (floor: QualitySettings): boolean =>
  floor.previewCommand.trim() !== "" && floor.previewPort !== null;

const missingApp = (floor: QualitySettings): string[] => [
  ...(floor.previewCommand.trim() === "" ? ["a Start command"] : []),
  ...(floor.previewPort === null ? ["a Port"] : []),
];

/**
 * What a Floor lacks for each of these to be turned on, in words; empty
 * when it has everything (Test Strength PRD, FR-423; Regression Budgets
 * PRD, FR-498; Exploratory QA PRD, FR-522). Floor Settings says it, and
 * the server refuses to turn one on without it.
 */
export const missingForQuality = {
  testStrength: (floor: QualitySettings, means: QualityMeans): string[] => [
    ...(means.qaAgent ? [] : ["a QA Agent"]),
    ...(floor.testCommand.trim() === "" ? ["a Test command"] : []),
  ],
  regressionBudgets: (
    floor: QualitySettings,
    means: QualityMeans,
  ): string[] => {
    const builds = floor.budgetBuildCommand.trim() !== "";
    const folder = floor.budgetBuildOutput.trim() !== "";
    return [
      ...(means.qaAgent ? [] : ["a QA Agent"]),
      ...((builds && folder) || hasApp(floor)
        ? []
        : builds
          ? ["the folder the build command builds to"]
          : folder
            ? ["the build command"]
            : [
                `either a build command with the folder it builds to, or ${list(missingApp(floor))} for Previews`,
              ]),
    ];
  },
  exploratoryQa: (floor: QualitySettings, means: QualityMeans): string[] => [
    ...(means.qaAgent ? [] : ["a QA Agent"]),
    ...missingApp(floor),
  ],
} as const;

/**
 * Why a change to a Floor's settings is refused, or undefined: turning one
 * of these on without what it needs, Test Strength straight to Required
 * (it starts at Report only), or page speed blocking before enough pull
 * requests were measured (FR-505).
 */
export function qualityRefusal(
  before: QualitySettings,
  after: QualitySettings,
  means: QualityMeans,
): string | undefined {
  const needs = (
    what: string,
    missing: readonly string[],
  ): string | undefined =>
    missing.length === 0
      ? undefined
      : `${what} ${what.endsWith("Budgets") ? "need" : "needs"} ${list(missing)}.`;
  if (after.testStrength !== before.testStrength) {
    if (before.testStrength === "off" && after.testStrength === "required") {
      return "Test Strength starts at Report only. Choose Required after that.";
    }
    const refused =
      after.testStrength === "off"
        ? undefined
        : needs("Test Strength", missingForQuality.testStrength(after, means));
    if (refused !== undefined) {
      return refused;
    }
  }
  if (after.regressionBudgets && !before.regressionBudgets) {
    const refused = needs(
      "Regression Budgets",
      missingForQuality.regressionBudgets(after, means),
    );
    if (refused !== undefined) {
      return refused;
    }
  }
  if (
    after.budgetSpeedBlocks &&
    !before.budgetSpeedBlocks &&
    means.speedMeasured < speedBlocksAfter
  ) {
    return `Page speed can block after ${String(speedBlocksAfter)} pull requests were measured. There ${means.speedMeasured === 1 ? "is" : "are"} ${String(means.speedMeasured)} so far.`;
  }
  if (after.exploratoryQa && !before.exploratoryQa) {
    return needs(
      "Exploratory QA",
      missingForQuality.exploratoryQa(after, means),
    );
  }
  return undefined;
}
