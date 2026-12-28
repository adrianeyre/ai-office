import {
  skillProposalIssues,
  skillProposalRuns,
  skillProposals,
  type Database,
} from "@ai-office/db";
import {
  skillProposalStatuses,
  type SkillProposalStatus,
} from "@ai-office/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";

// Where Skill Proposals live (their PRD, FR-757 to FR-765): each run of the
// weekly part that looks for them, and each Skill it proposed with the
// merged issues it came from. In the `skill_proposal_runs`,
// `skill_proposals` and `skill_proposal_issues` tables, or memory for tests.

export interface NewSkillProposal {
  readonly floorId: string;
  readonly name: string;
  readonly description: string;
  /** The whole `SKILL.md`. */
  readonly content: string;
  /** The Skill it changes, as it was read; null for a new one. */
  readonly before: string | null;
  /** The merged issues that count towards it. */
  readonly issues: readonly number[];
  readonly createdAt: Date;
}

export interface SkillProposalRecord extends NewSkillProposal {
  readonly id: number;
  readonly status: SkillProposalStatus;
  readonly decidedAt: Date | null;
  readonly pullRequest: {
    readonly number: number;
    readonly url: string;
  } | null;
}

export interface SkillProposalRunRecord {
  readonly id: number;
  readonly floorId: string;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly outcome: "running" | "finished" | "skipped" | "failed";
  readonly reason: string;
  readonly proposed: boolean;
  readonly tokens: number;
}
export type SkillProposalRunEnd = Pick<
  SkillProposalRunRecord,
  "reason" | "proposed" | "tokens"
> & { readonly outcome: "finished" | "skipped" | "failed" };

export interface SkillProposalStore {
  /** Keeps one; undefined when one of its name waits on the Floor already. */
  propose(proposal: NewSkillProposal): Promise<SkillProposalRecord | undefined>;
  /** Every proposal of the Floor's, whatever became of it, oldest first. */
  list(floorId: string): Promise<SkillProposalRecord[]>;
  get(floorId: string, id: number): Promise<SkillProposalRecord | undefined>;
  /** Marks it opened as `pullRequest`; false unless it was waiting. */
  open(
    floorId: string,
    id: number,
    pullRequest: { readonly number: number; readonly url: string },
    at: Date,
  ): Promise<boolean>;
  /** Marks it rejected; false unless it was waiting. */
  reject(floorId: string, id: number, at: Date): Promise<boolean>;
  startRun(floorId: string, at: Date): Promise<SkillProposalRunRecord>;
  endRun(id: number, end: SkillProposalRunEnd, at: Date): Promise<void>;
  /** The Floor's runs, newest first. */
  runs(floorId: string, limit: number): Promise<SkillProposalRunRecord[]>;
  /** When the last run that finished started; undefined for none. */
  lastFinished(floorId: string): Promise<Date | undefined>;
}

/** Keeps them in memory: for tests. */
export function memorySkillProposalStore(): SkillProposalStore {
  const records: SkillProposalRecord[] = [];
  const runs: SkillProposalRunRecord[] = [];
  const settle = (
    floorId: string,
    id: number,
    change: Pick<SkillProposalRecord, "status" | "decidedAt" | "pullRequest">,
  ): Promise<boolean> => {
    const index = records.findIndex(
      (each) =>
        each.floorId === floorId &&
        each.id === id &&
        each.status === "proposed",
    );
    const known = records[index];
    if (known !== undefined) {
      records[index] = { ...known, ...change };
    }
    return Promise.resolve(known !== undefined);
  };
  return {
    propose(proposal) {
      if (
        records.some(
          (each) =>
            each.floorId === proposal.floorId &&
            each.name === proposal.name &&
            each.status === "proposed",
        )
      ) {
        return Promise.resolve(undefined);
      }
      const record: SkillProposalRecord = {
        ...proposal,
        issues: [...new Set(proposal.issues)].sort((a, b) => a - b),
        id: records.length + 1,
        status: "proposed",
        decidedAt: null,
        pullRequest: null,
      };
      records.push(record);
      return Promise.resolve(record);
    },
    list: (floorId) =>
      Promise.resolve(records.filter((each) => each.floorId === floorId)),
    get: (floorId, id) =>
      Promise.resolve(
        records.find((each) => each.floorId === floorId && each.id === id),
      ),
    open: (floorId, id, pullRequest, at) =>
      settle(floorId, id, { status: "opened", decidedAt: at, pullRequest }),
    reject: (floorId, id, at) =>
      settle(floorId, id, {
        status: "rejected",
        decidedAt: at,
        pullRequest: null,
      }),
    startRun(floorId, at) {
      const run: SkillProposalRunRecord = {
        id: runs.length + 1,
        floorId,
        startedAt: at,
        finishedAt: null,
        outcome: "running",
        reason: "",
        proposed: false,
        tokens: 0,
      };
      runs.push(run);
      return Promise.resolve(run);
    },
    endRun(id, end, at) {
      const index = runs.findIndex((run) => run.id === id);
      const run = runs[index];
      if (run !== undefined) {
        runs[index] = { ...run, ...end, finishedAt: at };
      }
      return Promise.resolve();
    },
    runs: (floorId, limit) =>
      Promise.resolve(
        runs
          .filter((run) => run.floorId === floorId)
          .reverse()
          .slice(0, limit),
      ),
    lastFinished: (floorId) =>
      Promise.resolve(
        runs.findLast(
          (run) => run.floorId === floorId && run.outcome === "finished",
        )?.startedAt,
      ),
  };
}

const outcomes = ["running", "finished", "skipped", "failed"] as const;

const oneOf = <Value extends string>(
  values: readonly Value[],
  value: string,
): Value => {
  const found = values.find((each) => each === value);
  if (found === undefined) {
    throw new Error(`Unknown Skill Proposal value "${value}".`);
  }
  return found;
};

const recordOf = (
  row: typeof skillProposals.$inferSelect,
  issues: readonly number[],
): SkillProposalRecord => ({
  id: row.id,
  floorId: row.floorId,
  name: row.name,
  description: row.description,
  content: row.content,
  before: row.before,
  issues,
  status: oneOf(skillProposalStatuses, row.status),
  createdAt: row.createdAt,
  decidedAt: row.decidedAt,
  pullRequest:
    row.pullRequest === null || row.url === null
      ? null
      : { number: row.pullRequest, url: row.url },
});

const runOf = (
  row: typeof skillProposalRuns.$inferSelect,
): SkillProposalRunRecord => ({
  ...row,
  outcome: oneOf(outcomes, row.outcome),
});

/** Keeps them in the database. */
export function databaseSkillProposalStore(db: Database): SkillProposalStore {
  const withIssues = async (
    rows: readonly (typeof skillProposals.$inferSelect)[],
  ): Promise<SkillProposalRecord[]> => {
    if (rows.length === 0) {
      return [];
    }
    const cited = await db
      .select()
      .from(skillProposalIssues)
      .where(
        inArray(
          skillProposalIssues.proposalId,
          rows.map(({ id }) => id),
        ),
      )
      .orderBy(asc(skillProposalIssues.issue));
    return rows.map((row) =>
      recordOf(
        row,
        cited
          .filter(({ proposalId }) => proposalId === row.id)
          .map(({ issue }) => issue),
      ),
    );
  };
  const waiting = (floorId: string, id: number) =>
    and(
      eq(skillProposals.floorId, floorId),
      eq(skillProposals.id, id),
      eq(skillProposals.status, "proposed"),
    );
  return {
    propose: ({ issues, ...proposal }) =>
      db.transaction(async (tx) => {
        const [row] = await tx
          .insert(skillProposals)
          .values({ ...proposal, status: "proposed" })
          .onConflictDoNothing()
          .returning();
        if (row === undefined) {
          return undefined;
        }
        const sorted = [...new Set(issues)].sort((a, b) => a - b);
        await tx
          .insert(skillProposalIssues)
          .values(sorted.map((issue) => ({ proposalId: row.id, issue })));
        return recordOf(row, sorted);
      }),
    async list(floorId) {
      return withIssues(
        await db
          .select()
          .from(skillProposals)
          .where(eq(skillProposals.floorId, floorId))
          .orderBy(asc(skillProposals.id)),
      );
    },
    async get(floorId, id) {
      const [record] = await withIssues(
        await db
          .select()
          .from(skillProposals)
          .where(
            and(eq(skillProposals.floorId, floorId), eq(skillProposals.id, id)),
          ),
      );
      return record;
    },
    async open(floorId, id, pullRequest, at) {
      const opened = await db
        .update(skillProposals)
        .set({
          status: "opened",
          decidedAt: at,
          pullRequest: pullRequest.number,
          url: pullRequest.url,
        })
        .where(waiting(floorId, id))
        .returning({ id: skillProposals.id });
      return opened.length > 0;
    },
    async reject(floorId, id, at) {
      const rejected = await db
        .update(skillProposals)
        .set({ status: "rejected", decidedAt: at })
        .where(waiting(floorId, id))
        .returning({ id: skillProposals.id });
      return rejected.length > 0;
    },
    async startRun(floorId, at) {
      const [row] = await db
        .insert(skillProposalRuns)
        .values({ floorId, startedAt: at, outcome: "running" })
        .returning();
      if (row === undefined) {
        throw new Error("The run was not kept.");
      }
      return runOf(row);
    },
    async endRun(id, end, at) {
      await db
        .update(skillProposalRuns)
        .set({ ...end, finishedAt: at })
        .where(eq(skillProposalRuns.id, id));
    },
    async runs(floorId, limit) {
      const rows = await db
        .select()
        .from(skillProposalRuns)
        .where(eq(skillProposalRuns.floorId, floorId))
        .orderBy(desc(skillProposalRuns.id))
        .limit(limit);
      return rows.map(runOf);
    },
    async lastFinished(floorId) {
      const [row] = await db
        .select({ startedAt: skillProposalRuns.startedAt })
        .from(skillProposalRuns)
        .where(
          and(
            eq(skillProposalRuns.floorId, floorId),
            eq(skillProposalRuns.outcome, "finished"),
          ),
        )
        .orderBy(desc(skillProposalRuns.id))
        .limit(1);
      return row?.startedAt;
    },
  };
}
