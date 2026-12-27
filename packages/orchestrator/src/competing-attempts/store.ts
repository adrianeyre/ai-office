import { competingAttempts, competitions, type Database } from "@ai-office/db";
import {
  attemptLetters,
  attemptStatuses,
  attemptTestResults,
  chosenByKinds,
  competitionStatuses,
  issueSizes,
  type AttemptLetter,
  type AttemptStatus,
  type AttemptTestResult,
  type ChosenBy,
  type CompetitionStatus,
  type IssueSize,
} from "@ai-office/shared";
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";

// Where Competing Attempts are kept (its PRD, FR-545): `competitions` and
// `competing_attempts`, or memory for tests. What is written here is already
// redacted.

export interface AttemptRecord {
  readonly letter: AttemptLetter;
  readonly aiProvider: string;
  readonly model: string;
  readonly status: AttemptStatus;
  readonly tests: AttemptTestResult | null;
  readonly failingTests: number | null;
  readonly changedLines: number;
  readonly tokens: number;
  readonly cost: number | null;
  readonly chosen: boolean;
  readonly problem: string;
  readonly diff: string;
  readonly testOutput: string;
}

export interface CompetitionRecord {
  readonly id: number;
  readonly floorId: string;
  readonly issue: number;
  readonly issueTitle: string;
  readonly issueUrl: string;
  readonly size: IssueSize | null;
  /** The coder that made every attempt. */
  readonly agentId: string;
  readonly status: CompetitionStatus;
  readonly chosenBy: ChosenBy | null;
  readonly reviewer: string | null;
  readonly reason: string;
  readonly choosingTokens: number;
  readonly choosingCost: number | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
  /** By letter. */
  readonly attempts: readonly AttemptRecord[];
}

export type NewCompetition = Pick<
  CompetitionRecord,
  | "floorId"
  | "issue"
  | "issueTitle"
  | "issueUrl"
  | "size"
  | "agentId"
  | "startedAt"
>;

export type CompetitionEnd = Pick<
  CompetitionRecord,
  "chosenBy" | "reviewer" | "reason" | "choosingTokens" | "choosingCost"
> & {
  readonly status: Exclude<CompetitionStatus, "running" | "interrupted">;
  /** The attempt that carries on, if one does. */
  readonly chosen: AttemptLetter | null;
  readonly endedAt: Date;
};

export interface CompetitionStore {
  /** Starts one, and gives its id. */
  start(competition: NewCompetition): Promise<number>;
  /** Writes an attempt, in place of what it was. */
  saveAttempt(id: number, attempt: AttemptRecord): Promise<void>;
  end(id: number, end: CompetitionEnd): Promise<void>;
  /** Ends one cut short: its attempts are thrown away (§5 scenario 5). */
  interrupt(id: number, at: Date): Promise<void>;
  /** The ids of those running, on every Floor. */
  running(): Promise<number[]>;
  /** A Floor's, newest first. */
  list(floorId: string, limit: number): Promise<CompetitionRecord[]>;
  get(floorId: string, id: number): Promise<CompetitionRecord | undefined>;
  /** The issue's last one from which an attempt carried on. */
  decided(
    floorId: string,
    issue: number,
  ): Promise<CompetitionRecord | undefined>;
  /** Deletes those started before `before`; how many went. */
  deleteBefore(before: Date): Promise<number>;
}

const decidedStatuses = ["chosen", "all_failed"] as const;

const inOrder = (attempts: readonly AttemptRecord[]): AttemptRecord[] =>
  attempts.toSorted((a, b) => a.letter.localeCompare(b.letter));

/** Keeps them in memory: for tests. */
export function memoryCompetitionStore(): CompetitionStore {
  let all: CompetitionRecord[] = [];
  let nextId = 1;
  const change = (
    id: number,
    changes: (record: CompetitionRecord) => Partial<CompetitionRecord>,
  ): Promise<void> => {
    all = all.map((record) =>
      record.id === id ? { ...record, ...changes(record) } : record,
    );
    return Promise.resolve();
  };
  return {
    start(competition) {
      const id = nextId++;
      all.unshift({
        ...competition,
        id,
        status: "running",
        chosenBy: null,
        reviewer: null,
        reason: "",
        choosingTokens: 0,
        choosingCost: 0,
        endedAt: null,
        attempts: [],
      });
      return Promise.resolve(id);
    },
    saveAttempt: (id, attempt) =>
      change(id, ({ attempts }) => ({
        attempts: inOrder([
          ...attempts.filter(({ letter }) => letter !== attempt.letter),
          attempt,
        ]),
      })),
    end: (id, { chosen, ...end }) =>
      change(id, ({ attempts }) => ({
        ...end,
        attempts: attempts.map((attempt) => ({
          ...attempt,
          chosen: attempt.letter === chosen,
        })),
      })),
    interrupt: (id, at) =>
      change(id, () => ({
        status: "interrupted",
        endedAt: at,
        attempts: [],
      })),
    running: () =>
      Promise.resolve(
        all.filter(({ status }) => status === "running").map(({ id }) => id),
      ),
    list: (floorId, limit) =>
      Promise.resolve(
        all.filter((record) => record.floorId === floorId).slice(0, limit),
      ),
    get: (floorId, id) =>
      Promise.resolve(
        all.find((record) => record.floorId === floorId && record.id === id),
      ),
    decided: (floorId, issue) =>
      Promise.resolve(
        all.find(
          (record) =>
            record.floorId === floorId &&
            record.issue === issue &&
            decidedStatuses.some((status) => status === record.status),
        ),
      ),
    deleteBefore(before) {
      const kept = all.filter(({ startedAt }) => startedAt >= before);
      const deleted = all.length - kept.length;
      all = kept;
      return Promise.resolve(deleted);
    },
  };
}

const oneOf = <Value extends string>(
  values: readonly Value[],
  text: string,
): Value => {
  const found = values.find((value) => value === text);
  if (found === undefined) {
    throw new Error(`The database has an unknown value, "${text}".`);
  }
  return found;
};

const orNull = <Value extends string>(
  values: readonly Value[],
  text: string | null,
): Value | null => (text === null ? null : oneOf(values, text));

/** Keeps them in the database. */
export function databaseCompetitionStore(db: Database): CompetitionStore {
  const withAttempts = async (
    rows: readonly (typeof competitions.$inferSelect)[],
  ): Promise<CompetitionRecord[]> => {
    if (rows.length === 0) {
      return [];
    }
    const attempts = await db
      .select()
      .from(competingAttempts)
      .where(
        inArray(
          competingAttempts.competitionId,
          rows.map(({ id }) => id),
        ),
      )
      .orderBy(asc(competingAttempts.letter));
    return rows.map((row) => ({
      ...row,
      size: orNull(issueSizes, row.size),
      status: oneOf(competitionStatuses, row.status),
      chosenBy: orNull(chosenByKinds, row.chosenBy),
      attempts: attempts
        .filter(({ competitionId }) => competitionId === row.id)
        .map((attempt) => ({
          letter: oneOf(attemptLetters, attempt.letter),
          aiProvider: attempt.aiProvider,
          model: attempt.model,
          status: oneOf(attemptStatuses, attempt.status),
          tests: orNull(attemptTestResults, attempt.tests),
          failingTests: attempt.failingTests,
          changedLines: attempt.changedLines,
          tokens: attempt.tokens,
          cost: attempt.cost,
          chosen: attempt.chosen,
          problem: attempt.problem,
          diff: attempt.diff,
          testOutput: attempt.testOutput,
        })),
    }));
  };
  return {
    async start(competition) {
      const [row] = await db
        .insert(competitions)
        .values({ ...competition, status: "running" })
        .returning({ id: competitions.id });
      if (row === undefined) {
        throw new Error("The Competing Attempts were not kept.");
      }
      return row.id;
    },
    async saveAttempt(id, attempt) {
      await db
        .insert(competingAttempts)
        .values({ ...attempt, competitionId: id })
        .onConflictDoUpdate({
          target: [competingAttempts.competitionId, competingAttempts.letter],
          set: { ...attempt },
        });
    },
    async end(id, { chosen, ...end }) {
      await db.transaction(async (tx) => {
        await tx.update(competitions).set(end).where(eq(competitions.id, id));
        if (chosen !== null) {
          await tx
            .update(competingAttempts)
            .set({ chosen: true })
            .where(
              and(
                eq(competingAttempts.competitionId, id),
                eq(competingAttempts.letter, chosen),
              ),
            );
        }
      });
    },
    async interrupt(id, at) {
      await db.transaction(async (tx) => {
        await tx
          .update(competitions)
          .set({ status: "interrupted", endedAt: at })
          .where(eq(competitions.id, id));
        await tx
          .delete(competingAttempts)
          .where(eq(competingAttempts.competitionId, id));
      });
    },
    async running() {
      const rows = await db
        .select({ id: competitions.id })
        .from(competitions)
        .where(eq(competitions.status, "running"));
      return rows.map(({ id }) => id);
    },
    async list(floorId, limit) {
      return withAttempts(
        await db
          .select()
          .from(competitions)
          .where(eq(competitions.floorId, floorId))
          .orderBy(desc(competitions.id))
          .limit(limit),
      );
    },
    async get(floorId, id) {
      const [record] = await withAttempts(
        await db
          .select()
          .from(competitions)
          .where(
            and(eq(competitions.floorId, floorId), eq(competitions.id, id)),
          ),
      );
      return record;
    },
    async decided(floorId, issue) {
      const [record] = await withAttempts(
        await db
          .select()
          .from(competitions)
          .where(
            and(
              eq(competitions.floorId, floorId),
              eq(competitions.issue, issue),
              inArray(competitions.status, [...decidedStatuses]),
            ),
          )
          .orderBy(desc(competitions.id))
          .limit(1),
      );
      return record;
    },
    async deleteBefore(before) {
      const deleted = await db
        .delete(competitions)
        .where(lt(competitions.startedAt, before))
        .returning({ id: competitions.id });
      return deleted.length;
    },
  };
}
