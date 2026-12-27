import {
  coderTrialAttempts,
  coderTrialChecks,
  coderTrials,
  type Database,
} from "@ai-office/db";
import {
  leftOutSchema,
  setupSchema,
  setupUseRecordSchema,
  type AgentPart,
  type CoderTrialStatus,
  type IssueSize,
  type Setup,
} from "@ai-office/shared";
import { and, asc, desc, eq, sql } from "drizzle-orm";

// Where Coder Trials are kept (Coder Trials PRD, FR-463 to FR-474):
// `coder_trial_checks`, `coder_trials` and `coder_trial_attempts`, or memory
// for tests. Diffs and output are redacted before they reach it.

/** Whether a finished issue qualifies, and what was looked at. */
export interface CheckRecord {
  readonly issue: number;
  /** Of both commits and the Floor's commands: another key, another check. */
  readonly key: string;
  readonly startSha: string;
  readonly headSha: string;
  readonly title: string;
  readonly url: string;
  readonly size: IssueSize | null;
  readonly pullRequest: number | null;
  readonly mergedAt: Date;
  readonly qualifies: boolean;
  readonly reason: string;
  readonly checkedAt: Date;
}

/** A Set-up the live Agent was given, and what it had before (FR-474). */
export interface UseRecord {
  readonly setup: number;
  readonly sizes: readonly IssueSize[] | null;
  readonly usedAt: string;
  readonly putBackAt: string | null;
  readonly before: AgentPart;
  readonly after: AgentPart;
}

export interface LeftOut {
  readonly issue: number;
  readonly reason: string;
}

export interface CoderTrialRecord {
  readonly id: number;
  readonly floorId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly setups: readonly Setup[];
  readonly issues: readonly number[];
  readonly leftOut: readonly LeftOut[];
  readonly tokenLimit: number;
  readonly tokensUsed: number;
  readonly status: CoderTrialStatus;
  readonly reason: string;
  readonly use: UseRecord | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

export type NewCoderTrial = Pick<
  CoderTrialRecord,
  | "floorId"
  | "agentId"
  | "agentName"
  | "setups"
  | "issues"
  | "tokenLimit"
  | "startedAt"
>;

export interface AttemptRecord {
  readonly issue: number;
  readonly setup: number;
  readonly title: string;
  readonly size: IssueSize | null;
  readonly passed: boolean;
  readonly unfair: boolean;
  readonly tokens: number;
  readonly cost: number | null;
  readonly milliseconds: number;
  readonly diff: string;
  readonly output: string;
}

export interface CoderTrialEnd {
  readonly status: Exclude<CoderTrialStatus, "running">;
  readonly reason: string;
  readonly tokensUsed: number;
  readonly endedAt: Date;
}

export interface CoderTrialStore {
  /** Newest merged first. */
  checks(floorId: string): Promise<CheckRecord[]>;
  /** Puts these in place of every check the Floor had. */
  keepChecks(floorId: string, checks: readonly CheckRecord[]): Promise<void>;
  /** Starts a trial; undefined while another runs on the Floor. */
  start(trial: NewCoderTrial): Promise<CoderTrialRecord | undefined>;
  /** Writes an issue's attempts, every Set-up's together. */
  recordAttempts(
    trialId: number,
    attempts: readonly AttemptRecord[],
    tokensUsed: number,
  ): Promise<void>;
  /** Writes that an issue is left out for every Set-up. */
  leaveOut(
    trialId: number,
    leftOut: LeftOut,
    tokensUsed: number,
  ): Promise<void>;
  /** Ends a running trial; undefined when it was not running. */
  end(
    trialId: number,
    end: CoderTrialEnd,
  ): Promise<CoderTrialRecord | undefined>;
  get(floorId: string, trialId: number): Promise<CoderTrialRecord | undefined>;
  /** Newest first. */
  trials(floorId: string): Promise<CoderTrialRecord[]>;
  running(): Promise<CoderTrialRecord[]>;
  attempts(trialId: number): Promise<AttemptRecord[]>;
  /** Marks a failure unfair, or not; false when it is no failure. */
  markUnfair(
    trialId: number,
    issue: number,
    setup: number,
    unfair: boolean,
  ): Promise<boolean>;
  setUse(trialId: number, use: UseRecord): Promise<void>;
  /** Deletes a trial that has ended; whether there was one. */
  delete(floorId: string, trialId: number): Promise<boolean>;
}

const newestFirst = (a: CheckRecord, b: CheckRecord) =>
  b.mergedAt.getTime() - a.mergedAt.getTime() || b.issue - a.issue;

/** Keeps them in memory: for tests. */
export function memoryCoderTrialStore(): CoderTrialStore {
  const checks = new Map<string, readonly CheckRecord[]>();
  let trials: CoderTrialRecord[] = [];
  const attempts = new Map<number, AttemptRecord[]>();
  let nextId = 1;
  const change = (id: number, changes: Partial<CoderTrialRecord>) => {
    trials = trials.map((trial) =>
      trial.id === id ? { ...trial, ...changes } : trial,
    );
    return trials.find((trial) => trial.id === id);
  };
  return {
    checks: (floorId) =>
      Promise.resolve([...(checks.get(floorId) ?? [])].sort(newestFirst)),
    keepChecks(floorId, kept) {
      checks.set(floorId, [...kept]);
      return Promise.resolve();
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
      const record: CoderTrialRecord = {
        ...trial,
        id: nextId++,
        leftOut: [],
        tokensUsed: 0,
        status: "running",
        reason: "",
        use: null,
        endedAt: null,
      };
      trials.unshift(record);
      return Promise.resolve(record);
    },
    recordAttempts(trialId, made, tokensUsed) {
      attempts.set(trialId, [...(attempts.get(trialId) ?? []), ...made]);
      change(trialId, { tokensUsed });
      return Promise.resolve();
    },
    leaveOut(trialId, leftOut, tokensUsed) {
      const trial = trials.find(({ id }) => id === trialId);
      change(trialId, {
        tokensUsed,
        leftOut: [...(trial?.leftOut ?? []), leftOut],
      });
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
    attempts: (trialId) => Promise.resolve([...(attempts.get(trialId) ?? [])]),
    markUnfair(trialId, issue, setup, unfair) {
      const all = attempts.get(trialId) ?? [];
      const found = all.find(
        (each) => each.issue === issue && each.setup === setup && !each.passed,
      );
      if (found !== undefined) {
        attempts.set(
          trialId,
          all.map((each) => (each === found ? { ...each, unfair } : each)),
        );
      }
      return Promise.resolve(found !== undefined);
    },
    setUse(trialId, use) {
      change(trialId, { use });
      return Promise.resolve();
    },
    delete(floorId, trialId) {
      const kept = trials.filter(
        ({ id, floorId: on, status }) =>
          id !== trialId || on !== floorId || status === "running",
      );
      const deleted = kept.length < trials.length;
      trials = kept;
      if (deleted) {
        attempts.delete(trialId);
      }
      return Promise.resolve(deleted);
    },
  };
}

const trialOf = (row: typeof coderTrials.$inferSelect): CoderTrialRecord => ({
  ...row,
  setups: setupSchema.array().parse(row.setups),
  leftOut: leftOutSchema.array().parse(row.leftOut),
  status: row.status as CoderTrialStatus,
  use: setupUseRecordSchema.nullable().parse(row.use),
});

/** Keeps them in the database. */
export function databaseCoderTrialStore(db: Database): CoderTrialStore {
  return {
    async checks(floorId) {
      const rows = await db
        .select()
        .from(coderTrialChecks)
        .where(eq(coderTrialChecks.floorId, floorId))
        .orderBy(desc(coderTrialChecks.mergedAt), desc(coderTrialChecks.issue));
      return rows.map((row) => ({
        issue: row.issue,
        key: row.key,
        startSha: row.startSha,
        headSha: row.headSha,
        title: row.title,
        url: row.url,
        size: row.size as IssueSize | null,
        pullRequest: row.pullRequest,
        mergedAt: row.mergedAt,
        qualifies: row.qualifies,
        reason: row.reason,
        checkedAt: row.checkedAt,
      }));
    },
    async keepChecks(floorId, checks) {
      await db.transaction(async (tx) => {
        await tx
          .delete(coderTrialChecks)
          .where(eq(coderTrialChecks.floorId, floorId));
        if (checks.length > 0) {
          await tx
            .insert(coderTrialChecks)
            .values(checks.map((each) => ({ ...each, floorId })));
        }
      });
    },
    async start(trial) {
      // One runs at a time on a Floor: the partial unique index.
      const [row] = await db
        .insert(coderTrials)
        .values({ ...trial, issues: [...trial.issues], status: "running" })
        .onConflictDoNothing()
        .returning();
      return row === undefined ? undefined : trialOf(row);
    },
    async recordAttempts(trialId, made, tokensUsed) {
      await db.transaction(async (tx) => {
        await tx
          .insert(coderTrialAttempts)
          .values(made.map((attempt) => ({ ...attempt, trialId })));
        await tx
          .update(coderTrials)
          .set({ tokensUsed })
          .where(eq(coderTrials.id, trialId));
      });
    },
    async leaveOut(trialId, leftOut, tokensUsed) {
      await db
        .update(coderTrials)
        .set({
          tokensUsed,
          leftOut: sql`${coderTrials.leftOut} || ${JSON.stringify([leftOut])}::jsonb`,
        })
        .where(eq(coderTrials.id, trialId));
    },
    async end(trialId, end) {
      const [row] = await db
        .update(coderTrials)
        .set(end)
        .where(
          and(eq(coderTrials.id, trialId), eq(coderTrials.status, "running")),
        )
        .returning();
      return row === undefined ? undefined : trialOf(row);
    },
    async get(floorId, trialId) {
      const [row] = await db
        .select()
        .from(coderTrials)
        .where(
          and(eq(coderTrials.floorId, floorId), eq(coderTrials.id, trialId)),
        );
      return row === undefined ? undefined : trialOf(row);
    },
    async trials(floorId) {
      const rows = await db
        .select()
        .from(coderTrials)
        .where(eq(coderTrials.floorId, floorId))
        .orderBy(desc(coderTrials.id));
      return rows.map(trialOf);
    },
    async running() {
      const rows = await db
        .select()
        .from(coderTrials)
        .where(eq(coderTrials.status, "running"));
      return rows.map(trialOf);
    },
    async attempts(trialId) {
      const rows = await db
        .select()
        .from(coderTrialAttempts)
        .where(eq(coderTrialAttempts.trialId, trialId))
        .orderBy(asc(coderTrialAttempts.issue), asc(coderTrialAttempts.setup));
      return rows.map((row) => ({
        issue: row.issue,
        setup: row.setup,
        title: row.title,
        size: row.size as IssueSize | null,
        passed: row.passed,
        unfair: row.unfair,
        tokens: row.tokens,
        cost: row.cost,
        milliseconds: row.milliseconds,
        diff: row.diff,
        output: row.output,
      }));
    },
    async markUnfair(trialId, issue, setup, unfair) {
      const marked = await db
        .update(coderTrialAttempts)
        .set({ unfair })
        .where(
          and(
            eq(coderTrialAttempts.trialId, trialId),
            eq(coderTrialAttempts.issue, issue),
            eq(coderTrialAttempts.setup, setup),
            eq(coderTrialAttempts.passed, false),
          ),
        )
        .returning({ issue: coderTrialAttempts.issue });
      return marked.length > 0;
    },
    async setUse(trialId, use) {
      await db
        .update(coderTrials)
        .set({ use })
        .where(eq(coderTrials.id, trialId));
    },
    async delete(floorId, trialId) {
      const deleted = await db
        .delete(coderTrials)
        .where(
          and(
            eq(coderTrials.floorId, floorId),
            eq(coderTrials.id, trialId),
            sql`${coderTrials.status} <> 'running'`,
          ),
        )
        .returning({ id: coderTrials.id });
      return deleted.length > 0;
    },
  };
}
