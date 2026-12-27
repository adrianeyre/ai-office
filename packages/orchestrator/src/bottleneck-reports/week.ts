import {
  minReportIssues,
  reportStages,
  waitingPlaces,
  type BottleneckFigures,
  type IssueSize,
  type ReportStage,
  type ReportTime,
  type WaitingPlace,
} from "@ai-office/shared";

import type { Course, Stretch } from "./course.ts";

// A week's figures (Bottleneck Report PRD, FR-617 to FR-620): sums over the
// courses of the issues that finished in it.

/** A finished issue: its course, and what its rework used. */
export interface FinishedIssue {
  readonly issue: number;
  readonly size: IssueSize | null;
  /** The Role that worked each Stage of it, where one did. */
  readonly roles: Partial<Record<ReportStage, string>>;
  readonly course: Course;
  readonly reworkTokens: number;
  readonly reworkCostUsd: number;
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

export function medianOf(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1
    ? upper
    : Math.round(((sorted[middle - 1] ?? 0) + upper) / 2);
}

export const lengthOf = ({ from, to }: Pick<Stretch, "from" | "to">): number =>
  to - from;

/** How long one issue waited in a place. */
export const waitedIn = (course: Course, place: WaitingPlace): number =>
  sum(
    course.stretches
      .filter((stretch) => stretch.place === place && !stretch.working)
      .map(lengthOf),
  );

/** The stretches of rework, those that follow each other joined. */
export function reworkSpans(
  course: Course,
): { readonly from: number; readonly to: number }[] {
  const spans: { from: number; to: number }[] = [];
  for (const { rework, from, to } of course.stretches) {
    if (!rework) {
      continue;
    }
    const last = spans.at(-1);
    if (last?.to === from) {
      last.to = to;
    } else {
      spans.push({ from, to });
    }
  }
  return spans;
}

const after = (round: number): number => Math.max(0, round - 1);

export function figuresOf(issues: readonly FinishedIssue[]): BottleneckFigures {
  const timeOf = (picked: (stretch: Stretch) => boolean): ReportTime => {
    const each = issues
      .map(({ course }) => sum(course.stretches.filter(picked).map(lengthOf)))
      .filter((ms) => ms > 0);
    return { medianMs: medianOf(each), totalMs: sum(each) };
  };
  const byPlace = <Place extends WaitingPlace>(
    places: readonly Place[],
    working: boolean,
  ) =>
    Object.fromEntries(
      places.map((place) => [
        place,
        timeOf(
          (stretch) => stretch.place === place && stretch.working === working,
        ),
      ]),
    ) as Record<Place, ReportTime>;
  const all = issues.flatMap(({ course }) => course.stretches);
  const redone = issues.filter(({ course }) =>
    course.stretches.some(({ rework }) => rework),
  );
  return {
    issues: issues.length,
    totalMs: sum(all.map(lengthOf)),
    working: byPlace(reportStages, true),
    waiting: byPlace(waitingPlaces, false),
    unknownMs: sum(all.filter(({ place }) => place === null).map(lengthOf)),
    rework: {
      issues: redone.length,
      reviewRounds: sum(
        issues.map(({ course }) => after(course.rounds.review)),
      ),
      qaRounds: sum(issues.map(({ course }) => after(course.rounds.qa))),
      designRounds: sum(
        issues.map(({ course }) => after(course.rounds.design)),
      ),
      ms: sum(all.filter(({ rework }) => rework).map(lengthOf)),
      tokens: sum(issues.map(({ reworkTokens }) => reworkTokens)),
      costUsd:
        Math.round(
          sum(issues.map(({ reworkCostUsd }) => reworkCostUsd)) * 1e6,
        ) / 1e6,
    },
  };
}

export const tooFewIssues = (figures: BottleneckFigures): boolean =>
  figures.issues < minReportIssues;
