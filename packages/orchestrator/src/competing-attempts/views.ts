import {
  floorErrorCodes,
  type Competition,
  type CompetitionDetail,
  type CompetingModel,
  type Competitions,
} from "@ai-office/shared";

import { FloorError } from "../floors/errors.ts";
import type { FloorStore } from "../floors/store.ts";
import type { CompetitionRecord, CompetitionStore } from "./store.ts";

// What the Owner and the Scorecard see of Competing Attempts (its PRD,
// FR-645, FR-646).

/** How many of a Floor's latest are listed. */
const listed = 50;

/** Costs added up; null when any is not known. */
export const sumCosts = (costs: readonly (number | null)[]): number | null =>
  costs.reduce<number | null>(
    (total, cost) => (total === null || cost === null ? null : total + cost),
    0,
  );

const shown = (record: CompetitionRecord): Competition => ({
  id: record.id,
  issue: record.issue,
  issueTitle: record.issueTitle,
  issueUrl: record.issueUrl,
  size: record.size,
  status: record.status,
  chosenBy: record.chosenBy,
  reviewer: record.reviewer,
  reason: record.reason,
  attempts: record.attempts.map((attempt) => ({
    letter: attempt.letter,
    aiProvider: attempt.aiProvider,
    model: attempt.model,
    status: attempt.status,
    tests: attempt.tests,
    failingTests: attempt.failingTests,
    changedLines: attempt.changedLines,
    tokens: attempt.tokens,
    cost: attempt.cost,
    chosen: attempt.chosen,
    problem: attempt.problem,
  })),
  tokens: record.attempts.reduce(
    (sum, { tokens }) => sum + tokens,
    record.choosingTokens,
  ),
  cost: sumCosts([
    record.choosingCost,
    ...record.attempts.map(({ cost }) => cost),
  ]),
  startedAt: record.startedAt.toISOString(),
  endedAt: record.endedAt?.toISOString() ?? null,
});

export interface CompetitionViews {
  list(floorId: string): Promise<Competitions>;
  /** One, with each attempt's diff and test output; undefined if none. */
  get(floorId: string, id: number): Promise<CompetitionDetail | undefined>;
}

export function createCompetitionViews(options: {
  readonly store: Pick<CompetitionStore, "list" | "get">;
  readonly floors: Pick<FloorStore, "get">;
  /** The Models the AI Gateway's catalogue lists. */
  readonly choices: () => Promise<readonly CompetingModel[]>;
}): CompetitionViews {
  const checkFloor = async (floorId: string): Promise<void> => {
    if ((await options.floors.get(floorId)) === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
  };
  return {
    async list(floorId) {
      await checkFloor(floorId);
      return {
        models: (await options.choices()).map(({ aiProvider, model }) => ({
          aiProvider,
          model,
        })),
        competitions: (await options.store.list(floorId, listed)).map(shown),
      };
    },
    async get(floorId, id) {
      await checkFloor(floorId);
      const record = await options.store.get(floorId, id);
      return record === undefined
        ? undefined
        : { ...shown(record), attempts: [...record.attempts] };
    },
  };
}

/** One Model's attempt at an issue, as the Scorecard counts it. */
export interface AttemptOutcome {
  readonly agentId: string;
  readonly model: string;
  readonly won: boolean;
}

/** Who won and lost an issue's attempts (FR-646); none when it had none. */
export const attemptOutcomes =
  (store: Pick<CompetitionStore, "decided">) =>
  async (
    floorId: string,
    issue: number,
  ): Promise<readonly AttemptOutcome[]> => {
    const record = await store.decided(floorId, issue);
    return record === undefined
      ? []
      : record.attempts
          .filter(({ status }) => status !== "not_run")
          .map(({ model, chosen }) => ({
            agentId: record.agentId,
            model,
            won: chosen,
          }));
  };
