import type { PullRequest } from "@ai-office/github";
import type { IssueSize } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { closedIssuesIn, finishedIssues, suggestIssues } from "./qualify.ts";
import type { CheckRecord } from "./store.ts";
import { isTest, isTestFile } from "./test-files.ts";
import { partFile, setUpTrials, type TrialSetUp } from "./testing.ts";

// Which finished issues qualify (FR-464, FR-465).

describe("test files", () => {
  it.each([
    "src/basket.test.ts",
    "src/basket.spec.tsx",
    "pkg/basket_test.go",
    "tests/test_basket.py",
    "app/test_basket.py",
    "src/test/java/shop/BasketTest.java",
    "Shop.Tests/BasketTests.cs",
    "spec/basket_spec.rb",
    "e2e/checkout.ts",
  ])("%s is a test", (path) => {
    expect(isTest(path)).toBe(true);
  });

  it.each([
    "src/__snapshots__/basket.test.ts.snap",
    "tests/fixtures/basket.json",
    "conftest.py",
    "src/test-support.ts",
    "testdata/basket.txt",
  ])("%s is what tests use", (path) => {
    expect(isTestFile(path)).toBe(true);
    expect(isTest(path)).toBe(false);
  });

  it.each([
    "src/basket.ts",
    "src/latest.ts",
    "src/contest.py",
    "docs/testing-guide.md",
    "src/attestation/Manifest.java",
    "package.json",
  ])("%s is not", (path) => {
    expect(isTestFile(path)).toBe(false);
  });
});

const pull = (
  number: number,
  body: string,
  more: Partial<PullRequest> = {},
): PullRequest => ({
  number,
  title: "",
  body,
  state: "closed",
  merged: true,
  mergeSha: "m",
  draft: false,
  author: "",
  head: { name: "b", sha: "h" },
  base: "main",
  htmlUrl: "",
  ...more,
});

describe("finished issues", () => {
  it("reads what a description closes", () => {
    expect(
      closedIssuesIn("Closes #4, fixes: #5\nResolved #4. Refs #6"),
    ).toEqual([4, 5]);
  });

  it("wants one pull request of its own, merged into the default branch", () => {
    const found = finishedIssues(
      [
        pull(10, "Closes #1"),
        pull(11, "Closes #2"),
        pull(12, "Fixes #2"),
        pull(13, "Closes #3, closes #4"),
        pull(14, "Closes #5", { base: "release" }),
        pull(20, "Closes #9", { merged: false }),
      ],
      "main",
    );
    expect(found.map(({ issue, reason }) => [issue, reason] as const)).toEqual([
      [3, "Its pull request #13 closed other issues too."],
      [4, "Its pull request #13 closed other issues too."],
      [2, "It was merged through 2 pull requests."],
      [1, ""],
    ]);
  });

  it("suggests the newest, spread across Sizes, at most twelve", () => {
    const check = (
      issue: number,
      size: IssueSize | null,
      qualifies = true,
    ): CheckRecord => ({
      issue,
      key: "",
      startSha: "",
      headSha: "",
      title: "",
      url: "",
      size,
      pullRequest: 1,
      mergedAt: new Date(issue * 1000),
      qualifies,
      reason: "",
      checkedAt: new Date(),
    });
    expect(
      suggestIssues([
        check(1, "large"),
        check(2, "small"),
        check(3, "small"),
        check(4, "small"),
        check(5, "medium"),
        check(6, "medium", false),
        check(7, null),
      ]),
    ).toEqual([4, 5, 1, 7, 3, 2]);
    expect(
      suggestIssues(
        Array.from({ length: 20 }, (_, at) => check(at + 1, "small")),
      ),
    ).toHaveLength(12);
  });
});

describe("looking for issues that qualify", () => {
  let s: TrialSetUp | undefined;
  afterEach(() => s?.close());

  it("runs their tests where they began and as merged, asks no Model, and says why one does not qualify", async () => {
    const own = (s = await setUpTrials({ finished: 1 }));
    // Its test passes without the change, so it shows nothing.
    const passes = await s.finish({
      files: { "src/a.txt": "a\n", "tests/a.test.sh": "true\n" },
    });
    // Its own test fails.
    const fails = await s.finish({
      files: { "src/b.txt": "b\n", "tests/b.test.sh": "false\n" },
    });
    // From here on the merged tests fail; put right by the next.
    const mended = await s.finish({
      files: { "tests/b.test.sh": "grep -q c src/c.txt\n", "src/c.txt": "c\n" },
    });
    const untested = await s.finish({ files: { "src/d.txt": "d\n" } });
    await s.check();
    const reasons = async () =>
      Object.fromEntries(
        (await own.trials.list("web-shop")).issues.map(({ issue, reason }) => [
          issue,
          reason,
        ]),
      );
    const expected = {
      1: "",
      [passes]:
        "Its tests pass where its work began too, so they show nothing.",
      [fails]: "Its tests do not pass on the change that was merged.",
      [mended]: "The Floor's tests did not pass where its work began.",
      [untested]: "Its pull request added or changed no tests.",
    };
    expect(await reasons()).toEqual(expected);
    expect(s.prompts).toEqual([]);

    // The same commits are not checked twice; a new command's are.
    const before = s.sandbox.sandboxes.length;
    await s.check();
    expect(s.sandbox.sandboxes).toHaveLength(before);
    expect(await reasons()).toEqual(expected);
  });

  it("does not take an issue changed only after its work began as it is now, nor one with no approved text", async () => {
    s = await setUpTrials({ finished: 5 });
    s.editIssue(1, "The answer is in src.", "2027-01-01T00:00:00Z");
    await s.check();
    await s.trial([1, 3, 5, 7, 9]);
    const first = s.prompts.find((text) => text.includes('number="1"'));
    expect(first).toContain("The shop needs part 1.");
    expect(first).not.toContain("The answer is in src.");
    expect(partFile(1)).toBe("src/part-1.txt");
  });
});
