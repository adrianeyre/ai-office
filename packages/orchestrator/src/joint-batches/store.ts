import {
  jointBatches,
  jointBatchIssues,
  jointBatchPlans,
  type Database,
} from "@ai-office/db";
import {
  jointBatchStatuses,
  jointIssueStates,
  type JointBatchStatus,
  type JointCheck,
  type JointIssueState,
} from "@ai-office/shared";
import { and, arrayContains, asc, desc, eq, inArray, sql } from "drizzle-orm";

// Joint Batches (their PRD, FR-323 to FR-336; ADR 0028): each Goal worked
// across several Floors, every version of its combined Plan, and each issue
// filed for it, with the ordinary Batch that works it.

/** One issue of a combined Plan. */
export interface JointPlanItem {
  /** Its number in the Joint Batch: the same in every version it is in. */
  readonly key: number;
  readonly floorId: string;
  readonly title: string;
  readonly body: string;
  readonly acceptanceCriteria: readonly string[];
  /** The keys of the issues to merge first, on any of the Floors. */
  readonly dependsOn: readonly number[];
  readonly files: readonly string[];
}

export interface NewJointPlan {
  readonly summary: string;
  readonly suggestion: string;
  /** The Owner's note it answers; null without one. */
  readonly note: string | null;
  /** In an order where each comes after what it depends on. */
  readonly items: readonly JointPlanItem[];
  readonly checks: readonly JointCheck[];
}

export interface JointPlanRecord extends NewJointPlan {
  readonly jointBatchId: number;
  readonly version: number;
  readonly createdAt: Date;
}

/** One of its issues, once filed. */
export interface JointIssueRecord {
  readonly jointBatchId: number;
  readonly key: number;
  /** The latest approved version it is in. */
  readonly version: number;
  readonly floorId: string;
  readonly issue: number;
  readonly url: string;
  /** The Batch that works it; null until it is made. */
  readonly batchId: number | null;
  readonly state: Exclude<JointIssueState, "planned">;
  readonly pullRequest: {
    readonly number: number;
    readonly url: string;
  } | null;
  /** The commit its pull request merged as. */
  readonly mergeSha: string | null;
}

export interface NewJointBatch {
  /** The Floors, the leading one first: fixed (FR-325). */
  readonly floorIds: readonly string[];
  /** The Owner's words, redacted. */
  readonly goal: string;
  readonly chatMessageId: number | null;
  readonly createdAt: Date;
}

export interface JointBatchRecord extends NewJointBatch {
  readonly id: number;
  readonly leadFloorId: string;
  readonly status: JointBatchStatus;
  readonly approvedVersion: number | null;
  readonly problem: string | null;
  readonly noticeId: string | null;
  readonly noticeAbout: string | null;
}

export type JointBatchChanges = Partial<
  Pick<
    JointBatchRecord,
    "status" | "approvedVersion" | "problem" | "noticeId" | "noticeAbout"
  >
>;

/** The statuses in which something can still happen by itself. */
export const activeJointStatuses = [
  "planning",
  "awaiting_approval",
  "in_progress",
] as const satisfies readonly JointBatchStatus[];

export interface JointBatchStore {
  /** Keeps a new one, `planning`. */
  create(joint: NewJointBatch): Promise<JointBatchRecord>;
  get(id: number): Promise<JointBatchRecord | undefined>;
  /** Those the Floor leads or is part of, newest first. */
  list(floorId: string, limit: number): Promise<JointBatchRecord[]>;
  /** Those planning, awaiting approval or in progress, oldest first. */
  active(): Promise<JointBatchRecord[]>;
  update(id: number, changes: JointBatchChanges): Promise<void>;
  /** Keeps the next version of its Plan. */
  addPlan(id: number, plan: NewJointPlan, at: Date): Promise<JointPlanRecord>;
  /** Every version, oldest first. */
  plans(id: number): Promise<JointPlanRecord[]>;
  /** Its issues filed, by key. */
  issues(id: number): Promise<JointIssueRecord[]>;
  /** The Joint Batch's issue `issue` of the Floor is, if any. */
  issueOf(
    floorId: string,
    issue: number,
  ): Promise<JointIssueRecord | undefined>;
  /** Keeps an issue as it is now. */
  putIssue(issue: JointIssueRecord): Promise<void>;
}

/** Keeps them in memory: for tests. */
export function memoryJointBatchStore(): JointBatchStore {
  const joints = new Map<number, JointBatchRecord>();
  const versions = new Map<number, JointPlanRecord[]>();
  const issues = new Map<string, JointIssueRecord>();
  const all = () => [...joints.values()].map((joint) => structuredClone(joint));
  return {
    create(joint) {
      const [leadFloorId = ""] = joint.floorIds;
      const record: JointBatchRecord = {
        ...structuredClone(joint),
        id: joints.size + 1,
        leadFloorId,
        status: "planning",
        approvedVersion: null,
        problem: null,
        noticeId: null,
        noticeAbout: null,
      };
      joints.set(record.id, record);
      return Promise.resolve(structuredClone(record));
    },
    get: (id) => Promise.resolve(structuredClone(joints.get(id))),
    list: (floorId, limit) =>
      Promise.resolve(
        all()
          .filter(({ floorIds }) => floorIds.includes(floorId))
          .toReversed()
          .slice(0, limit),
      ),
    active: () =>
      Promise.resolve(
        all().filter(({ status }) =>
          (activeJointStatuses as readonly string[]).includes(status),
        ),
      ),
    update(id, changes) {
      const known = joints.get(id);
      if (known !== undefined) {
        joints.set(id, { ...known, ...changes });
      }
      return Promise.resolve();
    },
    addPlan(id, plan, at) {
      const kept = versions.get(id) ?? [];
      const record: JointPlanRecord = {
        ...structuredClone(plan),
        jointBatchId: id,
        version: kept.length + 1,
        createdAt: at,
      };
      versions.set(id, [...kept, record]);
      return Promise.resolve(structuredClone(record));
    },
    plans: (id) => Promise.resolve(structuredClone(versions.get(id) ?? [])),
    issues: (id) =>
      Promise.resolve(
        [...issues.values()]
          .filter(({ jointBatchId }) => jointBatchId === id)
          .sort((a, b) => a.key - b.key)
          .map((issue) => structuredClone(issue)),
      ),
    issueOf: (floorId, issue) =>
      Promise.resolve(
        structuredClone(
          [...issues.values()].find(
            (record) => record.floorId === floorId && record.issue === issue,
          ),
        ),
      ),
    putIssue(issue) {
      issues.set(
        `${String(issue.jointBatchId)} ${String(issue.key)}`,
        structuredClone(issue),
      );
      return Promise.resolve();
    },
  };
}

const toJoint = (row: typeof jointBatches.$inferSelect): JointBatchRecord => {
  const status = jointBatchStatuses.find((each) => each === row.status);
  if (status === undefined) {
    throw new Error(`"${row.status}" is not a Joint Batch's status.`);
  }
  return { ...row, status };
};

const toPlan = (row: typeof jointBatchPlans.$inferSelect): JointPlanRecord => ({
  ...row,
  items: row.items as JointPlanItem[],
  checks: row.checks as JointCheck[],
});

const toIssue = (
  row: typeof jointBatchIssues.$inferSelect,
): JointIssueRecord => {
  const { pullRequest, pullRequestUrl, state: kept, ...rest } = row;
  const state = jointIssueStates.find((each) => each === kept);
  if (state === undefined || state === "planned") {
    throw new Error(`"${kept}" is not the state of a filed issue.`);
  }
  return {
    ...rest,
    state,
    pullRequest:
      pullRequest === null || pullRequestUrl === null
        ? null
        : { number: pullRequest, url: pullRequestUrl },
  };
};

/** Keeps them in the `joint_batch…` tables. */
export function databaseJointBatchStore(db: Database): JointBatchStore {
  return {
    async create({ floorIds, ...joint }) {
      const [row] = await db
        .insert(jointBatches)
        .values({
          ...joint,
          floorIds: [...floorIds],
          leadFloorId: floorIds[0] ?? "",
          status: "planning",
        })
        .returning();
      if (row === undefined) {
        throw new Error("The Joint Batch was not kept.");
      }
      return toJoint(row);
    },
    async get(id) {
      const [row] = await db
        .select()
        .from(jointBatches)
        .where(eq(jointBatches.id, id));
      return row === undefined ? undefined : toJoint(row);
    },
    async list(floorId, limit) {
      const rows = await db
        .select()
        .from(jointBatches)
        .where(arrayContains(jointBatches.floorIds, [floorId]))
        .orderBy(desc(jointBatches.id))
        .limit(limit);
      return rows.map(toJoint);
    },
    async active() {
      const rows = await db
        .select()
        .from(jointBatches)
        .where(inArray(jointBatches.status, [...activeJointStatuses]))
        .orderBy(asc(jointBatches.id));
      return rows.map(toJoint);
    },
    async update(id, changes) {
      if (Object.keys(changes).length > 0) {
        await db
          .update(jointBatches)
          .set(changes)
          .where(eq(jointBatches.id, id));
      }
    },
    async addPlan(id, plan, at) {
      const [row] = await db
        .insert(jointBatchPlans)
        .values({
          ...plan,
          jointBatchId: id,
          version: sql`(SELECT COALESCE(MAX(${jointBatchPlans.version}), 0) + 1 FROM ${jointBatchPlans} WHERE ${jointBatchPlans.jointBatchId} = ${id})`,
          createdAt: at,
        })
        .returning();
      if (row === undefined) {
        throw new Error("The combined Plan was not kept.");
      }
      return toPlan(row);
    },
    async plans(id) {
      const rows = await db
        .select()
        .from(jointBatchPlans)
        .where(eq(jointBatchPlans.jointBatchId, id))
        .orderBy(asc(jointBatchPlans.version));
      return rows.map(toPlan);
    },
    async issues(id) {
      const rows = await db
        .select()
        .from(jointBatchIssues)
        .where(eq(jointBatchIssues.jointBatchId, id))
        .orderBy(asc(jointBatchIssues.key));
      return rows.map(toIssue);
    },
    async issueOf(floorId, issue) {
      const [row] = await db
        .select()
        .from(jointBatchIssues)
        .where(
          and(
            eq(jointBatchIssues.floorId, floorId),
            eq(jointBatchIssues.issue, issue),
          ),
        );
      return row === undefined ? undefined : toIssue(row);
    },
    async putIssue({ pullRequest, ...issue }) {
      const row = {
        ...issue,
        pullRequest: pullRequest?.number ?? null,
        pullRequestUrl: pullRequest?.url ?? null,
      };
      await db
        .insert(jointBatchIssues)
        .values(row)
        .onConflictDoUpdate({
          target: [jointBatchIssues.jointBatchId, jointBatchIssues.key],
          set: row,
        });
    },
  };
}
