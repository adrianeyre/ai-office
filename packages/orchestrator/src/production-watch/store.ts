import {
  productionErrorCounts,
  productionErrorIssues,
  productionErrors,
  productionWatches,
  type Database,
} from "@ai-office/db";
import type { ErrorSuspect } from "@ai-office/shared";
import { and, asc, eq, gt, lt, lte, min } from "drizzle-orm";

import { databaseRecords, memoryRecords, type Records } from "../records.ts";

// Where Production Watch keeps what it read (its PRD, FR-450 to FR-460):
// how reading goes, the errors, the issues filed for them and how many
// each reading found, in the `production_*` tables, or memory for tests.
// Every text here was cleaned before it came.

export interface ProductionWatchRecord {
  readonly floorId: string;
  /** What was read: another project has a baseline of its own. */
  readonly connection: string;
  readonly baselineAt: Date | null;
  /** When the last reading that worked began. */
  readonly readAt: Date | null;
  readonly failures: number;
  readonly reason: string;
  readonly noticeId: string | null;
  readonly limitDay: string | null;
  readonly waiting: number;
}

export interface ProductionErrorRecord {
  readonly id: string;
  readonly floorId: string;
  readonly connection: string;
  /** Its id in Sentry. */
  readonly errorId: string;
  readonly baseline: boolean;
  readonly type: string;
  readonly message: string;
  readonly sentryUrl: string;
  readonly occurrences: number;
  readonly people: number;
  readonly firstSeen: Date;
  readonly lastSeen: Date;
  /** Whether Sentry no longer has it as unresolved. */
  readonly resolved: boolean;
  readonly createdAt: Date;
}

/** A line of the stack in one of the repository's own files. */
export interface ErrorFrame {
  readonly file: string;
  readonly function: string;
  readonly line: number | null;
}

export interface ProductionErrorIssueRecord {
  /** Its own id, which the issue's text carries. */
  readonly id: string;
  readonly floorId: string;
  /** The error's record. */
  readonly errorId: string;
  /** Its number on GitHub; null until it has been filed. */
  readonly issue: number | null;
  readonly url: string | null;
  readonly frames: ErrorFrame[];
  readonly suspects: ErrorSuspect[];
  readonly certain: boolean;
  readonly previousIssue: number | null;
  readonly commentId: number | null;
  readonly counted: number;
  readonly countedAt: Date;
  readonly settledAt: Date | null;
  readonly closedAt: Date | null;
  readonly confirmedPullRequest: number | null;
  readonly createdAt: Date;
}

/** What one reading found since the one before. */
export interface ErrorCount {
  readonly at: Date;
  readonly occurrences: number;
  readonly newErrors: number;
}

export interface ProductionWatchStore {
  watch(floorId: string): Promise<ProductionWatchRecord | undefined>;
  setWatch(watch: ProductionWatchRecord): Promise<void>;
  deleteWatch(floorId: string): Promise<void>;
  readonly errors: Records<ProductionErrorRecord>;
  readonly issues: Records<ProductionErrorIssueRecord>;
  addCount(floorId: string, count: ErrorCount): Promise<void>;
  /** Counts after `from`, up to `to`, oldest first. */
  counts(floorId: string, from: Date, to: Date): Promise<ErrorCount[]>;
  /** When the first count that is kept was made. */
  firstCount(floorId: string): Promise<Date | undefined>;
  /** All of them, without `before`. */
  deleteCounts(floorId: string, before?: Date): Promise<void>;
}

/** Keeps it in memory: for tests. */
export function memoryProductionWatchStore(): ProductionWatchStore {
  const watches = new Map<string, ProductionWatchRecord>();
  let counts: (ErrorCount & { readonly floorId: string })[] = [];
  const of = (floorId: string) =>
    counts
      .filter((each) => each.floorId === floorId)
      .sort((a, b) => a.at.getTime() - b.at.getTime());
  return {
    watch: (floorId) => Promise.resolve(watches.get(floorId)),
    setWatch(watch) {
      watches.set(watch.floorId, watch);
      return Promise.resolve();
    },
    deleteWatch(floorId) {
      watches.delete(floorId);
      return Promise.resolve();
    },
    errors: memoryRecords<ProductionErrorRecord>(
      (a, b) => a.connection === b.connection && a.errorId === b.errorId,
    ),
    issues: memoryRecords<ProductionErrorIssueRecord>(
      (a, b) =>
        a.errorId === b.errorId && a.closedAt === null && b.closedAt === null,
    ),
    addCount(floorId, count) {
      counts.push({ floorId, ...count });
      return Promise.resolve();
    },
    counts: (floorId, from, to) =>
      Promise.resolve(
        of(floorId)
          .filter(({ at }) => at > from && at <= to)
          .map(({ at, occurrences, newErrors }) => ({
            at,
            occurrences,
            newErrors,
          })),
      ),
    firstCount: (floorId) => Promise.resolve(of(floorId)[0]?.at),
    deleteCounts(floorId, before) {
      counts = counts.filter(
        (each) =>
          each.floorId !== floorId ||
          (before !== undefined && each.at >= before),
      );
      return Promise.resolve();
    },
  };
}

/** Keeps it in the database. */
export function databaseProductionWatchStore(
  db: Database,
): ProductionWatchStore {
  return {
    async watch(floorId) {
      const [row] = await db
        .select()
        .from(productionWatches)
        .where(eq(productionWatches.floorId, floorId));
      return row;
    },
    async setWatch({ floorId, ...watch }) {
      await db
        .insert(productionWatches)
        .values({ floorId, ...watch })
        .onConflictDoUpdate({
          target: productionWatches.floorId,
          set: watch,
        });
    },
    async deleteWatch(floorId) {
      await db
        .delete(productionWatches)
        .where(eq(productionWatches.floorId, floorId));
    },
    errors: databaseRecords<typeof productionErrors, ProductionErrorRecord>(
      db,
      productionErrors,
    ),
    issues: databaseRecords<
      typeof productionErrorIssues,
      ProductionErrorIssueRecord
    >(db, productionErrorIssues),
    async addCount(floorId, count) {
      await db
        .insert(productionErrorCounts)
        .values({ floorId, ...count })
        .onConflictDoNothing();
    },
    counts: (floorId, from, to) =>
      db
        .select({
          at: productionErrorCounts.at,
          occurrences: productionErrorCounts.occurrences,
          newErrors: productionErrorCounts.newErrors,
        })
        .from(productionErrorCounts)
        .where(
          and(
            eq(productionErrorCounts.floorId, floorId),
            gt(productionErrorCounts.at, from),
            lte(productionErrorCounts.at, to),
          ),
        )
        .orderBy(asc(productionErrorCounts.at)),
    async firstCount(floorId) {
      const [row] = await db
        .select({ at: min(productionErrorCounts.at) })
        .from(productionErrorCounts)
        .where(eq(productionErrorCounts.floorId, floorId));
      return row?.at ?? undefined;
    },
    async deleteCounts(floorId, before) {
      await db
        .delete(productionErrorCounts)
        .where(
          and(
            eq(productionErrorCounts.floorId, floorId),
            before === undefined
              ? undefined
              : lt(productionErrorCounts.at, before),
          ),
        );
    },
  };
}
