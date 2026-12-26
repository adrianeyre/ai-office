import {
  knownBugs,
  reviewedPullRequests,
  reviewerTrialReviews,
  reviewerTrials,
  type Database,
} from "@ai-office/db";
import {
  wrongBlockSchema,
  type ReviewerTrialStatus,
  type WrongBlock,
} from "@ai-office/shared";
import { and, asc, desc, eq, notExists, sql } from "drizzle-orm";

// Where Known Bugs and Reviewer Trials are kept (Reviewer trials PRD,
// FR-370 to FR-378): `reviewed_pull_requests`, `known_bugs`,
// `reviewer_trials` and `reviewer_trial_reviews`, or memory for tests.

/** A pull request as it stood when it was reviewed. */
export interface ReviewedPullRequest {
  readonly number: number;
  readonly title: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly issue: {
    /** Null when no issue is known. */
    readonly number: number | null;
    readonly title: string;
    readonly body: string;
  };
  /** When AI Office reviewed it; null when it did not. */
  readonly reviewedAt: Date | null;
}

export interface NewKnownBug {
  readonly path: string;
  readonly line: number;
  /** Redacted. */
  readonly description: string;
  readonly addedAt: Date;
}

export interface KnownBugRecord extends NewKnownBug {
  readonly id: number;
  readonly pullRequest: ReviewedPullRequest;
}

export interface TrialRecord {
  readonly id: number;
  readonly floorId: string;
  readonly models: readonly string[];
  readonly tokenLimit: number;
  readonly knownBugs: number;
  readonly pullRequests: number;
  readonly status: ReviewerTrialStatus;
  readonly reason: string;
  readonly tokensUsed: number;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

export type NewTrial = Pick<
  TrialRecord,
  | "floorId"
  | "models"
  | "tokenLimit"
  | "knownBugs"
  | "pullRequests"
  | "startedAt"
>;

/** What one Model made of one pull request. */
export interface TrialReview {
  readonly pullRequest: number;
  readonly model: string;
  readonly readable: boolean;
  readonly bugs: number;
  readonly caught: number;
  readonly wrongBlocks: readonly WrongBlock[];
  readonly tokens: number;
  readonly cost: number | null;
}

export type TrialEnd = Pick<TrialRecord, "reason" | "tokensUsed"> & {
  readonly status: Exclude<ReviewerTrialStatus, "running">;
  readonly endedAt: Date;
};

export interface ReviewerTrialStore {
  /** The pull request as kept for its Known Bugs, if it has any. */
  reviewed(
    floorId: string,
    pullRequest: number,
  ): Promise<ReviewedPullRequest | undefined>;
  /**
   * Adds a bug. A pull request that has one already stays as it was kept
   * then, so its bugs are all of the same commits.
   */
  addBug(
    floorId: string,
    pullRequest: ReviewedPullRequest,
    bug: NewKnownBug,
  ): Promise<void>;
  /** Newest first. */
  bugs(floorId: string): Promise<KnownBugRecord[]>;
  /** Whether there was one to delete. */
  deleteBug(floorId: string, id: number): Promise<boolean>;

  /** Starts a trial; undefined while another runs on the Floor. */
  start(trial: NewTrial): Promise<TrialRecord | undefined>;
  /** Writes what every Model made of one pull request. */
  recordReviews(
    trialId: number,
    reviews: readonly TrialReview[],
    tokensUsed: number,
  ): Promise<void>;
  /** Ends a running trial; undefined when it was not running. */
  end(trialId: number, end: TrialEnd): Promise<TrialRecord | undefined>;
  get(floorId: string, trialId: number): Promise<TrialRecord | undefined>;
  /** Newest first. */
  trials(floorId: string): Promise<TrialRecord[]>;
  /** The running trials on every Floor. */
  running(): Promise<TrialRecord[]>;
  /** A trial's reviews, by pull request. */
  reviews(trialId: number): Promise<TrialReview[]>;
  /** Deletes a trial that has ended; whether there was one. */
  deleteTrial(floorId: string, trialId: number): Promise<boolean>;
}

/** Keeps them in memory: for tests. */
export function memoryReviewerTrialStore(): ReviewerTrialStore {
  const pulls = new Map<string, ReviewedPullRequest>();
  let bugs: { floorId: string; bug: KnownBugRecord }[] = [];
  let trials: TrialRecord[] = [];
  const reviews = new Map<number, TrialReview[]>();
  let nextId = 1;
  const key = (floorId: string, pullRequest: number) =>
    `${floorId}#${String(pullRequest)}`;
  const change = (id: number, changes: Partial<TrialRecord>) => {
    trials = trials.map((trial) =>
      trial.id === id ? { ...trial, ...changes } : trial,
    );
    return trials.find((trial) => trial.id === id);
  };
  return {
    reviewed: (floorId, pullRequest) =>
      Promise.resolve(pulls.get(key(floorId, pullRequest))),
    addBug(floorId, given, bug) {
      const at = key(floorId, given.number);
      const pullRequest = pulls.get(at) ?? given;
      pulls.set(at, pullRequest);
      bugs.unshift({ floorId, bug: { ...bug, id: nextId++, pullRequest } });
      return Promise.resolve();
    },
    bugs: (floorId) =>
      Promise.resolve(
        bugs.flatMap((each) => (each.floorId === floorId ? [each.bug] : [])),
      ),
    deleteBug(floorId, id) {
      const found = bugs.find(
        (each) => each.floorId === floorId && each.bug.id === id,
      );
      if (found === undefined) {
        return Promise.resolve(false);
      }
      bugs = bugs.filter((each) => each !== found);
      const { number } = found.bug.pullRequest;
      if (
        !bugs.some(
          (each) =>
            each.floorId === floorId && each.bug.pullRequest.number === number,
        )
      ) {
        pulls.delete(key(floorId, number));
      }
      return Promise.resolve(true);
    },
    start(trial) {
      if (
        trials.some(
          ({ floorId, status }) =>
            floorId === trial.floorId && status === "running",
        )
      ) {
        return Promise.resolve(undefined);
      }
      const record: TrialRecord = {
        ...trial,
        id: nextId++,
        status: "running",
        reason: "",
        tokensUsed: 0,
        endedAt: null,
      };
      trials.unshift(record);
      return Promise.resolve(record);
    },
    recordReviews(trialId, made, tokensUsed) {
      reviews.set(trialId, [...(reviews.get(trialId) ?? []), ...made]);
      change(trialId, { tokensUsed });
      return Promise.resolve();
    },
    end(trialId, end) {
      const running = trials.some(
        ({ id, status }) => id === trialId && status === "running",
      );
      return Promise.resolve(running ? change(trialId, end) : undefined);
    },
    get: (floorId, trialId) =>
      Promise.resolve(
        trials.find(
          (trial) => trial.floorId === floorId && trial.id === trialId,
        ),
      ),
    trials: (floorId) =>
      Promise.resolve(trials.filter((trial) => trial.floorId === floorId)),
    running: () =>
      Promise.resolve(trials.filter(({ status }) => status === "running")),
    reviews: (trialId) => Promise.resolve([...(reviews.get(trialId) ?? [])]),
    deleteTrial(floorId, trialId) {
      const kept = trials.filter(
        ({ id, floorId: on, status }) =>
          id !== trialId || on !== floorId || status === "running",
      );
      const deleted = kept.length < trials.length;
      trials = kept;
      if (deleted) {
        reviews.delete(trialId);
      }
      return Promise.resolve(deleted);
    },
  };
}

type TrialRow = typeof reviewerTrials.$inferSelect;
const trialOf = (row: TrialRow): TrialRecord => ({
  ...row,
  status: row.status as ReviewerTrialStatus,
});

const pullRequestOf = (
  row: typeof reviewedPullRequests.$inferSelect,
): ReviewedPullRequest => ({
  number: row.pullRequest,
  title: row.title,
  branch: row.branch,
  baseSha: row.baseSha,
  headSha: row.headSha,
  issue: { number: row.issue, title: row.issueTitle, body: row.issueBody },
  reviewedAt: row.reviewedAt,
});

/** Keeps them in the database. */
export function databaseReviewerTrialStore(db: Database): ReviewerTrialStore {
  return {
    async reviewed(floorId, pullRequest) {
      const [row] = await db
        .select()
        .from(reviewedPullRequests)
        .where(
          and(
            eq(reviewedPullRequests.floorId, floorId),
            eq(reviewedPullRequests.pullRequest, pullRequest),
          ),
        );
      return row === undefined ? undefined : pullRequestOf(row);
    },
    async addBug(floorId, pullRequest, bug) {
      await db.transaction(async (tx) => {
        await tx
          .insert(reviewedPullRequests)
          .values({
            floorId,
            pullRequest: pullRequest.number,
            title: pullRequest.title,
            branch: pullRequest.branch,
            baseSha: pullRequest.baseSha,
            headSha: pullRequest.headSha,
            issue: pullRequest.issue.number,
            issueTitle: pullRequest.issue.title,
            issueBody: pullRequest.issue.body,
            reviewedAt: pullRequest.reviewedAt,
          })
          .onConflictDoNothing();
        await tx
          .insert(knownBugs)
          .values({ ...bug, floorId, pullRequest: pullRequest.number });
      });
    },
    async bugs(floorId) {
      const rows = await db
        .select()
        .from(knownBugs)
        .innerJoin(
          reviewedPullRequests,
          and(
            eq(knownBugs.floorId, reviewedPullRequests.floorId),
            eq(knownBugs.pullRequest, reviewedPullRequests.pullRequest),
          ),
        )
        .where(eq(knownBugs.floorId, floorId))
        .orderBy(desc(knownBugs.id));
      return rows.map(({ known_bugs: bug, reviewed_pull_requests: pull }) => ({
        id: bug.id,
        path: bug.path,
        line: bug.line,
        description: bug.description,
        addedAt: bug.addedAt,
        pullRequest: pullRequestOf(pull),
      }));
    },
    async deleteBug(floorId, id) {
      return db.transaction(async (tx) => {
        const [deleted] = await tx
          .delete(knownBugs)
          .where(and(eq(knownBugs.floorId, floorId), eq(knownBugs.id, id)))
          .returning({ pullRequest: knownBugs.pullRequest });
        if (deleted === undefined) {
          return false;
        }
        // The pull request is kept only while it has a bug.
        await tx.delete(reviewedPullRequests).where(
          and(
            eq(reviewedPullRequests.floorId, floorId),
            eq(reviewedPullRequests.pullRequest, deleted.pullRequest),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(knownBugs)
                .where(
                  and(
                    eq(knownBugs.floorId, floorId),
                    eq(knownBugs.pullRequest, deleted.pullRequest),
                  ),
                ),
            ),
          ),
        );
        return true;
      });
    },
    async start(trial) {
      // One runs at a time on a Floor: the partial unique index.
      const [row] = await db
        .insert(reviewerTrials)
        .values({ ...trial, models: [...trial.models], status: "running" })
        .onConflictDoNothing()
        .returning();
      return row === undefined ? undefined : trialOf(row);
    },
    async recordReviews(trialId, made, tokensUsed) {
      await db.transaction(async (tx) => {
        await tx
          .insert(reviewerTrialReviews)
          .values(made.map((review) => ({ ...review, trialId })));
        await tx
          .update(reviewerTrials)
          .set({ tokensUsed })
          .where(eq(reviewerTrials.id, trialId));
      });
    },
    async end(trialId, end) {
      const [row] = await db
        .update(reviewerTrials)
        .set(end)
        .where(
          and(
            eq(reviewerTrials.id, trialId),
            eq(reviewerTrials.status, "running"),
          ),
        )
        .returning();
      return row === undefined ? undefined : trialOf(row);
    },
    async get(floorId, trialId) {
      const [row] = await db
        .select()
        .from(reviewerTrials)
        .where(
          and(
            eq(reviewerTrials.floorId, floorId),
            eq(reviewerTrials.id, trialId),
          ),
        );
      return row === undefined ? undefined : trialOf(row);
    },
    async trials(floorId) {
      const rows = await db
        .select()
        .from(reviewerTrials)
        .where(eq(reviewerTrials.floorId, floorId))
        .orderBy(desc(reviewerTrials.id));
      return rows.map(trialOf);
    },
    async running() {
      const rows = await db
        .select()
        .from(reviewerTrials)
        .where(eq(reviewerTrials.status, "running"));
      return rows.map(trialOf);
    },
    async reviews(trialId) {
      const rows = await db
        .select()
        .from(reviewerTrialReviews)
        .where(eq(reviewerTrialReviews.trialId, trialId))
        .orderBy(asc(reviewerTrialReviews.pullRequest));
      return rows.map((row) => ({
        pullRequest: row.pullRequest,
        model: row.model,
        readable: row.readable,
        bugs: row.bugs,
        caught: row.caught,
        tokens: row.tokens,
        cost: row.cost,
        wrongBlocks: wrongBlockSchema.array().parse(row.wrongBlocks),
      }));
    },
    async deleteTrial(floorId, trialId) {
      const deleted = await db
        .delete(reviewerTrials)
        .where(
          and(
            eq(reviewerTrials.floorId, floorId),
            eq(reviewerTrials.id, trialId),
            sql`${reviewerTrials.status} <> 'running'`,
          ),
        )
        .returning({ id: reviewerTrials.id });
      return deleted.length > 0;
    },
  };
}
