import { bottleneckReports, type Database } from "@ai-office/db";
import {
  bottleneckFiguresSchema,
  bottleneckSuggestionSchema,
  bottleneckVerdictSchema,
  type BottleneckFigures,
  type BottleneckSuggestion,
  type BottleneckVerdict,
} from "@ai-office/shared";
import { and, desc, eq, isNull } from "drizzle-orm";

// Where Bottleneck Reports are kept (its own PRD, FR-616, FR-626): the
// `bottleneck_reports` table, or memory for tests.

export interface NewReport {
  readonly floorId: string;
  /** The Monday its week began on, `YYYY-MM-DD`. */
  readonly week: string;
  readonly writtenAt: Date;
  readonly figures: BottleneckFigures;
  readonly suggestion: BottleneckSuggestion | null;
  /** Why it suggests nothing; empty when it does. */
  readonly noSuggestion: string;
  /** What it says of an earlier report's suggestion. */
  readonly verdict: BottleneckVerdict | null;
}

export interface ReportRecord extends NewReport {
  readonly id: number;
  readonly appliedAt: Date | null;
  readonly appliedEventId: number | null;
  readonly appliedAgentId: string | null;
  readonly judgedAt: Date | null;
}

export type AppliedAs = Pick<
  ReportRecord,
  "appliedEventId" | "appliedAgentId"
> & { readonly appliedAt: Date };

export interface BottleneckReportStore {
  /**
   * Keeps a week's report, and marks the one its verdict is of as judged;
   * undefined, changing nothing, when the week has one already.
   */
  write(report: NewReport): Promise<ReportRecord | undefined>;
  /** A Floor's, newest week first. */
  list(floorId: string): Promise<ReportRecord[]>;
  has(floorId: string, week: string): Promise<boolean>;
  /** Marks its suggestion as applied; whether it was not already. */
  apply(id: number, applied: AppliedAs): Promise<boolean>;
}

/** Keeps them in memory: for tests. */
export function memoryBottleneckReportStore(): BottleneckReportStore {
  let reports: ReportRecord[] = [];
  let nextId = 1;
  const change = (id: number, changes: Partial<ReportRecord>): void => {
    reports = reports.map((report) =>
      report.id === id ? { ...report, ...changes } : report,
    );
  };
  const has = (floorId: string, week: string): boolean =>
    reports.some(
      (report) => report.floorId === floorId && report.week === week,
    );
  return {
    write(report) {
      if (has(report.floorId, report.week)) {
        return Promise.resolve(undefined);
      }
      const record: ReportRecord = {
        ...report,
        id: nextId++,
        appliedAt: null,
        appliedEventId: null,
        appliedAgentId: null,
        judgedAt: null,
      };
      reports.push(record);
      if (report.verdict !== null) {
        change(report.verdict.reportId, { judgedAt: report.writtenAt });
      }
      return Promise.resolve(record);
    },
    list: (floorId) =>
      Promise.resolve(
        reports
          .filter((report) => report.floorId === floorId)
          .toSorted((a, b) => b.week.localeCompare(a.week)),
      ),
    has: (floorId, week) => Promise.resolve(has(floorId, week)),
    apply(id, applied) {
      const open = reports.some(
        (report) => report.id === id && report.appliedAt === null,
      );
      if (open) {
        change(id, applied);
      }
      return Promise.resolve(open);
    },
  };
}

const recordOf = (
  row: typeof bottleneckReports.$inferSelect,
): ReportRecord => ({
  ...row,
  figures: bottleneckFiguresSchema.parse(row.figures),
  suggestion: bottleneckSuggestionSchema.nullable().parse(row.suggestion),
  verdict: bottleneckVerdictSchema.nullable().parse(row.verdict),
});

/** Keeps them in the database. */
export function databaseBottleneckReportStore(
  db: Database,
): BottleneckReportStore {
  return {
    write: (report) =>
      db.transaction(async (tx) => {
        // One a week on a Floor: the unique index.
        const [row] = await tx
          .insert(bottleneckReports)
          .values(report)
          .onConflictDoNothing()
          .returning();
        if (row === undefined) {
          return undefined;
        }
        if (report.verdict !== null) {
          await tx
            .update(bottleneckReports)
            .set({ judgedAt: report.writtenAt })
            .where(eq(bottleneckReports.id, report.verdict.reportId));
        }
        return recordOf(row);
      }),
    async list(floorId) {
      const rows = await db
        .select()
        .from(bottleneckReports)
        .where(eq(bottleneckReports.floorId, floorId))
        .orderBy(desc(bottleneckReports.week));
      return rows.map(recordOf);
    },
    async has(floorId, week) {
      const rows = await db
        .select({ id: bottleneckReports.id })
        .from(bottleneckReports)
        .where(
          and(
            eq(bottleneckReports.floorId, floorId),
            eq(bottleneckReports.week, week),
          ),
        );
      return rows.length > 0;
    },
    async apply(id, applied) {
      const rows = await db
        .update(bottleneckReports)
        .set(applied)
        .where(
          and(
            eq(bottleneckReports.id, id),
            isNull(bottleneckReports.appliedAt),
          ),
        )
        .returning({ id: bottleneckReports.id });
      return rows.length > 0;
    },
  };
}
