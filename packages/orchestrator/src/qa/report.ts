import { specCriterionId, type QaResult } from "@ai-office/shared";

import { withoutProposals } from "../memory/memory.ts";
import { maxHandoffPart } from "../review/handoff.ts";
import { excusesOf } from "../test-strength/report.ts";

// The QA Agent's report (PRD FR-28): it ends its run with a `<qa-report>`
// block, saying whether its checks pass, what it found, and for a failure
// the steps that reproduce it. It is the Agent's own text, so untrusted:
// only the block's parts are read, and each is cut to length. Entries it
// proposes for the repository's memory, between `<memory>` markers, and a
// Guideline it proposes, in a `<guideline>` block, are not part of it
// (`proposedMemory` and `proposedGuideline` read them).
//
// For an issue filed from a Spec (Guidelines, Specs and Hooks PRD,
// FR-116), the report also lists each of the issue's Acceptance Criteria
// by its id, passed or failed, under `Criteria:`. Every criterion the
// issue has is read from it, in the issue's order: one the report does
// not list, or lists with neither pass nor fail, has no test, so fails.
// Any criterion failed fails the round, whatever its `Result:` says. Ids
// the issue does not have are ignored.

/** How one Acceptance Criterion fared in QA. */
export interface QaCriterion {
  /** Its id, such as "R2.3". */
  readonly id: string;
  readonly result: QaResult;
  /** Whether it failed for having no test: not in the report, or neither passed nor failed. */
  readonly untested: boolean;
}

/** What QA found in one round. */
export interface QaReport {
  readonly result: QaResult;
  readonly summary: string;
  /** The steps that reproduce a failure; empty for a pass, or none given. */
  readonly steps: string;
  /**
   * Each of the issue's Acceptance Criteria, for an issue filed from a
   * Spec, in the issue's order; none for an issue from no Spec.
   */
  readonly criteria?: readonly QaCriterion[];
  /**
   * Whether it followed the repository's `verify` Skill, and the steps
   * that failed (FR-151): only when it was asked to follow one.
   */
  readonly verification?: QaVerification;
  /**
   * The Planted Breaks QA says no test could notice, by id, with why (Test
   * Strength PRD, FR-422): only when it was given some.
   */
  readonly excuses?: ReadonlyMap<string, string>;
  /**
   * What AI Office's own checks fail the round for, whatever the Agent
   * found: Test Strength where it is required, and Regression Budgets.
   */
  readonly failures?: readonly QaFailure[];
}

/** One of AI Office's own checks failing a round of QA. */
export interface QaFailure {
  /** What fails, as a sentence. */
  readonly what: string;
  /** Each thing to put right, naming its place. */
  readonly causes: readonly string[];
}

/** The report, failed for what AI Office's own checks found, if anything. */
export const withFailures = (
  report: QaReport,
  failures: readonly QaFailure[],
): QaReport =>
  failures.length === 0 ? report : { ...report, result: "fail", failures };

/** What a failed round is recorded as finding, and how to see it. */
export const recordedFinding = ({
  summary,
  steps,
  failures = [],
}: QaReport): Pick<QaReport, "summary" | "steps"> => ({
  summary: [summary, ...failures.map(({ what }) => what)].join(" "),
  steps: [
    ...(steps === "" ? [] : [steps]),
    ...failures.map(({ what, causes }) =>
      [what, ...causes.map((cause) => `- ${cause}`)].join("\n"),
    ),
  ].join("\n\n"),
});

/** What QA said of the repository's `verify` Skill (FR-151). */
export interface QaVerification {
  readonly followed: boolean;
  /** Why not, when it did not follow it; empty otherwise. */
  readonly why: string;
  /** Each step that failed, as QA wrote it. */
  readonly failedSteps: readonly string[];
}

/** The most failed steps a report keeps. */
const maxFailedSteps = 20;

/** What a report's `Verification:` part says (FR-151). */
export function verificationOf(text: string): QaVerification {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const [first = "", ...rest] = lines;
  const notFollowed =
    /^\W*(not followed|did not follow|didn't follow|no\b)/i.test(first);
  const followed = !notFollowed && /^\W*(followed|yes)\b/i.test(first);
  const failedSteps = [first, ...rest]
    .flatMap((line) => {
      const step = /^[-*]\s+(.+)$/.exec(line)?.[1]?.trim();
      return step === undefined || step === "" ? [] : [part(step)];
    })
    .slice(0, maxFailedSteps);
  return {
    followed,
    why: followed
      ? ""
      : part(
          first.replace(
            /^\W*(not followed|did not follow|didn't follow|no)\W*/i,
            "",
          ),
        ),
    failedSteps,
  };
}

const part = (text: string): string => {
  const trimmed = text.trim();
  return trimmed.length <= maxHandoffPart
    ? trimmed
    : `${trimmed.slice(0, maxHandoffPart - 1)}…`;
};

/** An id in a report, and what follows it up to the next id. */
const mentions = /\b(R\d+\.\d+)\b([\s\S]*?)(?=\bR\d+\.\d+\b|$)/gi;
/** Passed or failed, as the first word after an id. */
const outcome =
  /^[\s:*_`~=>|()[\]\-\u2013\u2014]*(pass|fail)(?:ed|es|s|ing)?\b/i;

/**
 * Each of `ids` as a report's `Criteria:` part has it (FR-116): passed
 * only when it is listed as passed, and never as failed; failed when
 * listed as failed, or untested when it is not listed, or with neither.
 */
export function criteriaOf(
  part: string,
  ids: readonly string[],
): QaCriterion[] {
  const said = new Map<string, QaResult | "neither">();
  for (const [, id = "", after = ""] of part.matchAll(mentions)) {
    const key = id.toUpperCase();
    const found = outcome.exec(after)?.[1]?.toLowerCase();
    const result =
      found === "pass" ? "pass" : found === "fail" ? "fail" : "neither";
    const before = said.get(key);
    // A failure, said anywhere, outweighs a pass.
    said.set(
      key,
      before === "fail" || result === "fail"
        ? "fail"
        : before === "pass" || result === "pass"
          ? "pass"
          : "neither",
    );
  }
  const wanted = [...new Set(ids.map((id) => id.trim().toUpperCase()))];
  return wanted.map((id) => {
    const result = said.get(id);
    return result === "pass" || result === "fail"
      ? { id, result, untested: false }
      : { id, result: "fail", untested: true };
  });
}

/**
 * The last `<qa-report>` block in an Agent's text, from its `Result:`,
 * `Summary:` and `Steps:` lines (each running to the next); undefined when
 * there is none, or its result is neither pass nor fail. Given the issue's
 * Acceptance Criteria (for an issue filed from a Spec), it reads each from
 * the `Criteria:` part too, and fails the report if any fails.
 */
export function parseQaReport(
  text: string | null,
  criteria?: readonly string[],
  verifySkill = false,
  breakIds: ReadonlySet<string> = new Set(),
): QaReport | undefined {
  const blocks = [
    ...(text ?? "").matchAll(/<qa-report>([\s\S]*?)<\/qa-report>/gi),
  ];
  const last = blocks.at(-1)?.[1];
  if (last === undefined) {
    return undefined;
  }
  const block = withoutProposals(last);
  const found: Partial<
    Record<
      "result" | "summary" | "criteria" | "verification" | "breaks" | "steps",
      string
    >
  > = {};
  let current: keyof typeof found | undefined;
  // `Criteria:` is a part only of the report on an issue from a Spec, and
  // `Verification:` only where QA was asked to follow a verify Skill, and
  // `Breaks:` only where it was given breaks no test noticed.
  const names = [
    "result",
    "summary",
    ...(criteria === undefined ? [] : ["criteria"]),
    ...(verifySkill ? ["verification"] : []),
    ...(breakIds.size > 0 ? ["breaks"] : []),
    "steps",
  ].join("|");
  const parts = new RegExp(`^\\s*[-*]?\\s*(${names})\\s*:\\s*(.*)$`, "i");
  for (const line of block.split("\n")) {
    const start = parts.exec(line);
    if (start !== null) {
      current = start[1]?.toLowerCase() as keyof typeof found;
      found[current] = start[2] ?? "";
    } else if (current !== undefined) {
      found[current] = `${found[current] ?? ""}\n${line}`;
    }
  }
  const verdict = /^\W*(pass|fail)(?:ed|es|ing)?\b/i
    .exec(found.result?.trim() ?? "")?.[1]
    ?.toLowerCase();
  if (verdict !== "pass" && verdict !== "fail") {
    return undefined;
  }
  const ids = criteria?.flatMap((criterion) => {
    const id = specCriterionId(criterion);
    return id === undefined ? [] : [id];
  });
  const fared =
    ids === undefined ? undefined : criteriaOf(found.criteria ?? "", ids);
  // Any criterion failed, or untested, fails the round.
  const result =
    fared?.some(({ result: one }) => one === "fail") === true
      ? "fail"
      : verdict;
  const steps = part(found.steps ?? "");
  return {
    result,
    summary: part(found.summary ?? "") || "No summary given.",
    steps: result === "pass" || /^none\.?$/i.test(steps) ? "" : steps,
    ...(fared === undefined ? {} : { criteria: fared }),
    ...(verifySkill
      ? { verification: verificationOf(found.verification ?? "") }
      : {}),
    ...(breakIds.size > 0
      ? { excuses: excusesOf(found.breaks ?? "", breakIds) }
      : {}),
  };
}
