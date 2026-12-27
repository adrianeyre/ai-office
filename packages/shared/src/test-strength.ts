import { z } from "zod";

// Test Strength (its own PRD, FR-413 to FR-424): the share of Planted
// Breaks in a pull request's changed lines that its tests noticed. The
// server and the web app share these.

/** What a Floor does with it (FR-423). */
export const testStrengthSettings = ["off", "report", "required"] as const;
export type TestStrengthSetting = (typeof testStrengthSettings)[number];

export const testStrengthSettingLabels: Record<TestStrengthSetting, string> = {
  off: "Off",
  report: "Report only",
  required: "Required",
};

export const testStrengthSettingSchema = z.enum(testStrengthSettings, {
  error: "Test Strength is off, report or required.",
});

/** How long measuring may take, in minutes (FR-419). */
export const defaultTestStrengthMinutes = 15;
export const testStrengthMinutesSchema = z
  .number({ error: "Test Strength's time limit is a number of minutes." })
  .int({ error: "Test Strength's time limit is a whole number of minutes." })
  .min(5, { error: "Test Strength's time limit is at least 5 minutes." })
  .max(60, { error: "Test Strength's time limit is at most 60 minutes." });

/** The most Planted Breaks made for one pull request (FR-416). */
export const maxPlantedBreaks = 30;

/** The fixed rules that make Planted Breaks (FR-415). */
export const plantedBreakRules = [
  "comparison_boundary",
  "comparison_direction",
  "condition_negated",
  "logic_swapped",
  "arithmetic_swapped",
  "return_replaced",
  "call_removed",
] as const;
export type PlantedBreakRule = (typeof plantedBreakRules)[number];

export const plantedBreakRuleNames: Record<PlantedBreakRule, string> = {
  comparison_boundary: "comparison's boundary changed",
  comparison_direction: "comparison's direction changed",
  condition_negated: "condition negated",
  logic_swapped: "&& and || swapped",
  arithmetic_swapped: "arithmetic swapped",
  return_replaced: "returned value replaced",
  call_removed: "call removed",
};

/** The most of a line, or of a reason, that is kept. */
export const maxBreakText = 200;
export const maxExcuse = 500;

/**
 * What became of a break no test noticed at first (FR-421, FR-422): left as
 * it was, filled by a test plain code saw notice it, or said by QA to
 * change nothing a test could see. An excused one is still listed.
 */
export const gapStates = ["unnoticed", "filled", "excused"] as const;
export type GapState = (typeof gapStates)[number];

const count = z.number().int().min(0);

export const testStrengthGapSchema = z.object({
  /** Such as "B3", as QA was given it. */
  id: z.string().min(1).max(10),
  path: z.string().min(1).max(1000),
  line: z.number().int().positive(),
  rule: z.enum(plantedBreakRules),
  before: z.string().max(maxBreakText),
  after: z.string().max(maxBreakText),
  state: z.enum(gapStates),
  /** Why QA excused it; empty otherwise. */
  reason: z.string().max(maxExcuse),
});
export type TestStrengthGap = z.infer<typeof testStrengthGapSchema>;

export const testStrengthOutcomes = [
  "measured",
  "nothing_to_measure",
  "not_measured",
] as const;

/** A pull request's Test Strength (FR-420). */
export const testStrengthResultSchema = z.object({
  outcome: z.enum(testStrengthOutcomes),
  /** Why it was not measured; empty when it was. */
  reason: z.string().max(500),
  /** Breaks noticed out of those tried, before QA added any test. */
  noticed: count,
  tried: count,
  /** Left out of the count, as the code no longer compiled. */
  notCompiled: count,
  /** Not tried, as the time ran out. */
  notTried: count,
  /** Every break no test noticed at first. */
  gaps: z.array(testStrengthGapSchema).max(maxPlantedBreaks),
  /** The languages of changed files it cannot measure. */
  languages: z.array(z.string().max(50)).max(20),
  /** The version of the rules that made the breaks. */
  rulesVersion: z.number().int().positive(),
});
export type TestStrengthResult = z.infer<typeof testStrengthResultSchema>;

/** The result kept for one round of QA, as the API sends it. */
export const testStrengthRecordSchema = z.object({
  issue: z.number().int().positive(),
  pullRequest: z.number().int().positive(),
  /** The round of QA it was measured in. */
  round: z.number().int().positive(),
  /** The commit measured, before QA added any test. */
  headSha: z.string(),
  /** The commit with QA's tests, which filled gaps were checked on. */
  checkedSha: z.string(),
  result: testStrengthResultSchema,
  createdAt: z.iso.datetime({ offset: true }),
});
export type TestStrengthRecord = z.infer<typeof testStrengthRecordSchema>;

/** The result in words (FR-420): "18 of 20", or why there is none. */
export function testStrengthText(result: TestStrengthResult): string {
  switch (result.outcome) {
    case "measured":
      return `${String(result.noticed)} of ${String(result.tried)}`;
    case "nothing_to_measure":
      return "nothing to measure";
    case "not_measured":
      return `not measured (${result.reason})`;
  }
}

/** What the count leaves out, as sentences; none when it left out nothing. */
export function testStrengthNotes(result: TestStrengthResult): string[] {
  const breaks = (many: number): string =>
    `${String(many)} ${many === 1 ? "break" : "breaks"}`;
  return [
    ...(result.notTried === 0
      ? []
      : [
          `${breaks(result.notTried)} ${result.notTried === 1 ? "was" : "were"} not tried, as the time ran out.`,
        ]),
    ...(result.notCompiled === 0
      ? []
      : [
          `${breaks(result.notCompiled)} did not compile, so ${result.notCompiled === 1 ? "is" : "are"} not counted.`,
        ]),
    ...(result.outcome === "not_measured" || result.languages.length === 0
      ? []
      : [`Not measured: the changes in ${result.languages.join(", ")}.`]),
  ];
}

/** The gaps nobody has filled or excused: what Required fails a round for. */
export const openGaps = (result: TestStrengthResult): TestStrengthGap[] =>
  result.gaps.filter(({ state }) => state === "unnoticed");
