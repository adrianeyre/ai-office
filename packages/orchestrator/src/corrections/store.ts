import {
  correctionRuns,
  corrections,
  correctionSchedules,
  guidelineProposalCorrections,
  type Database,
} from "@ai-office/db";
import {
  correctionAuthorOf,
  correctionRunOutcomes,
  correctionSources,
  type CorrectionAuthor,
  type CorrectionRunOutcome,
  type CorrectionSource,
} from "@ai-office/shared";
import { and, asc, desc, eq, inArray, lt, notExists } from "drizzle-orm";

// Where each Floor's Corrections are kept, with the weekly runs that read
// them, when the next comes round, and which proposed Guidelines cite them
// (Learning from corrections PRD, FR-221 to FR-229): the `corrections`,
// `correction_runs`, `correction_schedules` and
// `guideline_proposal_corrections` tables, or memory for tests. A
// Correction is known by its `sourceKey`, so one that arrives twice is kept
// once.

/** Something the Owner or a reviewer had to put right (FR-222). */
export interface CorrectionRecord {
  readonly id: number;
  readonly floorId: string;
  readonly issue: number;
  readonly source: CorrectionSource;
  readonly author: CorrectionAuthor;
  /** What it was, uniquely on its Floor, such as `comment:<url>`. */
  readonly sourceKey: string;
  /** The file it was on; null for none. */
  readonly path: string | null;
  /** Its text, redacted. */
  readonly text: string;
  readonly createdAt: Date;
}

export type NewCorrection = Omit<CorrectionRecord, "id" | "author">;

/** One weekly run over a Floor's Corrections. */
export interface CorrectionRunRecord {
  readonly id: number;
  readonly floorId: string;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly outcome: CorrectionRunOutcome;
  /** Why it was skipped or failed; empty otherwise. */
  readonly reason: string;
  /** How many Guidelines it proposed. */
  readonly proposals: number;
  /** The newest Correction there was when it ran; null for none. */
  readonly lastCorrectionId: number | null;
  readonly tokens: number;
}

export type CorrectionRunEnd = Pick<
  CorrectionRunRecord,
  "outcome" | "reason" | "proposals" | "lastCorrectionId" | "tokens"
>;

export interface CorrectionStore {
  /** Keeps one; undefined when it is kept already. */
  add(correction: NewCorrection): Promise<CorrectionRecord | undefined>;
  /** The Floor's Corrections, oldest first. */
  list(floorId: string): Promise<CorrectionRecord[]>;
  /** Those of them no proposed Guideline cites, oldest first (FR-229). */
  uncited(floorId: string): Promise<CorrectionRecord[]>;
  /** Keeps which Corrections a proposed Guideline came from (FR-228). */
  cite(proposalId: number, correctionIds: readonly number[]): Promise<void>;
  /** The Corrections each proposal cites that are still kept, oldest first. */
  citedBy(
    proposalIds: readonly number[],
  ): Promise<Map<number, CorrectionRecord[]>>;
  /** Deletes those made before `before`, and how many (FR-222). */
  deleteBefore(before: Date): Promise<number>;
  startRun(floorId: string, at: Date): Promise<CorrectionRunRecord>;
  endRun(id: number, end: CorrectionRunEnd, at: Date): Promise<void>;
  /** The Floor's runs, newest first. */
  runs(floorId: string, limit: number): Promise<CorrectionRunRecord[]>;
  /** When the Floor's next run comes round; undefined when none is set. */
  nextRun(floorId: string): Promise<Date | undefined>;
  setNextRun(floorId: string, at: Date | undefined): Promise<void>;
}

/** Keeps Corrections and their runs in memory: for tests. */
export function memoryCorrectionStore(): CorrectionStore {
  let kept: CorrectionRecord[] = [];
  const runList: CorrectionRunRecord[] = [];
  const citations = new Map<number, Set<number>>();
  const schedules = new Map<string, Date>();
  let next = 1;
  return {
    add(correction) {
      if (
        kept.some(
          ({ floorId, sourceKey }) =>
            floorId === correction.floorId &&
            sourceKey === correction.sourceKey,
        )
      ) {
        return Promise.resolve(undefined);
      }
      const record: CorrectionRecord = {
        ...correction,
        id: next++,
        author: correctionAuthorOf(correction.source),
      };
      kept.push(record);
      return Promise.resolve(record);
    },
    list: (floorId) =>
      Promise.resolve(kept.filter((each) => each.floorId === floorId)),
    uncited(floorId) {
      const cited = new Set([...citations.values()].flatMap((ids) => [...ids]));
      return Promise.resolve(
        kept.filter((each) => each.floorId === floorId && !cited.has(each.id)),
      );
    },
    cite(proposalId, correctionIds) {
      citations.set(
        proposalId,
        new Set([...(citations.get(proposalId) ?? []), ...correctionIds]),
      );
      return Promise.resolve();
    },
    citedBy: (proposalIds) =>
      Promise.resolve(
        new Map(
          proposalIds.map((id) => [
            id,
            kept.filter((each) => citations.get(id)?.has(each.id) === true),
          ]),
        ),
      ),
    deleteBefore(before) {
      const left = kept.filter(({ createdAt }) => createdAt >= before);
      const count = kept.length - left.length;
      kept = left;
      return Promise.resolve(count);
    },
    startRun(floorId, at) {
      const run: CorrectionRunRecord = {
        id: runList.length + 1,
        floorId,
        startedAt: at,
        finishedAt: null,
        outcome: "running",
        reason: "",
        proposals: 0,
        lastCorrectionId: null,
        tokens: 0,
      };
      runList.push(run);
      return Promise.resolve(run);
    },
    endRun(id, end, at) {
      const index = runList.findIndex((run) => run.id === id);
      const run = runList[index];
      if (run !== undefined) {
        runList[index] = { ...run, ...end, finishedAt: at };
      }
      return Promise.resolve();
    },
    runs: (floorId, limit) =>
      Promise.resolve(
        runList
          .filter((run) => run.floorId === floorId)
          .reverse()
          .slice(0, limit),
      ),
    nextRun: (floorId) => Promise.resolve(schedules.get(floorId)),
    setNextRun(floorId, at) {
      if (at === undefined) {
        schedules.delete(floorId);
      } else {
        schedules.set(floorId, at);
      }
      return Promise.resolve();
    },
  };
}

const oneOf = <Value extends string>(
  values: readonly Value[],
  value: string,
  what: string,
): Value => {
  const found = values.find((each) => each === value);
  if (found === undefined) {
    throw new Error(`Unknown ${what} "${value}".`);
  }
  return found;
};

const correctionOf = (
  row: typeof corrections.$inferSelect,
): CorrectionRecord => {
  const source = oneOf(correctionSources, row.source, "Correction source");
  return { ...row, source, author: correctionAuthorOf(source) };
};

const runOf = (
  row: typeof correctionRuns.$inferSelect,
): CorrectionRunRecord => ({
  ...row,
  outcome: oneOf(correctionRunOutcomes, row.outcome, "weekly run outcome"),
});

/** Keeps them in the database. */
export function databaseCorrectionStore(db: Database): CorrectionStore {
  return {
    async add(correction) {
      const [row] = await db
        .insert(corrections)
        .values({
          ...correction,
          author: correctionAuthorOf(correction.source),
        })
        .onConflictDoNothing()
        .returning();
      return row === undefined ? undefined : correctionOf(row);
    },
    async list(floorId) {
      const rows = await db
        .select()
        .from(corrections)
        .where(eq(corrections.floorId, floorId))
        .orderBy(asc(corrections.id));
      return rows.map(correctionOf);
    },
    async uncited(floorId) {
      const rows = await db
        .select()
        .from(corrections)
        .where(
          and(
            eq(corrections.floorId, floorId),
            notExists(
              db
                .select()
                .from(guidelineProposalCorrections)
                .where(
                  eq(guidelineProposalCorrections.correctionId, corrections.id),
                ),
            ),
          ),
        )
        .orderBy(asc(corrections.id));
      return rows.map(correctionOf);
    },
    async cite(proposalId, correctionIds) {
      if (correctionIds.length === 0) {
        return;
      }
      await db
        .insert(guidelineProposalCorrections)
        .values(
          correctionIds.map((correctionId) => ({ proposalId, correctionId })),
        )
        .onConflictDoNothing();
    },
    async citedBy(proposalIds) {
      const cited = new Map<number, CorrectionRecord[]>(
        proposalIds.map((id) => [id, []]),
      );
      if (proposalIds.length === 0) {
        return cited;
      }
      const rows = await db
        .select({
          proposalId: guidelineProposalCorrections.proposalId,
          correction: corrections,
        })
        .from(guidelineProposalCorrections)
        .innerJoin(
          corrections,
          eq(corrections.id, guidelineProposalCorrections.correctionId),
        )
        .where(
          inArray(guidelineProposalCorrections.proposalId, [...proposalIds]),
        )
        .orderBy(asc(corrections.id));
      for (const { proposalId, correction } of rows) {
        cited.get(proposalId)?.push(correctionOf(correction));
      }
      return cited;
    },
    async deleteBefore(before) {
      const deleted = await db
        .delete(corrections)
        .where(lt(corrections.createdAt, before))
        .returning({ id: corrections.id });
      return deleted.length;
    },
    async startRun(floorId, at) {
      const [row] = await db
        .insert(correctionRuns)
        .values({ floorId, startedAt: at, outcome: "running" })
        .returning();
      if (row === undefined) {
        throw new Error("The weekly run was not kept.");
      }
      return runOf(row);
    },
    async endRun(id, end, at) {
      await db
        .update(correctionRuns)
        .set({ ...end, finishedAt: at })
        .where(eq(correctionRuns.id, id));
    },
    async runs(floorId, limit) {
      const rows = await db
        .select()
        .from(correctionRuns)
        .where(eq(correctionRuns.floorId, floorId))
        .orderBy(desc(correctionRuns.id))
        .limit(limit);
      return rows.map(runOf);
    },
    async nextRun(floorId) {
      const [row] = await db
        .select()
        .from(correctionSchedules)
        .where(eq(correctionSchedules.floorId, floorId));
      return row?.nextRunAt;
    },
    async setNextRun(floorId, at) {
      if (at === undefined) {
        await db
          .delete(correctionSchedules)
          .where(eq(correctionSchedules.floorId, floorId));
        return;
      }
      await db
        .insert(correctionSchedules)
        .values({ floorId, nextRunAt: at })
        .onConflictDoUpdate({
          target: correctionSchedules.floorId,
          set: { nextRunAt: at },
        });
    },
  };
}
