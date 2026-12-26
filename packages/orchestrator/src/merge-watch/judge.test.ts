import type { CheckOutput, CheckRun, HistoryCommit } from "@ai-office/github";
import { describe, expect, it } from "vitest";

import {
  branchCommits,
  breakagesOf,
  namesOneOf,
  onlySuspect,
  resultsOf,
  suspectsOf,
  type CommitResults,
} from "./judge.ts";
import type { Suspect } from "./store.ts";

// Merge Watch's rules (its PRD, FR-203, FR-205, FR-210) on their own.

let id = 0;
const run = (
  name: string,
  outcome: "pass" | "fail" | "running" | "skipped",
  app = "github-actions",
): CheckRun => {
  id += 1;
  return {
    id,
    name,
    app,
    headSha: "c0",
    status: outcome === "running" ? "in_progress" : "completed",
    conclusion:
      outcome === "pass"
        ? "success"
        : outcome === "fail"
          ? "failure"
          : outcome === "skipped"
            ? "skipped"
            : null,
    htmlUrl: `https://github.example/runs/${String(id)}`,
  };
};

/** Commits newest first, each with its checks. */
const breaking = async (
  commits: readonly (readonly CheckRun[])[],
  watched = commits.length,
) => {
  const bySha = new Map<string, CommitResults>(
    commits.map((runs, index) => [`c${String(index)}`, resultsOf(runs)]),
  );
  return (
    await breakagesOf([...bySha.keys()], watched, (sha) =>
      Promise.resolve(bySha.get(sha) ?? new Map()),
    )
  ).map(({ result, failedSha, passedSha }) => [
    result.name,
    failedSha,
    passedSha,
  ]);
};

describe("what breaks the default branch (FR-203)", () => {
  it("is a check that passed on the latest earlier commit where it finished, and now fails", async () => {
    expect(
      await breaking([[run("test", "fail")], [run("test", "pass")]]),
    ).toEqual([["test", "c0", "c1"]]);
    // It did not finish on the commits between.
    expect(
      await breaking([
        [run("test", "fail")],
        [run("test", "running")],
        [run("test", "skipped")],
        [],
        [run("test", "pass")],
      ]),
    ).toEqual([["test", "c0", "c4"]]);
    // It failed on the commit before too: broken since then.
    expect(
      await breaking([
        [run("test", "fail")],
        [run("test", "fail")],
        [run("test", "pass")],
      ]),
    ).toEqual([["test", "c1", "c2"]]);
  });

  it("is not one with no earlier result, or already failing when watching began", async () => {
    expect(
      await breaking([[run("new", "fail")], [run("test", "pass")]]),
    ).toEqual([]);
    expect(
      await breaking(
        [[run("test", "fail")], [run("test", "fail")], [run("test", "pass")]],
        1,
      ),
    ).toEqual([]);
  });

  it("is not one that passes again on a later commit, or that only failed before", async () => {
    expect(
      await breaking([
        [run("test", "pass")],
        [run("test", "fail")],
        [run("test", "pass")],
      ]),
    ).toEqual([]);
  });

  it("is each check on its own: another App's check of the same name is another check", async () => {
    expect(
      await breaking([
        [run("test", "fail", "stranger"), run("lint", "fail")],
        [run("test", "pass"), run("lint", "pass")],
      ]),
    ).toEqual([["lint", "c0", "c1"]]);
  });
});

describe("a commit's checks", () => {
  it("fail when any run of the same name fails, unless it is being re-run", () => {
    const failed = run("test", "fail");
    const passed = run("test", "pass");
    const state = (results: CommitResults) =>
      [...results.values()].map((result) => result.state);
    expect(state(resultsOf([failed, passed]))).toEqual(["failed"]);
    expect(state(resultsOf([failed], new Set([failed.id])))).toEqual([
      "running",
    ]);
  });
});

it("reads the branch's own commits, not those a merge brought", () => {
  const commit = (sha: string, ...parents: string[]): HistoryCommit => ({
    sha,
    parents,
    message: sha,
    author: "adrianeyre",
    authoredAt: "2026-12-26T10:00:00Z",
    htmlUrl: `https://github.example/${sha}`,
  });
  expect(
    branchCommits(
      [
        commit("merge", "before", "topic"),
        commit("topic", "older"),
        commit("before", "older"),
        commit("older"),
      ],
      "merge",
    ).map(({ sha }) => sha),
  ).toEqual(["merge", "before", "older"]);
});

describe("Suspects (FR-210, FR-211)", () => {
  const says = (text: string): CheckOutput => ({
    title: "",
    summary: "",
    text,
    annotations: [],
  });

  it("are named by a whole path, not the end of a longer one", () => {
    expect(namesOneOf(says("FAIL src/cart.ts:3"), ["src/cart.ts"])).toBe(true);
    expect(namesOneOf(says("at /work/repo/src/cart.ts"), ["src/cart.ts"])).toBe(
      true,
    );
    expect(namesOneOf(says("FAIL src/cart.tsx"), ["src/cart.ts"])).toBe(false);
    expect(namesOneOf(says("FAIL shopping-cart.ts"), ["cart.ts"])).toBe(false);
    expect(namesOneOf(says("FAIL src/cart.ts"), [])).toBe(false);
  });

  const suspect = (number: number | undefined, byAiOffice = true): Suspect => ({
    kind: number === undefined ? "push" : "pull_request",
    sha: `sha${String(number)}`,
    before: "before",
    title: "A change",
    url: "https://github.example/pull/1",
    byAiOffice,
    issues: [],
    named: false,
    ...(number === undefined ? {} : { number }),
  });

  it("are each listed once, those named first", () => {
    expect(
      suspectsOf([
        { suspects: [suspect(2), suspect(1)] },
        { suspects: [{ ...suspect(1), named: true }] },
      ]).map(({ number }) => number),
    ).toEqual([1, 2]);
  });

  it("are certain only when there is one, and AI Office opened it", () => {
    expect(onlySuspect([{ suspects: [suspect(1)] }])?.number).toBe(1);
    expect(
      onlySuspect([{ suspects: [suspect(1)] }, { suspects: [suspect(1)] }])
        ?.number,
    ).toBe(1);
    expect(onlySuspect([{ suspects: [suspect(1, false)] }])).toBeUndefined();
    expect(onlySuspect([{ suspects: [suspect(undefined)] }])).toBeUndefined();
    expect(
      onlySuspect([{ suspects: [suspect(1)] }, { suspects: [suspect(2)] }]),
    ).toBeUndefined();
    expect(onlySuspect([])).toBeUndefined();
  });
});
