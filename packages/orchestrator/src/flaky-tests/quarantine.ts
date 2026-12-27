import type { EventBus, OfficeEvent } from "@ai-office/events";
import {
  actionsAppSlug,
  isGitHubError,
  type CheckRun,
  type GitHubApp,
  type RepositoryClient,
  type WorkflowRun,
} from "@ai-office/github";
import {
  createRedactor,
  flakyCommits,
  flakyDays,
  flakyTestActions,
  flakyTestErrorCodes,
  quarantineDays,
  type FlakyEvidence,
  type FlakyReadStatus,
  type FlakyTests,
  type QuarantineEndReason,
  type Redactor,
} from "@ai-office/shared";

import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { latestRuns, runFailed } from "../merge/gate.ts";
import {
  NoticeOutdatedError,
  type NoticeActionHandler,
  type Notices,
} from "../notices/notices.ts";
import { createRounds } from "../rounds.ts";
import { createAttemptReader, flakesOf, onlyTestsFailed } from "./attempts.ts";
import type { FlakyTestRecord, FlakyTestStore } from "./store.ts";
import { flakyIssue, flakyMarker, proposalNotice } from "./words.ts";

// Flaky Test Quarantine (its PRD, FR-510 to FR-521; ADR 0035). On a Floor
// whose Owner named its test checks, AI Office reads the reports GitHub
// Actions' runs uploaded, and keeps each test that both failed and passed
// on one commit. Two such commits in 14 days propose a Quarantine to the
// Owner. Until the Owner approves, the test blocks as any other.
//
// Only the Owner puts one in Quarantine or ends it: `quarantine`,
// `keepBlocking` and `end` are called by the Owner's signed-in requests
// alone, and no Agent, chat, label, comment, commit or report reaches them
// (FR-515). A report only ever adds evidence. A Quarantine also ends by
// itself, after 14 days or once its issue is closed.
//
// `allow` is what the Merge Policy and Merge Watch ask of a commit's
// checks: which failures are only of tests in Quarantine (FR-517). The
// repository is as it was: the tests still run, and GitHub still shows the
// check as failed.

/** Why the Owner's choice was refused; `code` is in `flakyTestErrorCodes`. */
export class FlakyTestError extends Error {
  readonly code: (typeof flakyTestErrorCodes)[keyof typeof flakyTestErrorCodes];

  constructor(code: FlakyTestError["code"], message: string) {
    super(message);
    this.name = "FlakyTestError";
    this.code = code;
  }
}

/** A failed check that blocks nothing, with the tests that failed in it. */
export interface IgnoredCheck {
  readonly check: string;
  readonly tests: readonly string[];
}

export interface Allowed {
  /** The check runs, an ignored failure as neutral. */
  readonly runs: CheckRun[];
  readonly ignored: readonly IgnoredCheck[];
}

export interface Quarantine {
  /** Reads every Floor's reports now, then every few minutes. */
  start(): void;
  stop(): Promise<void>;
  /** CI changed on the Floor's repository: reads its reports soon. */
  changed(floorId: string): void;
  /** Reads the Floor's reports, and ends the Quarantines that are over. */
  look(floorId: string): Promise<void>;
  /** The Floor's flaky tests, and how reading its reports last went. */
  tests(floorId: string): Promise<FlakyTests>;
  /** The Owner approves a Quarantine (FR-516). */
  quarantine(floorId: string, id: string): Promise<void>;
  /** The Owner keeps it blocking (FR-514). */
  keepBlocking(floorId: string, id: string): Promise<void>;
  /** The Owner ends a Quarantine (FR-516). */
  end(floorId: string, id: string): Promise<void>;
  /**
   * The check runs of a commit, without the failures that are only of
   * tests in Quarantine. It never rejects: what cannot be read blocks.
   */
  allow(
    floor: FloorRecord,
    runs: readonly CheckRun[],
    options?: {
      readonly pullRequest?: number;
      /** Ends and tells nothing: for a look that changes nothing. */
      readonly quiet?: boolean;
    },
  ): Promise<Allowed>;
}

export interface QuarantineOptions {
  readonly store: FlakyTestStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly github: GitHubApp;
  readonly notices: Notices;
  readonly events: EventBus;
  readonly redactor?: Redactor;
  /** How often each Floor's runs are read; five minutes otherwise. */
  readonly intervalMs?: number;
  /**
   * How long after CI changed its runs are read: a push may tell of many
   * checks at once. Twenty seconds otherwise.
   */
  readonly settleMs?: number;
  readonly now?: () => Date;
  readonly onError?: (error: unknown, floorId: string) => void;
}

const dayMs = 24 * 60 * 60_000;
/** How far back a look reads runs, and how often one reads all 14 days. */
const recentMs = 2 * dayMs;
const deepEveryMs = 60 * 60_000;
/** The most runs one look reads: the next reads more. */
const maxRunsRead = 30;
/** The most proposals on the Notice Board from a Floor at once. */
const maxProposals = 10;
const maxTold = 1000;

/** What the Owner may put in Quarantine: again, once it has ended (FR-516). */
const mayQuarantine = ["proposed", "declined", "ended"] as const;

export function createQuarantine(options: QuarantineOptions): Quarantine {
  const { store, floors, github, notices, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const attempts = createAttemptReader();
  const publish = (event: OfficeEvent) => events.publish(event);

  /** How reading each Floor last went. */
  const status = new Map<string, FlakyReadStatus>();
  /** The runs read already, as `<floor>/<run>/<attempt>`. */
  const read = new Set<string>();
  /** Whether a report was ever found on a Floor. */
  const reported = new Set<string>();
  const lastDeep = new Map<string, number>();
  /** The failures the Activity Feed was told are ignored. */
  const told = new Set<string>();

  /** One thing is done on a Floor at a time. */
  const busy = new Map<string, Promise<unknown>>();
  const alone = <Result>(
    floorId: string,
    task: () => Promise<Result>,
  ): Promise<Result> => {
    const mine = (busy.get(floorId) ?? Promise.resolve()).then(task, task);
    busy.set(
      floorId,
      mine.catch(() => undefined),
    );
    return mine;
  };

  const inUse = async (floorId: string): Promise<FloorRecord | undefined> => {
    const floor = await floors.get(floorId);
    return floor?.archivedAt === null ? floor : undefined;
  };

  const dismiss = async (noticeId: string | null): Promise<void> => {
    if (noticeId !== null) {
      // Closed already, or being acted on, when it closes itself.
      await notices.dismiss(noticeId).catch(() => undefined);
    }
  };

  /** Ends a Quarantine; nothing when it ended meanwhile. */
  const endOne = async (
    test: FlakyTestRecord,
    reason: QuarantineEndReason,
  ): Promise<boolean> => {
    const ended = await store.change(test.id, ["quarantined"], {
      state: "ended",
      endReason: reason,
      endsAt: now(),
      decidedAt: now(),
    });
    if (ended === undefined) {
      return false;
    }
    await publish({
      type: "flaky_test.quarantine_ended",
      version: 1,
      floorId: test.floorId,
      test: test.name,
      reason,
    });
    return true;
  };

  /**
   * Whether a test is in Quarantine at this moment (FR-516): its days are
   * not over, and its issue is open.
   */
  const inForce = async (
    client: RepositoryClient,
    test: FlakyTestRecord,
    /** Whether one found to be over is ended too. */
    ends = true,
  ): Promise<boolean> => {
    if (test.state !== "quarantined" || test.endsAt === null) {
      return false;
    }
    if (Date.parse(test.endsAt) <= now().getTime()) {
      if (ends) {
        await endOne(test, "expired");
      }
      return false;
    }
    if (
      test.issue !== null &&
      (await client.getIssue(test.issue.number)).state === "closed"
    ) {
      if (ends) {
        await endOne(test, "fix_merged");
      }
      return false;
    }
    return true;
  };

  /** The evidence of the last 14 days (FR-512). */
  const recent = (test: FlakyTestRecord): FlakyEvidence[] =>
    test.evidence.filter(
      ({ seenAt }) => Date.parse(seenAt) > now().getTime() - flakyDays * dayMs,
    );

  /**
   * Proposes each test with enough evidence (FR-512, FR-514): one the Owner
   * decided on already, only on evidence that is new since.
   */
  const propose = async (floorId: string): Promise<void> => {
    const open = new Set(
      (await notices.open({ floorId }))
        .filter(({ actions }) =>
          actions.some(({ id }) => id === flakyTestActions.quarantine),
        )
        .map(({ id }) => id),
    );
    let room = maxProposals - open.size;
    for (const test of await store.list(floorId)) {
      const evidence = recent(test);
      let proposed = test.state === "proposed" ? test : undefined;
      if (
        ["suspected", "declined", "ended"].includes(test.state) &&
        evidence.length >= flakyCommits &&
        (test.decidedAt === null ||
          evidence.some(
            ({ seenAt }) =>
              Date.parse(seenAt) > Date.parse(test.decidedAt ?? ""),
          ))
      ) {
        proposed = await store.change(test.id, [test.state], {
          state: "proposed",
          noticeId: null,
        });
        if (proposed !== undefined) {
          await publish({
            type: "flaky_test.proposed",
            version: 1,
            floorId,
            test: test.name,
            commits: evidence.length,
          });
        }
      }
      // One proposed just as AI Office stopped, or as the board was full.
      if (proposed?.noticeId === null && room > 0) {
        room -= 1;
        const notice = await notices.raise(
          proposalNotice(
            floorId,
            test.name,
            evidence.length === 0 ? test.evidence : evidence,
          ),
        );
        await store.change(test.id, ["proposed"], { noticeId: notice.id });
      }
    }
  };

  /** Keeps what a run shows; whether it had a test check, and a report. */
  const readRun = async (
    floor: FloorRecord,
    client: RepositoryClient,
    run: WorkflowRun,
  ): Promise<{ readonly tests: boolean; readonly report: boolean }> => {
    const jobs = await client.listWorkflowJobs(run.id);
    if (!jobs.some(({ name }) => floor.flakyChecks.includes(name))) {
      return { tests: false, report: false };
    }
    const seen = await attempts.read(client, run.id);
    const url = (attempt: number) =>
      `${run.htmlUrl}/attempts/${String(attempt)}`;
    for (const { name, failedIn, passedIn } of flakesOf(seen)) {
      await store.addEvidence(floor.id, redactor.redactText(name), {
        sha: run.headSha,
        failedUrl: url(failedIn),
        passedUrl: url(passedIn),
        seenAt: new Date(run.updatedAt).toISOString(),
      });
    }
    return {
      tests: true,
      report: seen.some(({ reports }) => reports.length > 0),
    };
  };

  const readFloor = async (
    floor: FloorRecord,
    client: RepositoryClient,
  ): Promise<void> => {
    if (floor.flakyChecks.length === 0) {
      status.delete(floor.id);
      return;
    }
    const time = now().getTime();
    const deep = time - (lastDeep.get(floor.id) ?? 0) >= deepEveryMs;
    try {
      const runs = await client.listWorkflowRuns(
        new Date(time - (deep ? flakyDays * dayMs : recentMs)),
      );
      const key = (run: WorkflowRun) =>
        `${floor.id}/${String(run.id)}/${String(run.attempt)}`;
      const unread = runs.filter((run) => run.completed && !read.has(key(run)));
      let missing = false;
      for (const run of unread.slice(0, maxRunsRead)) {
        const found = await readRun(floor, client, run);
        read.add(key(run));
        if (found.report) {
          reported.add(floor.id);
        }
        missing ||= found.tests && !found.report;
      }
      if (deep && unread.length <= maxRunsRead) {
        lastDeep.set(floor.id, time);
        // Only what a later look may list again is worth remembering.
        const listed = new Set(runs.map(key));
        for (const each of read) {
          if (each.startsWith(`${floor.id}/`) && !listed.has(each)) {
            read.delete(each);
          }
        }
      }
      status.set(
        floor.id,
        reported.has(floor.id)
          ? "working"
          : missing || status.get(floor.id) === "no_reports"
            ? "no_reports"
            : "not_read",
      );
    } catch (error) {
      if (isGitHubError(error, 403) || isGitHubError(error, 404)) {
        status.set(floor.id, "not_permitted");
        return;
      }
      status.set(floor.id, "failed");
      throw error;
    }
  };

  const look = (floorId: string): Promise<void> =>
    alone(floorId, async () => {
      const floor = await inUse(floorId);
      if (floor === undefined) {
        return;
      }
      const client = github.repository(floor.repository);
      for (const test of await store.list(floorId)) {
        await inForce(client, test);
      }
      try {
        await readFloor(floor, client);
      } finally {
        await propose(floorId);
      }
    });

  /** Floors asked for while one of their looks runs: looked at again. */
  const looking = new Map<string, { again: boolean; done: Promise<void> }>();
  const changed = (floorId: string): Promise<void> => {
    const running = looking.get(floorId);
    if (running !== undefined) {
      running.again = true;
      return running.done;
    }
    const mine = { again: false, done: Promise.resolve() };
    looking.set(floorId, mine);
    mine.done = (async () => {
      do {
        mine.again = false;
        try {
          await look(floorId);
        } catch (error) {
          options.onError?.(error, floorId);
        }
      } while (mine.again as boolean);
      looking.delete(floorId);
    })();
    return mine.done;
  };

  const settling = new Map<string, NodeJS.Timeout>();
  const rounds = createRounds({
    run: async () => {
      for (const { id } of await floors.list()) {
        await changed(id);
      }
    },
    intervalMs: () => Promise.resolve(options.intervalMs ?? 5 * 60_000),
  });

  const testOf = async (
    floorId: string,
    id: string,
  ): Promise<FlakyTestRecord> => {
    const test = await store.get(id);
    if (test?.floorId !== floorId) {
      throw new FlakyTestError(
        flakyTestErrorCodes.notFound,
        "There is no such flaky test on this Floor.",
      );
    }
    return test;
  };

  const wrongState = (message: string): FlakyTestError =>
    new FlakyTestError(flakyTestErrorCodes.wrongState, message);

  /** The issue to fix it: the one it has while that is open, or a new one. */
  const issueFor = async (
    client: RepositoryClient,
    test: FlakyTestRecord,
  ): Promise<{ readonly number: number; readonly url: string }> => {
    if (test.issue !== null) {
      const known = await client.getIssue(test.issue.number);
      if (known.state === "open") {
        return test.issue;
      }
    }
    // Filed just before AI Office stopped, and not recorded.
    const marker = flakyMarker(test.id);
    const filed = (await client.listIssues({ state: "open" })).find(
      ({ byApp, body }) => byApp === true && body.includes(marker),
    );
    if (filed !== undefined) {
      return { number: filed.number, url: filed.htmlUrl };
    }
    const words = flakyIssue({
      id: test.id,
      name: test.name,
      evidence: test.evidence.slice(0, 10),
      days: quarantineDays,
    });
    const issue = await client.createIssue({
      title: redactor.redactText(words.title),
      body: redactor.redactText(words.body),
      labels: [],
    });
    return { number: issue.number, url: issue.htmlUrl };
  };

  /** The Owner's choice on a test: `noticeId` when it was made on its Notice. */
  const decideQuarantine = (floorId: string, id: string): Promise<void> =>
    alone(floorId, async () => {
      const test = await testOf(floorId, id);
      const floor = await inUse(floorId);
      if (
        floor === undefined ||
        !(mayQuarantine as readonly string[]).includes(test.state)
      ) {
        throw wrongState("That test is not waiting for you.");
      }
      const issue = await issueFor(github.repository(floor.repository), test);
      const at = now();
      const endsAt = new Date(at.getTime() + quarantineDays * dayMs);
      const changedTest = await store.change(id, mayQuarantine, {
        state: "quarantined",
        issue,
        quarantinedAt: at,
        endsAt,
        endReason: null,
        decidedAt: at,
      });
      if (changedTest === undefined) {
        throw wrongState("That test is not waiting for you.");
      }
      await publish({
        type: "flaky_test.quarantined",
        version: 1,
        floorId,
        test: test.name,
        issue: issue.number,
        endsAt: endsAt.toISOString(),
      });
    });

  const decideBlocking = (floorId: string, id: string): Promise<void> =>
    alone(floorId, async () => {
      const test = await testOf(floorId, id);
      const declined = await store.change(id, ["proposed"], {
        state: "declined",
        decidedAt: now(),
      });
      if (declined === undefined) {
        throw wrongState("That test is not waiting for you.");
      }
      await publish({
        type: "flaky_test.declined",
        version: 1,
        floorId,
        test: test.name,
      });
    });

  /** The same choice, taken in Floor Settings: its Notice is done with. */
  const andNotice =
    (decide: (floorId: string, id: string) => Promise<void>) =>
    async (floorId: string, id: string): Promise<void> => {
      const { noticeId } = await testOf(floorId, id);
      await decide(floorId, id);
      await dismiss(noticeId);
    };

  const fromNotice =
    (
      decide: (floorId: string, id: string) => Promise<void>,
    ): NoticeActionHandler =>
    async (notice) => {
      const floorId = notice.floorId ?? "";
      const test = (await store.list(floorId)).find(
        ({ noticeId }) => noticeId === notice.id,
      );
      if (test?.state !== "proposed") {
        throw new NoticeOutdatedError(
          "That test is no longer waiting for you.",
        );
      }
      await decide(floorId, test.id);
    };

  const stops = [
    notices.registerAction(
      flakyTestActions.quarantine,
      fromNotice(decideQuarantine),
    ),
    notices.registerAction(
      flakyTestActions.keepBlocking,
      fromNotice(decideBlocking),
    ),
    // Its test checks may have changed.
    events.subscribe(
      ({ event }) => {
        if (event.type === "config.changed" && event.floorId !== undefined) {
          lastDeep.delete(event.floorId);
          for (const each of read) {
            if (each.startsWith(`${event.floorId}/`)) {
              read.delete(each);
            }
          }
          void changed(event.floorId);
        }
      },
      { types: ["config.changed"] },
    ),
  ];

  /** Why a failed check blocks nothing: its tests; undefined, it blocks. */
  const ignorable = async (
    client: RepositoryClient,
    run: CheckRun,
    quarantined: ReadonlyMap<string, FlakyTestRecord>,
    quiet: boolean,
  ): Promise<string[] | undefined> => {
    const job = await client.workflowJob(run.id);
    const tests = onlyTestsFailed(await attempts.read(client, job.runId), job);
    if (tests === undefined || tests.length === 0) {
      return undefined;
    }
    for (const name of tests) {
      const test = quarantined.get(redactor.redactText(name));
      if (test === undefined || !(await inForce(client, test, !quiet))) {
        return undefined;
      }
    }
    return tests;
  };

  return {
    start() {
      rounds.start({ now: true });
    },
    async stop() {
      for (const stop of stops) {
        stop();
      }
      for (const timer of settling.values()) {
        clearTimeout(timer);
      }
      settling.clear();
      await rounds.stop();
      await Promise.all([...looking.values()].map(({ done }) => done));
    },
    changed(floorId) {
      if (!settling.has(floorId)) {
        settling.set(
          floorId,
          setTimeout(() => {
            settling.delete(floorId);
            void changed(floorId);
          }, options.settleMs ?? 20_000),
        );
      }
    },
    look,
    async tests(floorId) {
      const all = await store.list(floorId);
      return {
        read: status.get(floorId) ?? "not_read",
        tests: all.map((test) => ({
          id: test.id,
          name: test.name,
          state: test.state,
          evidence: test.evidence,
          issue: test.issue,
          quarantinedAt: test.quarantinedAt,
          endsAt: test.endsAt,
          endReason: test.endReason,
        })),
      };
    },
    quarantine: andNotice(decideQuarantine),
    keepBlocking: andNotice(decideBlocking),
    end: (floorId, id) =>
      alone(floorId, async () => {
        const test = await testOf(floorId, id);
        if (!(await endOne(test, "owner"))) {
          throw wrongState("That test is not in Quarantine.");
        }
      }),
    async allow(floor, runs, { pullRequest, quiet = false } = {}) {
      const failed = latestRuns(runs).filter(
        (run) =>
          runFailed(run) &&
          run.conclusion === "failure" &&
          run.app === actionsAppSlug &&
          floor.flakyChecks.includes(run.name),
      );
      const ignored = new Map<number, IgnoredCheck>();
      if (failed.length > 0) {
        try {
          const quarantined = new Map(
            (await store.list(floor.id))
              .filter(({ state }) => state === "quarantined")
              .map((test) => [test.name, test]),
          );
          const client = github.repository(floor.repository);
          for (const run of quarantined.size === 0 ? [] : failed) {
            const tests = await ignorable(client, run, quarantined, quiet);
            if (tests !== undefined) {
              ignored.set(run.id, { check: run.name, tests });
            }
          }
        } catch (error) {
          // What cannot be read blocks, as it would without this.
          options.onError?.(error, floor.id);
        }
      }
      for (const [id, { check, tests }] of quiet ? [] : ignored) {
        const key = `${floor.id}/${String(id)}/${String(pullRequest ?? "")}`;
        if (told.has(key)) {
          continue;
        }
        told.add(key);
        for (const oldest of told) {
          if (told.size <= maxTold) {
            break;
          }
          told.delete(oldest);
        }
        await publish({
          type: "flaky_test.failure_ignored",
          version: 1,
          floorId: floor.id,
          check,
          sha: runs.find((run) => run.id === id)?.headSha ?? "",
          tests: [...tests],
          ...(pullRequest === undefined ? {} : { pullRequest }),
        });
      }
      return {
        runs: runs.map((run) =>
          ignored.has(run.id) ? { ...run, conclusion: "neutral" } : run,
        ),
        ignored: [...ignored.values()],
      };
    },
  };
}
