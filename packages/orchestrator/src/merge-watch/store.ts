import { mergeBreaks, mergeWatches, type Database } from "@ai-office/db";
import { mergeWatchChoices, type MergeWatchChoice } from "@ai-office/shared";
import { and, arrayContains, desc, eq, inArray, isNull } from "drizzle-orm";

// What Merge Watch keeps (its PRD, FR-202 to FR-214): on each Floor, the
// commit it watches from and the failed checks re-run there; and each time
// the default branch broke. In the `merge_watches` and `merge_breaks`
// tables, or memory for tests. How the branch stands is read from GitHub.

/** What may have broken a check: a merged pull request, or a direct push. */
export interface Suspect {
  readonly kind: "pull_request" | "push";
  /** The commit it became on the default branch: the last, of several. */
  readonly sha: string;
  /** The default branch's commit before it. */
  readonly before: string;
  readonly title: string;
  readonly url: string;
  /** A pull request's number. */
  readonly number?: number;
  /** Whether AI Office opened it. */
  readonly byAiOffice: boolean;
  /** The issues it was opened for, when AI Office opened it. */
  readonly issues: readonly number[];
  /** Who pushed it, when it is a push and GitHub says. */
  readonly by?: string;
  /** Whether the check's output names a file it changed (FR-210). */
  readonly named: boolean;
}

/** A check that broke the branch. */
export interface BrokenCheck {
  /** Its name and the App that reports it: what tells it from another. */
  readonly key: string;
  readonly name: string;
  /** The run that failed, and its page. */
  readonly runId: number;
  readonly url: string;
  /** The commit it failed on first, and the latest it passed on before. */
  readonly failedSha: string;
  readonly passedSha: string;
  /** Whether it was re-run and failed again (FR-204). */
  readonly rerun: boolean;
  /** The most likely first (FR-210). */
  readonly suspects: readonly Suspect[];
}

/** The revert prepared (FR-211), or why there is none. */
export type Revert =
  | {
      readonly status: "open" | "merged" | "closed";
      readonly number: number;
      readonly url: string;
      readonly branch: string;
      /** Its head: the only commit merged. */
      readonly sha: string;
      /** The pull request it reverts. */
      readonly reverts: number;
    }
  | {
      readonly status: "failed";
      readonly reverts: number;
      /** Why, for the Notice. */
      readonly reason: string;
    };

/** A merge held until the branch is green (FR-207). */
export interface HeldMerge {
  readonly issue: number;
  readonly pullRequest: number;
  /** The Notice that says so. */
  readonly noticeId?: string;
}

export interface BreakRecord {
  readonly id: number;
  readonly floorId: string;
  readonly branch: string;
  readonly checks: readonly BrokenCheck[];
  readonly brokenAt: Date;
  /** When it was green again, or no longer watched; null while open. */
  readonly endedAt: Date | null;
  readonly noticeId: string | null;
  readonly revert: Revert | null;
  readonly choice: MergeWatchChoice | null;
  /** The issue filed for a coder. */
  readonly fixIssue: number | null;
  readonly held: readonly HeldMerge[];
  /** The issues the Scorecard counts it against, once it does (FR-214). */
  readonly blamedIssues: readonly number[];
}

export type NewBreak = Pick<
  BreakRecord,
  "floorId" | "branch" | "checks" | "brokenAt"
>;
export type BreakChanges = Partial<
  Omit<BreakRecord, "id" | "floorId" | "branch" | "brokenAt">
>;

/** Failed checks of one commit, re-run once (FR-204). */
export interface Rerun {
  readonly sha: string;
  /** When, as an ISO date and time. */
  readonly at: string;
  readonly checks: readonly {
    readonly key: string;
    readonly name: string;
    /** The run that failed; its re-run has another id. */
    readonly runId: number;
    /** Whether the re-run's result is in the Activity Feed. */
    readonly told: boolean;
  }[];
}

export interface WatchRecord {
  readonly floorId: string;
  readonly branch: string;
  /** The branch's head when watching began. */
  readonly sinceSha: string;
  readonly hasCi: boolean;
  /** Newest last. */
  readonly reruns: readonly Rerun[];
}

export interface MergeWatchStore {
  watch(floorId: string): Promise<WatchRecord | undefined>;
  setWatch(watch: WatchRecord): Promise<void>;
  /** Forgets the watch: turned on again, it starts afresh. */
  deleteWatch(floorId: string): Promise<void>;
  /** Records a break; one is open on a Floor at a time. */
  addBreak(record: NewBreak): Promise<BreakRecord>;
  updateBreak(id: number, changes: BreakChanges): Promise<void>;
  openBreak(floorId: string): Promise<BreakRecord | undefined>;
  breakOfNotice(noticeId: string): Promise<BreakRecord | undefined>;
  /** The break an issue was filed to fix, if it was filed for one. */
  breakOfFix(floorId: string, issue: number): Promise<BreakRecord | undefined>;
  /** Whether a pull request is a revert Merge Watch prepared. */
  isRevert(floorId: string, pullRequest: number): Promise<boolean>;
  /** Breaks the Owner merged the revert of or asked the fix for, newest first. */
  acceptedBreaks(floorId: string): Promise<BreakRecord[]>;
  /** How many breaks the Scorecard counts against an issue (FR-214). */
  blamedFor(floorId: string, issue: number): Promise<number>;
}

/** The choices by which the Owner agrees that a Suspect broke the branch. */
const accepting: readonly MergeWatchChoice[] = ["revert", "fix"];

const blank = {
  endedAt: null,
  noticeId: null,
  revert: null,
  choice: null,
  fixIssue: null,
  held: [],
  blamedIssues: [],
} as const;

/** Keeps it in memory: for tests. */
export function memoryMergeWatchStore(): MergeWatchStore & {
  readonly breaks: Map<number, BreakRecord>;
} {
  const watches = new Map<string, WatchRecord>();
  const breaks = new Map<number, BreakRecord>();
  const find = (
    matches: (record: BreakRecord) => boolean,
  ): Promise<BreakRecord | undefined> => {
    const found = [...breaks.values()].findLast(matches);
    return Promise.resolve(
      found === undefined ? undefined : structuredClone(found),
    );
  };
  return {
    breaks,
    watch: (floorId) => Promise.resolve(structuredClone(watches.get(floorId))),
    setWatch(watch) {
      watches.set(watch.floorId, structuredClone(watch));
      return Promise.resolve();
    },
    deleteWatch(floorId) {
      watches.delete(floorId);
      return Promise.resolve();
    },
    async addBreak(record) {
      if (
        (await find(
          ({ floorId, endedAt }) =>
            floorId === record.floorId && endedAt === null,
        )) !== undefined
      ) {
        throw new Error("A break is open on that Floor already.");
      }
      const added: BreakRecord = {
        ...blank,
        ...structuredClone(record),
        id: breaks.size + 1,
      };
      breaks.set(added.id, added);
      return structuredClone(added);
    },
    updateBreak(id, changes) {
      const known = breaks.get(id);
      if (known !== undefined) {
        breaks.set(id, { ...known, ...structuredClone(changes) });
      }
      return Promise.resolve();
    },
    openBreak: (floorId) =>
      find((record) => record.floorId === floorId && record.endedAt === null),
    breakOfNotice: (noticeId) => find((record) => record.noticeId === noticeId),
    breakOfFix: (floorId, fixIssue) =>
      find(
        (record) => record.floorId === floorId && record.fixIssue === fixIssue,
      ),
    isRevert: async (floorId, pullRequest) =>
      (await find(
        ({ floorId: on, revert }) =>
          on === floorId &&
          revert !== null &&
          revert.status !== "failed" &&
          revert.number === pullRequest,
      )) !== undefined,
    acceptedBreaks: (floorId) =>
      Promise.resolve(
        [...breaks.values()]
          .filter(
            (record) =>
              record.floorId === floorId &&
              record.choice !== null &&
              accepting.includes(record.choice),
          )
          .toReversed()
          .map((record) => structuredClone(record)),
      ),
    blamedFor: (floorId, blamed) =>
      Promise.resolve(
        [...breaks.values()].filter(
          (record) =>
            record.floorId === floorId && record.blamedIssues.includes(blamed),
        ).length,
      ),
  };
}

const toBreak = (row: typeof mergeBreaks.$inferSelect): BreakRecord => ({
  id: row.id,
  floorId: row.floorId,
  branch: row.branch,
  checks: row.checks as BrokenCheck[],
  brokenAt: row.brokenAt,
  endedAt: row.endedAt,
  noticeId: row.noticeId,
  revert: row.revert as Revert | null,
  choice: mergeWatchChoices.find((choice) => choice === row.choice) ?? null,
  fixIssue: row.fixIssue,
  held: row.held as HeldMerge[],
  blamedIssues: row.blamedIssues,
});

/** Keeps it in the `merge_watches` and `merge_breaks` tables. */
export function databaseMergeWatchStore(db: Database): MergeWatchStore {
  return {
    async watch(floorId) {
      const [row] = await db
        .select()
        .from(mergeWatches)
        .where(eq(mergeWatches.floorId, floorId));
      return row === undefined
        ? undefined
        : { ...row, reruns: row.reruns as Rerun[] };
    },
    async setWatch(watch) {
      const { floorId, ...rest } = watch;
      await db
        .insert(mergeWatches)
        .values({ floorId, ...rest })
        .onConflictDoUpdate({ target: mergeWatches.floorId, set: rest });
    },
    async deleteWatch(floorId) {
      await db.delete(mergeWatches).where(eq(mergeWatches.floorId, floorId));
    },
    async addBreak(record) {
      const [row] = await db.insert(mergeBreaks).values(record).returning();
      if (row === undefined) {
        throw new Error("The break was not recorded.");
      }
      return toBreak(row);
    },
    async updateBreak(id, changes) {
      const { blamedIssues, ...rest } = changes;
      await db
        .update(mergeBreaks)
        .set({
          ...rest,
          ...(blamedIssues === undefined
            ? {}
            : { blamedIssues: [...blamedIssues] }),
        })
        .where(eq(mergeBreaks.id, id));
    },
    async openBreak(floorId) {
      const [row] = await db
        .select()
        .from(mergeBreaks)
        .where(
          and(eq(mergeBreaks.floorId, floorId), isNull(mergeBreaks.endedAt)),
        );
      return row === undefined ? undefined : toBreak(row);
    },
    async breakOfNotice(noticeId) {
      const [row] = await db
        .select()
        .from(mergeBreaks)
        .where(eq(mergeBreaks.noticeId, noticeId));
      return row === undefined ? undefined : toBreak(row);
    },
    async breakOfFix(floorId, fixIssue) {
      const [row] = await db
        .select()
        .from(mergeBreaks)
        .where(
          and(
            eq(mergeBreaks.floorId, floorId),
            eq(mergeBreaks.fixIssue, fixIssue),
          ),
        );
      return row === undefined ? undefined : toBreak(row);
    },
    async isRevert(floorId, pullRequest) {
      const rows = await db
        .select({ revert: mergeBreaks.revert })
        .from(mergeBreaks)
        .where(eq(mergeBreaks.floorId, floorId));
      return rows.some(({ revert }) => {
        const prepared = revert as Revert | null;
        return (
          prepared !== null &&
          prepared.status !== "failed" &&
          prepared.number === pullRequest
        );
      });
    },
    async acceptedBreaks(floorId) {
      const rows = await db
        .select()
        .from(mergeBreaks)
        .where(
          and(
            eq(mergeBreaks.floorId, floorId),
            inArray(mergeBreaks.choice, [...accepting]),
          ),
        )
        .orderBy(desc(mergeBreaks.id));
      return rows.map(toBreak);
    },
    blamedFor: (floorId, blamed) =>
      db.$count(
        mergeBreaks,
        and(
          eq(mergeBreaks.floorId, floorId),
          arrayContains(mergeBreaks.blamedIssues, [blamed]),
        ),
      ),
  };
}
