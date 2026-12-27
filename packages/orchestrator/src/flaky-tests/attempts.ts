import type { RepositoryClient, WorkflowJob } from "@ai-office/github";

import { reportOf, type TestReport } from "./reports.ts";

// What each attempt of a workflow run says of its tests (Flaky Test
// Quarantine PRD, FR-511, FR-512). GitHub keeps every attempt's artifacts
// together, so each belongs to the attempt that was running when it was
// made.

export interface Attempt {
  readonly number: number;
  /** The jobs that ran in it: not those kept from an earlier one. */
  readonly jobs: readonly WorkflowJob[];
  readonly reports: readonly (TestReport & { readonly createdAt: string })[];
}

/** A larger artifact is a build, or no report anyone would read. */
const maxArchiveBytes = 20 * 1024 * 1024;
/** The most artifacts of a run looked in. */
const maxArtifacts = 100;
/** How many artifacts' reports are remembered. */
const maxRemembered = 300;

export interface AttemptReader {
  /** The run's attempts, the first one first. */
  read(client: RepositoryClient, workflowRun: number): Promise<Attempt[]>;
}

export function createAttemptReader(): AttemptReader {
  /** An artifact never changes; null for one without a report. */
  const remembered = new Map<string, TestReport | null>();

  const reportIn = async (
    client: RepositoryClient,
    artifact: number,
  ): Promise<TestReport | undefined> => {
    const key = `${client.fullName}/${String(artifact)}`;
    let report = remembered.get(key);
    if (report === undefined) {
      const archive = await client.downloadArtifact(artifact);
      try {
        report = reportOf(archive) ?? null;
      } catch {
        // Not a zip archive, or one too large to unpack: no report.
        report = null;
      }
      remembered.set(key, report);
      for (const oldest of remembered.keys()) {
        if (remembered.size <= maxRemembered) {
          break;
        }
        remembered.delete(oldest);
      }
    }
    return report ?? undefined;
  };

  return {
    async read(client, workflowRun) {
      const jobs = await client.listWorkflowJobs(workflowRun);
      const byNumber = Map.groupBy(jobs, ({ attempt }) => attempt);
      const attempts = [...byNumber]
        .map(([number, ran]) => ({
          number,
          jobs: ran,
          startedAt: Math.min(
            ...ran.map(({ startedAt }) => Date.parse(startedAt)),
          ),
          reports: [] as (TestReport & { createdAt: string })[],
        }))
        .sort((a, b) => a.number - b.number);
      const artifacts = (await client.listArtifacts(workflowRun))
        .filter(({ expired, bytes }) => !expired && bytes <= maxArchiveBytes)
        .slice(0, maxArtifacts);
      for (const { id, createdAt } of artifacts) {
        const attempt = attempts.findLast(
          ({ startedAt }) => startedAt <= Date.parse(createdAt),
        );
        const report =
          attempt === undefined ? undefined : await reportIn(client, id);
        if (report !== undefined) {
          attempt?.reports.push({ ...report, createdAt });
        }
      }
      return attempts.map(({ number, jobs: ran, reports }) => ({
        number,
        jobs: ran,
        reports,
      }));
    },
  };
}

const failed = ({ conclusion }: WorkflowJob): boolean =>
  conclusion === "failure" || conclusion === "timed_out";

/** A test that both failed and passed on the run's commit (FR-512). */
export interface Flake {
  readonly name: string;
  /** The attempts it failed and passed in: one, when it was retried. */
  readonly failedIn: number;
  readonly passedIn: number;
}

/**
 * The tests a run shows to be flaky. One that failed in one job and passed
 * in another of the same attempt is not: the jobs differ. So a pass counts
 * only in another attempt, where every job that failed was run again and
 * no report has the test failing.
 */
export function flakesOf(attempts: readonly Attempt[]): Flake[] {
  const flakes = new Map<string, Flake>();
  const add = (name: string, failedIn: number, passedIn: number) => {
    if (name !== "" && !flakes.has(name)) {
      flakes.set(name, { name, failedIn, passedIn });
    }
  };
  const seen = attempts.map((attempt) => {
    const tests = attempt.reports.flatMap((report) => report.tests);
    const named = (result: "passed" | "failed" | "flaky") =>
      new Set(
        tests.filter((test) => test.result === result).map(({ name }) => name),
      );
    return {
      attempt,
      passed: named("passed"),
      failed: named("failed"),
      flaky: named("flaky"),
    };
  });
  for (const { attempt, flaky } of seen) {
    for (const name of flaky) {
      add(name, attempt.number, attempt.number);
    }
  }
  for (const one of seen) {
    const again = one.attempt.jobs.filter(failed).map(({ name }) => name);
    const others = seen.filter(
      ({ attempt }) =>
        attempt !== one.attempt &&
        again.every((name) => attempt.jobs.some((job) => job.name === name)),
    );
    for (const name of one.failed) {
      const passed = others.find(
        (other) => other.passed.has(name) && !other.failed.has(name),
      );
      if (passed !== undefined) {
        add(name, one.attempt.number, passed.attempt.number);
      }
    }
  }
  return [...flakes.values()];
}

/**
 * The tests that alone made a job fail (FR-517), or undefined when anything
 * else may have: more than one step failed, no report was made after the
 * step that did, something failed that is no test, or another job failed
 * without a report of its own.
 */
export function onlyTestsFailed(
  attempts: readonly Attempt[],
  job: WorkflowJob,
): string[] | undefined {
  const attempt = attempts.find(({ number }) => number === job.attempt);
  if (attempt === undefined || attempt !== attempts.at(-1)) {
    // It was run again since: that attempt says how it stands.
    return undefined;
  }
  const steps = job.steps.filter(
    ({ conclusion }) =>
      conclusion !== null &&
      !["success", "skipped", "neutral"].includes(conclusion),
  );
  const [step] = steps;
  if (
    job.conclusion !== "failure" ||
    steps.length !== 1 ||
    step?.conclusion !== "failure" ||
    step.completedAt === null ||
    job.completedAt === null
  ) {
    return undefined;
  }
  const [from, to] = [
    Date.parse(step.completedAt),
    Date.parse(job.completedAt),
  ];
  const failing = attempt.reports.filter(
    ({ tests, otherFailures }) =>
      otherFailures || tests.some(({ result }) => result === "failed"),
  );
  const own = failing.some(({ createdAt }) => {
    const at = Date.parse(createdAt);
    return at >= from && at <= to;
  });
  if (
    !own ||
    failing.some(({ otherFailures }) => otherFailures) ||
    // Another job's report is not taken for this one's.
    failing.length < attempt.jobs.filter(failed).length
  ) {
    return undefined;
  }
  return [
    ...new Set(
      failing.flatMap(({ tests }) =>
        tests
          .filter(({ result }) => result === "failed")
          .map(({ name }) => name),
      ),
    ),
  ];
}
