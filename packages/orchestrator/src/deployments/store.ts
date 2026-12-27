import { deployments, deploymentWatches, type Database } from "@ai-office/db";
import {
  activeDeploymentStates,
  type DeployedPullRequest,
  type DeploymentState,
  type EnvironmentKind,
} from "@ai-office/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { databaseRecords, memoryRecords, type Records } from "../records.ts";

// Where Deployments are kept (Deployments PRD, FR-441, FR-442): the
// `deployments` and `deployment_watches` tables, or memory for tests. An
// Environment has at most one under way and one waiting, which the table's
// own indexes hold to.

export interface DeploymentRecord {
  /** Its id, which the title of its workflow's run carries. */
  readonly id: string;
  readonly floorId: string;
  readonly environment: EnvironmentKind;
  readonly environmentName: string;
  readonly repository: string;
  readonly branch: string;
  readonly workflow: string;
  readonly commitSha: string;
  readonly state: DeploymentState;
  readonly pullRequests: DeployedPullRequest[];
  /** The Deployment a rollback is of; null for any other. */
  readonly rollsBack: string | null;
  readonly reason: string;
  readonly runId: number | null;
  readonly runUrl: string | null;
  readonly createdAt: Date;
  /** When it left the queue: its hour runs from here. */
  readonly startedAt: Date | null;
  /** When GitHub was last asked for its run. */
  readonly requestedAt: Date | null;
  /** When GitHub said that it would run it. */
  readonly acceptedAt: Date | null;
  readonly endedAt: Date | null;
  /** When how it ended was told: an event, and a Notice. */
  readonly toldAt: Date | null;
  readonly noticeId: string | null;
  readonly seenAt: Date | null;
}

export interface DeploymentWatchRecord {
  readonly floorId: string;
  readonly repository: string;
  readonly branch: string;
  /** The head when it was set up: the first to be deployed is since it. */
  readonly baselineSha: string;
  /** Up to here everything was deployed to staging, or there before. */
  readonly consideredSha: string;
  readonly headSha: string;
  readonly headAt: Date;
  /** The commit the Owner was last told is ready for production. */
  readonly readySha: string | null;
  readonly noticeId: string | null;
}

export interface DeploymentStore extends Omit<
  Records<DeploymentRecord>,
  "list"
> {
  /** The Floor's latest, newest first. */
  recent(floorId: string, limit: number): Promise<DeploymentRecord[]>;
  /** Those under way. */
  active(floorId: string): Promise<DeploymentRecord[]>;
  /** Those that ended and were not told of yet. */
  untold(floorId: string): Promise<DeploymentRecord[]>;
  /** An Environment's in one state, newest first. */
  inState(
    floorId: string,
    environment: EnvironmentKind,
    state: DeploymentState,
    limit?: number,
  ): Promise<DeploymentRecord[]>;
  /** Floors with one under way, whatever their settings say now. */
  floorsUnderWay(): Promise<string[]>;
  watch(floorId: string): Promise<DeploymentWatchRecord | undefined>;
  setWatch(watch: DeploymentWatchRecord): Promise<void>;
  deleteWatch(floorId: string): Promise<void>;
}

const isActive = ({ state }: DeploymentRecord): boolean =>
  activeDeploymentStates.some((each) => each === state);

/** Newest first; of two made at once, the one kept later. */
const newestFirst = (rows: DeploymentRecord[]): DeploymentRecord[] =>
  rows.toReversed();

/** Keeps them in memory: for tests. */
export function memoryDeploymentStore(): DeploymentStore {
  const floorIds = new Set<string>();
  const watches = new Map<string, DeploymentWatchRecord>();
  const { list, ...records } = memoryRecords<DeploymentRecord>(
    (a, b) =>
      a.environment === b.environment &&
      ((isActive(a) && isActive(b)) ||
        (a.state === "waiting" && b.state === "waiting")),
  );
  return {
    ...records,
    add(row) {
      floorIds.add(row.floorId);
      return records.add(row);
    },
    recent: async (floorId, limit) =>
      newestFirst(await list(floorId)).slice(0, limit),
    active: async (floorId) => (await list(floorId)).filter(isActive),
    untold: async (floorId) =>
      (await list(floorId)).filter(
        ({ endedAt, toldAt }) => endedAt !== null && toldAt === null,
      ),
    inState: async (floorId, environment, state, limit = 1) =>
      newestFirst(await list(floorId))
        .filter((row) => row.environment === environment && row.state === state)
        .slice(0, limit),
    async floorsUnderWay() {
      const under: string[] = [];
      for (const floorId of floorIds) {
        if ((await list(floorId)).some(isActive)) {
          under.push(floorId);
        }
      }
      return under;
    },
    watch: (floorId) => Promise.resolve(watches.get(floorId)),
    setWatch(watch) {
      watches.set(watch.floorId, watch);
      return Promise.resolve();
    },
    deleteWatch(floorId) {
      watches.delete(floorId);
      return Promise.resolve();
    },
  };
}

/** Keeps them in the database. */
export function databaseDeploymentStore(db: Database): DeploymentStore {
  const records = databaseRecords<
    typeof deployments,
    DeploymentRecord & typeof deployments.$inferSelect
  >(db, deployments);
  const isActiveRow = inArray(deployments.state, [...activeDeploymentStates]);
  const rows = (found: (typeof deployments.$inferSelect)[]) =>
    found as DeploymentRecord[];
  return {
    get: records.get,
    add: records.add,
    update: records.update,
    remove: records.remove,
    recent: async (floorId, limit) =>
      rows(
        await db
          .select()
          .from(deployments)
          .where(eq(deployments.floorId, floorId))
          .orderBy(desc(deployments.createdAt))
          .limit(limit),
      ),
    active: async (floorId) =>
      rows(
        await db
          .select()
          .from(deployments)
          .where(and(eq(deployments.floorId, floorId), isActiveRow)),
      ),
    untold: async (floorId) =>
      rows(
        await db
          .select()
          .from(deployments)
          .where(
            and(
              eq(deployments.floorId, floorId),
              sql`${deployments.endedAt} IS NOT NULL`,
              isNull(deployments.toldAt),
            ),
          )
          .orderBy(deployments.createdAt),
      ),
    inState: async (floorId, environment, state, limit = 1) =>
      rows(
        await db
          .select()
          .from(deployments)
          .where(
            and(
              eq(deployments.floorId, floorId),
              eq(deployments.environment, environment),
              eq(deployments.state, state),
            ),
          )
          .orderBy(desc(deployments.createdAt))
          .limit(limit),
      ),
    async floorsUnderWay() {
      const found = await db
        .selectDistinct({ floorId: deployments.floorId })
        .from(deployments)
        .where(isActiveRow);
      return found.map(({ floorId }) => floorId);
    },
    async watch(floorId) {
      const [row] = await db
        .select()
        .from(deploymentWatches)
        .where(eq(deploymentWatches.floorId, floorId));
      return row;
    },
    async setWatch({ floorId, ...watch }) {
      await db
        .insert(deploymentWatches)
        .values({ floorId, ...watch })
        .onConflictDoUpdate({
          target: deploymentWatches.floorId,
          set: watch,
        });
    },
    async deleteWatch(floorId) {
      await db
        .delete(deploymentWatches)
        .where(eq(deploymentWatches.floorId, floorId));
    },
  };
}
