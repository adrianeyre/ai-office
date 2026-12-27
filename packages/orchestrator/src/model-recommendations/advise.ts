import {
  maxPointsWorse,
  minPercentCheaper,
  minRecommendationIssues,
  type ModelRecord,
  type RecommendationAdvice,
} from "@ai-office/shared";

import type { ScorecardEntry } from "../scorecard/store.ts";

// What the Scorecard's records say of the Models that did a Role's issues of
// one Size (Model recommendations PRD, FR-506 to FR-511): pure sums, and no
// Model is asked.

/** A Model's record, with what its sums need. */
export interface Tally extends ModelRecord {
  /** All its finished issues cost, the unmerged ones too. */
  readonly cost: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** What so many tokens cost with a Model; null when it has no price. */
export type Estimate = (
  model: string,
  tokens: { readonly input: number; readonly output: number },
) => number | null;

const priced = (estimate: Estimate, model: string): boolean =>
  estimate(model, { input: 1, output: 1 }) !== null;

/**
 * Each Model's finished issues among `entries`, which are of one Floor, Role
 * and Size. An issue counts once, for the Model that did most of it: an agent
 * tool asks a small Model for small things on every issue, which is not that
 * Model's work. The issue's whole cost goes with it. Attempts that lost
 * (Competing Attempts) are left out.
 */
export function talliesOf(
  entries: readonly ScorecardEntry[],
  estimate: Estimate,
): Tally[] {
  const issues = new Map<number, ScorecardEntry[]>();
  for (const entry of entries) {
    if (
      entry.model !== "" &&
      ((entry.attemptsLost ?? 0) === 0 || (entry.attemptsWon ?? 0) > 0)
    ) {
      issues.set(entry.issue, [...(issues.get(entry.issue) ?? []), entry]);
    }
  }
  const byModel = new Map<string, ScorecardEntry[][]>();
  for (const rows of issues.values()) {
    const tokens = new Map<string, number>();
    for (const row of rows) {
      tokens.set(
        row.model,
        (tokens.get(row.model) ?? 0) + row.inputTokens + row.outputTokens,
      );
    }
    const [most] = [...tokens].sort(
      ([a, some], [b, more]) => more - some || a.localeCompare(b),
    );
    if (most !== undefined) {
      byModel.set(most[0], [...(byModel.get(most[0]) ?? []), rows]);
    }
  }
  return [...byModel]
    .map(([model, worked]): Tally => {
      const rows = worked.flat();
      const sum = (value: (row: ScorecardEntry) => number) =>
        rows.reduce((total, row) => total + value(row), 0);
      const merged = worked.filter(
        ([first]) => first?.outcome === "merged",
      ).length;
      const cost = sum(({ estimatedCostUsd }) => estimatedCostUsd);
      return {
        model,
        finished: worked.length,
        merged,
        costPerMerged:
          merged === 0 || !priced(estimate, model) ? null : cost / merged,
        cost,
        inputTokens: sum(({ inputTokens }) => inputTokens),
        outputTokens: sum(({ outputTokens }) => outputTokens),
      };
    })
    .sort((a, b) => b.finished - a.finished || a.model.localeCompare(b.model));
}

export const emptyTally = (model: string): Tally => ({
  model,
  finished: 0,
  merged: 0,
  costPerMerged: null,
  cost: 0,
  inputTokens: 0,
  outputTokens: 0,
});

export const recordOf = (tally: ModelRecord): ModelRecord => ({
  model: tally.model,
  finished: tally.finished,
  merged: tally.merged,
  costPerMerged: tally.costPerMerged,
});

/** Merged of finished, compared in whole numbers so that 5 points is 5. */
const goodEnough = (today: ModelRecord, other: ModelRecord): boolean =>
  other.merged * 100 * today.finished >=
  (today.merged * 100 - maxPointsWorse * today.finished) * other.finished;

/** With a billionth of a dollar's grace, as costs are sums of fractions. */
const cheapEnough = (today: number, other: number): boolean =>
  other <= (today * (100 - minPercentCheaper)) / 100 + 1e-9;

const rounded = (value: number): number => Math.round(value * 10) / 10;

export interface Choice {
  readonly aiProvider: string;
  readonly model: string;
}

/** What to say of `today`'s Model, beside the others' records (FR-508). */
export function advise(options: {
  readonly today: Tally;
  readonly others: readonly Tally[];
  /** The Models that can be chosen now, with their AI Providers. */
  readonly choices: readonly Choice[];
  /** Today's Model's AI Provider. */
  readonly aiProvider: string;
  /** Whether a Coder Trial can try a Model for it (FR-510). */
  readonly canTry: boolean;
  readonly estimate: Estimate;
}): RecommendationAdvice {
  const { today, others, estimate } = options;
  if (today.finished < minRecommendationIssues) {
    return {
      kind: "too_few",
      model: today.model,
      needed: minRecommendationIssues - today.finished,
    };
  }
  if (!priced(estimate, today.model)) {
    return { kind: "none", why: "no_price" };
  }
  const costToday = today.costPerMerged;
  if (costToday === null) {
    return { kind: "none", why: "none_merged" };
  }
  /** Its AI Provider: today's own, if that offers it. */
  const providerOf = (model: string): string | undefined => {
    const offered = options.choices.filter((choice) => choice.model === model);
    return (
      offered.find(({ aiProvider }) => aiProvider === options.aiProvider) ??
      offered[0]
    )?.aiProvider;
  };
  const offered = others.flatMap((tally) => {
    const aiProvider = providerOf(tally.model);
    return aiProvider === undefined ? [] : [{ tally, aiProvider }];
  });

  const [best] = offered
    .flatMap(({ tally, aiProvider }) =>
      tally.finished >= minRecommendationIssues &&
      tally.costPerMerged !== null &&
      goodEnough(today, tally) &&
      cheapEnough(costToday, tally.costPerMerged)
        ? [{ tally, aiProvider, cost: tally.costPerMerged }]
        : [],
    )
    .sort((a, b) => a.cost - b.cost);
  if (best !== undefined) {
    return {
      kind: "change",
      aiProvider: best.aiProvider,
      record: recordOf(best.tally),
      points: rounded(
        (best.tally.merged / best.tally.finished -
          today.merged / today.finished) *
          100,
      ),
      percentCheaper: rounded((1 - best.cost / costToday) * 100),
      saving: costToday - best.cost,
    };
  }

  // Cheaper by its price, for the very tokens today's Model used.
  const used = { input: today.inputTokens, output: today.outputTokens };
  const priceToday = estimate(today.model, used) ?? 0;
  const known = new Set([today.model, ...others.map(({ model }) => model)]);
  const untried = [
    ...offered.filter(({ tally }) => tally.finished < minRecommendationIssues),
    // Never used here: only of its own AI Provider, which it works with now.
    ...options.choices
      .filter(
        ({ aiProvider, model }) =>
          aiProvider === options.aiProvider && !known.has(model),
      )
      .map(({ aiProvider, model }) => ({
        tally: emptyTally(model),
        aiProvider,
      })),
  ]
    .flatMap(({ tally, aiProvider }) => {
      const price = estimate(tally.model, used);
      return price !== null && cheapEnough(priceToday, price)
        ? [{ tally, aiProvider, price }]
        : [];
    })
    // The one with most of a record; then the least step down in price.
    .sort((a, b) => b.tally.finished - a.tally.finished || b.price - a.price);
  const [next] = untried;
  if (next !== undefined && options.canTry) {
    return {
      kind: "trial",
      aiProvider: next.aiProvider,
      record: recordOf(next.tally),
    };
  }
  if (next !== undefined && next.tally.finished > 0) {
    return {
      kind: "too_few",
      model: next.tally.model,
      needed: minRecommendationIssues - next.tally.finished,
    };
  }
  return { kind: "none", why: others.length === 0 ? "no_other" : "no_better" };
}
