import {
  caughtWithinLines,
  fairTrialKnownBugs,
  type ReviewVerdict,
  type TrialModelResult,
  type WrongBlock,
} from "@ai-office/shared";

import type { TrialReview } from "./store.ts";

// How a Reviewer Trial is scored (Reviewer trials PRD, FR-375, FR-378):
// pure functions, over what a Model's verdict blocked and the bugs known.

/** Where a Known Bug is. */
export interface BugPlace {
  readonly path: string;
  readonly line: number;
}

/**
 * A verdict against a pull request's Known Bugs: a bug is caught by a
 * blocking comment on its file within 10 lines of it, and a blocking
 * comment near no Known Bug is a wrong block. Nits count for nothing.
 */
export function scoreVerdict(
  bugs: readonly BugPlace[],
  verdict: ReviewVerdict,
): { readonly caught: number; readonly wrongBlocks: readonly WrongBlock[] } {
  const near = (bug: BugPlace, comment: BugPlace): boolean =>
    bug.path === comment.path &&
    Math.abs(bug.line - comment.line) <= caughtWithinLines;
  const blocking = verdict.comments.filter(
    ({ severity }) => severity === "blocking",
  );
  return {
    caught: bugs.filter((bug) => blocking.some((comment) => near(bug, comment)))
      .length,
    wrongBlocks: blocking
      .filter((comment) => !bugs.some((bug) => near(bug, comment)))
      .map(({ path, line, body }) => ({ path, line, body })),
  };
}

export interface TrialComparison {
  readonly comparedBugs: number;
  readonly comparedPullRequests: number;
  readonly tooFew: boolean;
  /** In the order the Models were chosen. */
  readonly results: readonly TrialModelResult[];
}

/** A trial's reviews, added up for each Model. */
export function compareModels(
  models: readonly string[],
  reviews: readonly TrialReview[],
): TrialComparison {
  // Every Model has the same pull requests, so any one's rows count them.
  const ofOne = reviews.filter(({ model }) => model === models[0]);
  const comparedBugs = ofOne.reduce((total, { bugs }) => total + bugs, 0);
  return {
    comparedBugs,
    comparedPullRequests: ofOne.length,
    tooFew: comparedBugs < fairTrialKnownBugs,
    results: models.map((model) => {
      const own = reviews.filter((review) => review.model === model);
      const sum = (of: (review: TrialReview) => number): number =>
        own.reduce((total, review) => total + of(review), 0);
      return {
        model,
        caught: sum(({ caught }) => caught),
        wrongBlocks: own.flatMap(({ pullRequest, wrongBlocks }) =>
          wrongBlocks.map((block) => ({ pullRequest, ...block })),
        ),
        unreadable: sum(({ readable }) => (readable ? 0 : 1)),
        tokens: sum(({ tokens }) => tokens),
        // One review of no known cost leaves the total unknown.
        cost: own.some(({ cost }) => cost === null)
          ? null
          : sum(({ cost }) => cost ?? 0),
      };
    }),
  };
}
