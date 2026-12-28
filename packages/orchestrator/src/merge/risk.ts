import {
  issueSizeLabels,
  type IssueSize,
  type RiskAssessment,
  type RiskReason,
  type RiskScore,
} from "@ai-office/shared";

// The Risk Score's rules (its PRD, FR-425 to FR-430; ADR 0030): how much
// care a pull request deserves, from what was measured of it and nothing
// else. No Model is asked, and nothing the pull request says of itself is
// read: neither its title, its description nor its comments are among
// what the rules are given.
//
// One High rule is enough to make it High. It is Low only when nothing
// makes it High and every Low rule holds. Anything else is Medium, and so
// is whatever could not be measured: missing evidence never makes a score
// Low (FR-428).

/** Changed with the rules, and kept with each score (FR-430). */
export const riskRulesVersion = 1;

/** FR-426: past any of these it is High. */
export const highRisk = {
  /** More lines than this. */
  lines: 800,
  /** Dependent Code in more other files than this. */
  dependentFiles: 20,
  /** Test Strength below this percentage. */
  testStrength: 60,
  /** This many rounds of the Review Loop, or more. */
  rounds: 5,
} as const;

/** FR-427: it is Low only within all of these. */
export const lowRisk = {
  lines: 200,
  dependentFiles: 5,
  /** Test Strength of at least this percentage. */
  testStrength: 85,
  rounds: 2,
  /** The coder's Model: at least this many merged issues of that Size… */
  merged: 20,
  /** …in this many days… */
  days: 90,
  /** …of which at most this percentage broke the default branch. */
  broke: 5,
} as const;

/** What was measured, or why it was not, as a sentence. */
export type Measured<Value> =
  { readonly value: Value } | { readonly missing: string };

/** What a Model's merged issues of one Size came to (FR-427). */
export interface ModelRecord {
  readonly model: string;
  readonly size: IssueSize;
  readonly merged: number;
  /** Those that broke the default branch, as Merge Watch counts them. */
  readonly broke: number;
}

/** Everything the rules are given of a pull request's head. */
export interface RiskInputs {
  readonly headSha: string;
  /** The changed paths a sensitive path matches, and that glob (FR-429). */
  readonly sensitive: readonly {
    readonly path: string;
    readonly pattern: string;
  }[];
  /** Counted as the changed-lines limit counts them. */
  readonly lines: number;
  /** Whether GitHub listed every file it changes. */
  readonly everyFile: boolean;
  /** How many other files use a name it changes. */
  readonly dependentFiles: Measured<number>;
  /** Null when there was nothing to measure. */
  readonly testStrength: Measured<{
    readonly noticed: number;
    readonly tried: number;
    /** Changed code in languages it cannot measure. */
    readonly languages: readonly string[];
  } | null>;
  readonly rounds: Measured<number>;
  /** The coder's Model's record, for each issue it closes. */
  readonly records: readonly Measured<ModelRecord>[];
}

const count = (value: number): string => value.toLocaleString("en-GB");
const plural = (many: number, one: string, more = `${one}s`): string =>
  `${count(many)} ${many === 1 ? one : more}`;
const listed = (all: readonly string[]): string =>
  new Intl.ListFormat("en-GB").format(all);

/** The longest path or glob a reason names. */
const maxNamed = 120;
const named = (text: string): string =>
  `\`${(text.length <= maxNamed ? text : `${text.slice(0, maxNamed - 1)}…`).replaceAll(/[`\p{Cc}]/gu, " ")}\``;

/** What one measured number makes of the score, both limits asked. */
const rule = (
  verdict: { readonly high: boolean; readonly low: boolean },
  texts: Record<RiskScore, string>,
): RiskReason => {
  const score = verdict.high ? "high" : verdict.low ? "low" : "medium";
  return { score, text: texts[score] };
};

const missing = (text: string): RiskReason => ({ score: "medium", text });

const linesRule = ({ lines, everyFile }: RiskInputs): RiskReason[] => {
  const what = `It changes ${plural(lines, "line")}`;
  return [
    rule(
      { high: lines > highRisk.lines, low: lines <= lowRisk.lines },
      {
        high: `${what}, more than ${count(highRisk.lines)}.`,
        medium: `${what}, more than ${count(lowRisk.lines)}.`,
        low: `${what}, at most ${count(lowRisk.lines)}.`,
      },
    ),
    ...(everyFile
      ? []
      : [
          missing("It changes more files than GitHub lists, so not all count."),
        ]),
  ];
};

const dependentRule = ({ dependentFiles }: RiskInputs): RiskReason => {
  if ("missing" in dependentFiles) {
    return missing(dependentFiles.missing);
  }
  const files = dependentFiles.value;
  const what =
    files === 0
      ? "No other file uses what it changes"
      : `${plural(files, "other file")} ${files === 1 ? "uses" : "use"} what it changes`;
  return rule(
    {
      high: files > highRisk.dependentFiles,
      low: files <= lowRisk.dependentFiles,
    },
    {
      high: `${what}, more than ${count(highRisk.dependentFiles)}.`,
      medium: `${what}, more than ${count(lowRisk.dependentFiles)}.`,
      low:
        files === 0
          ? `${what}.`
          : `${what}, at most ${count(lowRisk.dependentFiles)}.`,
    },
  );
};

const testStrengthRule = ({ testStrength }: RiskInputs): RiskReason[] => {
  if ("missing" in testStrength) {
    return [missing(testStrength.missing)];
  }
  if (testStrength.value === null) {
    return [
      { score: "low", text: "It changes nothing Test Strength measures." },
    ];
  }
  const { noticed, tried, languages } = testStrength.value;
  // Compared as whole numbers: 60% of 10 is 6 exactly.
  const atLeast = (percent: number) => noticed * 100 >= percent * tried;
  const what = `Its Test Strength is ${count(noticed)} of ${count(tried)} (${String(Math.floor((noticed * 100) / tried))}%)`;
  return [
    rule(
      {
        high: !atLeast(highRisk.testStrength),
        low: atLeast(lowRisk.testStrength),
      },
      {
        high: `${what}, below ${String(highRisk.testStrength)}%.`,
        medium: `${what}, below ${String(lowRisk.testStrength)}%.`,
        low: `${what}, at least ${String(lowRisk.testStrength)}%.`,
      },
    ),
    ...(languages.length === 0
      ? []
      : [missing(`Test Strength cannot measure its ${listed(languages)}.`)]),
  ];
};

const roundsRule = ({ rounds }: RiskInputs): RiskReason => {
  if ("missing" in rounds) {
    return missing(rounds.missing);
  }
  const what = `It took ${plural(rounds.value, "round")} of review`;
  return rule(
    {
      high: rounds.value >= highRisk.rounds,
      low: rounds.value <= lowRisk.rounds,
    },
    {
      high: `${what}: ${String(highRisk.rounds)} or more.`,
      medium: `${what}, more than ${String(lowRisk.rounds)}.`,
      low: `${what}, at most ${String(lowRisk.rounds)}.`,
    },
  );
};

/** A Model's record can keep a score from Low; it never makes one High. */
const recordRule = (record: Measured<ModelRecord>): RiskReason => {
  if ("missing" in record) {
    return missing(record.missing);
  }
  const { model, size, merged, broke } = record.value;
  const issues = `${issueSizeLabels[size]} ${merged === 1 ? "issue" : "issues"}`;
  if (merged < lowRisk.merged) {
    return missing(
      `${model} has ${count(merged)} merged ${issues} in ${String(lowRisk.days)} days, fewer than ${String(lowRisk.merged)}.`,
    );
  }
  const what = `${count(broke)} of ${model}'s ${count(merged)} merged ${issues} broke the default branch`;
  return broke * 100 <= lowRisk.broke * merged
    ? { score: "low", text: `${what}, at most ${String(lowRisk.broke)}%.` }
    : missing(`${what}, more than ${String(lowRisk.broke)}%.`);
};

const sensitiveRule = ({ sensitive }: RiskInputs): RiskReason[] => {
  const [first] = sensitive;
  if (first === undefined) {
    return [{ score: "low", text: "It changes no sensitive path." }];
  }
  const more = new Set(sensitive.map(({ path }) => path)).size - 1;
  return [
    {
      score: "high",
      text: `It changes ${more === 0 ? "a sensitive path" : `${plural(more + 1, "sensitive path")}, such as`} ${named(first.path)} (${named(first.pattern)}).`,
    },
  ];
};

/**
 * The Risk Score of a pull request's head, with every rule that decided
 * it: the High rules that apply; for Medium, each that kept it from Low;
 * and for Low, every rule, as each had to hold.
 */
export function riskOf(inputs: RiskInputs): RiskAssessment {
  const reasons = [
    ...sensitiveRule(inputs),
    ...linesRule(inputs),
    dependentRule(inputs),
    ...testStrengthRule(inputs),
    roundsRule(inputs),
    ...(inputs.records.length === 0
      ? [missing("The coder's Model has no record.")]
      : inputs.records.map(recordRule)),
  ];
  const score: RiskScore = reasons.some((reason) => reason.score === "high")
    ? "high"
    : reasons.some((reason) => reason.score === "medium")
      ? "medium"
      : "low";
  const deciding = new Map(
    reasons
      .filter((reason) => reason.score === score)
      .map((reason) => [reason.text, reason]),
  );
  return {
    score,
    reasons: [...deciding.values()].slice(0, maxReasons),
    headSha: inputs.headSha,
    rulesVersion: riskRulesVersion,
  };
}

/** As many as are kept: a large Batch's Models may each give one. */
const maxReasons = 20;

/** A reason within a sentence: "it changes 912 lines, more than 800". */
const phrase = ({ text }: RiskReason): string =>
  (text.startsWith("It") || text.startsWith("No ")
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : text
  ).replace(/\.$/, "");

/** Why a score keeps a pull request from merging automatically (FR-432). */
export const riskHeldBack = ({ score, reasons }: RiskAssessment): string =>
  `it is ${score === "high" ? "High" : score === "medium" ? "Medium" : "Low"} risk: ${reasons.map(phrase).join("; ")}`;
