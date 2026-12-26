import {
  actionsAppSlug,
  type CheckOutput,
  type CheckRun,
  type HistoryCommit,
} from "@ai-office/github";

import type { Suspect } from "./store.ts";

// Merge Watch's rules (its PRD, FR-203, FR-205, FR-210), as pure functions
// over what GitHub says: when a check broke the default branch, and in
// which order its Suspects are listed.
//
// A check is told from another by its name **and** the GitHub App that
// reports it. So a check run another App reports under a known name can
// neither break the branch (it has no earlier result) nor turn it green.
//
// A check that was skipped or cancelled did not finish: it says nothing
// about the commit, either way.

export type CheckState =
  | "passed"
  | "failed"
  /** Queued, running, or being re-run. */
  | "running"
  /** Skipped, cancelled or the like: it did not finish. */
  | "none";

export interface CheckResult {
  readonly key: string;
  readonly name: string;
  readonly state: CheckState;
  /** The run that says so: the one that failed, if any did. */
  readonly run: CheckRun;
}

/** One commit's checks, by key. */
export type CommitResults = ReadonlyMap<string, CheckResult>;

export const checkKey = (run: Pick<CheckRun, "app" | "name">): string =>
  `${run.app ?? ""}/${run.name}`;

/** Whether GitHub Actions reported it, so its job can be re-run (FR-204). */
export const isActionsCheck = (run: Pick<CheckRun, "app">): boolean =>
  run.app === actionsAppSlug;

const stateOf = (run: CheckRun): CheckState =>
  run.status !== "completed"
    ? "running"
    : run.conclusion === "success" || run.conclusion === "neutral"
      ? "passed"
      : run.conclusion === "failure" || run.conclusion === "timed_out"
        ? "failed"
        : "none";

/** Which state stands when one check ran several times on a commit. */
const weight: Record<CheckState, number> = {
  failed: 3,
  running: 2,
  passed: 1,
  none: 0,
};

/**
 * A commit's checks from its check runs. `rerunning` are the runs that
 * failed and are being re-run: GitHub may list one a moment longer, and it
 * no longer counts.
 */
export function resultsOf(
  runs: readonly CheckRun[],
  rerunning: ReadonlySet<number> = new Set(),
): CommitResults {
  const results = new Map<string, CheckResult>();
  for (const run of runs) {
    const key = checkKey(run);
    const state = rerunning.has(run.id) ? "running" : stateOf(run);
    const known = results.get(key);
    if (
      known === undefined ||
      weight[state] > weight[known.state] ||
      (state === known.state && run.id > known.run.id)
    ) {
      results.set(key, {
        key,
        // One line: it goes in titles, and in the issue filed.
        name: run.name.replaceAll(/\s+/g, " ").trim(),
        state,
        run,
      });
    }
  }
  return results;
}

/** A check that passed before and now fails. */
export interface Breakage {
  readonly result: CheckResult;
  /** Where it failed first, and the latest commit it passed on before. */
  readonly failedSha: string;
  readonly passedSha: string;
}

/**
 * The checks that broke the branch and still fail (FR-203): each one's
 * latest result fails, the failures began at or after the commit watched
 * from, and it passed on the latest commit before them where it finished.
 * `commits` are the branch's own, newest first; `watched` is how many of
 * them have been made since watching began, that one included.
 * `results` is asked for a commit's checks only as far back as needed.
 */
export async function breakagesOf(
  commits: readonly string[],
  watched: number,
  results: (sha: string) => Promise<CommitResults>,
): Promise<Breakage[]> {
  const latest = new Map<string, number>();
  for (const [index, sha] of commits.slice(0, watched).entries()) {
    for (const [key, { state }] of await results(sha)) {
      if ((state === "passed" || state === "failed") && !latest.has(key)) {
        latest.set(key, index);
      }
    }
  }
  const breakages: Breakage[] = [];
  for (const [key, from] of latest) {
    let first:
      { readonly sha: string; readonly result: CheckResult } | undefined;
    for (let index = from; index < commits.length; index += 1) {
      const sha = commits[index] ?? "";
      const result = (await results(sha)).get(key);
      if (result?.state === "failed") {
        if (index >= watched) {
          // It was failing before watching began: already failing.
          break;
        }
        first = { sha, result };
      } else if (result?.state === "passed") {
        if (first !== undefined) {
          breakages.push({
            result: first.result,
            failedSha: first.sha,
            passedSha: sha,
          });
        }
        break;
      }
    }
  }
  return breakages;
}

/**
 * The branch's own commits from `head`, newest first: each merge's first
 * parent, never the commits a merge brought.
 */
export function branchCommits(
  listed: readonly HistoryCommit[],
  head: string,
): HistoryCommit[] {
  const bySha = new Map(listed.map((commit) => [commit.sha, commit]));
  const own: HistoryCommit[] = [];
  for (
    let commit = bySha.get(head);
    commit !== undefined;
    commit = bySha.get(commit.parents[0] ?? "")
  ) {
    own.push(commit);
    bySha.delete(commit.sha);
  }
  return own;
}

/** Whether a check's output names any of the files changed (FR-210). */
export function namesOneOf(
  output: CheckOutput,
  files: readonly string[],
): boolean {
  const said = [
    output.title,
    output.summary,
    output.text,
    ...output.annotations.flatMap(({ path, title, message }) => [
      path,
      title,
      message,
    ]),
  ].join("\n");
  // A whole path, not the end of a longer one: `cart.ts` is not
  // `src/shopping-cart.ts`.
  return files.some((file) =>
    new RegExp(
      `(?<![\\w./-])(?:\\./|/\\S*/)?${file.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-]|\\.\\w)`,
    ).test(said),
  );
}

/**
 * Suspects as they are listed (FR-210): those whose files the check names
 * first, then the newest. Given newest first.
 */
export const inOrder = (suspects: readonly Suspect[]): Suspect[] =>
  suspects.toSorted((a, b) => Number(b.named) - Number(a.named));

/** What tells a Suspect from another. */
export const suspectKey = ({ kind, number, sha }: Suspect): string =>
  kind === "pull_request" ? `#${String(number)}` : sha;

/**
 * Every Suspect of a break's checks, each once: those a check names first,
 * then in the order each check lists them.
 */
export function suspectsOf(
  checks: readonly { readonly suspects: readonly Suspect[] }[],
): Suspect[] {
  const all = new Map<string, Suspect>();
  for (const suspect of checks.flatMap(({ suspects }) => suspects)) {
    const key = suspectKey(suspect);
    const known = all.get(key);
    all.set(key, {
      ...suspect,
      named: suspect.named || known?.named === true,
    });
  }
  return inOrder([...all.values()]);
}

/**
 * The one pull request AI Office opened that must be the cause, if there
 * is one (FR-211): the only Suspect, by any of the checks.
 */
export function onlySuspect(
  checks: readonly { readonly suspects: readonly Suspect[] }[],
): (Suspect & { readonly number: number }) | undefined {
  const [first, ...others] = suspectsOf(checks);
  return first?.number !== undefined && first.byAiOffice && others.length === 0
    ? { ...first, number: first.number }
    : undefined;
}
