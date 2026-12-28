import { assignedAgents, type Database } from "@ai-office/db";
import { and, eq } from "drizzle-orm";

// The Agents the Owner chose for issues (Issues page PRD, FR-804, FR-806):
// the `assigned_agents` table, or memory for tests. An issue has at most
// one at each Stage, and at the work Stage one for each of the work Roles
// that take turns on it. A choice outlasts its Agent, so that the Owner is
// asked who takes the work over rather than the Manager taking it back.

/** The Stages a choice may be for: review stays with its reviewers. */
export const assignedStages = ["work", "qa", "docs"] as const;
export type AssignedStage = (typeof assignedStages)[number];

export interface AssignedAgentRecord {
  readonly floorId: string;
  readonly issue: number;
  readonly stage: AssignedStage;
  /** The work Role whose turn it stands in for; empty for every other. */
  readonly turnRole: string;
  readonly agentId: string;
  readonly chosenAt: Date;
}

export interface AssignedAgentStore {
  /** Every choice: a Floor's, or one issue's on it. */
  list(floorId: string, issue?: number): Promise<AssignedAgentRecord[]>;
  /** Keeps a choice, in place of any for the same Stage and turn. */
  put(record: AssignedAgentRecord): Promise<void>;
  /** Removes an issue's choices at a Stage; the ones removed. */
  remove(
    floorId: string,
    issue: number,
    stage: AssignedStage,
  ): Promise<AssignedAgentRecord[]>;
}

const keyOf = ({
  floorId,
  issue,
  stage,
  turnRole,
}: Pick<
  AssignedAgentRecord,
  "floorId" | "issue" | "stage" | "turnRole"
>): string => JSON.stringify([floorId, issue, stage, turnRole]);

/** Keeps them in memory: for tests. */
export function memoryAssignedAgentStore(): AssignedAgentStore {
  const records = new Map<string, AssignedAgentRecord>();
  return {
    list: (floorId, issue) =>
      Promise.resolve(
        [...records.values()].filter(
          (each) =>
            each.floorId === floorId &&
            (issue === undefined || each.issue === issue),
        ),
      ),
    put(record) {
      records.set(keyOf(record), { ...record });
      return Promise.resolve();
    },
    remove(floorId, issue, stage) {
      const removed = [...records.values()].filter(
        (each) =>
          each.floorId === floorId &&
          each.issue === issue &&
          each.stage === stage,
      );
      for (const record of removed) {
        records.delete(keyOf(record));
      }
      return Promise.resolve(removed);
    },
  };
}

type Row = typeof assignedAgents.$inferSelect;

const toRecord = (row: Row): AssignedAgentRecord => ({
  ...row,
  // The table takes no other.
  stage: row.stage as AssignedStage,
});

/** Keeps them in the `assigned_agents` table. */
export function databaseAssignedAgentStore(db: Database): AssignedAgentStore {
  return {
    async list(floorId, issue) {
      const rows = await db
        .select()
        .from(assignedAgents)
        .where(
          and(
            eq(assignedAgents.floorId, floorId),
            issue === undefined ? undefined : eq(assignedAgents.issue, issue),
          ),
        )
        .orderBy(assignedAgents.issue, assignedAgents.stage);
      return rows.map(toRecord);
    },
    async put(record) {
      await db
        .insert(assignedAgents)
        .values({ ...record })
        .onConflictDoUpdate({
          target: [
            assignedAgents.floorId,
            assignedAgents.issue,
            assignedAgents.stage,
            assignedAgents.turnRole,
          ],
          set: { agentId: record.agentId, chosenAt: record.chosenAt },
        });
    },
    async remove(floorId, issue, stage) {
      const rows = await db
        .delete(assignedAgents)
        .where(
          and(
            eq(assignedAgents.floorId, floorId),
            eq(assignedAgents.issue, issue),
            eq(assignedAgents.stage, stage),
          ),
        )
        .returning();
      return rows.map(toRecord);
    },
  };
}
