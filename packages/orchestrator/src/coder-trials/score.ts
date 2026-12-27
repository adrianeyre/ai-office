import { randomUUID } from "node:crypto";
import { join } from "node:path";

import {
  fairTrialIssues,
  issueSizes,
  type IssueSize,
  type SetupResult,
} from "@ai-office/shared";

import type { TrialRepository } from "./repository.ts";
import type { TestRun, TestRunner } from "./run-tests.ts";
import type { AttemptRecord } from "./store.ts";

// Scoring (Coder Trials PRD, FR-470, FR-471, FR-473): the merged pull
// request's own tests, run on a separate copy of an attempt that has ended.

export interface Commands {
  readonly setupCommand: string;
  readonly testCommand: string;
}

export interface Scorer {
  /** The Floor's tests on a commit as it is. */
  asItIs(
    sha: string,
    commands: Commands,
    signal: AbortSignal,
  ): Promise<TestRun>;
  /**
   * The tests of `tests` on `sha`. They passed on the original with the same
   * setup, so a setup that fails here is the change's own doing: a failure.
   */
  withTests(
    sha: string,
    tests: string,
    commands: Commands,
    signal: AbortSignal,
  ): Promise<TestRun>;
}

export const createScorer = (options: {
  readonly repository: TrialRepository;
  readonly tests: TestRunner;
  /** A directory for the copies, which are deleted once run. */
  readonly directory: string;
}): Scorer => {
  const run = async (
    sha: string,
    commands: Commands,
    signal: AbortSignal,
  ): Promise<TestRun> => {
    const directory = join(options.directory, `copy-${randomUUID()}`);
    await options.repository.checkOut(sha, directory, "main", signal);
    return options.tests.run({ directory, ...commands, signal });
  };
  return {
    asItIs: run,
    async withTests(sha, tests, commands, signal) {
      return run(
        await options.repository.withTestsOf(sha, tests),
        commands,
        signal,
      );
    },
  };
};

/** Those of `attempts` whose issues every Set-up has one for. */
export function compareSetups(
  setups: number,
  attempts: readonly AttemptRecord[],
): {
  readonly compared: number;
  readonly tooFew: boolean;
  readonly results: SetupResult[];
} {
  const counts = new Map<number, number>();
  for (const { issue } of attempts) {
    counts.set(issue, (counts.get(issue) ?? 0) + 1);
  }
  const fair = attempts.filter(({ issue }) => counts.get(issue) === setups);
  const compared = [...counts.values()].filter((n) => n === setups).length;
  const passed = (of: readonly AttemptRecord[]) => ({
    issues: of.length,
    passed: of.filter((attempt) => attempt.passed).length,
    // A failure the Owner calls unfair counts as passed afterwards.
    passedWithUnfair: of.filter((attempt) => attempt.passed || attempt.unfair)
      .length,
  });
  const sum = (values: readonly number[]) =>
    values.reduce((total, value) => total + value, 0);
  return {
    compared,
    tooFew: compared < fairTrialIssues,
    results: Array.from({ length: setups }, (_, setup) => {
      const own = fair.filter((attempt) => attempt.setup === setup);
      const costs = own.map(({ cost }) => cost);
      const sizes: (IssueSize | null)[] = [...issueSizes, null];
      return {
        setup,
        ...passed(own),
        bySize: sizes.flatMap((size) => {
          const of = own.filter((attempt) => attempt.size === size);
          return of.length === 0 ? [] : [{ size, ...passed(of) }];
        }),
        tokens: sum(own.map(({ tokens }) => tokens)),
        cost: costs.includes(null) ? null : sum(costs.map((cost) => cost ?? 0)),
        milliseconds: sum(own.map(({ milliseconds }) => milliseconds)),
      };
    }),
  };
}
