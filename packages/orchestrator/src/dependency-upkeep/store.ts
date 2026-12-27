import {
  dependencyUpkeepRuns,
  dependencyUpkeepSettings,
  type Database,
} from "@ai-office/db";
import {
  upkeepLeftOutSchema,
  upkeepMajorSchema,
  upkeepRunStatuses,
  upkeepUpgradeSchema,
  type DependencyUpkeepSettings,
  type UpkeepLeftOut,
  type UpkeepMajor,
  type UpkeepRunStatus,
  type UpkeepUpgrade,
} from "@ai-office/shared";
import { and, desc, eq, inArray, lte } from "drizzle-orm";

// Each Floor's Dependency Upkeep and its runs (its PRD, FR-649, FR-650):
// the `dependency_upkeep_settings` and `dependency_upkeep_runs` tables, or
// memory for tests.

export interface UpkeepSettingsRecord extends DependencyUpkeepSettings {
  readonly floorId: string;
  /** Null while it is off. */
  readonly nextRunAt: Date | null;
}

export interface UpkeepRunRecord {
  /** Its own id, which its issue's text carries. */
  readonly id: string;
  readonly floorId: string;
  /** The Monday of its week. */
  readonly week: string;
  readonly status: UpkeepRunStatus;
  /** Whether its upgrades are chosen, so its issue may have been filed. */
  readonly chosen: boolean;
  readonly issue: number | null;
  readonly url: string | null;
  readonly pullRequest: number | null;
  readonly upgrades: readonly UpkeepUpgrade[];
  readonly leftOut: readonly UpkeepLeftOut[];
  readonly majors: readonly UpkeepMajor[];
  readonly reason: string;
  readonly startedAt: Date;
}

export type UpkeepRunChanges = Partial<
  Omit<UpkeepRunRecord, "id" | "floorId" | "week" | "startedAt">
>;

export interface DependencyUpkeepStore {
  /** Undefined until the Owner has set it. */
  settings(floorId: string): Promise<UpkeepSettingsRecord | undefined>;
  setSettings(settings: UpkeepSettingsRecord): Promise<void>;
  /** The Floors whose run is due. */
  due(at: Date): Promise<UpkeepSettingsRecord[]>;
  /**
   * Starts a week's run; undefined when that week has had one that made a
   * pull request, or one is under way on the Floor (FR-650).
   */
  start(
    run: Pick<UpkeepRunRecord, "id" | "floorId" | "week" | "startedAt">,
  ): Promise<UpkeepRunRecord | undefined>;
  update(id: string, changes: UpkeepRunChanges): Promise<void>;
  get(floorId: string, id: string): Promise<UpkeepRunRecord | undefined>;
  /** Newest first. */
  runs(floorId: string, limit: number): Promise<UpkeepRunRecord[]>;
  /** The run whose issue this is. */
  ofIssue(floorId: string, issue: number): Promise<UpkeepRunRecord | undefined>;
  /** The run whose pull request this is. */
  ofPullRequest(
    floorId: string,
    pullRequest: number,
  ): Promise<UpkeepRunRecord | undefined>;
  /** Every run choosing or being worked, on every Floor. */
  open(): Promise<UpkeepRunRecord[]>;
}

const isOpen = ({ status }: Pick<UpkeepRunRecord, "status">): boolean =>
  status === "choosing" || status === "working";

/** Keeps them in memory: for tests. */
export function memoryDependencyUpkeepStore(): DependencyUpkeepStore {
  const settings = new Map<string, UpkeepSettingsRecord>();
  let runs: UpkeepRunRecord[] = [];
  const find = (matches: (run: UpkeepRunRecord) => boolean) =>
    Promise.resolve(runs.find(matches));
  return {
    settings: (floorId) => Promise.resolve(settings.get(floorId)),
    setSettings(given) {
      settings.set(given.floorId, given);
      return Promise.resolve();
    },
    due: (at) =>
      Promise.resolve(
        [...settings.values()].filter(
          ({ nextRunAt }) => nextRunAt !== null && nextRunAt <= at,
        ),
      ),
    start(run) {
      if (
        runs.some(
          (each) =>
            each.floorId === run.floorId &&
            (isOpen(each) ||
              (each.week === run.week &&
                each.status !== "nothing" &&
                each.status !== "failed")),
        )
      ) {
        return Promise.resolve(undefined);
      }
      const record: UpkeepRunRecord = {
        ...run,
        status: "choosing",
        chosen: false,
        issue: null,
        url: null,
        pullRequest: null,
        upgrades: [],
        leftOut: [],
        majors: [],
        reason: "",
      };
      runs.unshift(record);
      return Promise.resolve(record);
    },
    update(id, changes) {
      runs = runs.map((run) => (run.id === id ? { ...run, ...changes } : run));
      return Promise.resolve();
    },
    get: (floorId, id) =>
      find((run) => run.floorId === floorId && run.id === id),
    runs: (floorId, limit) =>
      Promise.resolve(
        runs.filter((run) => run.floorId === floorId).slice(0, limit),
      ),
    ofIssue: (floorId, issue) =>
      find((run) => run.floorId === floorId && run.issue === issue),
    ofPullRequest: (floorId, pullRequest) =>
      find((run) => run.floorId === floorId && run.pullRequest === pullRequest),
    open: () => Promise.resolve(runs.filter(isOpen)),
  };
}

const runOf = (
  row: typeof dependencyUpkeepRuns.$inferSelect,
): UpkeepRunRecord => {
  const status = upkeepRunStatuses.find((each) => each === row.status);
  if (status === undefined) {
    throw new Error(`Unknown status "${row.status}" of a Dependency Upkeep.`);
  }
  return {
    ...row,
    status,
    upgrades: upkeepUpgradeSchema.array().parse(row.upgrades),
    leftOut: upkeepLeftOutSchema.array().parse(row.leftOut),
    majors: upkeepMajorSchema.array().parse(row.majors),
  };
};

/** Keeps them in the database. */
export function databaseDependencyUpkeepStore(
  db: Database,
): DependencyUpkeepStore {
  const one = async (where: ReturnType<typeof and>) => {
    const [row] = await db
      .select()
      .from(dependencyUpkeepRuns)
      .where(where)
      .orderBy(desc(dependencyUpkeepRuns.startedAt))
      .limit(1);
    return row === undefined ? undefined : runOf(row);
  };
  return {
    async settings(floorId) {
      const [row] = await db
        .select()
        .from(dependencyUpkeepSettings)
        .where(eq(dependencyUpkeepSettings.floorId, floorId));
      return row;
    },
    async setSettings({ floorId, ...set }) {
      await db
        .insert(dependencyUpkeepSettings)
        .values({ floorId, ...set })
        .onConflictDoUpdate({ target: dependencyUpkeepSettings.floorId, set });
    },
    due: (at) =>
      db
        .select()
        .from(dependencyUpkeepSettings)
        .where(lte(dependencyUpkeepSettings.nextRunAt, at)),
    async start(run) {
      // Once a week, and one at a time: the two partial unique indexes.
      const [row] = await db
        .insert(dependencyUpkeepRuns)
        .values({
          ...run,
          status: "choosing",
          upgrades: [],
          leftOut: [],
          majors: [],
        })
        .onConflictDoNothing()
        .returning();
      return row === undefined ? undefined : runOf(row);
    },
    async update(id, changes) {
      await db
        .update(dependencyUpkeepRuns)
        .set(changes)
        .where(eq(dependencyUpkeepRuns.id, id));
    },
    get: (floorId, id) =>
      one(
        and(
          eq(dependencyUpkeepRuns.floorId, floorId),
          eq(dependencyUpkeepRuns.id, id),
        ),
      ),
    async runs(floorId, limit) {
      const rows = await db
        .select()
        .from(dependencyUpkeepRuns)
        .where(eq(dependencyUpkeepRuns.floorId, floorId))
        .orderBy(desc(dependencyUpkeepRuns.startedAt))
        .limit(limit);
      return rows.map(runOf);
    },
    ofIssue: (floorId, issue) =>
      one(
        and(
          eq(dependencyUpkeepRuns.floorId, floorId),
          eq(dependencyUpkeepRuns.issue, issue),
        ),
      ),
    ofPullRequest: (floorId, pullRequest) =>
      one(
        and(
          eq(dependencyUpkeepRuns.floorId, floorId),
          eq(dependencyUpkeepRuns.pullRequest, pullRequest),
        ),
      ),
    async open() {
      const rows = await db
        .select()
        .from(dependencyUpkeepRuns)
        .where(inArray(dependencyUpkeepRuns.status, ["choosing", "working"]));
      return rows.map(runOf);
    },
  };
}
