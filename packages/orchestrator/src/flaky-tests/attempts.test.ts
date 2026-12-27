import type { WorkflowJob } from "@ai-office/github";
import { describe, expect, it } from "vitest";

import { flakesOf, onlyTestsFailed, type Attempt } from "./attempts.ts";

// What a run's attempts show (Flaky Test Quarantine PRD, FR-560), and each
// condition on ignoring a failed check (FR-565, §7).

const at = (second: number) =>
  new Date(Date.UTC(2026, 11, 27, 9, 0, second)).toISOString();

const job = (changes: Partial<WorkflowJob> = {}): WorkflowJob => ({
  id: 1,
  runId: 9,
  attempt: 1,
  name: "test",
  conclusion: "failure",
  startedAt: at(0),
  completedAt: at(30),
  steps: [
    { name: "Install", conclusion: "success", completedAt: at(5) },
    { name: "Test", conclusion: "failure", completedAt: at(20) },
    { name: "Upload", conclusion: "success", completedAt: at(25) },
  ],
  ...changes,
});
const report = (
  tests: Record<string, "passed" | "failed" | "flaky">,
  changes: Partial<Attempt["reports"][number]> = {},
): Attempt["reports"][number] => ({
  tests: Object.entries(tests).map(([name, result]) => ({ name, result })),
  otherFailures: false,
  createdAt: at(24),
  ...changes,
});
const attempt = (
  number: number,
  reports: Attempt["reports"],
  jobs: readonly WorkflowJob[] = [job({ attempt: number })],
): Attempt => ({ number, jobs, reports });

describe("a flaky test (FR-560)", () => {
  it("failed in one attempt and passed in another, either way round", () => {
    const failing = report({ cart: "failed", pay: "passed" });
    const passing = report({ cart: "passed", pay: "passed" });
    expect(flakesOf([attempt(1, [failing]), attempt(2, [passing])])).toEqual([
      { name: "cart", failedIn: 1, passedIn: 2 },
    ]);
    expect(flakesOf([attempt(1, [passing]), attempt(2, [failing])])).toEqual([
      { name: "cart", failedIn: 2, passedIn: 1 },
    ]);
  });

  it("failed and then passed within one run's own retries", () => {
    expect(flakesOf([attempt(1, [report({ cart: "flaky" })])])).toEqual([
      { name: "cart", failedIn: 1, passedIn: 1 },
    ]);
  });

  it("is not one that fails in every attempt, or has only one", () => {
    const failing = report({ cart: "failed" });
    expect(flakesOf([attempt(1, [failing])])).toEqual([]);
    expect(flakesOf([attempt(1, [failing]), attempt(2, [failing])])).toEqual(
      [],
    );
  });

  it("is not one that fails in one job and passes in another", () => {
    const matrix = [
      job({ id: 1, name: "test (20)" }),
      job({ id: 2, name: "test (22)", conclusion: "success" }),
    ];
    const both = [report({ cart: "failed" }), report({ cart: "passed" })];
    expect(flakesOf([attempt(1, both, matrix)])).toEqual([]);
    // Nor when only the job where it passed is run again.
    expect(
      flakesOf([
        attempt(1, both, matrix),
        attempt(
          2,
          [report({ cart: "passed" })],
          [
            job({
              id: 3,
              attempt: 2,
              name: "test (22)",
              conclusion: "success",
            }),
          ],
        ),
      ]),
    ).toEqual([]);
    // Once the job where it failed is, it is.
    expect(
      flakesOf([
        attempt(1, both, matrix),
        attempt(
          2,
          [report({ cart: "passed" })],
          [
            job({
              id: 3,
              attempt: 2,
              name: "test (20)",
              conclusion: "success",
            }),
          ],
        ),
      ]),
    ).toHaveLength(1);
  });
});

describe("a check that only tests failed (FR-565)", () => {
  const failing = report({ cart: "failed", pay: "passed" });

  it("names them", () => {
    expect(onlyTestsFailed([attempt(1, [failing])], job())).toEqual(["cart"]);
  });

  const step = (name: string, conclusion: "failure" | "success") => ({
    name,
    conclusion,
    completedAt: at(20),
  });
  it.each<[string, WorkflowJob, readonly Attempt[]]>([
    [
      "two steps failed",
      job({ steps: [step("Test", "failure"), step("Lint", "failure")] }),
      [attempt(1, [failing])],
    ],
    [
      "no step says it failed",
      job({ steps: [step("Test", "success")] }),
      [attempt(1, [failing])],
    ],
    [
      "it was cancelled",
      job({ conclusion: "cancelled" }),
      [attempt(1, [failing])],
    ],
    [
      "it ran out of time",
      job({ conclusion: "timed_out" }),
      [attempt(1, [failing])],
    ],
    ["it has no report", job(), [attempt(1, [])]],
    [
      "its report says every test passed",
      job(),
      [attempt(1, [report({ cart: "passed" })])],
    ],
    [
      "its report was made before the step that failed",
      job(),
      [attempt(1, [{ ...failing, createdAt: at(19) }])],
    ],
    [
      "something failed that is no test",
      job(),
      [attempt(1, [{ ...failing, otherFailures: true }])],
    ],
    [
      "another job failed too, and one has no report",
      job(),
      [attempt(1, [failing], [job(), job({ id: 2, name: "e2e" })])],
    ],
    [
      "it has been run again since",
      job(),
      [attempt(1, [failing]), attempt(2, [failing])],
    ],
  ])("is not one where %s", (_why, which, attempts) => {
    expect(onlyTestsFailed(attempts, which)).toBeUndefined();
  });

  it("counts every job's failures, so one more anywhere is named too", () => {
    expect(
      onlyTestsFailed(
        [
          attempt(
            1,
            [failing, report({ checkout: "failed" })],
            [job(), job({ id: 2, name: "e2e" })],
          ),
        ],
        job(),
      ),
    ).toEqual(["cart", "checkout"]);
  });
});
