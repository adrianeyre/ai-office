import { createHash } from "node:crypto";

import {
  isGitHubError,
  type PullRequest,
  type RepositoryClient,
} from "@ai-office/github";
import {
  issueSizes,
  maxTrialIssues,
  suggestedTrialIssues,
  type IssueSize,
} from "@ai-office/shared";

import { approvedVersion } from "../intake/approved.ts";
import type { TrialRepository } from "./repository.ts";
import type { Commands, Scorer } from "./score.ts";
import type { CheckRecord } from "./store.ts";
import { isTest } from "./test-files.ts";

// Which finished issues a Coder Trial may use (Coder Trials PRD, FR-464,
// FR-465): merged through one pull request of its own that added or changed
// tests, which fail where the work began and pass on what was merged. No
// Model is asked: only GitHub, Git and the Floor's own tests.

/** The most finished issues that are looked at, newest first. */
export const maxLookedAt = 60;

export type TrialGitHub = Pick<
  RepositoryClient,
  | "get"
  | "readOnlyToken"
  | "revokeToken"
  | "listPullRequests"
  | "getIssue"
  | "issueVersions"
  | "labelEvents"
>;

/** The issues a pull request's description says it closes. */
export const closedIssuesIn = (body: string): number[] => [
  ...new Set(
    [
      ...body.matchAll(
        /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d{1,9})\b/gi,
      ),
    ]
      .map(([, number]) => Number(number))
      .filter((number) => number > 0),
  ),
];

export interface FinishedIssue {
  readonly issue: number;
  readonly pullRequest: PullRequest & { readonly mergeSha: string };
  /** Why it cannot qualify, as far as its pull requests say. */
  readonly reason: string;
}

/** The issues merged pull requests closed, newest merged first. */
export function finishedIssues(
  pullRequests: readonly PullRequest[],
  defaultBranch: string,
): FinishedIssue[] {
  const merged = pullRequests.flatMap((pull) =>
    pull.merged && pull.mergeSha !== undefined && pull.base === defaultBranch
      ? [{ ...pull, mergeSha: pull.mergeSha }]
      : [],
  );
  const byIssue = new Map<number, (typeof merged)[number][]>();
  for (const pull of merged) {
    for (const issue of closedIssuesIn(pull.body)) {
      byIssue.set(issue, [...(byIssue.get(issue) ?? []), pull]);
    }
  }
  return [...byIssue]
    .flatMap(([issue, pulls]) => {
      const [pullRequest] = pulls.toSorted((a, b) => b.number - a.number);
      if (pullRequest === undefined) {
        return [];
      }
      const others = closedIssuesIn(pullRequest.body).filter(
        (each) => each !== issue,
      );
      return [
        {
          issue,
          pullRequest,
          reason:
            pulls.length > 1
              ? `It was merged through ${String(pulls.length)} pull requests.`
              : others.length > 0
                ? `Its pull request #${String(pullRequest.number)} closed other issues too.`
                : "",
        },
      ];
    })
    .sort((a, b) => b.pullRequest.number - a.pullRequest.number);
}

/**
 * The issue's text as it was when its work began, as far as the Owner had
 * approved it then (FR-466); undefined when there was none.
 */
export async function issueAsItWas(
  github: Pick<RepositoryClient, "issueVersions" | "labelEvents">,
  issue: number,
  began: Date,
  owner: string,
): Promise<{ readonly title: string; readonly body: string } | undefined> {
  const [versions, labels] = await Promise.all([
    github.issueVersions(issue),
    github.labelEvents(issue),
  ]);
  const by = (at: string) => Date.parse(at) <= began.getTime();
  const approved = approvedVersion(
    versions.filter(({ at }) => by(at)),
    labels.filter(({ createdAt }) => by(createdAt)),
    owner,
  );
  return approved === undefined
    ? undefined
    : { title: approved.title, body: approved.body ?? "" };
}

const keyOf = (
  { pullRequest, reason }: FinishedIssue,
  commands: Commands,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        1,
        pullRequest.head.sha,
        pullRequest.mergeSha,
        commands.setupCommand,
        commands.testCommand,
        reason,
      ]),
    )
    .digest("hex");

/** A broken sandbox says nothing of an issue: it is looked at again. */
class NotChecked extends Error {}

/** Why these commits do not qualify; undefined when they do. */
async function problemOf(options: {
  readonly finished: FinishedIssue;
  readonly github: TrialGitHub;
  readonly repository: TrialRepository;
  readonly scorer: Scorer;
  readonly commands: Commands;
  readonly owner: string;
  readonly start: string;
  readonly signal: AbortSignal;
}): Promise<string | undefined> {
  const { finished, repository, scorer, commands, start, signal } = options;
  const { head, mergeSha } = finished.pullRequest;
  const changed = await repository.changed(start, head.sha);
  if (!changed.some(({ path, status }) => status !== "D" && isTest(path))) {
    return "Its pull request added or changed no tests.";
  }
  const began = await repository.workBegan(start, head.sha);
  if (
    began === undefined ||
    (await issueAsItWas(
      options.github,
      finished.issue,
      began,
      options.owner,
    )) === undefined
  ) {
    return "It had no text you had approved when its work began.";
  }
  const run = async (tests: ReturnType<Scorer["asItIs"]>) => {
    const { outcome, output } = await tests;
    if (outcome === "broke") {
      throw new NotChecked(
        `The sandbox broke: ${output.split("\n").at(-1) ?? ""}`,
      );
    }
    return outcome === "passed";
  };
  if (!(await run(scorer.asItIs(head.sha, commands, signal)))) {
    return "Its tests do not pass on the change that was merged.";
  }
  if (
    !(await repository.sameTree(head.sha, mergeSha)) &&
    !(await run(scorer.asItIs(mergeSha, commands, signal)))
  ) {
    return "Its tests do not pass on the commit it was merged as.";
  }
  if (!(await run(scorer.asItIs(start, commands, signal)))) {
    return "The Floor's tests did not pass where its work began.";
  }
  if (await run(scorer.withTests(start, head.sha, commands, signal))) {
    return "Its tests pass where its work began too, so they show nothing.";
  }
  return undefined;
}

/**
 * Looks through finished issues until enough qualify, telling `onChecked` of
 * each. One whose commits and commands were checked before is not checked
 * again.
 */
export async function lookForIssues(options: {
  readonly github: TrialGitHub;
  readonly defaultBranch: string;
  readonly repository: TrialRepository;
  readonly scorer: Scorer;
  readonly commands: Commands;
  readonly before: readonly CheckRecord[];
  readonly sizeOf: (issue: number) => Promise<IssueSize | null>;
  readonly owner: string;
  readonly signal: AbortSignal;
  readonly now: () => Date;
  readonly redact: (text: string) => string;
  readonly onChecked: (checked: number, total: number) => void;
}): Promise<CheckRecord[]> {
  const { github, repository, commands, signal } = options;
  const found = finishedIssues(
    await github.listPullRequests({ state: "closed" }),
    options.defaultBranch,
  ).slice(0, maxLookedAt);
  const checks: CheckRecord[] = [];
  options.onChecked(0, found.length);
  for (const [at, finished] of found.entries()) {
    signal.throwIfAborted();
    if (checks.filter(({ qualifies }) => qualifies).length >= maxTrialIssues) {
      break;
    }
    const { issue, pullRequest } = finished;
    const key = keyOf(finished, commands);
    const known = options.before.find((each) => each.issue === issue);
    const size = await options.sizeOf(issue);
    if (known?.key === key) {
      checks.push({ ...known, size });
      options.onChecked(at + 1, found.length);
      continue;
    }
    const record = await github.getIssue(issue).catch((error: unknown) => {
      if (isGitHubError(error, 404) || isGitHubError(error, 410)) {
        return undefined;
      }
      throw error;
    });
    if (record === undefined) {
      options.onChecked(at + 1, found.length);
      continue;
    }
    let startSha = "";
    let mergedAt = options.now();
    let checkedKey = key;
    let reason: string | undefined = finished.reason;
    try {
      await repository.fetch([pullRequest.mergeSha]);
      mergedAt = await repository.committedAt(pullRequest.mergeSha);
    } catch {
      signal.throwIfAborted();
      reason = "The commit it was merged as is no longer on GitHub.";
    }
    if (reason === "") {
      try {
        await repository.fetch([pullRequest.head.sha]);
        startSha = await repository.startOf(
          pullRequest.head.sha,
          pullRequest.mergeSha,
        );
        reason = undefined;
      } catch {
        signal.throwIfAborted();
        reason = "The commit its work started from is no longer on GitHub.";
      }
    }
    if (reason === undefined) {
      try {
        reason = await problemOf({
          ...options,
          finished,
          start: startSha,
        });
      } catch (error) {
        if (!(error instanceof NotChecked)) {
          throw error;
        }
        reason = options.redact(error.message).slice(0, 300);
        checkedKey = "";
      }
    }
    checks.push({
      issue,
      key: checkedKey,
      startSha,
      headSha: pullRequest.head.sha,
      title: options.redact(record.title),
      url: record.htmlUrl,
      size,
      pullRequest: pullRequest.number,
      mergedAt,
      qualifies: reason === undefined,
      reason: reason ?? "",
      checkedAt: options.now(),
    });
    options.onChecked(at + 1, found.length);
  }
  return checks;
}

/** The newest that qualify, spread across Sizes (FR-465). */
export function suggestIssues(checks: readonly CheckRecord[]): number[] {
  const newest = checks
    .filter(({ qualifies }) => qualifies)
    .toSorted((a, b) => b.mergedAt.getTime() - a.mergedAt.getTime());
  const groups = [...issueSizes, null].map((size) =>
    newest.filter((check) => check.size === size),
  );
  const suggested: number[] = [];
  for (let at = 0; at < newest.length; at += 1) {
    for (const group of groups) {
      const next = group[at];
      if (next !== undefined && suggested.length < suggestedTrialIssues) {
        suggested.push(next.issue);
      }
    }
  }
  return suggested;
}
