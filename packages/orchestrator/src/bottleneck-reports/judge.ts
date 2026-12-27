import {
  clearDifference,
  minJudgedIssues,
  type BottleneckOutcome,
} from "@ai-office/shared";

import { medianOf } from "./week.ts";

// Whether an applied suggestion helped (Bottleneck Report PRD, FR-524): the
// middle wait it aimed at, over the issues that finished before it and
// those after.

export interface Compared {
  readonly outcome: Exclude<BottleneckOutcome, "cannot_tell">;
  readonly beforeMs: number;
  readonly afterMs: number;
}

/**
 * Compares how long each issue waited before and after; undefined when
 * either has too few, or none waited before.
 */
export function compareWaits(
  before: readonly number[],
  after: readonly number[],
): Compared | undefined {
  if (before.length < minJudgedIssues || after.length < minJudgedIssues) {
    return undefined;
  }
  const mean = (values: readonly number[]): number =>
    Math.round(
      values.reduce((total, value) => total + value, 0) / values.length,
    );
  // When most did not wait there at all, the mean tells what the middle
  // one cannot.
  const of = medianOf(before) === 0 ? mean : medianOf;
  const beforeMs = of(before);
  const afterMs = of(after);
  if (beforeMs === 0) {
    return undefined;
  }
  // In whole thousandths, so that exactly a fifth counts as one.
  const change = Math.round(((afterMs - beforeMs) / beforeMs) * 1000) / 1000;
  return {
    outcome:
      change <= -clearDifference
        ? "helped"
        : change >= clearDifference
          ? "worse"
          : "no_difference",
    beforeMs,
    afterMs,
  };
}
