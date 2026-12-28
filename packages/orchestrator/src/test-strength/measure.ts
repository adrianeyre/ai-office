import type {
  GitHubApp,
  PullRequest,
  PullRequestFile,
  RepositoryClient,
} from "@ai-office/github";
import type { TestStrengthResult } from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import { generatedRules, markedGenerated } from "../merge/owner-only-paths.ts";
import type {
  CopyRun,
  ThrowawayCopies,
  ThrowawayCopy,
} from "../sandbox/throwaway.ts";
import { changedFileKind, isTestPath } from "./paths.ts";
import {
  plantBreaks,
  plantedBreakRulesVersion,
  withBreak,
  type PlantedBreak,
} from "./planted-breaks.ts";

// Measuring Test Strength (its PRD, FR-413 to FR-421): on a throwaway copy
// of the pull request's head, the Floor's tests run once as they are, then
// once with each Planted Break in place. A break is noticed when they fail
// or run out of time, and unnoticed when they pass; one that no longer
// compiles is left out. When the tests already fail nothing is measured,
// and QA reports as it does without this. It takes the Floor's time limit
// at most, the copy and the setup command included.
//
// `check` then does the same for the breaks QA says it wrote tests for, on
// the commit with those tests: a gap is filled only when plain code sees
// the tests pass on the real code and fail on the break, and QA changed
// nothing but tests.

/** A pull request whose tests are measured. */
export interface MeasuredWork {
  readonly floor: Pick<
    FloorRecord,
    "id" | "repository" | "setupCommand" | "testCommand" | "testStrengthMinutes"
  >;
  readonly pullRequest: Pick<PullRequest, "number" | "base">;
  readonly branch: string;
  /** Where the issue's own work begins on a Batch's shared branch. */
  readonly since?: string;
  readonly signal: AbortSignal;
}

export interface Measured {
  readonly result: TestStrengthResult;
  /** The breaks no test noticed, for QA. */
  readonly unnoticed: readonly PlantedBreak[];
}

export interface TestStrengthMeter {
  measure(work: MeasuredWork & { readonly headSha: string }): Promise<Measured>;
  /**
   * Which of `breaks` the tests at `checkedSha` notice, which those at
   * `headSha` did not; none when QA changed more than tests.
   */
  check(
    work: MeasuredWork & {
      readonly headSha: string;
      readonly checkedSha: string;
      readonly breaks: readonly PlantedBreak[];
    },
  ): Promise<ReadonlySet<string>>;
}

export interface TestStrengthMeterOptions {
  readonly github: GitHubApp;
  readonly copies: ThrowawayCopies;
  readonly now?: () => number;
}

/** The files a pull request, or an issue's part of it, changes. */
export const filesChanged = (
  client: Pick<RepositoryClient, "listPullRequestFiles" | "compareCommits">,
  pullRequest: number,
  headSha: string,
  since?: string,
): Promise<readonly PullRequestFile[]> =>
  since === undefined
    ? client.listPullRequestFiles(pullRequest)
    : client.compareCommits(since, headSha);

/** What says code did not compile, or was refused, before any test ran. */
const notCompiledOutput =
  /\berror TS\d+\b|\bTransform failed with \d+ error|\berror during build\b|✖ \d+ problems? \(/i;

/** Whether the tests' failure is the break not compiling (FR-418). */
export const didNotCompile = (run: CopyRun, baseline: string): boolean =>
  run.status === "ran" &&
  run.exitCode !== 0 &&
  notCompiledOutput.test(run.output) &&
  !notCompiledOutput.test(baseline);

/** The least a run with a break is given, whatever the tests took. */
const leastRunMs = 30_000;

const minutes = (many: number): string =>
  `${String(many)} ${many === 1 ? "minute" : "minutes"}`;

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .slice(0, 300);

const empty = {
  noticed: 0,
  tried: 0,
  notCompiled: 0,
  notTried: 0,
  gaps: [],
  languages: [],
  rulesVersion: plantedBreakRulesVersion,
} satisfies Partial<TestStrengthResult>;

const notMeasured = (
  reason: string,
  more: Partial<TestStrengthResult> = {},
): Measured => ({
  result: { ...empty, outcome: "not_measured", reason, ...more },
  unnoticed: [],
});

export function createTestStrengthMeter(
  options: TestStrengthMeterOptions,
): TestStrengthMeter {
  const now = options.now ?? Date.now;

  /**
   * A copy at `sha`, set up, whose tests pass; or why there is none. `end`
   * is when its time runs out.
   */
  const ready = async (
    work: MeasuredWork,
    sha: string,
    end: number,
  ): Promise<
    | {
        readonly copy: ThrowawayCopy;
        /** What the tests print as they pass, and how long they take. */
        readonly output: string;
        readonly tookMs: number;
      }
    | { readonly reason: string }
  > => {
    const { floor, branch, signal } = work;
    const tooLong = `they took longer than the ${minutes(floor.testStrengthMinutes)} allowed`;
    let copy: ThrowawayCopy;
    try {
      copy = await options.copies.open({
        repository: floor.repository,
        branch,
        sha,
        purpose: "test-strength",
        signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      return { reason: reasonOf(error) };
    }
    const failed = async (reason: string) => {
      await copy.close();
      return { reason };
    };
    try {
      const setup = floor.setupCommand.trim();
      if (setup !== "") {
        const ran = await copy.run(setup, {
          timeoutMs: Math.max(1, end - now()),
        });
        if (ran.status === "timed_out") {
          return await failed(`the setup command and the tests: ${tooLong}`);
        }
        if (ran.exitCode !== 0) {
          return await failed("the setup command fails in a copy");
        }
      }
      const begun = now();
      const ran = await copy.run(floor.testCommand, {
        timeoutMs: Math.max(1, end - begun),
      });
      if (ran.status === "timed_out") {
        return await failed(`the tests ran out of time: ${tooLong}`);
      }
      if (ran.exitCode !== 0) {
        return await failed("the tests already fail without any break");
      }
      return { copy, output: ran.output, tookMs: now() - begun };
    } catch (error) {
      await copy.close();
      signal.throwIfAborted();
      return { reason: reasonOf(error) };
    }
  };

  /** Tries each break in turn, telling `onResult`, until time runs out. */
  const tryEach = async (
    input: {
      readonly copy: ThrowawayCopy;
      readonly testCommand: string;
      readonly output: string;
      readonly tookMs: number;
      readonly end: number;
      readonly contents: ReadonlyMap<string, string>;
    },
    breaks: readonly PlantedBreak[],
    onResult: (
      planted: PlantedBreak,
      result: "noticed" | "unnoticed" | "not_compiled",
    ) => void,
  ): Promise<void> => {
    const { copy, testCommand, output, tookMs, end, contents } = input;
    // A run three times as long as usual is one that hangs.
    const usual = Math.max(leastRunMs, tookMs * 3);
    for (const planted of breaks) {
      const left = end - now();
      const content = contents.get(planted.path);
      // Too little time to tell a test that hangs from one that is slow.
      if (left < tookMs || content === undefined) {
        return;
      }
      await copy.write(planted.path, withBreak(content, planted));
      const run = await copy.run(testCommand, {
        timeoutMs: Math.min(usual, left),
      });
      await copy.write(planted.path, content);
      if (run.status === "timed_out") {
        if (left < usual) {
          // The limit stopped it, which says nothing of the break.
          return;
        }
        onResult(planted, "noticed");
      } else if (run.exitCode === 0) {
        onResult(planted, "unnoticed");
      } else {
        onResult(
          planted,
          didNotCompile(run, output) ? "not_compiled" : "noticed",
        );
      }
    }
  };

  /** The files the breaks are in, as they are at a commit. */
  const contentsAt = async (
    client: Pick<RepositoryClient, "getFileContent">,
    breaks: readonly PlantedBreak[],
    sha: string,
  ): Promise<Map<string, string>> => {
    const contents = new Map<string, string>();
    for (const path of new Set(breaks.map((each) => each.path))) {
      const content = await client.getFileContent(path, sha);
      if (content !== undefined) {
        contents.set(path, content);
      }
    }
    return contents;
  };

  return {
    async measure(work) {
      const { floor, pullRequest, headSha, signal } = work;
      const client = options.github.repository(floor.repository);
      const end = now() + floor.testStrengthMinutes * 60_000;
      try {
        const rules = generatedRules(
          (await client.getFileContent(".gitattributes", pullRequest.base)) ??
            "",
        );
        const planted = await plantBreaks({
          headSha,
          files: await filesChanged(
            client,
            pullRequest.number,
            headSha,
            work.since,
          ),
          contentOf: (path) => client.getFileContent(path, headSha),
          generated: (path) => markedGenerated(rules, path),
        });
        if (planted.outcome === "nothing_to_measure") {
          return {
            result: { ...empty, outcome: "nothing_to_measure", reason: "" },
            unnoticed: [],
          };
        }
        if (planted.outcome === "not_measured") {
          return notMeasured(planted.reason, {
            languages: [...planted.languages],
          });
        }
        const { breaks } = planted;
        const languages = [...planted.languages];
        const copy = await ready(work, headSha, end);
        if ("reason" in copy) {
          return notMeasured(copy.reason, {
            notTried: breaks.length,
            languages,
          });
        }
        try {
          const unnoticed: PlantedBreak[] = [];
          let noticed = 0;
          let notCompiled = 0;
          await tryEach(
            {
              ...copy,
              testCommand: floor.testCommand,
              end,
              contents: await contentsAt(client, breaks, headSha),
            },
            breaks,
            (each, result) => {
              if (result === "unnoticed") {
                unnoticed.push(each);
              } else if (result === "noticed") {
                noticed += 1;
              } else {
                notCompiled += 1;
              }
            },
          );
          const tried = noticed + unnoticed.length;
          const notTried = breaks.length - tried - notCompiled;
          const counts = { notCompiled, notTried, languages };
          return tried === 0
            ? notMeasured(
                notTried === 0
                  ? "no break compiled"
                  : `no break could be tried in the ${minutes(floor.testStrengthMinutes)} allowed`,
                counts,
              )
            : {
                result: {
                  ...empty,
                  ...counts,
                  outcome: "measured",
                  reason: "",
                  noticed,
                  tried,
                  gaps: unnoticed.map((each) => ({
                    id: each.id,
                    path: each.path,
                    line: each.line,
                    rule: each.rule,
                    before: each.before,
                    after: each.after,
                    state: "unnoticed",
                    reason: "",
                  })),
                },
                unnoticed,
              };
        } finally {
          await copy.copy.close();
        }
      } catch (error) {
        signal.throwIfAborted();
        // Whatever goes wrong here never stops QA (FR-420).
        return notMeasured(reasonOf(error));
      }
    },

    async check(work) {
      const filled = new Set<string>();
      const { floor, headSha, checkedSha, breaks, signal } = work;
      if (breaks.length === 0 || checkedSha === headSha) {
        return filled;
      }
      const client = options.github.repository(floor.repository);
      const end = now() + floor.testStrengthMinutes * 60_000;
      try {
        const changed = await client.compareCommits(headSha, checkedSha);
        // Code changed to suit a test is not code a test noticed.
        if (
          changed.some(
            ({ path }) =>
              !isTestPath(path) && changedFileKind(path).kind !== "left_out",
          )
        ) {
          return filled;
        }
        const copy = await ready(work, checkedSha, end);
        if ("reason" in copy) {
          return filled;
        }
        try {
          await tryEach(
            {
              ...copy,
              testCommand: floor.testCommand,
              end,
              contents: await contentsAt(client, breaks, checkedSha),
            },
            breaks,
            ({ id }, result) => {
              if (result === "noticed") {
                filled.add(id);
              }
            },
          );
        } finally {
          await copy.copy.close();
        }
      } catch {
        signal.throwIfAborted();
      }
      return filled;
    },
  };
}
