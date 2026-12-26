import { previews as previewsTable, type Database } from "@ai-office/db";
import { previewStates, type PreviewState } from "@ai-office/shared";
import { and, eq, inArray } from "drizzle-orm";

// Where Previews are kept (Seeing the change PRD, FR-264 to FR-266): the
// `previews` table, or memory for tests. A pull request has one row, its
// latest Preview's: its state, its commit and how it ended, never what it
// holds or a way in.

export interface PreviewRecord {
  readonly id: string;
  readonly floorId: string;
  readonly pullRequest: number;
  readonly state: PreviewState;
  readonly headSha: string;
  readonly reason: string;
  /** Redacted. */
  readonly output: string;
  readonly openedSha: string | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

export interface PreviewStore {
  get(floorId: string, pullRequest: number): Promise<PreviewRecord | undefined>;
  /**
   * Keeps a new Preview as its pull request's latest, with the commit the
   * Owner last opened of the one before.
   */
  start(
    preview: Pick<
      PreviewRecord,
      "id" | "floorId" | "pullRequest" | "headSha" | "startedAt"
    >,
  ): Promise<void>;
  /** Changes a Preview, if it is still its pull request's latest. */
  update(
    id: string,
    change: Partial<
      Pick<
        PreviewRecord,
        "state" | "reason" | "output" | "openedSha" | "endedAt"
      >
    >,
  ): Promise<void>;
  /** Those with a container, as far as is known. */
  live(): Promise<PreviewRecord[]>;
}

const liveStates: PreviewState[] = ["starting", "running"];

/** Keeps the Previews in memory: for tests. */
export function memoryPreviewStore(): PreviewStore {
  const rows = new Map<string, PreviewRecord>();
  const keyOf = (floorId: string, pullRequest: number) =>
    `${floorId}\n${String(pullRequest)}`;
  return {
    get: (floorId, pullRequest) =>
      Promise.resolve(rows.get(keyOf(floorId, pullRequest))),
    start(preview) {
      const key = keyOf(preview.floorId, preview.pullRequest);
      rows.set(key, {
        ...preview,
        state: "starting",
        reason: "",
        output: "",
        openedSha: rows.get(key)?.openedSha ?? null,
        endedAt: null,
      });
      return Promise.resolve();
    },
    update(id, change) {
      for (const [key, row] of rows) {
        if (row.id === id) {
          rows.set(key, { ...row, ...change });
        }
      }
      return Promise.resolve();
    },
    live: () =>
      Promise.resolve(
        [...rows.values()].filter(({ state }) => liveStates.includes(state)),
      ),
  };
}

const toRecord = (row: typeof previewsTable.$inferSelect): PreviewRecord => ({
  ...row,
  state: previewStates.find((state) => state === row.state) ?? "stopped",
});

/** Keeps the Previews in the `previews` table. */
export function databasePreviewStore(db: Database): PreviewStore {
  return {
    async get(floorId, pullRequest) {
      const [row] = await db
        .select()
        .from(previewsTable)
        .where(
          and(
            eq(previewsTable.floorId, floorId),
            eq(previewsTable.pullRequest, pullRequest),
          ),
        );
      return row === undefined ? undefined : toRecord(row);
    },
    async start(preview) {
      const fresh = {
        id: preview.id,
        state: "starting",
        headSha: preview.headSha,
        reason: "",
        output: "",
        startedAt: preview.startedAt,
        endedAt: null,
      };
      await db
        .insert(previewsTable)
        .values({
          ...fresh,
          floorId: preview.floorId,
          pullRequest: preview.pullRequest,
        })
        .onConflictDoUpdate({
          target: [previewsTable.floorId, previewsTable.pullRequest],
          // `opened_sha` stays: which commit the Owner last opened.
          set: fresh,
        });
    },
    async update(id, change) {
      await db
        .update(previewsTable)
        .set(change)
        .where(eq(previewsTable.id, id));
    },
    async live() {
      return (
        await db
          .select()
          .from(previewsTable)
          .where(inArray(previewsTable.state, liveStates))
      ).map(toRecord);
    },
  };
}
