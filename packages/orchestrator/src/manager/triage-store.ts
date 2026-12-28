import { issueTriage, type Database } from "@ai-office/db";
import {
  issueSizes,
  type IssuePriority,
  type IssueSize,
  type TriageJudge,
} from "@ai-office/shared";
import { and, eq } from "drizzle-orm";

import type { IssueMatch } from "./match-store.ts";

// Where the Manager's triage of each issue is kept (PRD FR-23): the
// `issue_triage` table, or memory for tests. One record per issue: its
// latest triage, with the work Role chosen for it (ADR 0003), and the
// Owner's answers to its questions (Steering work in flight PRD, FR-183), or
// what the duplicate check found it to match (Duplicate check PRD, FR-312).

/**
 * `clear`: it may be worked. `waiting`: for the Owner's answer. `routing`:
 * clear, but waiting for the Owner to choose which work Role works it.
 * `flagged`: it looks like a duplicate, or already fixed, and waits for the
 * Owner to say.
 */
export type TriageStatus = "clear" | "waiting" | "routing" | "flagged";

/**
 * The Owner's answer to triage's questions: an Owner Comment on the issue
 * while it waited (FR-183).
 */
export interface TriageAnswer {
  /** GitHub's id for the comment. */
  readonly commentId: number;
  /** What the Owner wrote after `@ai-office`, redacted. */
  readonly text: string;
  readonly createdAt: string;
}

export interface TriageRecord {
  readonly floorId: string;
  readonly issue: number;
  readonly status: TriageStatus;
  readonly priority: IssuePriority;
  readonly judgedBy: TriageJudge;
  /** The Manager whose triage it was. */
  readonly agentId: string | null;
  /** A SHA-256 of the issue's title and body as they were judged. */
  readonly fingerprint: string;
  /** The action Notice asking the Owner, while it waits. */
  readonly noticeId: string | null;
  /**
   * The work Role chosen to work it (a library Role's id); null until one
   * is, and on a Floor with no work Agents.
   */
  readonly role: string | null;
  /** The work Roles the Owner is asked to choose from, while `routing`. */
  readonly candidates: readonly string[];
  /**
   * Its Size (Scorecards PRD, FR-132); null for a triage from before
   * Sizes.
   */
  readonly size: IssueSize | null;
  /** The Owner's answers to its questions, oldest first; none when absent. */
  readonly answers?: readonly TriageAnswer[];
  /** What it repeats, or what fixed it, while `flagged`; none otherwise. */
  readonly match?: IssueMatch | null;
  /** What it asks the Owner, redacted, while `waiting`; none otherwise. */
  readonly questions?: readonly string[];
  readonly triagedAt: Date;
}

export interface TriageStore {
  get(floorId: string, issue: number): Promise<TriageRecord | undefined>;
  /** Keeps an issue's latest triage, in place of any before it. */
  put(record: TriageRecord): Promise<void>;
  /** The Size of each of a Floor's issues that has one. */
  sizes(floorId: string): Promise<ReadonlyMap<number, IssueSize>>;
}

const key = (floorId: string, issue: number): string =>
  `${floorId}#${String(issue)}`;

/** A copy of the record, its lists copied too. */
const copied = (record: TriageRecord): TriageRecord => ({
  ...record,
  candidates: [...record.candidates],
  answers: [...(record.answers ?? [])],
  ...(record.questions === undefined
    ? {}
    : { questions: [...record.questions] }),
});

/** Keeps triage in memory: for tests. */
export function memoryTriageStore(): TriageStore & {
  readonly records: Map<string, TriageRecord>;
} {
  const records = new Map<string, TriageRecord>();
  return {
    records,
    get: (floorId, issue) => {
      const record = records.get(key(floorId, issue));
      return Promise.resolve(record === undefined ? undefined : copied(record));
    },
    put(record) {
      records.set(key(record.floorId, record.issue), copied(record));
      return Promise.resolve();
    },
    sizes: (floorId) =>
      Promise.resolve(
        new Map(
          [...records.values()].flatMap((record): [number, IssueSize][] =>
            record.floorId !== floorId || record.size === null
              ? []
              : [[record.issue, record.size]],
          ),
        ),
      ),
  };
}

type TriageRow = typeof issueTriage.$inferSelect;

const toRecord = (row: TriageRow): TriageRecord => ({
  floorId: row.floorId,
  issue: row.issue,
  status: row.status as TriageStatus,
  priority: row.priority as IssuePriority,
  judgedBy: row.judgedBy as TriageJudge,
  agentId: row.agentId,
  fingerprint: row.fingerprint,
  noticeId: row.noticeId,
  role: row.role,
  candidates: row.candidates as string[],
  size: issueSizes.find((size) => size === row.size) ?? null,
  answers: row.answers as TriageAnswer[],
  match: row.match as IssueMatch | null,
  triagedAt: row.triagedAt,
  ...(row.questions === null ? {} : { questions: row.questions as string[] }),
});

/** Keeps triage in the `issue_triage` table. */
export function databaseTriageStore(db: Database): TriageStore {
  return {
    async get(floorId, issue) {
      const [row] = await db
        .select()
        .from(issueTriage)
        .where(
          and(eq(issueTriage.floorId, floorId), eq(issueTriage.issue, issue)),
        );
      return row === undefined ? undefined : toRecord(row);
    },

    async sizes(floorId) {
      const rows = await db
        .select({ issue: issueTriage.issue, size: issueTriage.size })
        .from(issueTriage)
        .where(eq(issueTriage.floorId, floorId));
      return new Map(
        rows.flatMap(({ issue, size }): [number, IssueSize][] => {
          const known = issueSizes.find((each) => each === size);
          return known === undefined ? [] : [[issue, known]];
        }),
      );
    },

    async put(record) {
      await db
        .insert(issueTriage)
        .values({
          ...record,
          candidates: [...record.candidates],
          answers: [...(record.answers ?? [])],
          match: record.match ?? null,
          questions: record.questions ?? null,
        })
        .onConflictDoUpdate({
          target: [issueTriage.floorId, issueTriage.issue],
          set: {
            status: record.status,
            priority: record.priority,
            judgedBy: record.judgedBy,
            agentId: record.agentId,
            fingerprint: record.fingerprint,
            noticeId: record.noticeId,
            role: record.role,
            candidates: [...record.candidates],
            size: record.size,
            answers: [...(record.answers ?? [])],
            match: record.match ?? null,
            questions: record.questions ?? null,
            triagedAt: record.triagedAt,
          },
        });
    },
  };
}
